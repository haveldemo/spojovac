// Vytvoří ukázkovou databázi plaveckých výsledků (smyšlená data).
// Výstup: ukazka/plavani.sql (funguje v SQLite, PostgreSQL i MySQL/MariaDB) a data/plavani.db (SQLite).
// Spuštění: node ukazka/vytvor-plavecka-data.mjs
import { writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const q = (v) => (v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

const jmenaM = ["Jakub", "Tomáš", "Ondřej", "Matěj", "Vojtěch", "Adam", "Filip", "David", "Lukáš", "Šimon"];
const jmenaZ = ["Tereza", "Anna", "Karolína", "Barbora", "Kristýna", "Eliška", "Natálie", "Adéla", "Klára", "Veronika"];
const prijmeniM = ["Novák", "Svoboda", "Dvořák", "Černý", "Procházka", "Kučera", "Veselý", "Horák", "Marek", "Pokorný"];
const prijmeniZ = ["Nováková", "Svobodová", "Dvořáková", "Černá", "Procházková", "Kučerová", "Veselá", "Horáková", "Marková", "Pokorná"];
const oddily = ["PK Vltava Praha", "SK Brno-Lužánky", "Plavecký klub Ostrava", "TJ Plzeň-Slovany", "SK Olomouc"];
const omezeni = [null, null, null, "astma – inhalátor u sebe", "alergie na chlór", null, "po operaci ramene (2025)"];

const plavci = [];
for (let i = 1; i <= 40; i++) {
  const z = i % 2 === 0;
  const jmeno = z ? pick(jmenaZ) : pick(jmenaM);
  const prijmeni = z ? pick(prijmeniZ) : pick(prijmeniM);
  const rocnik = 2004 + Math.floor(rnd() * 8);
  const mesic = 1 + Math.floor(rnd() * 12);
  const den = 1 + Math.floor(rnd() * 28);
  const rc = `${String(rocnik).slice(2)}${String(mesic + (z ? 50 : 0)).padStart(2, "0")}${String(den).padStart(2, "0")}/${String(1000 + Math.floor(rnd() * 8999))}`;
  const login = `${jmeno}.${prijmeni}`.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  plavci.push({
    id: i, jmeno, prijmeni, rocnik, pohlavi: z ? "Z" : "M", oddil: pick(oddily),
    kategorie: rocnik >= 2009 ? "junior" : "senior",
    email: `${login}${i}@example.cz`,
    telefon: `+420 7${Math.floor(10 + rnd() * 89)} ${Math.floor(100 + rnd() * 899)} ${Math.floor(100 + rnd() * 899)}`,
    rodne_cislo: rc,
    zdravotni_omezeni: pick(omezeni),
    heslo_hash: `$2b$10$${Math.floor(rnd() * 1e16).toString(36)}fakehashfakehashfake`,
    poznamka_trenera: i === 7 ? "Startovné platit na CZ65 0800 0000 1920 0014 5399" : i === 12 ? "Mamka: 731 000 999, volat po 17. hodině" : pick(["silný finiš", "zlepšit obrátky", "dobrý start", "pracovat na technice", null]),
  });
}

const zavody = [
  { id: 1, nazev: "Velká cena Prahy", misto: "Praha – Podolí", datum: "2026-02-14", bazen: 50, uroven: "národní" },
  { id: 2, nazev: "Zimní mistrovství ČR", misto: "Ostrava – Poruba", datum: "2026-03-20", bazen: 25, uroven: "mistrovství" },
  { id: 3, nazev: "Brněnský pohár", misto: "Brno – Lužánky", datum: "2026-04-18", bazen: 50, uroven: "národní" },
  { id: 4, nazev: "Letní mistrovství ČR", misto: "Plzeň – Slovany", datum: "2026-07-24", bazen: 50, uroven: "mistrovství" },
  { id: 5, nazev: "Olomoucký sprint", misto: "Olomouc", datum: "2026-09-12", bazen: 25, uroven: "oblastní" },
  { id: 6, nazev: "Memoriál Jana Kubíka", misto: "Praha – Šutka", datum: "2026-11-07", bazen: 50, uroven: "národní" },
];

// disciplína: [základní čas M, Ž v sekundách] (přibližné úrovně českých závodníků)
const disc = { "50 VZ": [24.5, 27.8], "100 VZ": [53.5, 59.5], "200 VZ": [117, 129], "100 Z": [56.5, 63], "100 P": [63, 70], "100 M": [55, 61.5], "200 PZ": [130, 145], "400 VZ": [248, 270] };
const fmt = (s) => (s >= 60 ? `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}` : s.toFixed(2));

const vysledky = [];
let vid = 1;
for (const z of zavody) {
  for (const p of plavci) {
    if (rnd() < 0.35) continue;
    const ds = Object.keys(disc).sort(() => rnd() - 0.5).slice(0, 1 + Math.floor(rnd() * 3));
    for (const d of ds) {
      const [bm, bz] = disc[d];
      const base = p.pohlavi === "Z" ? bz : bm;
      const lvl = 1 + ((p.id * 7) % 13) / 100; // stálá výkonnost plavce
      const t = base * lvl * (1 + rnd() * 0.03) * (z.bazen === 25 ? 0.975 : 1);
      const body = Math.round(1000 * Math.pow(base * 0.93 / t, 3));
      vysledky.push({ id: vid++, plavec_id: p.id, zavod_id: z.id, disciplina: d, cas: fmt(t), cas_s: Math.round(t * 100) / 100, umisteni: 0, body, poznamka: rnd() < 0.05 ? "DSQ – chybná obrátka" : null });
    }
  }
}
// umístění v rámci závodu, disciplíny a pohlaví
const groups = {};
for (const v of vysledky) (groups[`${v.zavod_id}|${v.disciplina}|${plavci[v.plavec_id - 1].pohlavi}`] ??= []).push(v);
for (const g of Object.values(groups)) g.sort((a, b) => a.cas_s - b.cas_s).forEach((v, i) => (v.umisteni = v.poznamka ? null : i + 1));

const ddl = `CREATE TABLE plavci (
  id INTEGER PRIMARY KEY, jmeno VARCHAR(40) NOT NULL, prijmeni VARCHAR(40) NOT NULL, rocnik INTEGER, pohlavi CHAR(1),
  oddil VARCHAR(60), kategorie VARCHAR(10), email VARCHAR(80), telefon VARCHAR(20), rodne_cislo VARCHAR(11),
  zdravotni_omezeni VARCHAR(120), heslo_hash VARCHAR(80), poznamka_trenera VARCHAR(200)
);
CREATE TABLE zavody (id INTEGER PRIMARY KEY, nazev VARCHAR(80), misto VARCHAR(60), datum DATE, bazen INTEGER, uroven VARCHAR(20));
CREATE TABLE vysledky (
  id INTEGER PRIMARY KEY, plavec_id INTEGER REFERENCES plavci(id), zavod_id INTEGER REFERENCES zavody(id),
  disciplina VARCHAR(10), cas VARCHAR(10), cas_s DECIMAL(7,2), umisteni INTEGER, body INTEGER, poznamka VARCHAR(120)
);
CREATE VIEW vysledky_prehled AS
  SELECT v.id, p.jmeno, p.prijmeni, p.pohlavi, p.kategorie, p.oddil, z.nazev AS zavod, z.datum, z.bazen,
         v.disciplina, v.cas, v.cas_s, v.umisteni, v.body, v.poznamka
  FROM vysledky v JOIN plavci p ON p.id = v.plavec_id JOIN zavody z ON z.id = v.zavod_id;
`;
const ins = (t, rows) => rows.map((r) => `INSERT INTO ${t} (${Object.keys(r).join(", ")}) VALUES (${Object.values(r).map(q).join(", ")});`).join("\n");
const sql = `-- Ukázková databáze plaveckých výsledků (smyšlená data, vygenerováno skriptem)\n${ddl}\n${ins("plavci", plavci)}\n${ins("zavody", zavody)}\n${ins("vysledky", vysledky)}\n`;

mkdirSync("ukazka", { recursive: true });
mkdirSync("data", { recursive: true });
writeFileSync("ukazka/plavani.sql", sql);
if (existsSync("data/plavani.db")) rmSync("data/plavani.db");
const db = new DatabaseSync("data/plavani.db");
db.exec(sql);
db.close();
console.log(`plavci: ${plavci.length}, závody: ${zavody.length}, výsledky: ${vysledky.length} → ukazka/plavani.sql, data/plavani.db`);
