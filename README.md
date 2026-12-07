# Spojovač (MCP brána) – univerzální napojení aplikace na Clauda

## Zdarma – a prosba o podporu Ukrajiny 💙💛

Spojovač je a zůstane **zdarma**, s otevřeným kódem (licence MIT). Můžete ho používat, upravovat i šířit.
Autor z něj nic nemá a nic nevydělává.

Pokud vám pomohl, podpořte prosím Ukrajinu přes iniciativu **Dárek pro Putina: https://darekproputina.cz**.
Převodem: účet **319902444/0300**, do zprávy pro příjemce napište **Havel demokracie**. Je to dobrovolné,
Bankovní aplikací lze naskenovat i QR kód v průvodci. Spojovač funguje stejně i bez daru.

Šablona MCP serveru (specifikace **MCP 2026-07-28**, oficiální TypeScript SDK v2), kterou lze připojit k libovolné aplikaci.
Co Claude z aplikace **vidí** a co v ní smí **dělat**, určuje jeden soubor: `expose.config.yaml`.

> **Neprogramátor?** Čti [NAVOD.md](NAVOD.md): instalace jedním příkazem, klikací průvodce a adresa pro Clauda.
> **Nastavení přes Clauda:** skill [`skill/napojeni-aplikace-na-clauda`](skill/napojeni-aplikace-na-clauda/SKILL.md) – Claude projde kód aplikace a v chatu se zeptá, co zpřístupnit.

## Online zdarma: Cloudflare Workers

Složka [`cloudflare/`](cloudflare/README.md): nasazení tlačítkem „Deploy to Cloudflare“, data v D1 nebo vlastní
PostgreSQL přes Hyperdrive, stejné jádro a stejná bezpečnostní pravidla. Bez uspávání, 100 000 požadavků denně zdarma.

## Instalace jedním příkazem (Docker)

```bash
docker compose up -d --build     # brána + bezplatný HTTPS tunel; průvodce na http://localhost:8081
```

## Rychlý start pro vývoj

```bash
npm install
cp .env.example .env            # nastav MCP_API_KEY
npm test                        # 16 kontrol základu (bezpečnost, úrovně, maskování)
npm run test:db                 # databáze + průvodce (SQLite; s PG_URL / MYSQL_URL i PostgreSQL a MySQL)
MCP_API_KEY=tajny-klic npm run dev   # server běží na http://localhost:3000/mcp
```

## Napojení vlastní aplikace

1. **Návrh konfigurace automaticky** – server prozkoumá data a navrhne, co ukázat / maskovat / skrýt:
   ```bash
   npm run discover -- --url https://api.mojeapp.cz/v1/athletes --token XYZ --name sportovci
   # nebo: --json soubor.json#klic   nebo: --openapi openapi.json
   ```
2. **Zkontroluj návrh** (`expose.config.proposed.yaml`), doplň popisy, rozhodni o zápisu → přejmenuj na `expose.config.yaml`.
3. **Zdroj dat**: `sql` (PostgreSQL/MySQL/SQLite, jen čtení), `csv`, `json`, `rest` (jakékoli HTTP API) nebo vlastní adaptér v `src/adapters.ts`.
   Návrh z databáze: `npm run navrh -- --sqlite data/plavani.db` (nebo `--postgres` / `--mysql` s `DB_URL`).
   Co Claude opravdu uvidí: `npm run zkontroluj`. Adresa pro Clauda: `npm run adresa`.
4. **Nasaď na veřejné HTTPS** (Cloud Run, Fly.io, Railway, Render, VPS + Caddy). Claude se připojuje z cloudu Anthropicu (rozsah 160.79.104.0/21), localhost nestačí.
5. **V Claudovi**: Customize → Connectors → Add custom connector → URL. Pro `auth.mode: url_token` je tajný klíč součástí adresy (`https://…/mcp/<klíč>`) a přihlášení se nastaví na *No sign-in* – funguje ve všech plánech. Hlavičky (`api_key`) Claude zatím podporuje jen u části organizací (beta).

## Databáze (jen pro čtení)

```yaml
source: { type: sql, driver: postgres, url_env: DB_URL, table: vysledky_prehled }   # heslo jen v proměnné prostředí
```
- Claude nikdy nepíše SQL: brána skládá `SELECT … WHERE … LIMIT` z katalogu databáze, hodnoty jen jako parametry.
- SELECT obsahuje jen pole, která Claude smí vidět – skryté sloupce databázi neopustí.
- Spojení je jen pro čtení na dvou úrovních: brána propustí jen čtecí dotaz (SELECT) a databáze je přepnutá do režimu čtení (SQLite `readOnly`+`query_only`, PostgreSQL `default_transaction_read_only`, MySQL `START TRANSACTION READ ONLY`), vše s časovým limitem. U MySQL/MariaDB režim čtení nezastaví změny struktury (DROP/ALTER), proto tam **vždy použij databázový účet jen pro čtení**.
- Spojení více tabulek: vytvoř v databázi pohled (VIEW) a zpřístupni ho jako tabulku.
- `sql` a `csv` povolují jen operace `search` a `get`.

## Jak se rozhoduje, co Claude uvidí (pořadí priorit)

1. `policy.deny_field_patterns` → vždy skryto (nelze přebít)
2. `policy.mask_field_patterns` → minimálně maskováno
3. pravidlo pole v `entities[].fields`
4. `fields: auto` → klasifikátor (tajné = skrýt, osobní = maskovat, ostatní = ukázat)
5. `policy.default_visibility` (výchozí `hide` – co není povoleno, není vidět)

Navíc `pii_detection` kontroluje **hodnoty** i v povolených polích (e-mail, telefon, rodné číslo, IBAN, platební karta, tokeny).

## Úrovně

| Úroveň | Co umožní | Autentizace |
|---|---|---|
| L0 | čtení veřejných dat | žádná |
| L1 (průvodce) | čtení dat | tajná adresa (`url_token`), API klíč nebo OAuth |
| L1 | čtení dat uživatele | API klíč nebo OAuth (povinně) |
| L2 | + vytváření a úpravy povolených polí | OAuth doporučen |
| L3 | + mazání a nevratné akce | OAuth + `write_scope` |

## Struktura

```
expose.config.yaml   ← CO se zpřístupní (měníš pro každou aplikaci)
src/adapters.ts      ← ODKUD data jsou (json, csv, rest, sql)
src/sql.ts           ← databáze jen pro čtení (SQLite / PostgreSQL / MySQL)
src/wizard.ts, ui/   ← průvodce v prohlížeči (jen localhost)
src/rules.ts         ← co je zamčené / osobní
src/navrh.ts, zkontroluj.ts, adresa.ts ← nástroje pro nastavení (i pro Clauda)
skill/               ← skill pro Clauda: napojení aplikace přímo v chatu
ukazka/              ← ukázková databáze plaveckých výsledků (generátor + SQL)
src/policy.ts        ← filtrování, maskování, limity (neměnit)
src/classifier.ts    ← automatické rozpoznání citlivých polí
src/tools.ts         ← generátor MCP nástrojů s anotacemi
src/auth.ts          ← none / api_key / oauth (JWT + JWKS)
src/server.ts        ← HTTP, bezstavový Streamable HTTP endpoint /mcp
src/discover.ts      ← CLI pro automatický návrh konfigurace
test/smoke.ts        ← end-to-end test se skutečným MCP klientem
test/databaze.ts     ← test databází, injection, read-only a průvodce
test/cloudflare.ts   ← test Cloudflare verze (proti `wrangler dev`)
cloudflare/          ← varianta pro Cloudflare Workers (D1 / Hyperdrive)
```
