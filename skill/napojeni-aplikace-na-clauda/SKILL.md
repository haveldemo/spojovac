---
name: napojeni-aplikace-na-clauda
description: Napojí aplikaci nebo web uživatele (kód + databáze/soubory) na Clauda přes MCP bránu jen pro čtení. Claude projde kód, najde data, v chatu se zeptá, co zpřístupnit, a dovede uživatele k adrese pro vložení do Clauda.
---

# Napojení aplikace na Clauda (MCP brána)

Uživatel má aplikaci nebo web v kódu a chce, aby Claude mohl číst jeho data. Ty uděláš technickou práci,
uživatel jen v chatu rozhoduje, **co** Claude uvidí. Brána (`mcp-brana`) je zdarma, běží v Dockeru,
je **jen pro čtení** a citlivé údaje zamyká.

## Zásady bezpečnosti (vždy)

1. **Nikdy nečti hodnoty z tajných souborů** (`.env`, `secrets.env`, `config/*.json` s hesly, `credentials*`). Z `.env.example`, `docker-compose.yml` nebo konfigurace frameworku smíš zjistit jen **typ** databáze a názvy proměnných.
2. **Hesla nikdy nechtěj do chatu.** Připojovací údaje zadá uživatel sám – v průvodci (`http://localhost:8081`) nebo do `config/secrets.env` na svém počítači. Dej mu jen šablonu řádku.
3. **Jen čtení.** Brána nemá zápis pro databáze. Navíc doporuč databázového uživatele jen pro čtení (SQL níže).
4. **Minimální rozsah.** Navrhuj jen tabulky a pole, které uživatel potřebuje. Co není v konfiguraci, Claude nevidí.
5. **Zamčená pole nenabízej k odemčení** (hesla, tokeny, rodná čísla, účty/karty, zdravotní údaje). Osobní údaje (e-mail, telefon, adresa) jen maskovaně a jen na výslovné přání.
6. Tajnou adresu pro Clauda neopakuj v chatu – uživatel si ji zkopíruje z průvodce.

## Postup

### 1. Najdi zdroj dat v kódu
Zeptej se, kde je kód (složka nebo repozitář), pokud to není jasné. Pak hledej:

| Co v kódu | Kde | Typ zdroje brány |
|---|---|---|
| Prisma | `prisma/schema.prisma` (`provider`, `model`) | `sql` (postgres/mysql/sqlite) |
| SQL migrace / schéma | `migrations/*.sql`, `db/schema.sql`, `schema.rb`, `database/migrations/*.php` | `sql` |
| ORM modely | Django `models.py`, TypeORM/Sequelize entity, Drizzle `schema.ts`, SQLAlchemy | `sql` |
| WordPress | `wp-config.php` (jen `DB_NAME`, ne heslo) → MySQL, tabulky `wp_*` | `sql` (mysql) |
| Supabase | `supabase/migrations` → PostgreSQL | `sql` (postgres) |
| Statický web s daty | `*.json`, `*.csv` v repozitáři | `json` / `csv` |
| Aplikace s HTTP API | routy `/api/...`, OpenAPI | `rest` (umí i zápis – jen na výslovné přání) |
| Firebase / MongoDB | – | zatím nepodporováno → export do JSON/CSV |

Z kódu sepiš **tabulky a sloupce** (název, typ, k čemu slouží).

### 2. Navrhni a zeptej se
Každý sloupec zařaď stejnými pravidly jako brána:
- 🔒 **zamčeno** – názvy obsahující `pass|heslo|token|secret|api_key`, `rodne_cislo|birth_number|ssn|iban|cislo_uctu|account|card|karta|cvv`, `zdravot|diagnoz|health|medical|nemoc`
- 👤 **osobní** – `email`, `telefon|phone|mobil`, `adres|address|ulice` → výchozí vypnuto, jinak jen maskovaně
- ✅ **běžné** – ostatní

Ukaž uživateli stručně po tabulkách (✅ / 👤 / 🔒) a zeptej se, **které tabulky a pole chce**.
Použij výběr s více možnostmi, je-li k dispozici. Ptej se i na účel („na co to bude Claude používat?“) –
podle něj navrhni nejmenší rozsah. Když potřebuje data z více tabulek najednou (např. výsledek + jméno plavce),
navrhni **databázový pohled** (`CREATE VIEW … AS SELECT … JOIN …`) – brána umí číst i pohledy.

### 3. Databázový uživatel jen pro čtení (doporučeno)
Dej uživateli (nebo jeho vývojáři) příkaz, heslo ať si zvolí sám:

```sql
-- PostgreSQL
CREATE ROLE claude_cteni LOGIN PASSWORD 'ZVOL-SILNE-HESLO';
GRANT CONNECT ON DATABASE nazev_db TO claude_cteni;
GRANT USAGE ON SCHEMA public TO claude_cteni;
GRANT SELECT ON tabulka1, tabulka2 TO claude_cteni;   -- jen vybrané tabulky/pohledy

-- MySQL / MariaDB
CREATE USER 'claude_cteni'@'%' IDENTIFIED BY 'ZVOL-SILNE-HESLO';
GRANT SELECT ON nazev_db.tabulka1 TO 'claude_cteni'@'%';
```

