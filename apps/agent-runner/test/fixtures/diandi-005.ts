import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { isCanonicalId } from "@agent-service/protocol";

const exec = promisify(execFile);
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** Back up one synthetic session's actual MySQL rows, leaving the authority and other sessions alone. */
export function makeHydrationHostBackup(target: URL, database: string, directory: string) {
  if (target.protocol !== "mysql:" || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)
    || !/^agent_service_record_test_[0-9a-f]{24}$/.test(database)) {
    throw new Error("The host restore drill requires the owned disposable loopback database");
  }
  const connection = ["--no-defaults", "--protocol=TCP", "--host", target.hostname.replace(/^\[|\]$/g, ""),
    "--port", target.port || "3306", "--user", decodeURIComponent(target.username)];
  const env = { PATH: process.env.PATH, LC_ALL: "C", ...(target.password ? { MYSQL_PWD: decodeURIComponent(target.password) } : {}) };
  const options = { env, encoding: "utf8" as const, timeout: 20_000, maxBuffer: 2 * 1024 * 1024 };
  let manifest: { file: string; sessionId: string; sha256: string; bytes: number; backedUpAt: string } | undefined;

  return {
    async take(sessionId: string) {
      if (manifest || !isCanonicalId("sess", sessionId)) throw new Error("Expected one canonical session backup");
      const { stdout } = await exec("mysqldump", [...connection, "--single-transaction", "--no-tablespaces",
        "--set-gtid-purged=OFF", "--skip-triggers", "--no-create-info", "--skip-lock-tables", "--skip-add-locks",
        "--skip-disable-keys", "--replace", `--where=session_id='${sessionId}'`, database,
        "sessions", "turns", "items", "events"], options);
      if (!stdout.includes("diandi004-a-before-erase")
        || !["sessions", "turns", "items", "events"].every(table => stdout.includes(`REPLACE INTO \`${table}\``))) {
        throw new Error("The scoped native dump lacks the pre-erasure fixture");
      }
      const file = join(directory, "pre-erasure-host.sql");
      await writeFile(file, stdout, { flag: "wx", mode: 0o600 });
      manifest = { file, sessionId, sha256: digest(stdout), bytes: Buffer.byteLength(stdout), backedUpAt: new Date().toISOString() };
    },
    async restore(sessionId: string) {
      if (!manifest || manifest.sessionId !== sessionId) throw new Error("The backup does not match the session to restore");
      const sql = await readFile(manifest.file, "utf8");
      if (digest(sql) !== manifest.sha256) throw new Error("The host backup digest changed");
      const start = performance.now();
      await exec("mysql", [...connection, "--database", database, "--batch", "--execute", `source ${manifest.file}`], options);
      return { bytes: manifest.bytes, sha256: manifest.sha256, backedUpAt: manifest.backedUpAt,
        importMs: Math.round(performance.now() - start) };
    },
  };
}
