// Průvodce nastavením v prohlížeči (http://localhost:8081).
// Bezpečnost:
//  • naslouchá jen na 127.0.0.1 (v Dockeru je port publikovaný jen na 127.0.0.1 hostitele)
//  • kontrola hlavičky Host (ochrana proti DNS rebinding) a Origin, CSRF token, jen JSON, žádné CORS
//  • soubory jen ze složky DATA_DIR (žádné ../)
//  • citlivá pole se zamykají NA SERVERU – i podvržený požadavek je nezpřístupní
//  • heslo k databázi se uloží jen do secrets.env (práva 600) a už nikdy se nevrací do prohlížeče
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { detectValue } from "./classifier.js";
import { DEFAULT_DENY, DEFAULT_MASK, judge } from "./rules.js";
import { parseConfigText } from "./config.js";
import { parseCsv } from "./adapters.js";
import { openDriver } from "./drivers.js";
import type { Driver } from "./sql.js";
import { paths, readSecrets, writeSecrets } from "./paths.js";
import type { Rec } from "./policy.js";

type Kind = "sqlite" | "postgres" | "mysql" | "csv" | "json";
type Conn = { kind: Kind; file?: string; url?: string; driver?: Driver; label: string };
let conn: Conn | null = null;

/** Kam vede výzva k podpoře Ukrajiny (dobrovolné, nic nepodmiňuje). */
export const DONATE_URL = /^https:\/\/[^\s"<>]+$/.test(process.env.DONATE_URL ?? "") ? process.env.DONATE_URL! : "https://darekproputina.cz";
/** Převodem: účet a poznámka (zpráva pro příjemce), podle které příjemce pozná dary od uživatelů Spojovače. */
export const DONATE_ACCOUNT = (process.env.DONATE_ACCOUNT ?? "319902444/0300").slice(0, 60);
export const DONATE_NOTE = (process.env.DONATE_NOTE ?? "Havel demokracie").replace(/[^\p{L}\p{N} _-]/gu, "").slice(0, 60);
export const DONATE_IBAN = (process.env.DONATE_IBAN ?? "CZ3003000000000319902444").replace(/\s/g, "").toUpperCase();

/** QR Platba (český standard SPD 1.0) – banka po naskenování předvyplní účet a zprávu pro příjemce, částku zvolí dárce. */
export function spdString(iban = DONATE_IBAN, note = DONATE_NOTE): string {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) throw new Error("Neplatný IBAN pro QR platbu.");
  const msg = note.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\*/g, "").slice(0, 60);
  return `SPD*1.0*ACC:${iban}*CC:CZK*MSG:${msg}`;
}
let qrCache = "";
async function donateQr(): Promise<string> {
  if (!qrCache) {
    const QR = (await import("qrcode")).default;
    const svg = await QR.toString(spdString(), { type: "svg", errorCorrectionLevel: "M", margin: 1 });
    qrCache = "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
  }
  return qrCache;
}
const donateInfo = async () => ({ donateUrl: DONATE_URL, donateAccount: DONATE_ACCOUNT, donateNote: DONATE_NOTE, donateQr: await donateQr().catch(() => null) });

const CSRF = randomBytes(24).toString("base64url");
const here = fileURLToPath(new URL(".", import.meta.url));
const uiDir = [join(here, "../ui"), join(here, "../../ui")].find((d) => existsSync(join(d, "index.html")))!;

// ------------------------------------------------------------ pomocné

function safeDataFile(name: string): string {
  const p = resolve(paths.data, name);
  if (!p.startsWith(paths.data + sep) || !existsSync(p) || !statSync(p).isFile()) throw new Error("Soubor ve složce data neexistuje.");
  return p;
}

function listDataFiles() {
  if (!existsSync(paths.data)) return [];
  return readdirSync(paths.data)
    .filter((f) => /\.(db|sqlite3?|csv|json)$/i.test(f) && statSync(join(paths.data, f)).isFile())
    .map((f) => ({ name: f, kind: (/\.csv$/i.test(f) ? "csv" : /\.json$/i.test(f) ? "json" : "sqlite") as Kind }));
}

function buildUrl(kind: "postgres" | "mysql", b: Rec): string {
  const host = String(b.host ?? "").trim();
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host)) throw new Error("Neplatná adresa serveru.");
  const port = Number(b.port || (kind === "postgres" ? 5432 : 3306));
  const db = String(b.database ?? "").trim();
  if (!/^[A-Za-z0-9_$-]{1,64}$/.test(db)) throw new Error("Neplatný název databáze.");
  const u = new URL(`${kind === "postgres" ? "postgres" : "mysql"}://${host}:${port}/${db}`);
  u.username = String(b.user ?? "");
  u.password = String(b.password ?? "");
  if (b.ssl) u.searchParams.set(kind === "postgres" ? "sslmode" : "ssl", kind === "postgres" ? "require" : JSON.stringify({ rejectUnauthorized: true }));
  return u.toString();
}

