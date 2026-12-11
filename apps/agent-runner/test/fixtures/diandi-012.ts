import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { isCanonicalId } from "@agent-service/protocol";

const exec = promisify(execFile);
const digest = (sql: string) => createHash("sha256").update(sql, "utf8").digest("hex");

/** Back up only the two synthetic conversations in the owned throwaway Agent database. */
export function makeNativeHostBackup(target: URL, database: string, directory: string) {
  if (target.protocol !== "mysql:" || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)
    || !/^agent_service_record_test_[0-9a-f]{24}$/.test(database)) {
    throw new Error("The native restore drill requires the owned loopback database");
  }
  const connection = ["--no-defaults", "--protocol=TCP", "--host", target.hostname.replace(/^\[|\]$/g, ""),
    "--port", target.port || "3306", "--user", decodeURIComponent(target.username)];
  const env = { PATH: process.env.PATH, LC_ALL: "C", ...(target.password ? { MYSQL_PWD: decodeURIComponent(target.password) } : {}) };
  const options = { env, encoding: "utf8" as const, timeout: 22_000, maxBuffer: 3 * 1024 * 1024 };
  const tables = ["sessions", "turns", "items", "events", "diandi_native_input_journal"];
  const file = join(directory, "native-before-controls.sql");
  let saved: { bytes: number; sha256: string; sessionFilter: string } | undefined;

  return {
    async take(sessionIds: readonly string[], pendingIds: readonly string[]) {
      if (saved || pendingIds.length !== 2 || sessionIds.length !== 2 || new Set(sessionIds).size !== 2
        || !sessionIds.every(id => isCanonicalId("sess", id)) || !pendingIds.every(id => isCanonicalId("item", id))) {
        throw new Error("Expected the two canonical synthetic conversations and pending inputs");
      }
      const sessionFilter = `IN (${sessionIds.map(id => `'${id}'`).join(",")})`;
      const { stdout } = await exec("mysqldump", [...connection, "--single-transaction", "--no-tablespaces",
        "--set-gtid-purged=OFF", "--skip-triggers", "--no-create-info", "--skip-lock-tables", "--skip-add-locks",
        "--skip-disable-keys", "--replace", `--where=session_id ${sessionFilter}`, database, ...tables], options);
      if (!tables.every(table => stdout.includes(`REPLACE INTO \`${table}\``))
        || !pendingIds.every(id => stdout.includes(id))) throw new Error("The fixture backup lacks old input journals");
      await writeFile(file, stdout, { flag: "wx", mode: 0o600 });
      saved = { bytes: Buffer.byteLength(stdout), sha256: digest(stdout), sessionFilter };
      return { bytes: saved.bytes, sha256: saved.sha256 };
    },
    async restore() {
      if (!saved || digest(await readFile(file, "utf8")) !== saved.sha256) throw new Error("Invalid fixture backup digest");
      const { bytes, sha256, sessionFilter } = saved;
      // Post-backup tombstone events and outbox rows are part of the restored data, not independent authority.
      const sql = `START TRANSACTION;
DELETE FROM events WHERE session_id ${sessionFilter};
DELETE FROM lifecycle_outbox WHERE aggregate_id ${sessionFilter} AND topic IN ('session.tombstoned','session.purge');
source ${file}
COMMIT;`;
      await exec("mysql", [...connection, "--database", database, "--batch", "--execute", sql], options);
      return { bytes, sha256 };
    },
  };
}
