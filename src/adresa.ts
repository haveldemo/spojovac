// `npm run adresa` – vypíše adresu, kterou člověk vloží do Clauda (vytvoří tajný klíč, pokud chybí).
//   --nova   vytvoří nový klíč (stará adresa přestane platit)
import { randomBytes } from "node:crypto";
import { loadSecrets, readSecrets, writeSecrets } from "./paths.js";
import { claudeUrls } from "./wizard.js";

loadSecrets();
if (!readSecrets().MCP_URL_TOKEN || process.argv.includes("--nova")) writeSecrets({ MCP_URL_TOKEN: randomBytes(32).toString("base64url") });
const u = await claudeUrls();
if (u.claude) console.log(`\nAdresa pro Clauda (tajná – nesdílet):\n${u.claude}\n`);
else console.log(`\nVeřejná adresa zatím není (chybí tunel nebo PUBLIC_URL).\nMístní adresa pro test: ${u.local}\nPo zprovoznění tunelu spusť příkaz znovu.\n`);
console.log("V Claudovi: Nastavení → Konektory → Přidat vlastní konektor → vložit adresu → bez přihlášení (No sign-in).");
console.log("Pokud brána běží, nový klíč začne platit po kliknutí na „Uložit“ v průvodci nebo po restartu (docker compose restart brana).\n");
