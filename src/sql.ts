// Databázový adaptér – VŽDY JEN PRO ČTENÍ.
// Bezpečnostní zásady (platí pro všechny ovladače):
//  1. Claude nikdy nepíše SQL. Dotazy skládá brána z pevné šablony SELECT … WHERE … LIMIT.
//  2. Názvy tabulek a sloupců se berou jen z katalogu databáze (introspekce) a jsou citované;
//     hodnoty od Clauda jdou výhradně jako parametry (žádné skládání řetězců).
//  3. SELECT obsahuje jen sloupce, které Claude smí vidět – skryté sloupce databázi vůbec neopustí.
//  4. Spojení je na úrovni databáze přepnuté do režimu jen pro čtení (SQLite readOnly + query_only,
//     PostgreSQL default_transaction_read_only, MySQL/MariaDB START TRANSACTION READ ONLY) + časový limit.
//  5. Chyby databáze se Claudovi nepředávají (mohou prozradit strukturu) – jen obecná zpráva.
import type { Adapter, Query } from "./adapters.js";
import type { Entity, SqlSourceT } from "./config.js";
import type { Rec } from "./policy.js";

export type Column = { name: string; type: string };
export type Dialect = "sqlite" | "postgres" | "mysql";

export interface Driver {
  dialect: Dialect;
  query(sql: string, params: unknown[]): Promise<Rec[]>;
  tables(): Promise<string[]>;
  columns(table: string): Promise<Column[]>;
  /** true = uživatel databáze má právo zapisovat (doporučujeme účet jen pro čtení). null = nelze zjistit. */
  canWrite(table: string): Promise<boolean | null>;
  close(): Promise<void>;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

export function quoteIdent(dialect: Dialect, name: string): string {
  const parts = name.split(".");
  if (!parts.every((p) => IDENT.test(p))) throw new Error("Neplatný název v databázi.");
  return parts.map((p) => (dialect === "mysql" ? `\`${p}\`` : `"${p}"`)).join(".");
}

/** Převede hodnoty z databáze na bezpečné JSON typy. Binární data se nepředávají. */
function normalize(row: Rec): Rec {
  const out: Rec = {};
  for (const [k, v] of Object.entries(row)) {
    if (v instanceof Date) out[k] = isNaN(v.getTime()) ? null : v.toISOString();
    else if (typeof v === "bigint") out[k] = Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
    else if (v instanceof Uint8Array) continue;
    else out[k] = v;
  }
  return out;
}

/** Tvrdá pojistka pro všechny ovladače: projde jen jediný čtecí příkaz.
 *  (MySQL/MariaDB „transakce jen pro čtení“ nezastaví DDL jako DROP TABLE – proto kontrola i zde.) */
const READ_ONLY_SQL = /^\s*(SELECT|WITH|SHOW GRANTS|PRAGMA table_info)\b/i;
export function guard(d: Driver): Driver {
  const query = d.query.bind(d);
  d.query = async (sql, params) => {
    if (!READ_ONLY_SQL.test(sql) || sql.includes(";")) throw new Error("Brána smí do databáze posílat jen čtecí dotazy.");
    if (/^\s*WITH\b/i.test(sql) && /\b(INSERT|UPDATE|DELETE|MERGE|CREATE|DROP|ALTER|TRUNCATE)\b/i.test(sql)) throw new Error("Brána smí do databáze posílat jen čtecí dotazy.");
    return query(sql, params);
  };
  return d;
}


// ---------------------------------------------------------------- adaptér

export class SqlAdapter implements Adapter {
  private all: Column[] = [];
  private allowed: string[] | null = null; // sloupce, které smí do SELECTu (nastaví se po vyhodnocení politiky)

  private constructor(private entity: Entity, private src: SqlSourceT, private db: Driver) {}

  static async open(entity: Entity): Promise<SqlAdapter> {
    const { openDriver } = await import("./drivers.js");
    return SqlAdapter.fromDriver(entity, await openDriver(entity.source as SqlSourceT));
  }

