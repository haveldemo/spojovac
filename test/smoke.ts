// Kouřový test: spustí server, připojí se skutečným MCP klientem (spec 2026-07-28)
// a ověří, že citlivá data neprojdou a úrovně fungují.
import { spawn } from "node:child_process";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const KEY = "test-key-123";
const PORT = "3311";
const srv = spawn("npx", ["tsx", "src/server.ts"], { env: { ...process.env, MCP_API_KEY: KEY, PORT, WIZARD: "off" }, stdio: ["ignore", "inherit", "pipe"], detached: true });
let log = "";
srv.stderr.on("data", (d) => (log += d));
await new Promise((r) => setTimeout(r, 2500));

const url = new URL(`http://localhost:${PORT}/mcp`);
let failures = 0;
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? "✅" : "❌"} ${name}`);
  if (!cond) failures++;
};

try {
  // 1) Bez klíče → 401
  const r401 = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  check("bez API klíče vrací 401", r401.status === 401);

  // 2) Klient s klíčem, moderní protokol
  const client = new Client({ name: "smoke", version: "1.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { "x-api-key": KEY } } }));
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  console.log("   nástroje:", names.join(", "));
  check("každý nástroj má title + readOnly/destructive hint", tools.every((t) => t.title && (t.annotations?.readOnlyHint !== undefined || t.annotations?.destructiveHint !== undefined)));
  check("úroveň 2: update_sportovci existuje", names.includes("update_sportovci"));
  check("úroveň 2: delete_* NEexistuje", !names.some((n) => n.startsWith("delete_")));
  check("fields:auto → žádný zápis do tréninků", !names.includes("update_treninky"));

  const s = (await client.callTool({ name: "search_sportovci", arguments: { filters: { sport: "plavání" } } })) as any;
  const txt = s.content[0].text as string;
  console.log("   ukázka:", JSON.stringify(s.structuredContent.items[0]));
  check("filtr vrací 2 plavce", s.structuredContent.count === 2);
  check("rodné číslo nikdy neprojde", !/rodne_cislo|985512/.test(txt));
  check("zdravotní údaj neprojde", !/zdravotni|astma/.test(txt));
  check("telefon skrytý", !/731 222 111/.test(txt));
  check("e-mail maskovaný", txt.includes("p***@e***.cz"));

  const t = (await client.callTool({ name: "search_treninky", arguments: {} })) as any;
  const ttxt = t.content[0].text as string;
  check("auto režim: telefon v poznámce zamaskován", !ttxt.includes("731 000 999"));
  check("auto režim: běžná data viditelná (objem_km)", ttxt.includes("objem_km"));

  const u = (await client.callTool({ name: "update_sportovci", arguments: { id: "a1", data: { osobni_rekord: "2:07.90 (200 VZ)" } } })) as any;
  check("update povoleného pole funguje", u.structuredContent?.osobni_rekord === "2:07.90 (200 VZ)");
  const bad = (await client.callTool({ name: "update_sportovci", arguments: { id: "a1", data: { jmeno: "Hacker" } } })) as any;
  check("zápis do nepovoleného pole odmítnut", bad.isError === true || bad.structuredContent?.jmeno !== "Hacker");

  const d = (await client.callTool({ name: "describe_exposed_data", arguments: {} })) as any;
  check("describe_exposed_data hlásí skrytá pole", d.structuredContent.entities[0].hidden_fields_count >= 2);
  await client.close();
  check("audit log neobsahuje hodnoty", log.includes('"tool":"search_sportovci"') && !log.includes("plavání"));
} catch (e) {
  console.error("Test spadl:", e);
  failures++;
} finally {
  try { process.kill(-srv.pid!); } catch {}
}
console.log(failures ? `\n${failures} kontrol selhalo` : "\nVšechny kontroly prošly.");
process.exit(failures ? 1 : 0);
