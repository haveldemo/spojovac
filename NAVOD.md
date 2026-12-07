# Návod: Spojovač – napojení vašich dat na Clauda

## Zdarma – a prosba o podporu Ukrajiny 💙💛

Spojovač je a zůstane **zdarma**, s otevřeným kódem (licence MIT). Můžete ho používat, upravovat i šířit.
Autor z něj nic nemá a nic nevydělává.

Pokud vám pomohl, podpořte prosím Ukrajinu přes iniciativu **Dárek pro Putina: https://darekproputina.cz**.
Převodem: účet **319902444/0300**, do zprávy pro příjemce napište **Havel demokracie**. Je to dobrovolné,
Bankovní aplikací lze naskenovat i QR kód v průvodci. Spojovač funguje stejně i bez daru.

Tento návod je pro vás, i když neprogramujete. Za 15 minut bude Claude umět **číst** data z vaší aplikace,
webu nebo databáze. Sám rozhodnete, co uvidí. Citlivé údaje (hesla, rodná čísla, čísla účtů, zdravotní
údaje) brána zamkne a Claude je nikdy nedostane.

**Co brána umí a co ne**
- ✅ Data jen čte. Do vaší databáze nikdy nic nezapíše ani nesmaže.
- ✅ Je zdarma a běží na vašem počítači nebo serveru.
- ✅ Funguje s PostgreSQL, MySQL/MariaDB, SQLite a se soubory CSV a JSON (třeba export z Excelu).
- ❌ Neumí Firebase ani MongoDB. Data z nich vyexportujte do CSV nebo JSON.

---

## Bez vlastního počítače: Cloudflare (doporučeno)

Spojovač může běžet zdarma a pořád online na **Cloudflare** – bez Dockeru, bez vlastního počítače.
Stačí jedno tlačítko „Deploy to Cloudflare“, návod je ve složce **`cloudflare/README.md`**.
Kroky níže (Docker) jsou pro ty, kdo chtějí Spojovač provozovat u sebe.

## Dvě cesty: vyberte si jednu

**A) Nechte to na Claudovi (doporučeno, máte-li aplikaci v kódu).**
Otevřete Clauda se složkou s kódem aplikace (Claude Code, nebo Claude s připojenou složkou) a napište:

> Napoj moji aplikaci na Clauda přes MCP bránu ze složky mcp-brana. Chci, aby Claude viděl …

Claude projde kód, najde databázi a zeptá se vás, které údaje zpřístupnit. Pak vám řekne, co máte udělat.
Hesla do chatu nikdy nepište. Zadáte je sami (viz krok 4). Claude postupuje podle
přiloženého skillu `skill/napojeni-aplikace-na-clauda`.

**B) Klikací průvodce v prohlížeči.** Postupujte podle kroků níže.

---

## Vyzkoušejte to nejdřív na olympijských datech

Ve složce `data` je připravená skutečná veřejná databáze **olympijske-plavani.db** (všechny olympijské
plavecké starty 1896–2016). V průvodci ji vyberte, zaškrtněte obě tabulky a uložte. Pak se Clauda zeptejte
třeba: *„Kolik olympijských medailí v plavání získali Australané v roce 2000?“*

## Krok 1: Nainstalujte Docker (jednou)

Stáhněte a nainstalujte **Docker Desktop**: https://www.docker.com/products/docker-desktop/
(zdarma pro osobní použití a pro malé firmy). Po instalaci ho spusťte a nechte běžet.

## Krok 2: Spusťte bránu (jedním příkazem)

1. Rozbalte složku `mcp-brana`, například na plochu.
2. Spusťte ji:
   - **Windows:** dvakrát klikněte na `spustit.bat`.
   - **Mac:** dvakrát klikněte na `spustit.command` (poprvé přes pravé tlačítko → Otevřít, kvůli ochraně macOS).
   - **Linux:** v Terminálu ve složce napište `./spustit.sh`.
   - Nebo kdekoli s Dockerem: `docker compose up -d --build`

Poprvé to trvá několik minut, protože se stahují součásti. Pak se otevře průvodce na **http://localhost:8081**.

> Průvodce je přístupný jen z vašeho počítače, ne z internetu.

## Krok 3: Připravte data

- **Soubor** (SQLite `.db`, `.csv`, `.json`): zkopírujte ho do složky `mcp-brana/data` a obnovte stránku průvodce.
- **Databáze** (PostgreSQL, MySQL): potřebujete adresu serveru, název databáze, uživatele a heslo.
  Nejbezpečnější je **samostatný databázový účet, který smí jen číst**. Požádejte o něj správce databáze
  (příkazy najde ve skillu, část 3). Běží-li databáze na stejném počítači, adresa serveru je `host.docker.internal`.

## Krok 4: Projděte průvodce

1. **Odkud jsou data?** Vyberte soubor, nebo zadejte připojení k databázi a klikněte na *Připojit*.
   Heslo se uloží jen do souboru `config/secrets.env` na vašem počítači.
