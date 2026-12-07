// `npm run navrh` – připojí se k databázi/souboru a NAVRHNE expose.config.yaml (jen pro čtení).
// Citlivá pole jsou v návrhu vynechaná, osobní zakomentovaná. Člověk návrh zkontroluje (nebo řekne Claudovi,
// co chce) a teprve pak ho uloží jako expose.config.yaml.
//
//   npm run navrh -- --sqlite data/plavani.db [--tabulky plavci,vysledky_prehled]
//   DB_URL=postgres://ctenar:heslo@server/db npm run navrh -- --postgres [--tabulky …]
//   DB_URL=mysql://ctenar:heslo@server/db    npm run navrh -- --mysql
//   npm run navrh -- --csv data/vysledky.csv
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { stringify } from "yaml";
import { openDriver } from "./drivers.js";
import { parseCsv } from "./adapters.js";
import { DEFAULT_DENY, DEFAULT_MASK, judge } from "./rules.js";
import { loadSecrets } from "./paths.js";
import type { Rec } from "./policy.js";

loadSecrets();
const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] ?? "" : undefined; };
const only = arg("tabulky")?.split(",").map((s) => s.trim()).filter(Boolean);
const out = arg("out") ?? "expose.config.proposed.yaml";

type T = { table: string; cols: string[]; rows: Rec[]; source: Rec };
const tables: T[] = [];
if (arg("csv") !== undefined) {
  const path = arg("csv")!;
  const rows = parseCsv(readFileSync(path, "utf8"));
  tables.push({ table: basename(path).replace(/\.csv$/i, ""), cols: Object.keys(rows[0] ?? {}), rows: rows.slice(0, 50), source: { type: "csv", path } });
} else {
  const driver = arg("sqlite") !== undefined ? "sqlite" : argv.includes("--postgres") ? "postgres" : argv.includes("--mysql") ? "mysql" : null;
  if (!driver) {
    console.error("Použití: --sqlite soubor.db | --postgres | --mysql (připojení v DB_URL) | --csv soubor.csv  [--tabulky a,b] [--out soubor]");
    process.exit(1);
  }
  const db = await openDriver({ driver, path: arg("sqlite"), url_env: "DB_URL" });
  for (const t of (await db.tables()).filter((t) => !only || only.includes(t))) {
    const cols = (await db.columns(t)).map((c) => c.name);
    const q = driver === "mysql" ? `\`${t}\`` : t.split(".").map((p) => `"${p}"`).join(".");
    const rows = await db.query(`SELECT * FROM ${q} LIMIT 50`, []);
    tables.push({ table: t, cols, rows, source: driver === "sqlite" ? { type: "sql", driver, path: arg("sqlite"), table: t } : { type: "sql", driver, url_env: "DB_URL", table: t } });
  }
  await db.close();
}

const report: string[] = [];
const entities = tables.map(({ table, cols, rows, source }) => {
  const fields: Rec = {};
  const personal: string[] = [], locked: string[] = [];
  for (const c of cols) {
    const values = rows.map((r) => r[c]).filter((v) => v != null && v !== "");
    const j = judge(c, values);
    if (j.level === "locked") { locked.push(`${c} (${j.reason})`); continue; }
    if (j.level === "personal") { personal.push(c); continue; }
    const distinct = new Set(values.map(String)).size;
    const isId = /^(id|uuid|_id)$/i.test(c);
    fields[c] = { visible: "show", ...(values.some((v) => typeof v === "string") && distinct > 3 && !isId ? { searchable: true } : {}), ...(!isId && values.length && distinct <= Math.max(8, values.length / 4) ? { filterable: true } : {}) };
  }
  report.push(`\n${table}:\n  ✅ navrženo ukázat: ${Object.keys(fields).join(", ") || "–"}\n  👤 osobní (vypnuto, lze zapnout jen maskovaně): ${personal.join(", ") || "–"}\n  🔒 citlivé (zamčeno): ${locked.join(", ") || "–"}`);
  for (const p of personal) fields[`__OSOBNI__${p}`] = null;
  const id = cols.find((c) => /^(id|uuid|_id)$/i.test(c)) ?? cols[0];
  return { name: table.toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "").slice(0, 40) || "data", title: table.replace(/_/g, " "), description: `TODO: co tabulka ${table} obsahuje (pomáhá Claudovi)`, id_field: id, source, fields, operations: ["search", "get"] };
});

const cfg = {
  server: { name: "moje-data", title: "TODO název", version: "1.0.0", level: 1, instructions: "Data jsou jen pro čtení. Když nevíš, co je k dispozici, zavolej describe_exposed_data. Hledej přes search_*, detail přes get_*. Maskované údaje nepokoušej odvodit." },
  auth: { mode: "url_token" },
  policy: { default_visibility: "hide", deny_field_patterns: DEFAULT_DENY, mask_field_patterns: DEFAULT_MASK, pii_detection: "mask", max_items: 50, max_response_chars: 20000, audit_log: true },
  entities,
};
const yaml = stringify(cfg).replace(/^(\s+)__OSOBNI__(\S+): null$/gm, "$1# $2: { visible: mask }   # osobní údaj – odkomentuj jen když ho Claude opravdu potřebuje");
writeFileSync(out, "# NÁVRH – zkontroluj, pak ulož jako expose.config.yaml a spusť `npm run zkontroluj`.\n# Co tu není (nebo je zakomentované), Claude NEVIDÍ.\n" + yaml);
console.log(report.join("\n") + `\n\n→ návrh zapsán do ${out}`);
