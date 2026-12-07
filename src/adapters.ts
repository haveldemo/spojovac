// Adaptéry = jediné místo, které se mění podle konkrétní aplikace.
// Server s nimi mluví přes jednotné rozhraní; vše ostatní (politika, nástroje, auth) je společné.
import { readFileSync } from "node:fs";
import type { CsvSourceT, Entity, RestSourceT } from "./config.js";
import type { Rec } from "./policy.js";

export interface Query {
  text?: string;
  textFields: string[]; // pole, ve kterých se smí fulltextově hledat
  filters: Record<string, string | number | boolean>;
  limit: number;
}

export interface Adapter {
  list(q: Query): Promise<Rec[]>;
  get(id: string): Promise<Rec | null>;
  create?(data: Rec): Promise<Rec>;
  update?(id: string, data: Rec): Promise<Rec | null>;
  delete?(id: string): Promise<boolean>;
  /** Volitelné: zdroj umí číst jen vybrané sloupce (SQL) – skrytá pole pak vůbec neopustí databázi. */
  restrictColumns?(cols: string[]): void;
  columnNames?(): string[];
}

/** Ukázkový / testovací zdroj: JSON soubor (zápisy jen v paměti). */
class JsonAdapter implements Adapter {
  protected rows: Rec[];
  constructor(protected entity: Entity, path: string) {
    const [file, key] = path.split("#");
    const data = JSON.parse(readFileSync(file, "utf8"));
    const rows = key ? data[key] : data;
    if (!Array.isArray(rows)) throw new Error(`${path}: očekávám pole záznamů`);
    this.rows = rows;
  }
  private idOf = (r: Rec) => String(r[this.entity.id_field]);
  async list(q: Query) {
    const t = q.text?.toLowerCase();
    return this.rows
      .filter((r) => Object.entries(q.filters).every(([k, v]) => String(r[k]) === String(v)))
      .filter((r) => !t || q.textFields.some((f) => String(r[f] ?? "").toLowerCase().includes(t)))
      .slice(0, q.limit);
  }
  async get(id: string) {
    return this.rows.find((r) => this.idOf(r) === id) ?? null;
  }
  async create(data: Rec) {
    const rec = { [this.entity.id_field]: String(Date.now()), ...data };
    this.rows.push(rec);
    return rec;
  }
  async update(id: string, data: Rec) {
    const r = await this.get(id);
    if (!r) return null;
    Object.assign(r, data);
    return r;
  }
  async delete(id: string) {
    const n = this.rows.length;
    this.rows = this.rows.filter((r) => this.idOf(r) !== id);
    return this.rows.length < n;
  }
}

/** Obecný REST adaptér – napojí jakoukoli aplikaci, která má HTTP API. */
class RestAdapter implements Adapter {
  constructor(private s: RestSourceT) {}
  private headers(): Record<string, string> {
    const h: Record<string, string> = { accept: "application/json", "content-type": "application/json" };
    for (const [name, envVar] of Object.entries(this.s.headers_from_env)) {
      const v = process.env[envVar];
      if (v) h[name] = v;
    }
    return h;
  }
  private url(path: string, id?: string) {
    return new URL(path.replace("{id}", encodeURIComponent(id ?? "")), this.s.base_url);
  }
  private async call(method: string, url: URL, body?: unknown) {
    const res = await fetch(url, { method, headers: this.headers(), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Aplikace vrátila HTTP ${res.status}`); // detaily chyb aplikace Claudovi neposíláme
    return res.status === 204 ? {} : res.json();
  }
  async list(q: Query) {
    const url = this.url(this.s.list_path);
    if (q.text) url.searchParams.set(this.s.query_param, q.text);
    url.searchParams.set(this.s.limit_param, String(q.limit));
    for (const [k, v] of Object.entries(q.filters)) url.searchParams.set(k, String(v));
    const data = await this.call("GET", url);
    const items = this.s.items_key ? data?.[this.s.items_key] : data;
    return Array.isArray(items) ? items.slice(0, q.limit) : [];
  }
  async get(id: string) {
    return this.s.get_path ? this.call("GET", this.url(this.s.get_path, id)) : null;
  }
  async create(data: Rec) {
    if (!this.s.create_path) throw new Error("create_path není nastaven");
    return this.call("POST", this.url(this.s.create_path), data);
  }
  async update(id: string, data: Rec) {
    if (!this.s.update_path) throw new Error("update_path není nastaven");
    return this.call("PATCH", this.url(this.s.update_path, id), data);
  }
  async delete(id: string) {
    if (!this.s.delete_path) throw new Error("delete_path není nastaven");
    return (await this.call("DELETE", this.url(this.s.delete_path, id))) !== null;
  }
}

/** CSV soubor (export z Excelu, Google Sheets…) – jen pro čtení. */
export function parseCsv(text: string, delimiter?: string): Rec[] {
  text = text.replace(/^\uFEFF/, "");
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const d = delimiter ?? ((firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === d) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.some((x) => x.trim() !== ""));
  if (!header) return [];
  const keys = header.map((h, i) => h.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_|_$/g, "") || `sloupec_${i + 1}`);
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""])));
}

class ReadOnlyRows implements Adapter {
  constructor(private entity: Entity, private rows: Rec[]) {}
  async list(q: Query) {
    const t = q.text?.toLowerCase();
    return this.rows
      .filter((r) => Object.entries(q.filters).every(([k, v]) => String(r[k]) === String(v)))
      .filter((r) => !t || q.textFields.some((f) => String(r[f] ?? "").toLowerCase().includes(t)))
      .slice(0, q.limit);
  }
  async get(id: string) {
    return this.rows.find((r) => String(r[this.entity.id_field]) === id) ?? null;
  }
}

export async function createAdapter(entity: Entity): Promise<Adapter> {
  const s = entity.source;
  switch (s.type) {
    case "json":
      return new JsonAdapter(entity, s.path);
    case "csv":
      return new ReadOnlyRows(entity, parseCsv(readFileSync(s.path, "utf8"), s.delimiter));
    case "sql": {
      const { SqlAdapter } = await import("./sql.js");
      return SqlAdapter.open(entity);
    }
    case "rest":
      return new RestAdapter(s);
  }
}
// Další adaptéry (GraphQL, Google Sheets…) stačí dopsat se stejným rozhraním Adapter.
