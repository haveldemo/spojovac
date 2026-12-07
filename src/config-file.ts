// Načtení konfigurace ze souboru (jen serverová varianta; Cloudflare dostává text přímo).
import { readFileSync } from "node:fs";
import { parseConfig, type Config } from "./config.js";

export function loadConfig(path = process.env.EXPOSE_CONFIG ?? "expose.config.yaml"): Config {
  return parseConfig(readFileSync(path, "utf8"));
}