  static async fromDriver(entity: Entity, db: Driver): Promise<SqlAdapter> {
    const src = entity.source as SqlSourceT;
    const a = new SqlAdapter(entity, src, db);
    a.all = await db.columns(src.table);
    const names = a.all.map((c) => c.name);
    if (!names.includes(entity.id_field)) throw new Error(`Tabulka ${src.table} nemá sloupec ${entity.id_field} (id_field).`);
    if (src.order_by && !names.includes(src.order_by)) throw new Error(`order_by: sloupec ${src.order_by} neexistuje.`);
    return a;
  }

  /** Názvy všech sloupců (pro vyhodnocení politiky). */
  columnNames() {
    return this.all.map((c) => c.name);
  }

  /** Od této chvíle se z databáze čtou JEN tyto sloupce. Neznámé názvy se ignorují. */
  restrictColumns(cols: string[]) {
    const known = new Set(this.columnNames());
    this.allowed = cols.filter((c) => known.has(c));
  }

  private q = (name: string) => quoteIdent(this.db.dialect, name);
  private ph = (i: number) => (this.db.dialect === "postgres" ? `$${i}` : "?");

  private selectList(): string {
    const cols = this.allowed ?? this.columnNames();
    if (!cols.length) throw new Error("Žádný sloupec není povolen.");
    return cols.map(this.q).join(", ");
  }

  private safe<T>(p: Promise<T>): Promise<T> {
    return p.catch((err) => {
      console.error(`[sql] ${this.entity.name}: ${(err as Error).message}`); // detail jen do logu správce
      throw new Error("Databáze dotaz nezpracovala.");
    });
  }

  async list(q: Query): Promise<Rec[]> {
    const params: unknown[] = [];
    const where: string[] = [];
    const known = new Set(this.allowed ?? this.columnNames());
    for (const [k, v] of Object.entries(q.filters)) {
      if (!known.has(k)) throw new Error(`Filtr ${k} není povolen.`);
      params.push(typeof v === "boolean" && this.db.dialect !== "postgres" ? Number(v) : v);
      where.push(`${this.q(k)} = ${this.ph(params.length)}`);
    }
    const text = q.text?.trim();
    const textCols = q.textFields.filter((f) => known.has(f));
    if (text && textCols.length) {
      const like = `%${text.replace(/[!%_]/g, (c) => "!" + c)}%`;
      const cast = this.db.dialect === "mysql" ? "CHAR" : "TEXT";
      const op = this.db.dialect === "postgres" ? "ILIKE" : "LIKE";
      const ors = textCols.map((f) => {
        params.push(like);
        return `CAST(${this.q(f)} AS ${cast}) ${op} ${this.ph(params.length)} ESCAPE '!'`;
      });
      where.push(`(${ors.join(" OR ")})`);
    } else if (text) {
      return []; // nic, v čem by se smělo hledat
    }
    const limit = Math.max(1, Math.min(500, Math.floor(q.limit)));
    const order = this.q(this.src.order_by ?? this.entity.id_field);
    const sql = `SELECT ${this.selectList()} FROM ${this.q(this.src.table)}${where.length ? " WHERE " + where.join(" AND ") : ""} ORDER BY ${order} LIMIT ${limit}`;
    return (await this.safe(this.db.query(sql, params))).map(normalize);
  }

  async get(id: string): Promise<Rec | null> {
    const sql = `SELECT ${this.selectList()} FROM ${this.q(this.src.table)} WHERE ${this.q(this.entity.id_field)} = ${this.ph(1)} LIMIT 1`;
    const rows = await this.safe(this.db.query(sql, [id]));
    return rows[0] ? normalize(rows[0]) : null;
  }

  async close() {
    await this.db.close();
  }
  // create / update / delete záměrně NEEXISTUJÍ.
}
