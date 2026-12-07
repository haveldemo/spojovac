// Autentizace: none | api_key | oauth (JWT ověřený proti JWKS autorizačního serveru aplikace).
import { timingSafeEqual } from "node:crypto";
import { OAuthError, OAuthErrorCode, requireBearerAuth, getOAuthProtectedResourceMetadataUrl, type AuthInfo } from "@modelcontextprotocol/server";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Config } from "./config.js";

export type Gate = (req: Request) => Promise<AuthInfo | Response | undefined>;

export function createAuthGate(cfg: Config): Gate {
  const a = cfg.auth;
  if (a.mode === "none") return async () => undefined;

  if (a.mode === "url_token") {
    // Ověření probíhá už při směrování (server.ts): adresa musí obsahovat správný tajný klíč.
    const t = process.env[a.url_token_env];
    if (!t || t.length < 32) throw new Error(`Chybí proměnná ${a.url_token_env} s tajným klíčem adresy (min. 32 znaků).`);
    return async () => undefined;
  }

  if (a.mode === "api_key") {
    const expected = process.env[a.api_key_env];
    if (!expected) throw new Error(`Chybí proměnná prostředí ${a.api_key_env} s API klíčem.`);
    return async (req) => {
      const got = req.headers.get(a.api_key_header) ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      const okLen = got.length === expected.length;
      if (!okLen || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "content-type": "application/json" } });
      }
      // API klíč = identita ORGANIZACE, ne konkrétního člověka.
      return { token: "api-key", clientId: "org-api-key", scopes: ["read", "write"], expiresAt: Math.floor(Date.now() / 1000) + 3600 };
    };
  }

  // OAuth 2.1: token vydává autorizační server aplikace, my jen ověřujeme podpis, issuer, audience a expiraci.
  const o = a.oauth!;
  const jwks = createRemoteJWKSet(new URL(o.jwks_uri));
  const resourceUrl = new URL(cfg.server.public_url!);
  return requireBearerAuth({
    requiredScopes: o.scopes,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceUrl),
    verifier: {
      async verifyAccessToken(token) {
        try {
          const { payload } = await jwtVerify(token, jwks, { issuer: o.issuer, audience: o.audience });
          return {
            token,
            clientId: String(payload.client_id ?? payload.azp ?? payload.sub ?? "unknown"),
            scopes: String(payload.scope ?? "").split(" ").filter(Boolean),
            expiresAt: payload.exp,
            extra: { sub: payload.sub },
          };
        } catch {
          throw new OAuthError(OAuthErrorCode.InvalidToken, "Neplatný nebo prošlý token");
        }
      },
    },
  });
}

/** RFC 9728 dokument – podle něj Claude najde autorizační server a spustí přihlášení. */
export function protectedResourceMetadata(cfg: Config) {
  const o = cfg.auth.oauth!;
  return {
    resource: cfg.server.public_url,
    authorization_servers: [o.issuer], // Claude používá jen PRVNÍ položku
    scopes_supported: [...o.scopes, ...(o.write_scope ? [o.write_scope] : [])],
    bearer_methods_supported: ["header"],
    resource_name: cfg.server.title,
  };
}
