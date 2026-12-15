import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createConnection as createSocket, isIP } from "node:net";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import mysql from "mysql2/promise";

const witnesses = new WeakMap();
const STOPPED_ACK = "all-application-writers-stopped-v1";
const IO_TIMEOUT_MS = 10_000;
const PURGE_SETTLE_MS = 250;
const PURGE_POLL_MS = 10;
const APPLICATION_METADATA_LOCKS = `SELECT COUNT(*) AS n, COUNT(CASE WHEN
    l.OBJECT_TYPE='TABLE' AND l.LOCK_TYPE='SHARED' AND l.LOCK_DURATION='EXPLICIT' AND l.LOCK_STATUS='GRANTED'
    AND BINARY t.NAME=BINARY 'thread/innodb/srv_worker_thread' AND t.TYPE='BACKGROUND' AND t.PROCESSLIST_ID IS NULL
    THEN 1 END) AS purge_count
  FROM performance_schema.metadata_locks l LEFT JOIN performance_schema.threads t ON t.THREAD_ID=l.OWNER_THREAD_ID
  WHERE BINARY l.OBJECT_SCHEMA=BINARY ? OR (l.OBJECT_TYPE='SCHEMA' AND BINARY l.OBJECT_NAME=BINARY ?)`;
const AUTHORITY_MIGRATION = "0066_mysql_live_session_authority.sql";
const AUTHORITY_TABLES = ["session_authority_control", "session_authority_bindings", "session_authority_runtime_accounts"];
let timingFixtureCount = 0;

function createFixtureTiming() {
  if (process.env.AGENT_SERVICE_CI_MYSQL_PHASE_TIMING !== "1") return undefined;
  return { fixture: ++timingFixtureCount, span: 0 };
}

function timeFixturePhase(timing, phase, work) {
  if (!timing) return work();
  const started = performance.now();
  const span = ++timing.span;
  const log = (event, outcome) => {
    // Keep only fixed phase names, relative elapsed time and local correlation numbers.
    try {
      console.info(JSON.stringify({ schema: "mysql-fixture-phase-timing-v1", fixture: timing.fixture,
        span, phase, event, ...(outcome === undefined ? {} : { outcome, elapsedMs: Math.round(performance.now() - started) }) }));
    } catch { /* Timing must never affect fixture behavior. */ }
  };
  log("start");
  try {
    return Promise.resolve(work()).then(
      result => { log("end", "ok"); return result; },
      error => { log("end", "failed"); throw error; },
    );
  } catch (error) {
    log("end", "failed");
    throw error;
  }
}

