# Spojovač na Cloudflare (zdarma, pořád online)

Spojovač napojí vaše data na Clauda **jen pro čtení**. Tato varianta běží na Cloudflare Workers:
zdarma, bez vlastního počítače a bez uspávání. Autor: **Havel demokracie**. Licence MIT.

> 💙💛 Spojovač je a zůstane zdarma. Pokud vám pomohl, podpořte Ukrajinu přes **Dárek pro Putina**
> (https://darekproputina.cz) – převodem na účet **319902444/0300**, zpráva pro příjemce **Havel demokracie**.

## Nasazení jedním tlačítkem

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/haveldemo/spojovac/tree/main/cloudflare)

1. Klikněte na tlačítko a přihlaste se ke Cloudflare (účet je zdarma) a ke GitHubu.
2. Cloudflare si zkopíruje Spojovač do vašeho GitHubu a **sám vytvoří databázi** s ukázkovými daty
   (olympijské plavání 1896–2016).
3. Do pole **MCP_URL_TOKEN** vložte dlouhý náhodný tajný klíč (min. 32 znaků – písmena, číslice, `-`, `_`).
   Nejjednodušší je nechat ho vygenerovat správcem hesel. **Klíč nikomu neposílejte.**
4. Klikněte na **Deploy**. Za 1–2 minuty Spojovač běží na adrese `https://spojovac.<váš-účet>.workers.dev`.

## Adresa pro Clauda

```
https://spojovac.<váš-účet>.workers.dev/mcp/<váš MCP_URL_TOKEN>
```

V Claudovi: **Nastavení → Konektory → Přidat vlastní konektor** → vložit adresu → přihlášení **bez přihlášení
(No sign-in)** → Přidat. V novém chatu zapněte konektor přes „+“ a zeptejte se:
*„Kolik olympijských medailí v plavání získali Australané v roce 2000?“*

> Adresa je jako heslo. Když unikne, změňte v Cloudflare (Worker → Settings → Variables and Secrets)
> hodnotu MCP_URL_TOKEN – stará adresa okamžitě přestane platit.

## Vlastní data místo ukázky

**Co Claude uvidí** určuje soubor `spojovac.config.yaml`. Nejjednodušší je požádat Clauda se skillem
„napojení aplikace na Clauda“ – projde kód vaší aplikace, zeptá se, co zpřístupnit, a soubor napíše.
Po úpravě souboru na GitHubu se Spojovač na Cloudflare **sám znovu nasadí**.

- **Databáze přímo v Cloudflare (D1):** data nahrajete jako novou migraci do složky `migrations/`
  (soubor `0002_moje_data.sql`), zdroj v konfiguraci: `{ type: sql, driver: d1, binding: DB, table: … }`.
- **Vlastní PostgreSQL aplikace:** v Cloudflare vytvořte **Hyperdrive** (zdarma) s připojením
  k databázi – **použijte databázový účet jen pro čtení** – a přidejte vazbu do `wrangler.jsonc`:
  `"hyperdrive": [{ "binding": "HYPERDRIVE", "id": "<id z Cloudflare>" }]`.
  Zdroj v konfiguraci: `{ type: sql, driver: postgres, url_env: HYPERDRIVE, table: … }`.
- MySQL/MariaDB zatím v Cloudflare variantě není – použijte serverovou variantu (Docker).

## Bezpečnost

- Claude nikdy nepíše SQL. Brána skládá jen dotaz `SELECT … WHERE … LIMIT` z názvů ověřených v databázi,
  hodnoty posílá jako parametry a **propustí jediný čtecí příkaz** – nic jiného do databáze nepošle.
- Čtou se jen sloupce, které Claude smí vidět. Hesla, rodná čísla, účty a zdravotní údaje jsou zamčené,
  e-maily a telefony maskované, osobní údaje se hlídají i ve volném textu.
- U PostgreSQL je navíc celé spojení v režimu jen pro čtení. D1 takový režim nemá – proto je hlavní ochranou
  pojistka „jen jeden SELECT“.
- Každý dotaz Clauda se zapíše do logu Workeru (bez hodnot – jen co se hledalo).

## Bezplatné limity Cloudflare

100 000 požadavků denně, 10 ms výpočetního času na požadavek (Spojovač potřebuje přibližně 3–5 ms),
databáze D1 do 5 GB. Na běžné používání s Claudem to bohatě stačí.

## Pro vývojáře

```bash
npm install
cp .dev.vars.example .dev.vars          # nastavte MCP_URL_TOKEN
npm run db:migrate:local && npm run dev  # http://127.0.0.1:8787/mcp/<token>
```
Sdílené jádro (pravidla, maskování, nástroje) je v `src/core/` – zdrojem je `../src`, kopíruje ho `./sync-core.sh`.

Zdroj ukázkových dat: datová sada „120 years of Olympic history“ (R. Griffin, sports-reference.com)
ve zpracování TidyTuesday – https://github.com/rfordatascience/tidytuesday/tree/main/data/2024/2024-08-06
