// Načtení a validace souboru expose.config.yaml – "smlouva" o tom, co aplikace ukazuje Claudovi.
import { parse } from "yaml";
import { z } from "zod";

/** Viditelnost pole: show = Claude vidí hodnotu, mask = vidí zamaskovanou, hide = pole vůbec neexistuje. */
export const Visibility = z.enum(["show", "mask", "hide"]);
export type Visibility = z.infer<typeof Visibility>;

export const Operation = z.enum(["search", "get", "create", "update", "delete"]);
export type Operation = z.infer<typeof Operation>;

/** Minimální úroveň serveru, kterou operace vyžaduje (viz dokumentace: úrovně L0–L3). */
export const OPERATION_LEVEL: Record<Operation, number> = {
  search: 0,
  get: 0,
  create: 2,
  update: 2,
  delete: 3,
};

const FieldRule = z.object({
  visible: Visibility.default("show"),
  description: z.string().optional(),
  searchable: z.boolean().default(false), // fulltext v parametru "query"
  filterable: z.boolean().default(false), // přesná shoda v "filters"
  writable: z.boolean().default(false), // smí Claude zapisovat (create/update)
});
export type FieldRule = z.infer<typeof FieldRule>;

const JsonSource = z.object({
  type: z.literal("json"),
  path: z.string(), // "data/demo.json#athletes"
});
const CsvSource = z.object({
  type: z.literal("csv"),
  path: z.string(), // "data/vysledky.csv"
  delimiter: z.string().length(1).optional(), // výchozí: rozpozná se ( , nebo ; )
});
/** Databáze – VŽDY jen pro čtení. Přihlašovací údaje nikdy v YAML, jen v proměnné prostředí. */
const SqlSource = z.object({
  type: z.literal("sql"),
  driver: z.enum(["sqlite", "postgres", "mysql", "d1"]),
  binding: z.string().default("DB"), // d1: název vazby databáze v Cloudflare (wrangler)
  path: z.string().optional(), // sqlite: cesta k souboru
  url_env: z.string().default("DB_URL"), // postgres/mysql: název proměnné s připojovacím řetězcem
  table: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}(\.[A-Za-z_][A-Za-z0-9_]{0,62})?$/, "neplatný název tabulky"),
  order_by: z.string().optional(), // výchozí: id_field
  timeout_ms: z.number().int().min(100).max(30000).default(5000),
});
const RestSource = z.object({
  type: z.literal("rest"),
  base_url: z.string().url(),
  list_path: z.string(), // "/api/athletes"
  get_path: z.string().optional(), // "/api/athletes/{id}"
  create_path: z.string().optional(),
  update_path: z.string().optional(),
  delete_path: z.string().optional(),
  items_key: z.string().optional(), // když API vrací { data: [...] }
  query_param: z.string().default("q"),
  limit_param: z.string().default("limit"),
  headers_from_env: z.record(z.string(), z.string()).default({}), // { Authorization: "APP_TOKEN" }
});

const Entity = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/, "jen malá písmena, čísla a _"),
  title: z.string(),
  description: z.string(),
  id_field: z.string().default("id"),
  source: z.discriminatedUnion("type", [JsonSource, CsvSource, SqlSource, RestSource]),
  /** "auto" = server pole rozpozná sám (bezpečně), jinak explicitní seznam pravidel. */
  fields: z.union([z.literal("auto"), z.record(z.string(), FieldRule)]),
  operations: z.array(Operation).default(["search", "get"]),
  max_items: z.number().int().positive().optional(),
});
export type Entity = z.infer<typeof Entity>;
export type RestSourceT = z.infer<typeof RestSource>;
export type SqlSourceT = z.infer<typeof SqlSource>;
export type CsvSourceT = z.infer<typeof CsvSource>;

