// `npm run discover` – automaticky prozkoumá aplikaci a NAVRHNE expose.config.yaml.
// Člověk návrh zkontroluje a teprve pak nasadí. (Rozpoznání je asistent, ne rozhodčí.)
//
//   npm run discover -- --json data/demo.json#athletes --name sportovci
//   npm run discover -- --url https://app.example.com/api/athletes --name sportovci
//   npm run discover -- --openapi openapi.json
import { readFileSync, writeFileSync } from "node:fs";
import { stringify } from "yaml";
import { classifyField, classifyName } from "./classifier.js";

const args = Object.fromEntries(
  process.argv.slice(2).reduce<string[][]>((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);

type Proposal = { name: string; source: unknown; fields: Record<string, unknown> };

function proposeFromSample(name: string, rows: Record<string, unknown>[], source: unknown): Proposal {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const fields: Record<string, unknown> = {};
  for (const k of keys) {
    const c = classifyField(k, rows.map((r) => r[k]).filter((v) => v != null));
    const isId = /^(id|uuid|_id)$/i.test(k);
    const distinct = new Set(rows.map((r) => String(r[k]))).size;
    fields[k] = {
      visible: c.kind === "secret" ? "hide" : c.kind === "pii" ? "mask" : "show",
      description: `TODO popis (${c.kind}: ${c.reason})`,
      searchable: c.kind === "safe" && !isId && typeof rows[0]?.[k] === "string" && distinct > rows.length / 2,
      filterable: c.kind === "safe" && !isId && distinct <= Math.max(3, rows.length / 3), // málo hodnot = kategorie
      writable: false,
    };
  }
  return { name, source, fields };
}

async function main() {
  const proposals: Proposal[] = [];
  if (args.json) {
    const [file, key] = args.json.split("#");
    const data = JSON.parse(readFileSync(file, "utf8"));
    proposals.push(proposeFromSample(args.name ?? key ?? "zaznamy", key ? data[key] : data, { type: "json", path: args.json }));
  } else if (args.url) {
    const res = await fetch(args.url, { headers: args.token ? { authorization: `Bearer ${args.token}` } : {} });
    const data = await res.json();
    const rows = Array.isArray(data) ? data : (Object.values(data).find(Array.isArray) as Record<string, unknown>[]);
    const u = new URL(args.url);
    proposals.push(proposeFromSample(args.name ?? "zaznamy", rows.slice(0, 50), { type: "rest", base_url: u.origin, list_path: u.pathname, get_path: `${u.pathname}/{id}` }));
  } else if (args.openapi) {
    const spec = JSON.parse(readFileSync(args.openapi, "utf8"));
    for (const [schemaName, schema] of Object.entries<any>(spec.components?.schemas ?? {})) {
      const fields: Record<string, unknown> = {};
      for (const [prop, def] of Object.entries<any>(schema.properties ?? {})) {
        const kind = classifyName(prop);
        fields[prop] = { visible: kind === "secret" ? "hide" : kind === "pii" ? "mask" : "show", description: def.description ?? `TODO (${kind})`, searchable: false, filterable: !!def.enum, writable: false };
      }
      proposals.push({ name: schemaName.toLowerCase().replace(/[^a-z0-9_]/g, "_"), source: { type: "rest", base_url: spec.servers?.[0]?.url ?? "https://TODO", list_path: "/TODO" }, fields });
    }
  } else {
    console.error("Použití: --json soubor#klic | --url https://... [--token X] | --openapi spec.json  [--name entita]");
    process.exit(1);
  }

  const config = {
    server: { name: "moje-aplikace", title: "TODO název", version: "1.0.0", level: 1, instructions: "TODO: kdy a jak má Claude nástroje používat" },
    auth: { mode: "api_key" },
    policy: { default_visibility: "hide", pii_detection: "mask" },
    entities: proposals.map((p) => ({ name: p.name, title: p.name, description: "TODO: co entita obsahuje", source: p.source, fields: p.fields, operations: ["search", "get"] })),
  };
  const out = args.out ?? "expose.config.proposed.yaml";
  writeFileSync(out, "# NÁVRH vygenerovaný automaticky – ZKONTROLUJ každé pole před nasazením!\n" + stringify(config));
  for (const p of proposals) {
    console.log(`\n${p.name}:`);
    for (const [f, r] of Object.entries<any>(p.fields)) console.log(`  ${r.visible.padEnd(5)} ${f.padEnd(22)} ${r.description}`);
  }
  console.log(`\n→ zapsáno do ${out}`);
}
main();
