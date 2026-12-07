// Spojovač na Cloudflare Workers – vstupní bod.
// Claude volá https://<worker>/mcp/<MCP_URL_TOKEN>. Vše ostatní vrací 404 (nic neprozrazujeme).
import { createMcpHandler, type AuthInfo } from "@modelcontextprotocol/server";
import configText from "../spojovac.config.yaml";
import { parseConfig, type Config } from "./core/config.js";
import { buildServer, prepareContexts, setAuditSink } from "./core/tools.js";
import { SqlAdapter } from "./core/sql.js";
import { setEnv } from "./core/drivers.js";

interface Env {
  MCP_URL_TOKEN?: string;
  DONATE_URL?: string;
  [binding: string]: unknown;
}

// Konfigurace se zpracuje už při zavedení Workeru (má vlastní, větší časový limit než jednotlivý požadavek).
// Chybná konfigurace se tak projeví hned při nasazení.
const CFG: Config = parseConfig(configText);
setAuditSink((line) => console.log(line));

type State = { cfg: Config; handler: ReturnType<typeof createMcpHandler> };
let ready: Promise<State> | null = null;

async function init(env: Env): Promise<State> {
  setEnv(env);
  const cfg = CFG;
  const contexts = await prepareContexts(cfg, async (entity) => {
    if (entity.source.type !== "sql") throw new Error(`Entita ${entity.name}: v Cloudflare jsou podporované jen databáze (type: sql).`);
    return SqlAdapter.open(entity);
  });
  const handler = createMcpHandler(({ authInfo }) => buildServer(cfg, contexts, authInfo), {
    onerror: (e) => console.error("[mcp]", e.message),
    maxRequestBodySize: 1_000_000,
  });
  console.log(`[spojovac] ${cfg.server.title} · ${contexts.map((c) => c.entity.name).join(", ")} · Spojovač je zdarma; pokud pomohl, podpořte Ukrajinu (Dárek pro Putina, zpráva pro příjemce: Havel demokracie).`);
  return { cfg, handler };
}

/** Porovnání bez úniku informace časem odpovědi. */
function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const SEC = { "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer" };
const plain = (status: number, body = "") => new Response(body, { status, headers: SEC });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/health") return Response.json({ ok: true }, { headers: SEC });

    const token = env.MCP_URL_TOKEN ?? "";
    const m = /^\/mcp\/([A-Za-z0-9_-]{20,200})\/?$/.exec(path);
    if (!m) return plain(404);
    if (token.length < 32) return plain(503, "Spojovač není nastaven: chybí tajný klíč MCP_URL_TOKEN (min. 32 znaků).");
    // Ukázkový klíč z návodu je veřejný – s ním se Spojovač nespustí.
    if (/zmente|change-?me|example|priklad/i.test(token)) return plain(503, "MCP_URL_TOKEN je ukázková hodnota z návodu – nastavte vlastní tajný klíč (Worker → Settings → Variables and Secrets).");
    if (!sameSecret(m[1], token)) return plain(404);

    let st: State;
    try {
      st = await (ready ??= init(env).catch((e) => {
        ready = null;
        throw e;
      }));
    } catch (e) {
      console.error("[spojovac] chyba konfigurace:", (e as Error).message);
      return plain(503, "Spojovač se nepodařilo spustit – podívejte se do logů Workeru.");
    }
    const authInfo: AuthInfo = { token: "url-token", clientId: "claude-url", scopes: ["read"], expiresAt: Math.floor(Date.now() / 1000) + 3600 };
    const res = await st.handler.fetch(request, { authInfo });
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(SEC)) headers.set(k, v);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  },
};