const Config = z.object({
  server: z.object({
    name: z.string(),
    title: z.string(),
    version: z.string().default("1.0.0"),
    instructions: z.string().optional(),
    level: z.number().int().min(0).max(3),
    public_url: z.string().url().optional(),
  }),
  auth: z
    .object({
      mode: z.enum(["none", "url_token", "api_key", "oauth"]).default("none"),
      // url_token: tajný klíč je součástí adresy (…/mcp/<klíč>) – funguje v každém Claudovi bez nastavování hlaviček
      url_token_env: z.string().default("MCP_URL_TOKEN"),
      // volitelně: přijímat jen požadavky z rozsahů IP (např. Anthropic 160.79.104.0/21); za tunelem/proxy nutné trust_proxy
      allowed_ips: z.array(z.string()).default([]),
      trust_proxy: z.boolean().default(false),
      api_key_header: z.string().default("x-api-key"),
      api_key_env: z.string().default("MCP_API_KEY"),
      oauth: z
        .object({
          issuer: z.string().url(),
          jwks_uri: z.string().url(),
          audience: z.string(),
          scopes: z.array(z.string()).default([]),
          write_scope: z.string().optional(), // scope nutný pro zápis (L2+)
        })
        .optional(),
    })
    .prefault({}),
  policy: z
    .object({
      default_visibility: Visibility.default("hide"),
      deny_field_patterns: z.array(z.string()).default([]),
      mask_field_patterns: z.array(z.string()).default([]),
      pii_detection: z.enum(["off", "mask", "hide"]).default("mask"),
      max_items: z.number().int().positive().default(50),
      max_response_chars: z.number().int().positive().default(20000),
      audit_log: z.boolean().default(true),
    })
    .prefault({}),
  entities: z.array(Entity).min(1),
});
export type Config = z.infer<typeof Config>;

/** Načte a ověří konfiguraci z textu YAML (bez přístupu k disku – funguje i v Cloudflare Workers). */
export function parseConfig(text: string): Config {
  const raw = parse(text);
  const cfg = Config.parse(raw);

  // Bezpečnostní pojistky, které nejdou vypnout konfigurací.
  if (cfg.server.level >= 1 && cfg.auth.mode === "none") {
    throw new Error(
      `Úroveň ${cfg.server.level} (data uživatele / zápis) vyžaduje autentizaci. Nastav auth.mode na api_key nebo oauth.`,
    );
  }
  if (cfg.auth.mode === "oauth" && !cfg.auth.oauth) throw new Error("auth.mode=oauth vyžaduje sekci auth.oauth");
  if (cfg.auth.mode === "oauth" && !cfg.server.public_url) throw new Error("OAuth vyžaduje server.public_url");
  for (const e of cfg.entities) {
    for (const op of e.operations) {
      if (OPERATION_LEVEL[op] > cfg.server.level) {
        console.error(
          `[config] Entita "${e.name}": operace "${op}" vyžaduje úroveň ${OPERATION_LEVEL[op]}, server má ${cfg.server.level} → operace se NEZPŘÍSTUPNÍ.`,
        );
      }
    }
    if (e.fields === "auto" && e.operations.some((o) => o === "create" || o === "update")) {
      throw new Error(`Entita "${e.name}": zápis není povolen v režimu fields: auto. Pole pro zápis musí člověk vyjmenovat.`);
    }
  }
  for (const e of cfg.entities) {
    if ((e.source.type === "sql" || e.source.type === "csv") && e.operations.some((o) => o !== "search" && o !== "get")) {
      throw new Error(`Entita "${e.name}": zdroj ${e.source.type} je jen pro čtení – povolené operace jsou search a get.`);
    }
    if (e.source.type === "sql" && e.source.driver === "sqlite" && !e.source.path) throw new Error(`Entita "${e.name}": sqlite vyžaduje source.path`);
  }
  return cfg;
}

/** Konfigurace z textu (pro průvodce – validace před uložením). */
export function parseConfigText(text: string, label = "(průvodce)"): Config {
  try {
    return parseConfig(text);
  } catch (e) {
    throw new Error(`${label}: ${(e as Error).message}`);
  }
}
