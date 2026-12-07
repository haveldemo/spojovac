// HTTP vstup: Streamable HTTP, bezstavový (spec 2026-07-28), zpětně kompatibilní s 2025 klienty.
// Běží dva oddělené servery:
//   • MCP (PORT, výchozí 3000)       – sem se připojuje Claude (přes HTTPS tunel / reverzní proxy)
//   • Průvodce (WIZARD_PORT, 8081)   – nastavení v prohlížeči, dostupné JEN z tohoto počítače
import { createServer, type IncomingMessage } from "node:http";
import { existsSync, watchFile } from "node:fs";
import { BlockList, isIPv6 } from "node:net";
import { timingSafeEqual } from "node:crypto";
import { createMcpHandler, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/server";
import { toNodeHandler, toWebRequest } from "@modelcontextprotocol/node";
import { type Config } from "./config.js";
import { loadConfig } from "./config-file.js";
import { buildServer, prepareContexts } from "./tools.js";
import { createAdapter } from "./adapters.js";
import { createAuthGate, protectedResourceMetadata, type Gate } from "./auth.js";
import { paths, loadSecrets } from "./paths.js";

type State = { cfg: Config; contexts: Awaited<ReturnType<typeof prepareContexts>>; gate: Gate; node: ReturnType<typeof toNodeHandler>; allow: BlockList | null };
let state: State | null = null;
let stateError = "";

/** Načte (znovu) konfiguraci. Při chybě ponechá předchozí funkční stav. */
export async function reload(): Promise<void> {
  loadSecrets();
  if (!existsSync(paths.config)) {
    stateError = "Brána ještě není nastavená – dokonči průvodce.";
    return;
  }
  const cfg = loadConfig(paths.config);
  const contexts = await prepareContexts(cfg, createAdapter);
  const gate = createAuthGate(cfg);
  const handler = createMcpHandler(({ authInfo }) => buildServer(cfg, contexts, authInfo), { onerror: (e) => console.error("[mcp]", e.message) });
  let allow: BlockList | null = null;
  if (cfg.auth.allowed_ips.length) {
    allow = new BlockList();
    for (const cidr of cfg.auth.allowed_ips) {
      const [ip, bits] = cidr.split("/");
      const type = isIPv6(ip) ? "ipv6" : "ipv4";
      allow.addSubnet(ip, Number(bits ?? (type === "ipv4" ? 32 : 128)), type);
    }
  }
  const old = state;
  state = { cfg, contexts, gate, node: toNodeHandler(handler), allow };
  stateError = "";
  for (const c of old?.contexts ?? []) await (c.adapter as { close?: () => Promise<void> }).close?.().catch(() => {});
  const tools = contexts.map((c) => `${c.entity.name}(${c.entity.operations.join("/")})`).join(", ");
  console.error(`[mcp-brana] ${cfg.server.title} · úroveň L${cfg.server.level} · auth=${cfg.auth.mode} · ${tools}`);
}

// ------------------------------------------------------------ ochrany

/** Jednoduchý limit požadavků na IP adresu (okno 1 minuta). */
const hits = new Map<string, { n: number; fails: number; t: number }>();
function limited(ip: string, failed = false): boolean {
  const now = Date.now();
  let h = hits.get(ip);
  if (!h || now - h.t > 60_000) hits.set(ip, (h = { n: 0, fails: 0, t: now }));
  if (failed) h.fails++;
  else h.n++;
  if (hits.size > 10_000) hits.clear();
  return h.n > Number(process.env.RATE_LIMIT_PER_MIN ?? 240) || h.fails > 10;
}

function clientIp(req: IncomingMessage, cfg: Config | undefined): string {
  if (cfg?.auth.trust_proxy) {
    const h = req.headers["cf-connecting-ip"] ?? String(req.headers["x-forwarded-for"] ?? "").split(",")[0];
    if (h) return String(h).trim();
  }
  return (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
}

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const SEC_HEADERS = { "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer" };
const MAX_BODY = 1_000_000;

// ------------------------------------------------------------ MCP server

const http = createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SEC_HEADERS)) res.setHeader(k, v);
  const path = (req.url ?? "/").split("?")[0];
  const st = state;
  const ip = clientIp(req, st?.cfg);

  if (path === "/health") {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: !!st }));
    return;
  }
  if (limited(ip)) {
    res.writeHead(429, { "retry-after": "60" }).end();
    return;
  }
  if (!st) {
    res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: stateError || "nenastaveno" }));
    return;
  }
  const { cfg } = st;
  if (st.allow && !st.allow.check(ip, isIPv6(ip) ? "ipv6" : "ipv4")) {
    res.writeHead(403).end();
    return;
  }
  const prmPath = cfg.server.public_url ? new URL(getOAuthProtectedResourceMetadataUrl(new URL(cfg.server.public_url))).pathname : null;
  if (cfg.auth.mode === "oauth" && (path === prmPath || path === "/.well-known/oauth-protected-resource")) {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(protectedResourceMetadata(cfg)));
    return;
  }

  // Adresa MCP: /mcp, nebo v režimu url_token /mcp/<tajný-klíč>. Cokoli jiného = 404 (nic neprozrazujeme).
  if (cfg.auth.mode === "url_token") {
    const expected = process.env[cfg.auth.url_token_env] ?? "";
    const m = /^\/mcp\/([A-Za-z0-9_-]{20,200})\/?$/.exec(path);
    if (!expected || !m || !sameSecret(m[1], expected)) {
      limited(ip, true);
      res.writeHead(404).end();
      return;
    }
  } else if (path !== "/mcp") {
    res.writeHead(404).end();
    return;
  }

  if (Number(req.headers["content-length"] ?? 0) > MAX_BODY) {
    res.writeHead(413).end();
    return;
  }

  // Autentizace PŘED spuštěním MCP (Claude potřebuje čistý 401 s WWW-Authenticate, aby zahájil OAuth).
  const webReq = await toWebRequest(req);
  const auth = cfg.auth.mode === "url_token"
    ? { token: "url-token", clientId: "claude-url", scopes: ["read"], expiresAt: Math.floor(Date.now() / 1000) + 3600 }
    : await st.gate(webReq);
  if (auth instanceof Response) {
    limited(ip, true);
    res.writeHead(auth.status, Object.fromEntries(auth.headers)).end(await auth.text());
    return;
  }
  const body = webReq.method === "POST" ? await webReq.json().catch(() => undefined) : undefined;
  (req as typeof req & { auth?: unknown }).auth = auth;
  await st.node(req as Parameters<typeof st.node>[0], res, body);
});

