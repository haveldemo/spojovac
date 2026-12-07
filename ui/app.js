// Průvodce – vše se vykresluje přes textContent (žádné vkládání HTML z dat databáze).
const CSRF = document.querySelector('meta[name="csrf"]').content;
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  for (const k of kids) e.append(k);
  return e;
};

async function api(name, body = {}) {
  const r = await fetch(`/api/${name}`, { method: "POST", headers: { "content-type": "application/json", "x-csrf": CSRF }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Chyba ${r.status}`);
  return j;
}

function step(n) {
  for (const li of document.querySelectorAll("#steps li")) li.classList.toggle("on", Number(li.dataset.s) === n);
  for (let i = 1; i <= 4; i++) $(`s${i}`).hidden = i > n;
  $(`s${n}`).scrollIntoView({ behavior: "smooth", block: "start" });
}

async function busy(btn, errEl, fn) {
  btn.disabled = true;
  errEl.textContent = "";
  try { await fn(); } catch (e) { errEl.textContent = e.message; } finally { btn.disabled = false; }
}

// ---------------- 1. zdroj
let files = [];
function kind() { return document.querySelector('input[name="kind"]:checked').value; }
for (const r of document.querySelectorAll('input[name="kind"]')) r.addEventListener("change", () => { $("f-file").hidden = kind() !== "file"; $("f-db").hidden = kind() === "file"; });

$("b-connect").onclick = () => busy($("b-connect"), $("e1"), async () => {
  let body;
  if (kind() === "file") {
    const f = files.find((x) => x.name === $("file").value);
    if (!f) throw new Error("Ve složce data není žádný soubor .db / .sqlite / .csv / .json.");
    body = { kind: f.kind, file: f.name };
  } else {
    body = { kind: kind(), host: $("host").value, port: $("port").value, database: $("database").value, user: $("user").value, password: $("password").value, ssl: $("ssl").checked };
  }
  const { tables } = await api("connect", body);
  $("password").value = ""; // heslo už je jen na serveru
  const box = $("tables");
  box.replaceChildren();
  if (!tables.length) box.append(el("p", { class: "warn", textContent: "Zdroj neobsahuje žádné tabulky." }));
  for (const t of tables) {
    const lab = el("label", {}, el("input", { type: "checkbox", value: t.name, checked: tables.length === 1 }), t.name);
    if (t.canWrite) lab.append(el("span", { class: "warn", textContent: "  ⚠ tento databázový účet smí zapisovat – brána zápis nepoužije, ale doporučujeme účet jen pro čtení" }));
    box.append(lab);
  }
  step(2);
});

// ---------------- 2. tabulky → 3. pole
let tableInfo = [];
$("b-tables").onclick = () => busy($("b-tables"), $("e2"), async () => {
  const chosen = [...$("tables").querySelectorAll("input:checked")].map((i) => i.value);
  if (!chosen.length) throw new Error("Vyber aspoň jednu tabulku.");
  ({ tables: tableInfo } = await api("fields", { tables: chosen }));
  const box = $("fields");
  box.replaceChildren();
  for (const t of tableInfo) {
    const card = el("div", { class: "tbl" });
    card.append(el("h3", { textContent: `Tabulka: ${t.table}` }));
    const title = el("input", { value: t.title, placeholder: "Název (česky)" });
    const desc = el("input", { placeholder: "Krátký popis pro Clauda – co tabulka obsahuje (doporučeno)" });
    card.append(el("label", {}, "Název", title), el("label", {}, "Popis", desc));
    const tb = el("tbody");
    for (const f of t.fields) {
      const cb = el("input", { type: "checkbox", checked: f.default !== "hide", disabled: f.level === "locked" });
      cb.dataset.field = f.name;
      const badge = f.level === "locked" ? el("span", { class: "b lock", textContent: `🔒 citlivé (${f.reason})` })
        : f.level === "personal" ? el("span", { class: "b pers", textContent: "👤 osobní – jen maskovaně" }) : "";
      tb.append(el("tr", { class: f.level === "locked" ? "locked" : "" },
        el("td", {}, cb), el("td", {}, el("b", { textContent: f.name }), el("div", { class: "ex", textContent: f.type })),
        el("td", {}, badge), el("td", { class: "ex", textContent: f.example ?? "" })));
    }
    card.append(el("table", {}, el("thead", {}, el("tr", {}, el("th", { textContent: "Vidí" }), el("th", { textContent: "Pole" }), el("th", { textContent: "" }), el("th", { textContent: "Ukázka" }))), tb));
    card._get = () => ({
      table: t.table, idField: t.idField, title: title.value, description: desc.value,
      fields: Object.fromEntries([...tb.querySelectorAll("input")].map((i) => {
        const f = t.fields.find((x) => x.name === i.dataset.field);
        return [f.name, !i.checked ? "hide" : f.level === "personal" ? "mask" : "show"];
      })),
    });
    box.append(card);
  }
  step(3);
});

// ---------------- 3. uložit → 4. adresa
$("b-save").onclick = () => busy($("b-save"), $("e3"), async () => {
  const entities = [...$("fields").children].map((c) => c._get());
  const res = await api("save", { title: $("title").value, entities });
  showResult(res);
  step(4);
  refresh();
});

function urlBox(url) {
  const inp = el("input", { value: url, readOnly: true });
  const btn = el("button", { textContent: "Kopírovat" });
  btn.onclick = async () => { inp.select(); try { await navigator.clipboard.writeText(url); btn.textContent = "Zkopírováno ✓"; } catch { document.execCommand("copy"); } };
  return el("div", { class: "url" }, inp, btn);
}

function showResult(r, box = $("result")) {
  box.replaceChildren();
  if (r.claude) {
    box.append(el("p", { textContent: "Tuto adresu vlož do Clauda. Je tajná – kdo ji zná, může data číst. Nikam ji nezveřejňuj." }), urlBox(r.claude));
    box.append(el("ol", { class: "howto" },
      el("li", { textContent: "V Claudovi otevři Nastavení → Konektory (Customize → Connectors)." }),
      el("li", { textContent: "Klikni na „Přidat vlastní konektor“ (Add custom connector)." }),
      el("li", { textContent: "Zadej název (např. Moje data) a vlož adresu výše. Přihlášení nech „bez přihlášení“ (No sign-in) – klíč je součástí adresy." }),
      el("li", { textContent: "Ulož. V novém chatu zapni konektor přes „+“ a zeptej se třeba: „Co z mé aplikace vidíš?“" })));
  } else if (r.local) {
    box.append(el("p", { class: "warn", textContent: "Brána zatím nemá veřejnou adresu (HTTPS). Claude se připojuje z internetu, takže potřebuje tunel nebo vlastní doménu – viz návod, krok „Veřejná adresa“. Po spuštění tunelu obnov tuto stránku." }));
    box.append(el("p", { class: "hint", textContent: "Místní adresa pro test na tomto počítači:" }), urlBox(r.local));
  }
  if (r.donateUrl) {
    box.append(el("div", { class: "ua" },
      el("p", { textContent: "💙💛 Spojovač je a zůstane zdarma. Pokud vám pomohl, podpořte prosím Ukrajinu." }),
      el("a", { class: "btn", href: r.donateUrl, target: "_blank", rel: "noopener noreferrer", textContent: "Podpořit přes Dárek pro Putina" }),
      el("small", { textContent: "Dobrovolné – Spojovač funguje stejně i bez daru." }),
      el("p", { class: "hint", textContent: `Převodem: účet ${r.donateAccount}, do zprávy pro příjemce napište „${r.donateNote}“. Nebo naskenujte QR kód v bankovní aplikaci (částku zvolíte sami):` }),
      ...(r.donateQr ? [el("img", { src: r.donateQr, alt: "QR platba", width: 160, height: 160, class: "qr" })] : [])));
  }
  const rot = el("button", { class: "ghost", textContent: "Vytvořit novou adresu (stará přestane platit)" });
  rot.onclick = async () => { if (confirm("Stará adresa okamžitě přestane fungovat. Pokračovat?")) { showResult(await api("rotate"), box); } };
  box.append(rot);
}

// ---------------- stav
async function refresh() {
  const s = await api("state");
  files = s.files;
  $("file").replaceChildren(...files.map((f) => el("option", { value: f.name, textContent: f.name })));
  const cur = $("current");
  cur.hidden = !s.configured;
  if (s.configured) {
    cur.replaceChildren(el("h2", { textContent: "✅ Brána je nastavená" }));
    if (Array.isArray(s.summary)) for (const e of s.summary) cur.append(el("p", {}, el("b", { textContent: e.title + ": " }), Array.isArray(e.fields) ? e.fields.join(", ") : e.fields));
    const res = el("div");
    cur.append(res);
    showResult(s, res);
    cur.append(el("p", { class: "hint", textContent: "Chceš-li změnit, co Claude vidí, projdi kroky níže znovu – uložením se nastavení nahradí." }));
  }
}
refresh().catch((e) => ($("e1").textContent = e.message));
step(1);