export class MysqlRuntimeFixtureError extends Error {
  code = "mysql_runtime_fixture_invalid";
  constructor() { super("MySQL runtime fixture is not proven."); this.name = "MysqlRuntimeFixtureError"; }
}
function invalid() { throw new MysqlRuntimeFixtureError(); }
function active(signal) { if (!(signal instanceof AbortSignal) || signal.aborted) invalid(); }
function object(input, keys, required = keys) {
  if (!input || typeof input !== "object" || Object.getPrototypeOf(input) !== Object.prototype) invalid();
  const descriptors = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(descriptors).some(key => typeof key !== "string" || !keys.includes(key))
    || required.some(key => !Object.hasOwn(descriptors, key))) invalid();
  const result = {};
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (descriptor === undefined) continue;
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) invalid();
    result[key] = descriptor.value;
  }
  return result;
}
function databaseName(value) {
  if (typeof value !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(value)
    || !/(?:^|[_-])(?:test|cluster)(?:$|[_-])/i.test(value)) invalid();
  return value;
}
function operator(value) {
  if (typeof value !== "string" || value.length > 4096) invalid();
  let url; try { url = new URL(value); } catch { invalid(); }
  if (url.protocol !== "mysql:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.search || url.hash) invalid();
  url.pathname = "/mysql"; return url.toString();
}
function at(url, database, user, password) {
  const result = new URL(url); result.pathname = `/${database}`;
  if (user !== undefined) { result.username = user; result.password = password; }
  return result.toString();
}
const identifier = value => mysql.escapeId(value);
const account = (user, host) => `${mysql.escape(user)}@${mysql.escape(host)}`;
function literalHost(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 253 || /[\u0000-\u0020\u007f%_@\\/]/.test(value)) return false;
  return isIP(value) !== 0 || /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(value);
}
function rowset(value) { if (!Array.isArray(value)) invalid(); return value; }
function one(value) { const rows = rowset(value); if (rows.length !== 1) invalid(); return rows[0]; }
function zero(value) { if (value !== 0 && value !== "0") invalid(); }
function closeErrorCode(reason) {
  try {
    const descriptor = reason !== null && (typeof reason === "object" || typeof reason === "function")
      ? Object.getOwnPropertyDescriptor(reason, "code") : undefined;
    const value = descriptor && "value" in descriptor ? descriptor.value : undefined;
    return ["mysql_runtime_fixture_invalid", "PROTOCOL_SEQUENCE_TIMEOUT", "PROTOCOL_CONNECTION_LOST",
      "ER_QUERY_INTERRUPTED", "ER_LOCK_WAIT_TIMEOUT", "ER_LOCK_DEADLOCK", "ER_ACCESS_DENIED_ERROR",
      "ER_DBACCESS_DENIED_ERROR", "ER_TABLEACCESS_DENIED_ERROR", "ER_NO_SUCH_TABLE", "ER_BAD_DB_ERROR",
      "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "ERR_STREAM_DESTROYED"].includes(value) ? value : "other";
  } catch { return "other"; }
}
function closeZero(rows, diagnostic) {
  diagnostic.countClass = "invalid_rowset";
  const value = one(rows).n; // Same original row/count read; never a diagnostic-only query.
  diagnostic.countClass = "invalid_count"; diagnostic.count = null;
  if (value === 0 || value === "0") { diagnostic.countClass = "zero"; diagnostic.count = 0; }
  else if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
    diagnostic.countClass = "positive"; diagnostic.count = value;
  } else if (typeof value === "string" && /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value))) {
    diagnostic.countClass = "positive"; diagnostic.count = Number(value);
  }
  zero(value); // Conversion above is diagnostic only: the original exact-zero oracle is unchanged.
}
function onlyBackgroundPurgeLocks(rows) {
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0]) return false;
  const { n, purge_count } = rows[0];
  if (n !== purge_count) return false;
  return typeof n === "number" ? Number.isSafeInteger(n) && n > 0
    : typeof n === "string" && /^[1-9][0-9]{0,15}$/.test(n) && Number.isSafeInteger(Number(n));
}
async function partialRevokes(query) {
  const value = one(await query("SELECT @@GLOBAL.partial_revokes AS partial_revokes")).partial_revokes;
  if (value === 0 || value === "0") return 0;
  if (value === 1 || value === "1") return 1;
  invalid();
}