function jsonTables(file: string): string[] {
  const data = JSON.parse(readFileSync(file, "utf8"));
  if (Array.isArray(data)) return [basename(file)];
  return Object.entries(data).filter(([, v]) => Array.isArray(v)).map(([k]) => k);
}

async function columnsAndSample(table: string): Promise<{ cols: { name: string; type: string }[]; rows: Rec[] }> {
  if (!conn) throw new Error("Nejdřív se připoj ke zdroji dat.");
  if (conn.driver) {
    const cols = await conn.driver.columns(table);
    // Vzorek čte jen brána (pro rozpoznání citlivých hodnot); do prohlížeče jdou jen bezpečné ukázky.
    const q = conn.driver.dialect === "mysql" ? `\`${table}\`` : table.split(".").map((p) => `"${p}"`).join(".");
    if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(table)) throw new Error("Neplatná tabulka.");
    const rows = await conn.driver.query(`SELECT * FROM ${q} LIMIT 50`, []);
    return { cols, rows };
  }
  let rows: Rec[];
  if (conn.kind === "csv") rows = parseCsv(readFileSync(conn.file!, "utf8"));
  else {
    const data = JSON.parse(readFileSync(conn.file!, "utf8"));
    rows = Array.isArray(data) ? data : data[table];
    if (!Array.isArray(rows)) throw new Error("Klíč v JSON neobsahuje seznam záznamů.");
  }
  const names = [...new Set(rows.slice(0, 200).flatMap((r) => Object.keys(r)))];
  return { cols: names.map((n) => ({ name: n, type: typeof rows[0]?.[n] })), rows: rows.slice(0, 50) };
}

const slug = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\.(csv|json|db|sqlite3?)$/, "").replace(/[^a-z0-9_]+/g, "_").replace(/^[^a-z]+/, "").slice(0, 40) || "data";

async function publicBase(): Promise<string | null> {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, "");
  if (process.env.TUNNEL_METRICS) {
    try {
      const r = await fetch(new URL("/quicktunnel", process.env.TUNNEL_METRICS), { signal: AbortSignal.timeout(1500) });
      const j = (await r.json()) as { hostname?: string };
      if (j.hostname) return `https://${j.hostname}`;
    } catch {}
  }
  return null;
}

export async function claudeUrls() {
  const token = readSecrets().MCP_URL_TOKEN;
  const base = await publicBase();
  const local = `http://localhost:${process.env.MCP_PUBLISHED_PORT ?? process.env.PORT ?? 3000}`;
  return { claude: base && token ? `${base}/mcp/${token}` : null, local: token ? `${local}/mcp/${token}` : null, publicBase: base };
}

// ------------------------------------------------------------ API

