// Generátor MCP nástrojů z konfigurace. Pro každou entitu vzniknou jen ty nástroje,
// které povoluje konfigurace I úroveň serveru. Každý nástroj má title + readOnlyHint/destructiveHint
// (povinné pro Connectors Directory).
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Adapter } from "./adapters.js";
import { OPERATION_LEVEL, type Config, type Entity, type Operation } from "./config.js";
import { fitToBudget, projectRecord, resolveFields, type Rec, type ResolvedFields } from "./policy.js";

type Ctx = { entity: Entity; adapter: Adapter; fields: ResolvedFields };
const scalar = z.union([z.string(), z.number(), z.boolean()]);

/** Kam jdou záznamy auditu (server: stderr; Cloudflare: console.log, aby se v logu nejevily jako chyby). */
let auditSink: (line: string) => void = (line) => console.error(line);
export function setAuditSink(fn: (line: string) => void) {
  auditSink = fn;
}

function audit(cfg: Config, auth: AuthInfo | undefined, tool: string, args: Rec, result: string) {
  if (!cfg.policy.audit_log) return;
  // Do logu jdou jen NÁZVY argumentů, ne hodnoty (mohou obsahovat osobní údaje).
  auditSink(JSON.stringify({ ts: new Date().toISOString(), tool, client: auth?.clientId ?? "anon", args: Object.keys(args), result }));
}

function ok(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 1) }], structuredContent: payload as Record<string, unknown> };
}
function fail(msg: string) {
  return { content: [{ type: "text" as const, text: msg }], isError: true };
}

function allowed(cfg: Config, e: Entity, op: Operation, auth?: AuthInfo): boolean {
  if (!e.operations.includes(op) || OPERATION_LEVEL[op] > cfg.server.level) return false;
  return true;
}
function hasWriteScope(cfg: Config, auth?: AuthInfo): boolean {
  const s = cfg.auth.oauth?.write_scope;
  return cfg.auth.mode !== "oauth" || !s || !!auth?.scopes.includes(s);
}

/** Pole, která se smí zapsat: writable && viditelná && nejsou v deny. */
function writableData(ctx: Ctx, data: Rec): Rec {
  const out: Rec = {};
  for (const [k, v] of Object.entries(data)) if (ctx.fields[k]?.writable && ctx.fields[k].visible === "show") out[k] = v;
  return out;
}

