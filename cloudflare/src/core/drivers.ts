// Ovladače databází pro Cloudflare Workers:
//   • D1 (vazba DB) – databáze přímo v Cloudflare
//   • PostgreSQL přes Hyperdrive – vlastní databáze aplikace (vazba s connectionString)
// Bezpečnost: každý dotaz prochází pojistkou guard() – projde jen jediný čtecí SELECT, který skládá brána.
// D1 nemá režim „jen pro čtení“, proto je tato pojistka (a to, že Claude nikdy nepíše SQL) hlavní ochranou.
import type { SqlSourceT } from "./config.js";
import type { Rec } from "./policy.js";
import { guard, quoteIdent, type Column, type Driver } from "./sql.js";

type D1Like = { prepare(sql: string): { bind(...v: unknown[]): { all(): Promise<{ results: Rec[] }> }; all(): Promise<{ results: Rec[] }> } };

let ENV: Record<string, unknown> = {};
/** Worker předá prostředí (vazby D1, Hyperdrive) před prvním dotazem. */
export function setEnv(env: Record<string, unknown>) {
  ENV = env;
}

const HIDDEN = /^(_cf_|sqlite_|d1_migrations$)/;

function d1Driver(db: D1Like): Driver {
  const run = async (sql: string, params: unknown[] = []) => (await db.prepare(sql).bind(...params).all()).results ?? [];
  const tables = async () =>
    (await run("SELECT name FROM sqlite_master WHERE type IN ('table','view') ORDER BY name")).map((r) => String(r.name)).filter((n) => !HIDDEN.test(n));
  return {
    dialect: "sqlite",
    query: run,
    tables,
    async columns(table) {
      if (!(await tables()).includes(table)) throw new Error("Tabulka neexistuje.");
      return (await run(`PRAGMA table_info(${quoteIdent("sqlite", table)})`)).map((r) => ({ name: String(r.name), type: String(r.type || "?") }) as Column);
    },
    async canWrite() {
      return null;
    },
    async close() {},
  };
}

function hyperdrivePostgres(url: string, timeoutMs: number): Driver {
  // Na Workers se spojení nesdílí mezi požadavky: každý dotaz = nové spojení přes Hyperdrive (ten je drží v poolu).
  const run = async (sql: string, params: unknown[] = []) => {
    const { default: pg } = await import("pg");
    const client = new pg.Client({ connectionString: url, statement_timeout: timeoutMs, options: "-c default_transaction_read_only=on" });
    await client.connect();
    try {
      return (await client.query(sql, params)).rows as Rec[];
    } finally {
      await client.end().catch(() => {});
    }
  };
  const split = (t: string) => (t.includes(".") ? t.split(".") : ["public", t]);
  return {
    dialect: "postgres",
    query: run,
    async tables() {
      const rows = await run("SELECT table_schema AS s, table_name AS t FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1,2");
      return rows.map((r) => (r.s === "public" ? String(r.t) : `${r.s}.${r.t}`));
    },
    async columns(table) {
      const [s, t] = split(table);
      const rows = await run("SELECT column_name AS n, data_type AS d FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position", [s, t]);
      if (!rows.length) throw new Error("Tabulka neexistuje.");
      return rows.map((r) => ({ name: String(r.n), type: String(r.d) }));
    },
    async canWrite() {
      return null;
    },
    async close() {},
  };
}

export async function openDriver(src: Pick<SqlSourceT, "driver" | "binding" | "url_env"> & { timeout_ms?: number }): Promise<Driver> {
  if (src.driver === "d1") {
    const db = ENV[src.binding] as D1Like | undefined;
    if (!db?.prepare) throw new Error(`Chybí databáze D1 s vazbou ${src.binding}.`);
    return guard(d1Driver(db));
  }
  if (src.driver === "postgres") {
    const b = ENV[src.url_env] as { connectionString?: string } | string | undefined;
    const url = typeof b === "string" ? b : b?.connectionString;
    if (!url) throw new Error(`Chybí připojení k PostgreSQL (vazba Hyperdrive ${src.url_env}).`);
    return guard(hyperdrivePostgres(url, src.timeout_ms ?? 5000));
  }
  throw new Error(`Ovladač ${src.driver} v Cloudflare zatím není podporován (použij D1 nebo PostgreSQL přes Hyperdrive).`);
}