type Handler = (body: Rec) => Promise<unknown>;
export function createWizardApi(reload: () => Promise<void>): Record<string, Handler> {
  return {
    async state() {
      const urls = await claudeUrls();
      let summary: unknown = null;
      if (existsSync(paths.config)) {
        try {
          const cfg = parseConfigText(readFileSync(paths.config, "utf8"));
          summary = cfg.entities.map((e) => ({ title: e.title, fields: e.fields === "auto" ? "auto" : Object.entries(e.fields).filter(([, r]) => r.visible !== "hide").map(([n, r]) => (r.visible === "mask" ? `${n} (maskováno)` : n)) }));
        } catch (e) {
          summary = { error: (e as Error).message };
        }
      }
      return { configured: !!summary, summary, files: listDataFiles(), ...(await donateInfo()), ...urls };
    },

    async connect(b) {
      await conn?.driver?.close().catch(() => {});
      conn = null;
      const kind = String(b.kind) as Kind;
      if (kind === "sqlite" || kind === "csv" || kind === "json") {
        const file = safeDataFile(String(b.file ?? ""));
        if (kind === "sqlite") {
          const driver = await openDriver({ driver: "sqlite", path: file, url_env: "" });
          conn = { kind, file, driver, label: basename(file) };
          return { tables: (await driver.tables()).map((t) => ({ name: t, canWrite: false })) };
        }
        conn = { kind, file, label: basename(file) };
        return { tables: (kind === "csv" ? [basename(file)] : jsonTables(file)).map((t) => ({ name: t, canWrite: false })) };
      }
      if (kind !== "postgres" && kind !== "mysql") throw new Error("Neznámý typ zdroje.");
      const url = buildUrl(kind, b);
      let driver: Driver;
      try {
        driver = await openDriver({ driver: kind, url, url_env: "" });
        await driver.query("SELECT 1", []);
      } catch (e) {
        const m = (e as Error).message;
        throw new Error(/password|auth|denied/i.test(m) ? "Přihlášení k databázi selhalo – zkontroluj jméno a heslo." : /ENOTFOUND|ECONNREFUSED|timeout|EHOSTUNREACH/i.test(m) ? "Databázový server není dostupný – zkontroluj adresu a port. (Je-li databáze na tomto počítači, použij adresu host.docker.internal.)" : "Připojení selhalo: " + m.slice(0, 120));
      }
      conn = { kind, url, driver, label: `${kind}://${b.host}/${b.database}` };
      const tables = await driver.tables();
      return { tables: await Promise.all(tables.slice(0, 300).map(async (t) => ({ name: t, canWrite: await driver.canWrite(t) }))) };
    },

    async fields(b) {
      const tables = (b.tables as string[]) ?? [];
      const out = [];
      for (const t of tables.slice(0, 30)) {
        const { cols, rows } = await columnsAndSample(String(t));
        const fields = cols.map((c) => {
          const values = rows.map((r) => r[c.name]).filter((v) => v != null && v !== "");
          const j = judge(c.name, values);
          const ex = values.find((v) => typeof v !== "object");
          const example = j.level === "safe" && ex !== undefined && !detectValue(ex) ? String(ex).slice(0, 40) : null;
          return { name: c.name, type: c.type, level: j.level, reason: j.reason, example, default: j.level === "locked" ? "hide" : j.level === "personal" ? "hide" : "show" };
        });
        const id = cols.find((c) => /^(id|uuid|_id)$/i.test(c.name))?.name ?? cols[0]?.name;
        out.push({ table: t, title: String(t).replace(/\.(csv|json)$/i, "").replace(/_/g, " "), idField: id, rowsSampled: rows.length, fields });
      }
      return { tables: out };
    },

    async save(b) {
      if (!conn) throw new Error("Nejdřív se připoj ke zdroji dat.");
      const list = (b.entities as Rec[]) ?? [];
      if (!list.length) throw new Error("Vyber aspoň jednu tabulku.");
      const used = new Set<string>();
      const entities = [];
      for (const e of list) {
        const table = String(e.table);
        const { cols, rows } = await columnsAndSample(table); // znovu ověřit na serveru – nevěřit prohlížeči
        const wanted = (e.fields ?? {}) as Record<string, string>;
        const fields: Record<string, Rec> = {};
        for (const c of cols) {
          const values = rows.map((r) => r[c.name]).filter((v) => v != null && v !== "");
          const j = judge(c.name, values);
          let vis = ["show", "mask", "hide"].includes(wanted[c.name]) ? wanted[c.name] : "hide";
          if (j.level === "locked") vis = "hide"; // zámek nejde obejít
          if (j.level === "personal" && vis === "show") vis = "mask"; // osobní údaj nejvýš maskovaně
          if (vis === "hide") continue; // nezmíněné pole = skryté (výchozí politika)
          const strings = values.filter((v) => typeof v === "string") as string[];
          const distinct = new Set(values.map(String)).size;
          const isId = c.name === e.idField;
          fields[c.name] = {
            visible: vis,
            searchable: vis === "show" && !isId && strings.length > 0 && distinct > 3,
            filterable: vis === "show" && !isId && values.length > 0 && distinct <= Math.max(8, values.length / 4),
          };
        }
        if (!Object.keys(fields).length) continue;
        let name = slug(String(e.name ?? table));
        while (used.has(name)) name += "_2";
        used.add(name);
        const idField = cols.some((c) => c.name === e.idField) ? String(e.idField) : cols[0].name;
        const source =
          conn.kind === "csv" ? { type: "csv", path: conn.file }
          : conn.kind === "json" ? { type: "json", path: jsonTables(conn.file!).length === 1 && table === basename(conn.file!) ? conn.file : `${conn.file}#${table}` }
          : conn.kind === "sqlite" ? { type: "sql", driver: "sqlite", path: conn.file, table }
          : { type: "sql", driver: conn.kind, url_env: "DB_URL", table };
        entities.push({
          name,
          title: String(e.title || table).slice(0, 80),
          description: String(e.description || `Data z tabulky ${table} (jen pro čtení).`).slice(0, 500),
          id_field: idField,
          source,
          fields,
          operations: ["search", "get"],
        });
      }
      if (!entities.length) throw new Error("Nevybral jsi žádné pole, které by Claude mohl vidět.");

      const title = String(b.title || conn.label).slice(0, 80);
      const cfg = {
        server: {
          name: slug(title).replace(/_/g, "-") || "mcp-brana",
          title,
          version: "1.0.0",
          level: 1,
          instructions:
            "Data jsou jen pro čtení. Když nevíš, co je k dispozici, zavolej describe_exposed_data. Hledej přes search_*, detail načti přes get_*. Maskované údaje jsou záměrně skryté – nepokoušej se je odvodit.",
        },
        auth: { mode: "url_token" },
        policy: { default_visibility: "hide", deny_field_patterns: DEFAULT_DENY, mask_field_patterns: DEFAULT_MASK, pii_detection: "mask", max_items: 50, max_response_chars: 20000, audit_log: true },
        entities,
      };
      const yaml = "# Vytvořeno průvodcem. Co tu není, Claude nevidí. Hesla jsou v secrets.env, ne zde.\n" + stringify(cfg);
      parseConfigText(yaml); // validace stejnými pravidly jako při startu

      const secrets: Record<string, string> = {};
      if (conn.url) secrets.DB_URL = conn.url;
      if (!readSecrets().MCP_URL_TOKEN) secrets.MCP_URL_TOKEN = randomBytes(32).toString("base64url");
      writeSecrets(secrets);
      if (existsSync(paths.config)) renameSync(paths.config, paths.config + ".predchozi");
      writeFileSync(paths.config, yaml, { mode: 0o600 });
      await reload();
      return { ok: true, ...(await donateInfo()), ...(await claudeUrls()) };
    },

    async rotate() {
      writeSecrets({ MCP_URL_TOKEN: randomBytes(32).toString("base64url") });
      await reload();
      return { ok: true, ...(await donateInfo()), ...(await claudeUrls()) };
    },
  };
}