export async function buildServer(cfg: Config, contexts: Ctx[], auth?: AuthInfo): Promise<McpServer> {
  const server = new McpServer(
    { name: cfg.server.name, title: cfg.server.title, version: cfg.server.version },
    { instructions: cfg.server.instructions },
  );

  // Transparentnost: Claude (i uživatel) vidí, co přesně je zpřístupněno a co je skryto.
  server.registerTool(
    "describe_exposed_data",
    {
      title: "Co z aplikace vidím",
      description: "Vrátí přehled zpřístupněných entit, polí (viditelná/maskovaná) a povolených operací. Zavolej, když nevíš, co aplikace obsahuje nebo jak hledat.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      ok({
        server: cfg.server.title,
        level: cfg.server.level,
        entities: contexts.map(({ entity: e, fields }) => ({
          name: e.name,
          title: e.title,
          description: e.description,
          operations: e.operations.filter((op) => allowed(cfg, e, op)),
          fields: Object.fromEntries(
            Object.entries(fields)
              .filter(([, r]) => r.visible !== "hide")
              .map(([n, r]) => [n, { visible: r.visible, description: r.description, searchable: r.searchable, filterable: r.filterable, writable: r.writable }]),
          ),
          hidden_fields_count: Object.values(fields).filter((r) => r.visible === "hide").length,
        })),
      }),
  );

  for (const ctx of contexts) {
    const { entity: e, adapter, fields } = ctx;
    const max = Math.min(e.max_items ?? cfg.policy.max_items, cfg.policy.max_items);
    const searchable = Object.keys(fields).filter((f) => fields[f].searchable);
    const filterable = Object.keys(fields).filter((f) => fields[f].filterable);
    const visibleList = Object.keys(fields).filter((f) => fields[f].visible !== "hide").join(", ");
    const project = (r: Rec) => projectRecord(r, fields, cfg);

    if (allowed(cfg, e, "search")) {
      const filterShape = Object.fromEntries(filterable.map((f) => [f, scalar.optional().describe(fields[f].description ?? f)]));
      server.registerTool(
        `search_${e.name}`,
        {
          title: `Hledat: ${e.title}`,
          description: `${e.description}\nFulltext hledá v polích: ${searchable.join(", ") || "(žádná)"}. Filtrovat lze podle: ${filterable.join(", ") || "(nic)"}. Vrací pole: ${visibleList}. Max ${max} záznamů.`,
          inputSchema: z.object({
            query: z.string().max(200).optional().describe("Hledaný text"),
            filters: z.object(filterShape).optional(),
            limit: z.number().int().min(1).max(max).default(Math.min(20, max)),
          }),
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        },
        async (args, c) => {
          const authInfo = c.http?.authInfo;
          try {
            const rows = await adapter.list({ text: args.query, textFields: searchable, filters: (args.filters ?? {}) as Rec as Query["filters"], limit: args.limit });
            const { items, truncated } = fitToBudget(rows.map(project), cfg.policy.max_response_chars);
            audit(cfg, authInfo, `search_${e.name}`, args, `${items.length} záznamů`);
            return ok({ count: items.length, truncated, ...(truncated ? { hint: "Výsledek zkrácen – upřesni dotaz nebo filtr." } : {}), items });
          } catch (err) {
            audit(cfg, authInfo, `search_${e.name}`, args, "chyba");
            return fail(`Hledání selhalo: ${(err as Error).message}`);
          }
        },
      );
    }

    if (allowed(cfg, e, "get")) {
      server.registerTool(
        `get_${e.name}`,
        {
          title: `Detail: ${e.title}`,
          description: `Vrátí jeden záznam (${e.title}) podle ID. Pole: ${visibleList}.`,
          inputSchema: z.object({ id: z.string().describe(`Hodnota pole ${e.id_field}`) }),
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        },
        async ({ id }, c) => {
          const r = await adapter.get(id);
          audit(cfg, c.http?.authInfo, `get_${e.name}`, { id }, r ? "nalezeno" : "nenalezeno");
          return r ? ok(project(r)) : fail(`Záznam ${id} nenalezen.`);
        },
      );
    }

    const writable = Object.keys(fields).filter((f) => fields[f].writable && fields[f].visible === "show");
    const dataSchema = z.object(Object.fromEntries(writable.map((f) => [f, scalar.optional().describe(fields[f].description ?? f)])));

    if (allowed(cfg, e, "create") && adapter.create && writable.length) {
      server.registerTool(
        `create_${e.name}`,
        {
          title: `Vytvořit: ${e.title}`,
          description: `Vytvoří nový záznam (${e.title}). Zapsat lze jen pole: ${writable.join(", ")}.`,
          inputSchema: z.object({ data: dataSchema }),
          annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        },
        async ({ data }, c) => {
          if (!hasWriteScope(cfg, c.http?.authInfo)) return fail("Chybí oprávnění k zápisu.");
          const r = await adapter.create!(writableData(ctx, data as Rec));
          audit(cfg, c.http?.authInfo, `create_${e.name}`, data as Rec, "vytvořeno");
          return ok(project(r));
        },
      );
    }

    if (allowed(cfg, e, "update") && adapter.update && writable.length) {
      server.registerTool(
        `update_${e.name}`,
        {
          title: `Upravit: ${e.title}`,
          description: `Upraví existující záznam (${e.title}). Měnit lze jen pole: ${writable.join(", ")}.`,
          inputSchema: z.object({ id: z.string(), data: dataSchema }),
          // Přepis dat = destruktivní (původní hodnota se ztratí) → Claude si vyžádá potvrzení.
          annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        },
        async ({ id, data }, c) => {
          if (!hasWriteScope(cfg, c.http?.authInfo)) return fail("Chybí oprávnění k zápisu.");
          const r = await adapter.update!(id, writableData(ctx, data as Rec));
          audit(cfg, c.http?.authInfo, `update_${e.name}`, { id, ...(data as Rec) }, r ? "upraveno" : "nenalezeno");
          return r ? ok(project(r)) : fail(`Záznam ${id} nenalezen.`);
        },
      );
    }

    if (allowed(cfg, e, "delete") && adapter.delete) {
      server.registerTool(
        `delete_${e.name}`,
        {
          title: `Smazat: ${e.title}`,
          description: `NEVRATNĚ smaže záznam (${e.title}). Používej jen na výslovný pokyn uživatele.`,
          inputSchema: z.object({ id: z.string() }),
          annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        },
        async ({ id }, c) => {
          if (!hasWriteScope(cfg, c.http?.authInfo)) return fail("Chybí oprávnění k zápisu.");
          const done = await adapter.delete!(id);
          audit(cfg, c.http?.authInfo, `delete_${e.name}`, { id }, done ? "smazáno" : "nenalezeno");
          return done ? ok({ deleted: id }) : fail(`Záznam ${id} nenalezen.`);
        },
      );
    }
  }

  // Stejný přehled i jako resource (pro klienty, kteří resources čtou).
  server.registerResource("exposed-schema", "schema://exposed", { title: "Zpřístupněné schéma", mimeType: "application/json" }, async (uri) => ({
    contents: [
      {
        uri: uri.href,
        text: JSON.stringify(contexts.map(({ entity, fields }) => ({ entity: entity.name, fields: Object.fromEntries(Object.entries(fields).filter(([, r]) => r.visible !== "hide").map(([n, r]) => [n, r.visible])) }))),
      },
    ],
  }));

  return server;
}

type Query = import("./adapters.js").Query;

/** Připraví kontexty entit: adaptér + vyřešená pravidla polí (u "auto" ze vzorku dat). */
export type AdapterFactory = (entity: Entity) => Promise<Adapter>;
export async function prepareContexts(cfg: Config, createAdapter: AdapterFactory): Promise<Ctx[]> {
  return Promise.all(
    cfg.entities.map(async (entity) => {
      const adapter = await createAdapter(entity);
      // Vzorek dat potřebuje jen režim "auto" (rozpoznání podle obsahu). Zůstává v bráně, Claudovi se neposílá.
      // U SQL známe sloupce z katalogu, takže při ručním výběru polí není vzorek potřeba.
      const needSample = entity.fields === "auto" || !adapter.columnNames;
      const sample = needSample ? await adapter.list({ textFields: [], filters: {}, limit: 25 }).catch(() => []) : [];
      // Známé sloupce zdroje (SQL) – aby politika rozhodla i o polích, která ve vzorku nejsou.
      const known = adapter.columnNames?.() ?? [];
      const fields = resolveFields(entity, cfg, [...sample, Object.fromEntries(known.map((k) => [k, undefined]))]);
      // SQL: číst z databáze jen to, co Claude smí vidět.
      adapter.restrictColumns?.(Object.keys(fields).filter((f) => fields[f].visible !== "hide"));
      return { entity, adapter, fields };
    }),
  );
}
