// Automatické rozpoznání citlivosti polí – podle názvu pole i podle obsahu hodnot.
// Používá se (1) za běhu pro entity s `fields: auto`, (2) v `npm run discover` pro návrh konfigurace,
// (3) jako poslední pojistka i u ručně povolených polí (detekce PII v hodnotách).

export type Sensitivity = "secret" | "pii" | "safe";

// Tajné / zvláštní kategorie (GDPR čl. 9) → nikdy neukazovat.
const SECRET_NAME =
  /(pass(word|wd)?|heslo|token|secret|api_?key|private|rodne_?cislo|birth_?number|ssn|iban|account_?(no|number)|cislo_?uctu|card|karta|cvv|^pin$|passport|cislo_?op|zdravot|health|diagnoz|medical|nemoc|salary|plat$|mzda)/i;
// Osobní údaje → maskovat.
const PII_NAME =
  /(e_?mail|phone|telefon|mobil|adres|address|ulice|street|psc|zip|birth|narozen|^ip(_|$)|gps|^lat|^lng|^lon|location|poloha)/i;

const DETECTORS: Array<{ kind: Sensitivity; label: string; re: RegExp }> = [
  { kind: "secret", label: "rodné číslo", re: /\b\d{2}[0156]\d[0-3]\d\/?\d{3,4}\b/ },
  { kind: "secret", label: "IBAN", re: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}\b/ },
  { kind: "secret", label: "JWT/token", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./ },
  { kind: "secret", label: "API klíč", re: /\b(sk|pk|ghp|xox[bp])[-_][A-Za-z0-9]{16,}\b/ },
  { kind: "pii", label: "e-mail", re: /[\w.+-]+@[\w-]+\.[\w.-]+/ },
  { kind: "pii", label: "telefon", re: /(?:\+|00)\d{3}[\s-]?\d{3}[\s-]?\d{3}[\s-]?\d{3}|\b\d{3}\s\d{3}\s\d{3}\b/ },
];

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

export function detectValue(value: unknown): { kind: Sensitivity; label: string } | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const s = String(value);
  for (const d of DETECTORS) if (d.re.test(s)) return { kind: d.kind, label: d.label };
  const digits = s.replace(/[\s-]/g, "");
  if (/^\d{13,19}$/.test(digits) && luhn(digits)) return { kind: "secret", label: "platební karta" };
  return null;
}

export function classifyName(name: string): Sensitivity {
  if (SECRET_NAME.test(name)) return "secret";
  if (PII_NAME.test(name)) return "pii";
  return "safe";
}

/** Klasifikace pole podle názvu + vzorku hodnot. Vrací nejpřísnější nalezenou kategorii a důvod. */
export function classifyField(name: string, samples: unknown[]): { kind: Sensitivity; reason: string } {
  const byName = classifyName(name);
  if (byName === "secret") return { kind: "secret", reason: "název pole" };
  let found: { kind: Sensitivity; label: string } | null = null;
  for (const v of samples) {
    const hit = detectValue(v);
    if (hit && (!found || hit.kind === "secret")) found = hit;
    if (found?.kind === "secret") break;
  }
  if (found) return { kind: found.kind, reason: `obsah: ${found.label}` };
  if (byName === "pii") return { kind: "pii", reason: "název pole" };
  // Vnořené objekty a pole se v režimu auto neukazují – nejde je spolehlivě zkontrolovat.
  if (samples.some((v) => v !== null && typeof v === "object")) return { kind: "secret", reason: "vnořená struktura" };
  return { kind: "safe", reason: "bez nálezu" };
}

/** Maskování: zachová tvar hodnoty, skryje obsah. */
export function mask(value: unknown): string {
  const s = String(value ?? "");
  if (s.includes("@")) {
    const [u, d] = s.split("@");
    return `${u.slice(0, 1)}***@${d.slice(0, 1)}***${d.slice(d.lastIndexOf("."))}`;
  }
  if (s.length <= 4) return "***";
  return `${"*".repeat(Math.max(3, s.length - 3))}${s.slice(-3)}`;
}
