// `npm run zkontroluj` – ukáže PŘESNĚ to, co uvidí Claude: pole, maskování a jeden ukázkový záznam
// prošlý stejnými filtry jako za provozu. Spusť po každé změně expose.config.yaml.
import { loadConfig } from "./config-file.js";
import { prepareContexts } from "./tools.js";
import { createAdapter } from "./adapters.js";
import { projectRecord } from "./policy.js";
import { paths, loadSecrets } from "./paths.js";

loadSecrets();
const cfg = loadConfig(paths.config);
const contexts = await prepareContexts(cfg, createAdapter);
console.log(`\n${cfg.server.title} · úroveň L${cfg.server.level} · přihlášení: ${cfg.auth.mode}`);
for (const { entity, adapter, fields } of contexts) {
  const ops = entity.operations.join(", ");
  console.log(`\n■ ${entity.title} (${entity.name}) – operace: ${ops}`);
  for (const [n, r] of Object.entries(fields)) {
    const icon = r.visible === "show" ? "✅ vidí      " : r.visible === "mask" ? "🎭 maskovaně " : "🔒 skryto   ";
    const extra = [r.searchable && "hledání", r.filterable && "filtr"].filter(Boolean).join(", ");
    console.log(`   ${icon} ${n}${extra ? `  [${extra}]` : ""}${r.visible === "hide" ? `  (${r.reason})` : ""}`);
  }
  try {
    const [row] = await adapter.list({ textFields: [], filters: {}, limit: 1 });
    console.log(`   Ukázka, jak záznam uvidí Claude:\n   ${row ? JSON.stringify(projectRecord(row, fields, cfg)) : "(zdroj je prázdný)"}`);
  } catch (e) {
    console.log(`   ⚠ Čtení selhalo: ${(e as Error).message}`);
    process.exitCode = 1;
  }
  await (adapter as { close?: () => Promise<void> }).close?.();
}
console.log("");
