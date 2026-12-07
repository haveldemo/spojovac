// Společná pravidla citlivosti pro průvodce, `npm run navrh` i výchozí konfiguraci.
import { classifyField } from "./classifier.js";

/** Pole s těmito názvy jsou ZAMČENÁ – Claude je nikdy neuvidí (ani když je někdo v konfiguraci povolí). */
export const DEFAULT_DENY = ["pass|heslo|token|secret|api_?key", "rodne_?cislo|birth_?number|ssn|iban|cislo_?uctu|account|card|karta|cvv", "zdravot|diagnoz|health|medical|nemoc"];
/** Osobní údaje – nejvýš maskovaně. */
export const DEFAULT_MASK = ["e_?mail", "telefon|phone|mobil", "adres|address|ulice"];
const denyRe = DEFAULT_DENY.map((p) => new RegExp(p, "i"));
const maskRe = DEFAULT_MASK.map((p) => new RegExp(p, "i"));

export type Level = "locked" | "personal" | "safe";
/** Posouzení sloupce podle názvu a vzorku hodnot (vzorek zůstává v bráně). */
export function judge(name: string, values: unknown[]): { level: Level; reason: string } {
  const c = classifyField(name, values);
  if (denyRe.some((r) => r.test(name)) || c.kind === "secret") return { level: "locked", reason: c.kind === "secret" ? c.reason : "citlivý název" };
  if (maskRe.some((r) => r.test(name)) || c.kind === "pii") return { level: "personal", reason: c.kind === "pii" ? c.reason : "osobní údaj" };
  return { level: "safe", reason: "" };
}
