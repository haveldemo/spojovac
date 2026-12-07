// Politika expozice: z konfigurace + klasifikátoru vyrobí finální pravidla polí
// a každý záznam před odesláním Claudovi "propustí" přes tato pravidla.
import { classifyField, detectValue, mask } from "./classifier.js";
import type { Config, Entity, FieldRule, Visibility } from "./config.js";

export type Rec = Record<string, unknown>;
export type ResolvedFields = Record<string, FieldRule & { reason: string }>;

const toRegexes = (patterns: string[]) => patterns.map((p) => new RegExp(p, "i"));

/**
 * Vrátí pravidla pro všechna pole entity.
 * Pořadí priorit (od nejsilnější):
 *   1. policy.deny_field_patterns  → vždy hide (nelze přebít)
 *   2. policy.mask_field_patterns  → minimálně mask
 *   3. explicitní pravidlo v entities[].fields
 *   4. fields: auto → klasifikátor (secret=hide, pii=mask, safe=show)
 *   5. policy.default_visibility (pole, o kterých konfigurace mlčí; výchozí hide)
 */
export function resolveFields(entity: Entity, cfg: Config, sample: Rec[]): ResolvedFields {
  const deny = toRegexes(cfg.policy.deny_field_patterns);
  const maskP = toRegexes(cfg.policy.mask_field_patterns);
  const names = new Set<string>(sample.flatMap((r) => Object.keys(r)));
  if (entity.fields !== "auto") Object.keys(entity.fields).forEach((n) => names.add(n));

  const out: ResolvedFields = {};
  for (const name of names) {
    let rule: FieldRule & { reason: string };
    if (entity.fields === "auto") {
      const c = classifyField(name, sample.map((r) => r[name]).filter((v) => v != null));
      const visible: Visibility = c.kind === "secret" ? "hide" : c.kind === "pii" ? "mask" : "show";
      rule = { visible, searchable: c.kind === "safe", filterable: false, writable: false, reason: `auto (${c.reason})` };
    } else if (entity.fields[name]) {
      rule = { ...entity.fields[name], reason: "konfigurace" };
    } else {
      rule = { visible: cfg.policy.default_visibility, searchable: false, filterable: false, writable: false, reason: "výchozí politika" };
    }
    if (name === entity.id_field && rule.visible === "hide" && entity.fields === "auto") {
      rule = { ...rule, visible: "show", reason: "identifikátor" };
    }
    if (maskP.some((r) => r.test(name)) && rule.visible === "show") rule = { ...rule, visible: "mask", writable: false, reason: "policy.mask" };
    if (deny.some((r) => r.test(name))) rule = { ...rule, visible: "hide", searchable: false, filterable: false, writable: false, reason: "policy.deny" };
    // Pole, které Claude nevidí, nesmí ani hledat/filtrovat (jinak by šlo hodnotu "uhádnout").
    if (rule.visible !== "show") rule = { ...rule, searchable: false, filterable: false };
    out[name] = rule;
  }
  return out;
}

/** Propustí jeden záznam: jen povolená pole, maskování, detekce PII v hodnotách. */
export function projectRecord(rec: Rec, fields: ResolvedFields, cfg: Config): Rec {
  const out: Rec = {};
  for (const [name, rule] of Object.entries(fields)) {
    if (!(name in rec) || rule.visible === "hide") continue;
    let v = rec[name];
    if (rule.visible === "mask") v = v == null ? v : mask(v);
    else if (cfg.policy.pii_detection !== "off" && (typeof v === "string" || typeof v === "number")) {
      const hit = detectValue(v);
      if (hit?.kind === "secret") continue; // tajemství v "bezpečném" poli → pryč
      if (hit?.kind === "pii") {
        if (cfg.policy.pii_detection === "hide") continue;
        v = String(v).replace(/[\w.+-]+@[\w-]+\.[\w.-]+|(?:\+|00)?[\d\s-]{9,}/g, (m) => mask(m));
      }
    }
    out[name] = v;
  }
  return out;
}

/** Zkrátí výsledek tak, aby se vešel do limitu znaků (velké výstupy Claudovi škodí). */
export function fitToBudget(items: Rec[], maxChars: number): { items: Rec[]; truncated: boolean } {
  let list = items;
  while (list.length > 1 && JSON.stringify(list).length > maxChars) list = list.slice(0, Math.ceil(list.length / 2));
  return { items: list, truncated: list.length < items.length };
}