try {
  await reload();
} catch (e) {
  stateError = `Chyba konfigurace: ${(e as Error).message}`;
  console.error("[mcp-brana]", stateError);
}

// Ruční úprava expose.config.yaml / secrets.env se projeví sama (bez restartu). Chybná konfigurace = zůstává ta předchozí.
for (const f of [paths.config, paths.secrets]) {
  watchFile(f, { interval: 2000 }, () =>
    reload().catch((e) => console.error("[mcp-brana] Nová konfigurace nebyla načtena:", (e as Error).message)),
  );
}

const port = Number(process.env.PORT ?? 3000);
http.listen(port, () => {
  console.error(`[spojovac] MCP naslouchá na portu ${port}${state ? "" : " (čeká na nastavení)"}`);
  console.error(`[spojovac] Spojovač je zdarma. Pokud vám pomohl, podpořte Ukrajinu přes Dárek pro Putina: ${process.env.DONATE_URL || "https://darekproputina.cz"} (účet ${process.env.DONATE_ACCOUNT || "319902444/0300"}, zpráva pro příjemce: ${process.env.DONATE_NOTE || "Havel demokracie"})`);
});

if (process.env.WIZARD !== "off") {
  const { startWizard } = await import("./wizard.js");
  startWizard({ port: Number(process.env.WIZARD_PORT ?? 8081), reload });
}

