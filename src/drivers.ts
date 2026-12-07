// Ovladače databází pro serverovou variantu (Node.js): SQLite, PostgreSQL, MySQL/MariaDB.
// Cloudflare varianta má vlastní drivers.ts (D1 + Hyperdrive).
import type { SqlSourceT } from "./config.js";
import type { Rec } from "./policy.js";
import { guard, quoteIdent, type Column, type Driver } from "./sql.js";


async function sqliteDriver(path: string): Promise<Driver> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path, { readOnly: true, timeout: 3000 });
  db.exec("PRAGMA query_only = ON"); // druhá pojistka: i kdyby soubor šel otevřít pro zápis
  const tables = () =>
    (db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Rec[]).map((r) => String(r.name));
  return {
    dialect: "sqlite",
    async query(sql, params) {
      return db.prepare(sql).all(...(params as never[])) as Rec[];
    },
    async tables() {
      return tables();
    },
    async columns(table) {
      if (!tables().includes(table)) throw new Error("Tabulka neexistuje.");
      return (db.prepare(`PRAGMA table_info(${quoteIdent("sqlite", table)})`).all() as Rec[]).map((r) => ({ name: String(r.name), type: String(r.type || "?") }));
    },
    async canWrite() {
      return false;
    },
    async close() {
      db.close();
    },
  };
}

async function postgresDriver(url: string, timeoutMs: number): Promise<Driver> {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({
    connectionString: url,
    max: 4,
    connectionTimeoutMillis: 8000,
    statement_timeout: timeoutMs,
    query_timeout: timeoutMs + 1000,
    application_name: "mcp-brana",
    options: "-c default_transaction_read_only=on", // každá transakce je jen pro čtení
  });
  pool.on("error", () => {}); // výpadek spojení nesmí shodit server
  const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as Rec[];
  const split = (t: string) => (t.includes(".") ? t.split(".") : ["public", t]);
  return {
    dialect: "postgres",
    query: q,
    async tables() {
      const rows = await q(
        "SELECT table_schema AS s, table_name AS t FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1,2",
      );
      return rows.map((r) => (r.s === "public" ? String(r.t) : `${r.s}.${r.t}`));
    },
    async columns(table) {
      const [s, t] = split(table);
      const rows = await q("SELECT column_name AS n, data_type AS d FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position", [s, t]);
      if (!rows.length) throw new Error("Tabulka neexistuje.");
      return rows.map((r) => ({ name: String(r.n), type: String(r.d) }));
    },
    async canWrite(table) {
      try {
        const [s, t] = split(table);
        const rows = await q(
          "SELECT has_table_privilege(format('%I.%I',$1::text,$2::text),'INSERT') OR has_table_privilege(format('%I.%I',$1::text,$2::text),'UPDATE') OR has_table_privilege(format('%I.%I',$1::text,$2::text),'DELETE') AS w",
          [s, t],
        );
        return !!rows[0]?.w;
      } catch {
        return null;
      }
    },
    async close() {
      await pool.end();
    },
  };
}

async function mysqlDriver(url: string, timeoutMs: number): Promise<Driver> {
  const mysql = await import("mysql2/promise");
  const pool = mysql.createPool({ uri: url, connectionLimit: 4, connectTimeout: 8000, multipleStatements: false, dateStrings: true, supportBigNumbers: true });
  const run = async (sql: string, params: unknown[] = []) => {
    const conn = await pool.getConnection();
    try {
      await conn.query("START TRANSACTION READ ONLY");
      const [rows] = await conn.query({ sql, values: params, timeout: timeoutMs });
      return rows as Rec[];
    } finally {
      await conn.query("ROLLBACK").catch(() => {});
      conn.release();
    }
  };
  return {
    dialect: "mysql",
    query: run,
    async tables() {
      const rows = await run("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY 1");
      return rows.map((r) => String(r.t ?? r.TABLE_NAME));
    },
    async columns(table) {
      const rows = await run("SELECT column_name AS n, data_type AS d FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ordinal_position", [table]);
      if (!rows.length) throw new Error("Tabulka neexistuje.");
      return rows.map((r) => ({ name: String(r.n ?? r.COLUMN_NAME), type: String(r.d ?? r.DATA_TYPE) }));
    },
    async canWrite() {
      try {
        const rows = await run("SHOW GRANTS");
        return rows.some((r) => /\b(ALL PRIVILEGES|INSERT|UPDATE|DELETE)\b/i.test(String(Object.values(r)[0])));
      } catch {
        return null;
      }
    },
    async close() {
      await pool.end();
    },
  };
}

export async function openDriver(src: Pick<SqlSourceT, "driver" | "path" | "url_env"> & { url?: string; timeout_ms?: number }): Promise<Driver> {
  const timeout = src.timeout_ms ?? 5000;
  if (src.driver === "sqlite") {
    if (!src.path) throw new Error("Chybí cesta k souboru SQLite.");
    return guard(await sqliteDriver(src.path));
  }
  const url = src.url ?? process.env[src.url_env];
  if (!url) throw new Error(`Chybí připojovací řetězec v proměnné ${src.url_env}.`);
  return guard(src.driver === "postgres" ? await postgresDriver(url, timeout) : await mysqlDriver(url, timeout));
}

