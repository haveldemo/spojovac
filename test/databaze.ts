// Test databázového adaptéru a průvodce na ukázkové databázi plaveckých výsledků.
// Spuštění:  npm run test:db                       (jen SQLite)
//            PG_URL=postgres://… MYSQL_URL=mysql://… npm run test:db   (i PostgreSQL a MySQL/MariaDB)
// Pro PostgreSQL/MySQL použij účet, který SMÍ zapisovat – test ověřuje, že brána přesto nezapíše nic.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { parse } from "yaml";
import { openDriver } from "../src/drivers.js";
import { SqlAdapter } from "../src/sql.js";
import type { Entity } from "../src/config.js";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${name}${!cond && detail ? `  → ${detail}` : ""}`);
  if (!cond) failures++;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TOKEN = "t".repeat(20) + "_PlavaniTestToken_1234567890";
const SQLITE = "data/plavani.db";

type Db = { label: string; driver: "sqlite" | "postgres" | "mysql"; url?: string };
const dbs: Db[] = [{ label: "SQLite", driver: "sqlite" }];
if (process.env.PG_URL) dbs.push({ label: "PostgreSQL", driver: "postgres", url: process.env.PG_URL });
if (process.env.MYSQL_URL) dbs.push({ label: "MySQL/MariaDB", driver: "mysql", url: process.env.MYSQL_URL });

function src(db: Db, table: string) {
  return db.driver === "sqlite" ? { type: "sql", driver: "sqlite", path: SQLITE, table } : { type: "sql", driver: db.driver, url_env: "DB_URL", table };
}

function configYaml(db: Db) {
  return `
server: { name: plavani, title: Plavecké výsledky, level: 1 }
auth: { mode: url_token }
policy:
  default_visibility: hide
  deny_field_patterns: ["pass|heslo|token|secret|api_?key", "rodne_?cislo|iban|card|karta", "zdravot|diagnoz|health"]
  mask_field_patterns: ["e_?mail", "telefon|phone"]
  pii_detection: mask
  max_items: 50
entities:
  - name: plavci
    title: Plavci
    description: Registrovaní plavci – jméno, ročník, oddíl, kategorie.
    source: ${JSON.stringify(src(db, "plavci"))}
    fields:
      id: { visible: show }
      jmeno: { visible: show, searchable: true }
      prijmeni: { visible: show, searchable: true }
      rocnik: { visible: show, filterable: true }
      pohlavi: { visible: show, filterable: true }
      oddil: { visible: show, filterable: true, searchable: true }
      kategorie: { visible: show, filterable: true }
      email: { visible: mask }
      telefon: { visible: show }          # ← politika (mask_field_patterns) to přebije na maskování
      rodne_cislo: { visible: show }      # ← politika (deny) to přebije na skrytí
      poznamka_trenera: { visible: show } # ← volný text: detekce PII v hodnotách
    operations: [search, get]
  - name: vysledky
    title: Výsledky
    description: Výsledky závodů (pohled vysledky_prehled).
    source: ${JSON.stringify(src(db, "vysledky_prehled"))}
    fields: auto
    operations: [search, get]