2. **Které tabulky?** Zaškrtněte jen to, co Claude potřebuje.
3. **Co Claude uvidí?** U každého pole je zaškrtávátko.
   - 🔒 **Citlivé** (hesla, rodná čísla, účty, zdraví): zamčené, nejde zapnout.
   - 👤 **Osobní** (e-mail, telefon, adresa): předem vypnuté. Když je zapnete, Claude uvidí jen
     zamaskovanou podobu, například `p***@e***.cz`.
   - Ostatní pole jsou zapnutá. Co Claude nepotřebuje, odškrtněte.
   - Vyplňte krátký **popis** tabulky. Claude podle něj pozná, k čemu data jsou.
4. Klikněte na **Uložit a vytvořit adresu**.

## Krok 5: Vložte adresu do Clauda

Průvodce ukáže adresu ve tvaru `https://….trycloudflare.com/mcp/dlouhý-tajný-kód`.

1. Klikněte na **Kopírovat**.
2. V Claudovi otevřete **Nastavení → Konektory** (Customize → Connectors).
3. Klikněte na **Přidat vlastní konektor** (Add custom connector).
4. Zadejte název, třeba „Moje data“, a vložte adresu. Přihlášení nastavte na **bez přihlášení (No sign-in)**.
   Tajný klíč je součástí adresy.
5. Uložte. V novém chatu zapněte konektor přes **+** a zeptejte se: *„Co z mé aplikace vidíš?“*

> ⚠️ **Adresa je jako heslo.** Kdo ji zná, může data číst. Nikam ji nezveřejňujte. Když unikne, klikněte
> v průvodci na **Vytvořit novou adresu**. Stará adresa okamžitě přestane platit a novou vložíte do Clauda.

## Veřejná adresa a trvalá adresa

Claude se k bráně připojuje z internetu (ze serverů Anthropicu). Proto brána spouští bezplatný
**tunel Cloudflare**, který jí přidělí veřejnou adresu HTTPS bez registrace.

- Adresa rychlého tunelu se **změní po každém restartu** počítače nebo tunelu. Pak je potřeba
  v Claudovi konektor odebrat a přidat znovu s novou adresou z průvodce.
- Pro **trvalý provoz** použijte jednu z těchto možností:
  1. **Pojmenovaný tunel Cloudflare** (zdarma, potřebujete účet Cloudflare a vlastní doménu). V `docker-compose.yml`
     nahraďte příkaz tunelu za `tunnel --no-autoupdate run --token VÁŠ_TOKEN` a do části `brana` doplňte
     `PUBLIC_URL: https://mcp.vasedomena.cz`.
  2. **Vlastní server** s HTTPS (například VPS s Caddy). Doplňte `PUBLIC_URL` a tunel nespouštějte:
     `docker compose up -d brana`.

Neukazuje-li průvodce veřejnou adresu, najdete ji příkazem `docker compose logs tunel` (řádek s `trycloudflare.com`).

## Kontrola: co přesně Claude vidí

```
docker compose exec brana node dist/zkontroluj.js
```
Příkaz vypíše všechna pole (✅ vidí / 🎭 maskovaně / 🔒 skryto) a jeden ukázkový záznam přesně tak,
jak ho dostane Claude.

## Běžné potíže

| Problém | Řešení |
|---|---|
| Stránka http://localhost:8081 se neotevře | Běží Docker Desktop? Zkuste `docker compose ps`. |
| „Přihlášení k databázi selhalo“ | Zkontrolujte uživatele a heslo. U cloudové databáze zkuste zaškrtnout SSL. |
| „Databázový server není dostupný“ | Databáze na stejném počítači: adresa `host.docker.internal`. U vzdálené databáze musí server povolit připojení z vaší IP adresy. |
| Claude hlásí chybu připojení | Adresa se po restartu změnila. Vezměte novou z průvodce a konektor přidejte znovu. |
| Linux: chyba zápisu do `config` | `sudo chown 1000:1000 config` (skript `spustit.sh` to udělá sám). |
| Chci bránu vypnout | `docker compose down`. Claude pak nic nevidí. |

## Bezpečnost v kostce

- Brána **nikdy nezapisuje**: spojení s databází je přepnuté do režimu jen pro čtení.
- Claude **nepíše vlastní dotazy do databáze**. Hledá jen přes připravené nástroje a skrytá pole se
  z databáze vůbec nenačtou.
- Citlivá pole jsou zamčená a brána navíc hlídá hodnoty: e-mail, telefon, rodné číslo nebo IBAN schovaný
  v poznámce zamaskuje, případně vynechá.
- Hesla jsou jen v `config/secrets.env` na vašem počítači (práva jen pro vlastníka), nikdy v chatu.
- Každý dotaz Clauda se zapíše do logu (`docker compose logs brana`), ale bez hodnot, jen co se hledalo.
- Volitelně lze přijímat jen požadavky ze sítě Anthropicu (`auth.allowed_ips` v `config/expose.config.yaml`,
  za tunelem s `trust_proxy: true`).