/** Every connection and command is awaited; abort destroys the actual owned native sockets. */
async function native(url, signal, work, diagnostic) {
  active(signal);
  const sockets = new Set(), closes = new Set(); let connection, failed = false, result, operation = "connect";
  const remember = (at, reason) => {
    if (!diagnostic || diagnostic.nativeFailureObserved) return;
    diagnostic.nativeFailureObserved = true; // Presence is independent of reason, including thrown undefined.
    diagnostic.nativeOperation = at; diagnostic.nativeErrorCode = closeErrorCode(reason);
  };
  const destroy = () => {
    if (signal.aborted) remember("abort", undefined);
    try { connection?.destroy(); } catch (reason) { remember("destroy", reason); failed = true; }
    for (const socket of sockets) {
      try { socket.destroy(); } catch (reason) { remember("destroy", reason); throw reason; }
    }
  };
  const stream = ({ config }) => {
    const socket = config.socketPath ? createSocket(config.socketPath) : createSocket({ host: config.host, port: config.port });
    sockets.add(socket);
    const closed = new Promise(resolve => { socket.once("close", resolve); }); closes.add(closed);
    void closed.then(() => { sockets.delete(socket); closes.delete(closed); });
    if (failed || signal.aborted) queueMicrotask(destroy);
    return socket;
  };
  signal.addEventListener("abort", destroy, { once: true });
  let timer = setTimeout(() => { remember("connect-deadline", undefined); failed = true; destroy(); }, IO_TIMEOUT_MS);
  try {
    connection = await mysql.createConnection({ uri: url, connectTimeout: IO_TIMEOUT_MS, stream });
    clearTimeout(timer); active(signal); operation = "work";
    const query = async (sql, values = []) => {
      active(signal); let expired = false;
      const queryTimer = setTimeout(() => { remember("query-deadline", undefined); expired = true; destroy(); }, IO_TIMEOUT_MS);
      try {
        const [rows] = await connection.query({ sql, timeout: IO_TIMEOUT_MS }, values);
        if (expired) invalid(); active(signal); return rows;
      } catch (reason) { remember("query", reason); throw reason; }
      finally { clearTimeout(queryTimer); }
    };
    result = await work(query); active(signal);
  } catch (reason) { remember(operation, reason); failed = true; }
  finally {
    clearTimeout(timer);
    timer = setTimeout(() => { remember("end-deadline", undefined); failed = true; destroy(); }, IO_TIMEOUT_MS);
    operation = "end";
    try { await connection?.end(); } catch (reason) { remember("end", reason); failed = true; }
    finally {
      // end() can finish before socket.close. Do not return or release ownership early.
      for (const socket of sockets) {
        try { socket.destroy(); } catch (reason) { remember("destroy", reason); throw reason; }
      }
      while (closes.size) await Promise.all([...closes]);
      clearTimeout(timer); signal.removeEventListener("abort", destroy);
    }
  }
  if (failed || signal.aborted) invalid(); return result;
}
async function identity(query, expected) {
  const value = one(await query("SELECT @@server_uuid AS server_uuid,DATABASE() AS current_database,SUBSTRING_INDEX(USER(),'@',-1) AS client_host"));
  if (typeof value.server_uuid !== "string" || !/^[a-f0-9-]{36}$/i.test(value.server_uuid) || value.current_database !== "mysql"
    || !literalHost(value.client_host)) invalid();
  const result = { uuid: value.server_uuid.toLowerCase(), host: value.client_host };
  if (expected && (result.uuid !== expected.uuid || result.host !== expected.host)) invalid(); return result;
}
async function schema(query, name) {
  return rowset(await query("SELECT SCHEMA_NAME,DEFAULT_CHARACTER_SET_NAME,DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA WHERE BINARY SCHEMA_NAME=BINARY ?", [name]));
}
async function emptyApplication(query, name) {
  if ((await schema(query, name)).length !== 1) invalid();
  const counts = rowset(await query("SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE BINARY TABLE_SCHEMA=BINARY ?) AS tables_count,(SELECT COUNT(*) FROM information_schema.ROUTINES WHERE BINARY ROUTINE_SCHEMA=BINARY ?) AS routines_count,(SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE BINARY TRIGGER_SCHEMA=BINARY ?) AS triggers_count,(SELECT COUNT(*) FROM information_schema.EVENTS WHERE BINARY EVENT_SCHEMA=BINARY ?) AS events_count", [name, name, name, name]));
  const value = one(counts);
  for (const key of ["tables_count", "routines_count", "triggers_count", "events_count"]) zero(value[key]);
}
function retained(state) {
  // Test-only opaque resource labels, never URLs, passwords, SQL or native error text.
  console.warn(JSON.stringify({ schema: "mysql-runtime-fixture-retained-v1", applicationDatabase: state.database,
    metadataSchema: state.metadataSchema, accounts: state.accounts ?? [], status: "retained_or_unknown" }));
}