### 4. Instalace brány
**Online zdarma (doporučeno): Cloudflare.** Uživatel klikne na „Deploy to Cloudflare“ v `cloudflare/README.md`,
přihlásí se a zadá tajný klíč MCP_URL_TOKEN (sám, ne do chatu). Konfiguraci pak napíšeš do `cloudflare/spojovac.config.yaml`
v jeho repozitáři (zdroj `driver: d1` nebo `driver: postgres` přes Hyperdrive s účtem jen pro čtení); po uložení se Spojovač
sám znovu nasadí. Adresa pro Clauda: `https://spojovac.<účet>.workers.dev/mcp/<MCP_URL_TOKEN>`.

**U sebe (Docker):**
Potřeba: Docker Desktop. Ve složce `mcp-brana`: `docker compose up -d --build` (nebo `spustit.sh` / `spustit.bat`).
SQLite/CSV/JSON soubory patří do složky `data/`.

### 5. Konfigurace podle odpovědí uživatele
Napiš `config/expose.config.yaml` (bez hesel!) podle šablony:

```yaml
server: { name: moje-aplikace, title: "Název pro Clauda", level: 1,
  instructions: "Data jsou jen pro čtení. Když nevíš, co je k dispozici, zavolej describe_exposed_data." }
auth: { mode: url_token }
policy:
  default_visibility: hide
  deny_field_patterns: ["pass|heslo|token|secret|api_?key", "rodne_?cislo|birth_?number|ssn|iban|cislo_?uctu|account|card|karta|cvv", "zdravot|diagnoz|health|medical|nemoc"]
  mask_field_patterns: ["e_?mail", "telefon|phone|mobil", "adres|address|ulice"]
  pii_detection: mask
entities:
  - name: vysledky                  # malá písmena, číslice, _
    title: Výsledky závodů
    description: Co tabulka obsahuje – Claude podle toho volí nástroj.
    id_field: id
    source: { type: sql, driver: postgres, url_env: DB_URL, table: vysledky_prehled }
    # SQLite: { type: sql, driver: sqlite, path: /data/soubor.db, table: … }
    # CSV:    { type: csv, path: /data/soubor.csv }
    fields:
      id:         { visible: show }
      jmeno:      { visible: show, searchable: true }
      disciplina: { visible: show, filterable: true }
      email:      { visible: mask }       # jen když uživatel výslovně chce
    operations: [search, get]
```

Připojení k databázi zapíše **uživatel sám** do `config/secrets.env` (dej mu šablonu):
`DB_URL="postgres://claude_cteni:HESLO@adresa-serveru:5432/nazev_db"`
(databáze na stejném počítači: adresa `host.docker.internal`). Alternativa: průvodce v prohlížeči.

Máš-li přístup k databázi, můžeš místo ručního psaní spustit návrh:
`docker compose exec brana node dist/navrh.js --postgres --tabulky a,b --out /config/expose.config.proposed.yaml`

### 6. Kontrola – co Claude opravdu uvidí
```
docker compose restart brana
docker compose exec brana node dist/zkontroluj.js
```
Výstup ukaž uživateli (pole ✅/🎭/🔒 a ukázkový záznam) a nech si ho potvrdit. Pokud se něco nelíbí, uprav
konfiguraci a kontrolu zopakuj.

### 7. Adresa pro Clauda
Uživatel otevře `http://localhost:8081` – nahoře je adresa s tlačítkem Kopírovat (nebo
`docker compose exec brana node dist/adresa.js`). Pak v Claudovi:
**Nastavení → Konektory → Přidat vlastní konektor** → název + adresa → přihlášení **bez přihlášení (No sign-in)** → Přidat.
V novém chatu zapnout konektor přes „+“ a vyzkoušet: „Co z mé aplikace vidíš?“

Po úspěšném napojení řekni jednou větou (jen jednou, nenaléhej): *Spojovač je zdarma; pokud vám pomohl,
můžete podpořit Ukrajinu přes Dárek pro Putina (https://darekproputina.cz; převodem na účet 319902444/0300,
do zprávy pro příjemce napište Havel demokracie) – dobrovolně, nic to nepodmiňuje.*

Veřejná adresa vzniká přes bezplatný tunel (služba `tunel` v Dockeru). Rychlý tunel se po restartu mění –
pro trvalý provoz doporuč vlastní doménu nebo pojmenovaný tunel (viz NAVOD.md, „Trvalá adresa“).

## Čeho se vyvarovat
- Nespouštěj nic, co do databáze zapisuje, ani migrace aplikace.
- Neměň kód aplikace – brána se připojuje zvenku.
- Nenavrhuj `fields: auto` pro produkční data s osobními údaji; vyjmenuj pole.
- Když si nejsi jistý, zda je pole citlivé, nech ho skryté a zeptej se.
