// Kde brána hledá nastavení a tajné údaje.
//   CONFIG_DIR/expose.config.yaml – CO Claude vidí (bez hesel, lze sdílet a verzovat)
//   CONFIG_DIR/secrets.env        – hesla k databázi a tajná adresa (práva 600, nikdy do gitu)
//   DATA_DIR                      – soubory (SQLite, CSV, JSON), které průvodce smí nabídnout
import { existsSync, readFileSync, writeFileSync, chmodSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";

const dir = resolve(process.env.CONFIG_DIR ?? ".");
export const paths = {
  dir,
  config: resolve(process.env.EXPOSE_CONFIG ?? join(dir, "expose.config.yaml")),
  secrets: join(dir, "secrets.env"),
  data: resolve(process.env.DATA_DIR ?? "data"),
};

const SECRET_KEY = /^[A-Z][A-Z0-9_]{1,60}$/;

export function readSecrets(): Record<string, string> {
  if (!existsSync(paths.secrets)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(paths.secrets, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].startsWith('"') ? JSON.parse(m[2]) : m[2];
  }
  return out;
}

/** Načte secrets.env do prostředí (proměnné nastavené zvenku mají přednost). */
export function loadSecrets() {
  for (const [k, v] of Object.entries(readSecrets())) if (!process.env[k] || process.env.__SECRETS_FROM_FILE?.includes(`,${k},`)) {
    process.env[k] = v;
    process.env.__SECRETS_FROM_FILE = (process.env.__SECRETS_FROM_FILE ?? ",") + k + ",";
  }
}

/** Atomicky zapíše tajné údaje s právy jen pro vlastníka. */
export function writeSecrets(update: Record<string, string>) {
  const cur = { ...readSecrets(), ...update };
  for (const k of Object.keys(cur)) if (!SECRET_KEY.test(k)) throw new Error("Neplatný název proměnné.");
  const text = "# Tajné údaje brány – NESDÍLET, nedávat do gitu.\n" + Object.entries(cur).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join("\n") + "\n";
  const tmp = paths.secrets + ".tmp";
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, paths.secrets);
  loadSecrets();
}