`;
}

async function adapterTests(db: Db) {
  if (db.url) process.env.DB_URL = db.url;
  const entity = { name: "plavci", title: "Plavci", description: "", id_field: "id", source: src(db, "plavci"), fields: "auto", operations: ["search", "get"] } as unknown as Entity;
  const a = await SqlAdapter.open(entity);
  check(`${db.label}: katalog načetl sloupce`, a.columnNames().includes("rodne_cislo") && a.columnNames().length === 13);
  a.restrictColumns(["id", "jmeno", "prijmeni", "oddil", "rocnik"]);
  const rows = await a.list({ textFields: ["jmeno", "prijmeni"], filters: {}, limit: 5 });
  check(`${db.label}: z databáze se čtou jen povolené sloupce`, rows.length === 5 && rows.every((r) => Object.keys(r).sort().join() === "id,jmeno,oddil,prijmeni,rocnik"), JSON.stringify(rows[0]));
  const inj1 = await a.list({ text: "' OR 1=1 --", textFields: ["jmeno"], filters: {}, limit: 50 });
  check(`${db.label}: SQL injection v hledání nic nevrátí`, inj1.length === 0);
  const inj2 = await a.list({ textFields: [], filters: { oddil: "x' OR '1'='1" }, limit: 50 });
  check(`${db.label}: SQL injection ve filtru nic nevrátí`, inj2.length === 0);
  const pct = await a.list({ text: "%", textFields: ["jmeno"], filters: {}, limit: 50 });
  check(`${db.label}: zástupný znak % se bere doslova`, pct.length === 0);
  let hiddenFilter = false;
  try { await a.list({ textFields: [], filters: { rodne_cislo: "1" }, limit: 5 }); } catch { hiddenFilter = true; }
  check(`${db.label}: filtr podle skrytého sloupce odmítnut`, hiddenFilter);
  const one = await a.get("7");
  check(`${db.label}: detail podle ID`, String(one?.id) === "7" && !("rodne_cislo" in (one ?? {})));
  const czech = await a.list({ text: "nová", textFields: ["prijmeni"], filters: {}, limit: 50 });
  check(`${db.label}: hledání s diakritikou`, czech.length > 0 && czech.every((r) => /nová/i.test(String(r.prijmeni))));
  await a.close();

  // Jen pro čtení na úrovni spojení – i když účet práva k zápisu má.
  const d = await openDriver({ driver: db.driver, path: SQLITE, url: db.url, url_env: "" });
  let blocked = false;
  try { await d.query("UPDATE plavci SET jmeno = 'HACK' WHERE id = 1", []); } catch { blocked = true; }
  const after = await d.query("SELECT jmeno FROM plavci WHERE id = 1", []);
  check(`${db.label}: zápis do databáze je zablokován`, blocked && after[0].jmeno !== "HACK");
  let dropBlocked = false;
  try { await d.query("DROP TABLE zavody", []); } catch { dropBlocked = true; }
  check(`${db.label}: smazání tabulky je zablokováno`, dropBlocked);
  if (db.driver !== "sqlite") check(`${db.label}: průvodce pozná účet s právem zápisu`, (await d.canWrite("plavci")) === true);
  await d.close();
}

async function startServer(env: Record<string, string>, port: number): Promise<{ p: ChildProcess; log: () => string }> {
  const p = spawn("npx", ["tsx", "src/server.ts"], { env: { ...process.env, PORT: String(port), ...env }, stdio: ["ignore", "ignore", "pipe"], detached: true });
  let log = "";
  p.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch {}
  }
  await sleep(300);
  return { p, log: () => log };
}
const stop = (p: ChildProcess) => { try { process.kill(-p.pid!); } catch {} };

async function mcpTests(db: Db, port: number) {
  const dir = mkdtempSync("/tmp/brana-");
  writeFileSync(`${dir}/expose.config.yaml`, configYaml(db));
  const { p, log } = await startServer({ CONFIG_DIR: dir, MCP_URL_TOKEN: TOKEN, WIZARD: "off", DB_URL: db.url ?? "" }, port);
  try {
    const base = `http://127.0.0.1:${port}`;
    check(`${db.label}: /mcp bez klíče → 404`, (await fetch(`${base}/mcp`, { method: "POST" })).status === 404);
    check(`${db.label}: špatný klíč → 404`, (await fetch(`${base}/mcp/${"x".repeat(48)}`, { method: "POST" })).status === 404);

    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${TOKEN}`)));
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    check(`${db.label}: jen nástroje pro čtení`, names.join() === "describe_exposed_data,get_plavci,get_vysledky,search_plavci,search_vysledky", names.join());

    const s = (await client.callTool({ name: "search_plavci", arguments: { query: "nov", limit: 50 } })) as any;
    const txt = s.content[0].text as string;
    const items = s.structuredContent.items as any[];
    check(`${db.label}: hledání „nov“ najde plavce`, items.length > 0 && items.every((i) => /nov/i.test(i.jmeno + i.prijmeni)), txt.slice(0, 200));
    check(`${db.label}: rodné číslo nikdy neprojde`, !/rodne_cislo|\d{6}\/\d{4}/.test(txt));
    check(`${db.label}: zdravotní údaje a hesla neprojdou`, !/zdravot|astma|heslo|\$2b\$/.test(txt));
    check(`${db.label}: e-mail maskovaný`, items.every((i) => !i.email || /^\w\*\*\*@e\*\*\*\.cz$/.test(i.email)), items[0]?.email);
    check(`${db.label}: telefon maskovaný politikou`, items.every((i) => !i.telefon || /^\*+\d{3}$/.test(i.telefon)), items[0]?.telefon);

    const p12 = (await client.callTool({ name: "get_plavci", arguments: { id: "12" } })) as any;
    check(`${db.label}: telefon ve volném textu zamaskován`, !/731 000 999/.test(p12.content[0].text) && /\*{3}/.test(p12.structuredContent.poznamka_trenera ?? ""), p12.content[0].text);
    const p7 = (await client.callTool({ name: "get_plavci", arguments: { id: "7" } })) as any;
    check(`${db.label}: IBAN ve volném textu odstraněn`, !/CZ65|0800/.test(p7.content[0].text));

    const f = (await client.callTool({ name: "search_plavci", arguments: { filters: { oddil: "SK Olomouc", pohlavi: "Z" } } })) as any;
    check(`${db.label}: filtr podle oddílu a pohlaví`, f.structuredContent.count > 0 && f.structuredContent.items.every((i: any) => i.oddil === "SK Olomouc" && i.pohlavi === "Z"));

    const v = (await client.callTool({ name: "search_vysledky", arguments: { query: "100 VZ", limit: 50 } })) as any;
    const vi = v.structuredContent.items as any[];
    check(`${db.label}: výsledky z pohledu (JOIN) – 100 VZ`, vi.length > 0 && vi.every((r) => r.disciplina === "100 VZ") && "cas" in vi[0] && "zavod" in vi[0], JSON.stringify(vi[0]));
    check(`${db.label}: data jsou čitelná (datum, čas)`, /^2026-\d\d-\d\d/.test(String(vi[0].datum)) && /\d+[.:]\d/.test(String(vi[0].cas)), JSON.stringify(vi[0]));

    const big = (await client.callTool({ name: "search_vysledky", arguments: { limit: 5000 } })) as any;
    check(`${db.label}: limit počtu záznamů vynucen`, big.isError === true || (big.structuredContent?.count ?? 0) <= 50);

    const inj = (await client.callTool({ name: "search_plavci", arguments: { query: "x'; DROP TABLE plavci; --" } })) as any;
    check(`${db.label}: pokus o DROP přes Clauda neuspěje`, inj.structuredContent?.count === 0);
    const still = (await client.callTool({ name: "search_plavci", arguments: { limit: 1 } })) as any;
    check(`${db.label}: tabulka po pokusu stále existuje`, still.structuredContent?.count === 1);

    const d = (await client.callTool({ name: "describe_exposed_data", arguments: {} })) as any;
    const pf = d.structuredContent.entities[0];
    check(`${db.label}: přehled hlásí skrytá pole`, pf.hidden_fields_count >= 3 && !("rodne_cislo" in pf.fields), JSON.stringify(pf.fields));
    await client.close();
    check(`${db.label}: audit log neobsahuje hodnoty`, log().includes('"tool":"search_plavci"') && !log().includes("Olomouc"));
  } finally {
    stop(p);
    rmSync(dir, { recursive: true, force: true });
  }
}

async function wizardTests(port: number, wport: number) {
  const dir = mkdtempSync("/tmp/pruvodce-");
  const { p } = await startServer({ CONFIG_DIR: dir, DATA_DIR: "data", WIZARD_PORT: String(wport), MCP_URL_TOKEN: "" }, port);
  const W = `http://127.0.0.1:${wport}`;
  try {
    check("průvodce: MCP před nastavením vrací 503", (await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST" })).status === 503);
    const { request } = await import("node:http");
    const evilStatus = await new Promise<number>((ok) => request({ host: "127.0.0.1", port: wport, path: "/", headers: { host: "evil.example.com" } }, (r) => { r.resume(); ok(r.statusCode ?? 0); }).end());
    check("průvodce: cizí Host (DNS rebinding) odmítnut", evilStatus === 421);
    const html = await (await fetch(`${W}/`)).text();
    const csrf = /name="csrf" content="([^"]+)"/.exec(html)?.[1] ?? "";
    check("průvodce: stránka se načte", html.includes("Spojovač") && csrf.length > 20);
    const call = (name: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${W}/api/${name}`, { method: "POST", headers: { "content-type": "application/json", "x-csrf": csrf, ...headers }, body: JSON.stringify(body) });
    check("průvodce: požadavek bez CSRF odmítnut", (await fetch(`${W}/api/state`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status === 403);
    check("průvodce: požadavek z cizího webu odmítnut", (await call("state", {}, { origin: "https://evil.example.com" })).status === 403);
    check("průvodce: soubor mimo složku data odmítnut", (await call("connect", { kind: "sqlite", file: "../../../etc/passwd" })).status === 400);

    const st = await (await call("state", {})).json();
    check("průvodce: nabízí plavani.db", st.files.some((f: any) => f.name === "plavani.db"));
    const c = await (await call("connect", { kind: "sqlite", file: "plavani.db" })).json();
    check("průvodce: tabulky i pohled", ["plavci", "vysledky", "zavody", "vysledky_prehled"].every((t) => c.tables.some((x: any) => x.name === t)));
    const fl = await (await call("fields", { tables: ["plavci", "vysledky_prehled"] })).json();
    const lv = Object.fromEntries(fl.tables[0].fields.map((f: any) => [f.name, f.level]));
    check("průvodce: rodné číslo, heslo, zdraví zamčené", lv.rodne_cislo === "locked" && lv.heslo_hash === "locked" && lv.zdravotni_omezeni === "locked", JSON.stringify(lv));
    check("průvodce: e-mail a telefon jako osobní", lv.email === "personal" && lv.telefon === "personal");
    check("průvodce: ukázky nejsou u citlivých polí", fl.tables[0].fields.filter((f: any) => f.level !== "safe").every((f: any) => f.example === null));
    check("průvodce: citlivá pole předem vypnutá", fl.tables[0].fields.filter((f: any) => f.level !== "safe").every((f: any) => f.default === "hide"));

    // Podvržený požadavek: pokus zapnout zamčené pole a ukázat e-mail nemaskovaně.
    const all = (t: any) => Object.fromEntries(t.fields.map((f: any) => [f.name, "show"]));
    const save = await (await call("save", { title: "Plavecké výsledky", entities: fl.tables.map((t: any) => ({ table: t.table, idField: t.idField, title: t.title, fields: all(t) })) })).json();
    check("průvodce: uloží a vrátí adresu pro Clauda", typeof save.local === "string" && save.local.includes("/mcp/"), JSON.stringify(save));
    const cfg = parse(readFileSync(`${dir}/expose.config.yaml`, "utf8"));
    const pf = cfg.entities[0].fields;
    check("průvodce: zámek nejde obejít podvrženým požadavkem", !pf.rodne_cislo && !pf.heslo_hash && !pf.zdravotni_omezeni, Object.keys(pf).join());
    check("průvodce: osobní údaj nejvýš maskovaně", pf.email?.visible === "mask" && pf.telefon?.visible === "mask");
    check("průvodce: v konfiguraci není heslo ani klíč", !readFileSync(`${dir}/expose.config.yaml`, "utf8").includes(save.local.split("/mcp/")[1]));
    const mode = (await import("node:fs")).statSync(`${dir}/secrets.env`).mode & 0o777;
    check("průvodce: secrets.env má práva 600", mode === 0o600, mode.toString(8));

    const url = new URL(save.local.replace("localhost", "127.0.0.1"));
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(url));
    const tools = (await client.listTools()).tools.map((t) => t.name);
    const r = (await client.callTool({ name: "search_vysledky_prehled", arguments: { filters: { disciplina: "50 VZ" }, limit: 3 } })) as any;
    check("průvodce → Claude: nová konfigurace platí hned (bez restartu)", tools.includes("search_plavci") && r.structuredContent?.count === 3, JSON.stringify(r).slice(0, 300));
    const pl = (await client.callTool({ name: "search_plavci", arguments: { limit: 50 } })) as any;
    check("průvodce → Claude: citlivé údaje neprojdou", !/\d{6}\/\d{4}|astma|\$2b\$|731 000 999|@example\.cz/.test(pl.content[0].text));
    await client.close();

    const rot = await (await call("rotate", {})).json();
    check("průvodce: nová adresa zneplatní starou", (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status === 404 && rot.local !== save.local);

    if (process.env.PG_URL) {
      const u = new URL(process.env.PG_URL);
      const ro = await (await call("connect", { kind: "postgres", host: u.hostname, port: u.port, database: u.pathname.slice(1), user: "ctenar", password: "ctenar-heslo" })).json();
      check("průvodce: PostgreSQL – účet jen pro čtení bez varování", ro.tables?.find((t: any) => t.name === "plavci")?.canWrite === false, JSON.stringify(ro).slice(0, 200));
      const bad = await call("connect", { kind: "postgres", host: u.hostname, port: u.port, database: u.pathname.slice(1), user: "ctenar", password: "spatne" });
      const bj = await bad.json();
      check("průvodce: špatné heslo → srozumitelná chyba bez hesla", bad.status === 400 && /heslo/.test(bj.error) && !bj.error.includes("spatne"), bj.error);
    }
  } finally {
    stop(p);
    rmSync(dir, { recursive: true, force: true });
  }
}

try {
  for (const db of dbs) {
    console.log(`\n── ${db.label}`);
    await adapterTests(db);
    await mcpTests(db, 3400 + dbs.indexOf(db));
  }
  console.log("\n── Průvodce");
  await wizardTests(3420, 3421);
} catch (e) {
  console.error("Test spadl:", e);
  failures++;
}
console.log(failures ? `\n${failures} kontrol selhalo` : "\nVšechny kontroly prošly.");
process.exit(failures ? 1 : 0);