// ------------------------------------------------------------ HTTP

function hostAllowed(req: IncomingMessage, port: number): boolean {
  const host = String(req.headers.host ?? "").toLowerCase();
  const ok = [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`];
  const extra = (process.env.WIZARD_ALLOWED_HOSTS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return ok.includes(host) || extra.includes(host);
}

async function readJson(req: IncomingMessage): Promise<Rec> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 200_000) throw new Error("Požadavek je příliš velký.");
    chunks.push(c as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

function send(res: ServerResponse, status: number, body: string, type = "application/json; charset=utf-8") {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'",
  }).end(body);
}

export function startWizard(opts: { port: number; reload: () => Promise<void> }) {
  const api = createWizardApi(opts.reload);
  const host = process.env.WIZARD_HOST ?? "127.0.0.1";
  const srv = createServer(async (req, res) => {
    if (!hostAllowed(req, Number(process.env.WIZARD_PUBLISHED_PORT ?? opts.port))) return send(res, 421, JSON.stringify({ error: "Průvodce je dostupný jen na http://localhost." }));
    const path = (req.url ?? "/").split("?")[0];
    if (req.method === "GET") {
      if (path === "/" || path === "/index.html") return send(res, 200, readFileSync(join(uiDir, "index.html"), "utf8").replace("__CSRF__", CSRF), "text/html; charset=utf-8");
      if (path === "/app.js") return send(res, 200, readFileSync(join(uiDir, "app.js"), "utf8"), "text/javascript; charset=utf-8");
      if (path === "/style.css") return send(res, 200, readFileSync(join(uiDir, "style.css"), "utf8"), "text/css; charset=utf-8");
      return send(res, 404, "{}");
    }
    const m = /^\/api\/([a-z]+)$/.exec(path);
    if (req.method !== "POST" || !m || !(m[1] in api)) return send(res, 404, "{}");
    const origin = req.headers.origin;
    if (origin && !hostAllowed({ headers: { host: origin.replace(/^https?:\/\//, "") } } as IncomingMessage, Number(process.env.WIZARD_PUBLISHED_PORT ?? opts.port))) return send(res, 403, JSON.stringify({ error: "Zakázaný původ požadavku." }));
    if (req.headers["x-csrf"] !== CSRF || !String(req.headers["content-type"]).startsWith("application/json")) return send(res, 403, JSON.stringify({ error: "Neplatný požadavek (obnov stránku)." }));
    try {
      const body = await readJson(req);
      send(res, 200, JSON.stringify(await api[m[1]](body)));
    } catch (e) {
      send(res, 400, JSON.stringify({ error: (e as Error).message }));
    }
  });
  srv.listen(opts.port, host, () => console.error(`[mcp-brana] Průvodce: http://localhost:${process.env.WIZARD_PUBLISHED_PORT ?? opts.port}`));
  return srv;
}