/** Caller owns CREATE DATABASE. This original-object witness must precede that CREATE. */
export async function witnessAbsentMysqlFixtureDatabase(input) {
  try {
    const options = object(input, ["operatorUrl", "applicationDatabase", "operationAbortSignal"]);
    const url = operator(options.operatorUrl), database = databaseName(options.applicationDatabase), signal = options.operationAbortSignal;
    active(signal);
    const timing = createFixtureTiming();
    const actual = await timeFixturePhase(timing, "witness-absence", () => native(url, signal, async query => {
      const value = await identity(query); if ((await schema(query, database)).length !== 0) invalid(); return value;
    }));
    const witness = Object.freeze({}); witnesses.set(witness, { url, database, signal, ...actual, timing, phase: "absent" }); return witness;
  } catch { invalid(); }
}

/** No source/dist fallback: the caller must await the actual selected product schema executor. */
export async function prepareMysqlRuntimeFixture(witness, input) {
  let state;
  try {
    const options = object(input, ["schemaExecutor", "authorityExecutor"], ["schemaExecutor"]); state = witnesses.get(witness);
    if (!state || state.phase !== "absent" || typeof options.schemaExecutor !== "function"
      || options.authorityExecutor !== undefined && typeof options.authorityExecutor !== "function") invalid();
    active(state.signal); state.phase = "preparing"; // Single use, including failed/partial preparations.
    const timing = state.timing;
    await timeFixturePhase(timing, "verify-empty-application", () => native(state.url, state.signal, async query => {
      await identity(query, state); await emptyApplication(query, state.database);
    }));
    const execute = async (operation, schemaMetadata) => {
      active(state.signal);
      const result = await options.schemaExecutor(Object.freeze({ operation, url: at(state.url, state.database), operationAbortSignal: state.signal,
        ...(operation === "verify" ? {} : { fleetStoppedAck: STOPPED_ACK }), ...(schemaMetadata ? { schemaMetadata } : {}) }));
      if (result !== undefined) invalid(); active(state.signal);
    };
    await timeFixturePhase(timing, "migrate", () => execute("migrate"));
    const suffix = randomBytes(8).toString("hex");
    state.metadataSchema = `agent_service_test_runtime_meta_${suffix}`;
    const definer = `mrt_d_${suffix}`, runtime = `mrt_r_${suffix}`;
    state.accounts = [definer, runtime];
    const runtimePassword = randomBytes(32).toString("hex"), definerPassword = randomBytes(32).toString("hex");
    const config = Object.freeze({ metadataSchema: state.metadataSchema, trustedDefiner: Object.freeze({ user: definer, host: state.host }) });
    const routineName = createHash("sha256").update(state.database, "utf8").digest("hex");
    let authorityInstalled = false;
    await timeFixturePhase(timing, "create-accounts-and-grants", () => native(state.url, state.signal, async query => {
      await identity(query, state);
      const tables = rowset(await query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE BINARY TABLE_SCHEMA=BINARY ? AND TABLE_TYPE='BASE TABLE' ORDER BY BINARY TABLE_NAME", [state.database]));
      const names = tables.map(value => value.TABLE_NAME);
      if (!names.length || names.length > 16_384 || !names.includes("schema_migrations") || new Set(names).size !== names.length
        || names.some(name => typeof name !== "string" || name.length < 1 || name.length > 64 || name.includes("\0"))) invalid();
      const markers = rowset(await query(`SELECT name FROM ${identifier(state.database)}.schema_migrations`));
      if (markers.length === 0) invalid();
      authorityInstalled = markers.some(row => row.name === AUTHORITY_MIGRATION);
      if (authorityInstalled && (typeof options.authorityExecutor !== "function"
        || AUTHORITY_TABLES.some(name => !names.includes(name)))) invalid();
      if ((await schema(query, state.metadataSchema)).length !== 0) invalid();
      for (const user of state.accounts) if (rowset(await query("SELECT User FROM mysql.user WHERE BINARY User=BINARY ? AND BINARY Host=BINARY ?", [user, state.host])).length !== 0) invalid();
      // Any CREATE response loss is retained, never guessed absent and never automatically cleaned.
      await query(`CREATE DATABASE ${identifier(state.metadataSchema)} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
      await query(`CREATE USER ${account(definer, state.host)} IDENTIFIED BY ? ACCOUNT LOCK`, [definerPassword]);
      await query(`CREATE USER ${account(runtime, state.host)} IDENTIFIED BY ?`, [runtimePassword]);
      // The locked readonly definer must also see future/unknown triggers. With
      // partial_revokes=0, database grants use patterns even inside backticks.
      const grantMode = await partialRevokes(query);
      const definerSchema = grantMode === 0 ? state.database.replace(/[%_]/g, "\\$&") : state.database;
      await query(`GRANT TRIGGER ON ${identifier(definerSchema)}.* TO ${account(definer, state.host)}`);
      if (await partialRevokes(query) !== grantMode) invalid();
      for (const name of names) {
        const target = `${identifier(state.database)}.${identifier(name)}`;
        await query(`GRANT ${name === "schema_migrations" || AUTHORITY_TABLES.includes(name) ? "SELECT" : "SELECT,INSERT,UPDATE,DELETE"} ON ${target} TO ${account(runtime, state.host)}`);
      }
      await query(`GRANT SHOW_ROUTINE ON *.* TO ${account(runtime, state.host)}`);
    }));
    await timeFixturePhase(timing, "install-metadata", () => execute("install-metadata", config));
    await timeFixturePhase(timing, "verify-metadata-and-grant-execute", () => native(state.url, state.signal, async query => {
      await identity(query, state);
      const installed = rowset(await query("SELECT ROUTINE_NAME,DEFINER,SECURITY_TYPE,ROUTINE_TYPE FROM information_schema.ROUTINES WHERE BINARY ROUTINE_SCHEMA=BINARY ?", [state.metadataSchema]));
      const routine = one(installed);
      if (routine.ROUTINE_NAME !== routineName || routine.DEFINER !== `${definer}@${state.host}` || routine.SECURITY_TYPE !== "DEFINER" || routine.ROUTINE_TYPE !== "PROCEDURE") invalid();
      for (const user of state.accounts) await query(`GRANT EXECUTE ON PROCEDURE ${identifier(state.metadataSchema)}.${identifier(routineName)} TO ${account(user, state.host)}`);
    }));
    if (!authorityInstalled) await timeFixturePhase(timing, "verify-schema", () => execute("verify"));
    if (authorityInstalled) {
      active(state.signal);
      const command = Object.freeze({ bindingId: randomUUID(), activationId: randomUUID(), expectedBindingId: null, expectedSequence: 0,
        serverUuid: state.uuid, applicationDatabase: state.database, newAccounts: Object.freeze([Object.freeze({ user: runtime, host: state.host })]),
        oldAccountNames: Object.freeze([]), activationEvidenceSha256: createHash("sha256").update(JSON.stringify([
          "mysql-runtime-fixture-initial-authority-v1", state.uuid, state.database, state.metadataSchema, runtime, state.host,
        ])).digest("hex"), expectedSource: Object.freeze({ kind: "inactive", runtimeControlGeneration: 0,
          runtimeControlEvidenceSha256: null, runtimeEpochSha256: null, restoreRunId: null, replayReceiptSha256: null }), nextEpoch: null });
      // Expected command data is not native evidence. The product verifies actual empty
      // sessions/source, native identity, exclusive accounts and the same fixed command.
      await timeFixturePhase(timing, "activate-authority", async () => {
        const result = await options.authorityExecutor(Object.freeze({ operation: "activate", url: at(state.url, state.database),
          operationAbortSignal: state.signal, fleetStoppedAck: STOPPED_ACK, exclusiveChangeAck: "exclusive-authority-permissions-window-v1",
          schemaMetadata: config, command }));
        if (result !== undefined) invalid(); active(state.signal);
      });
    }
    state.phase = "live";
    const runtimeUrl = at(state.url, state.database, runtime, runtimePassword);
    const runtimeEnv = Object.freeze({ MYSQL_URL: runtimeUrl, MYSQL_SCHEMA_METADATA_SCHEMA: state.metadataSchema,
      MYSQL_SCHEMA_METADATA_DEFINER_USER: definer, MYSQL_SCHEMA_METADATA_DEFINER_HOST: state.host });
    const runtimeStoreOptions = Object.freeze({ url: runtimeUrl, migrationMode: "verify", schemaMetadata: config });
    const assertResources = async (url, query) => {
      await identity(query, state);
      if ((await schema(query, state.database)).length !== 1) invalid();
      const metadata = one(await schema(query, state.metadataSchema));
      if (metadata.DEFAULT_CHARACTER_SET_NAME !== "utf8mb4" || metadata.DEFAULT_COLLATION_NAME !== "utf8mb4_0900_ai_ci") invalid();
      const routines = rowset(await query("SELECT ROUTINE_NAME FROM information_schema.ROUTINES WHERE BINARY ROUTINE_SCHEMA=BINARY ?", [state.metadataSchema]));
      if (routines.length !== 1 || routines[0].ROUTINE_NAME !== routineName) invalid();
      for (const user of state.accounts) {
        const value = one(await query("SELECT User,Host,account_locked FROM mysql.user WHERE BINARY User=BINARY ? AND BINARY Host=BINARY ?", [user, state.host]));
        if (value.User !== user || value.Host !== state.host || value.account_locked !== (user === definer ? "Y" : "N")) invalid();
      }
    };
    const pending = new Set(); let closing;
    const handle = Object.freeze({ runtimeEnv, runtimeStoreOptions, database: state.database, serverUuid: state.uuid,
      assertReusable(operatorUrl) {
        try {
          if (state.phase !== "live" || decodeURIComponent(new URL(operatorUrl).pathname.slice(1)) !== state.database) invalid();
          const url = operator(operatorUrl);
          const task = timeFixturePhase(timing, "verify-reuse",
            () => native(url, state.signal, query => assertResources(url, query))).catch(() => invalid());
          pending.add(task); void task.then(() => pending.delete(task), () => pending.delete(task)); return task;
        }
        catch { return Promise.reject(new MysqlRuntimeFixtureError()); }
      },
      close(input) {
        if (closing) return closing;
        closing = timeFixturePhase(timing, "close", async () => {
          let lastAwaitPhase = "input";
          const diagnostic = { lastCountPhase: "none", countClass: "not_observed", count: null, nativeFailureObserved: false,
            nativeOperation: "none", nativeErrorCode: "none" };
          try {
            const { successful } = object(input, ["successful"]); if (typeof successful !== "boolean" || state.phase !== "live") invalid();
            state.phase = "closing";
            lastAwaitPhase = "pending-drain";
            const drained = await timeFixturePhase(timing, "close-drain", () => Promise.allSettled([...pending]));
            if (!successful) { state.phase = "retained"; retained(state); return; }
            if (drained.some(result => result.status !== "fulfilled")) invalid();
            lastAwaitPhase = "native-open";
            await timeFixturePhase(timing, "close-verify-and-drop", () => native(state.url, state.signal, async query => {
              const verifyReferences = async () => {
                lastAwaitPhase = "assert-resources";
                await assertResources(state.url, query);
                for (const name of [state.database, state.metadataSchema]) {
                  const application = name === state.database;
                  for (const [sql, values, phases] of [
                    ["SELECT COUNT(*) AS n FROM information_schema.PROCESSLIST WHERE BINARY DB=BINARY ?", [name], ["application-processes", "metadata-processes"]],
                    ["SELECT COUNT(*) AS n FROM information_schema.INNODB_TRX t JOIN information_schema.PROCESSLIST p ON p.ID=t.trx_mysql_thread_id WHERE BINARY p.DB=BINARY ?", [name], ["application-transactions", "metadata-transactions"]],
                    [application ? APPLICATION_METADATA_LOCKS : "SELECT COUNT(*) AS n FROM performance_schema.metadata_locks WHERE BINARY OBJECT_SCHEMA=BINARY ? OR (OBJECT_TYPE='SCHEMA' AND BINARY OBJECT_NAME=BINARY ?)", [name, name], ["application-metadata-locks", "metadata-metadata-locks"]],
                  ]) {
                    lastAwaitPhase = phases[application ? 0 : 1];
                    diagnostic.lastCountPhase = lastAwaitPhase;
                    diagnostic.countClass = "not_returned"; diagnostic.count = null;
                    const rows = await query(sql, values);
                    if (lastAwaitPhase === "application-metadata-locks" && onlyBackgroundPurgeLocks(rows)) return rows;
                    closeZero(rows, diagnostic);
                  }
                }
                for (const user of state.accounts) {
                  lastAwaitPhase = "account-processes";
                  diagnostic.lastCountPhase = lastAwaitPhase;
                  diagnostic.countClass = "not_returned"; diagnostic.count = null;
                  closeZero(await query("SELECT COUNT(*) AS n FROM information_schema.PROCESSLIST WHERE BINARY USER=BINARY ?", [user]), diagnostic);
                }
                return undefined;
              };
              let purgeLocks = await verifyReferences();
              if (purgeLocks) {
                await timeFixturePhase(timing, "close-wait-for-innodb-purge", async () => {
                  // Purge can briefly hold a table MDL after the last fixture client closes.
                  // Recheck every reference after waiting. Only an exact zero can authorize the drop.
                  const deadline = performance.now() + PURGE_SETTLE_MS;
                  const remaining = () => {
                    const milliseconds = deadline - performance.now();
                    if (milliseconds <= 0) {
                      lastAwaitPhase = "purge-settlement-deadline";
                      diagnostic.lastCountPhase = "application-metadata-locks";
                      closeZero(purgeLocks, diagnostic);
                    }
                    return milliseconds;
                  };
                  while (purgeLocks) {
                    await delay(Math.min(PURGE_POLL_MS, remaining()), undefined, { signal: state.signal });
                    remaining();
                    const checked = await verifyReferences();
                    remaining();
                    purgeLocks = checked;
                  }
                });
              }
              // Caller must have stopped and awaited every consumer. A zero-ref snapshot is not
              // a promise that an unclosed process cannot reconnect after this check.
              lastAwaitPhase = "final-identity";
              await identity(query, state);
              lastAwaitPhase = "metadata-drop";
              await query(`DROP DATABASE ${identifier(state.metadataSchema)}`);
              lastAwaitPhase = "metadata-drop-verify";
              if ((await schema(query, state.metadataSchema)).length !== 0) invalid();
              for (const user of state.accounts) {
                lastAwaitPhase = "account-drop";
                await query(`DROP USER ${account(user, state.host)}`);
                lastAwaitPhase = "account-drop-verify";
                if (rowset(await query("SELECT User FROM mysql.user WHERE BINARY User=BINARY ? AND BINARY Host=BINARY ?", [user, state.host])).length !== 0) invalid();
              }
              lastAwaitPhase = "native-finalization";
            }, diagnostic));
            state.phase = "closed";
          } catch {
            state.phase = "retained"; retained(state);
            try { console.warn(JSON.stringify({ schema: "mysql-runtime-fixture-close-phase-diagnostic-v2", lastAwaitPhase, ...diagnostic })); } catch {}
            invalid();
          }
        });
        return closing;
      },
    });
    return handle;
  } catch { if (state?.phase === "preparing") { state.phase = "retained"; retained(state); } invalid(); }
}
