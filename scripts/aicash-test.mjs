// Тест карточки «Деньги под ИИ» (v5.9): разбор отчётности SEC в сборщике и показ на странице. Без сети и без браузера.
// secQuarters, secLabel, secCombine и valid() — из scripts/fetch-snapshot.mjs, ⟦AICASH-CORE⟧ — из docs/index.html.
// Фикстура — факты companyconcept пяти компаний на 22.12.2026. Запуск: node scripts/aicash-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let failures = 0, passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log("ok  ", name); }
  catch (e) { failures++; console.log("FAIL", name, "\n     ", e && e.message || e); }
};
const page = readFileSync("docs/index.html", "utf-8").replace(/\r\n/g, "\n");
const collector = readFileSync("scripts/fetch-snapshot.mjs", "utf-8").replace(/\r\n/g, "\n");
const core = (n) => { const m = page.match(new RegExp("/\\* ⟦" + n + "-CORE⟧ \\*/\\n([\\s\\S]*?)\\n/\\* ⟦/" + n + "-CORE⟧ \\*/")); if (!m) throw new Error("в docs/index.html нет ядра " + n); return m[1]; };
const valid = new Function(collector.match(/\nfunction valid\(key,j\)\{[\s\S]*?\n\}\n/)[0] + "\nreturn valid;")();
const FIX = JSON.parse(readFileSync("scripts/fixtures/sec-capex-2026-12-22.json", "utf-8"));
const S = new Function(collector.match(/\nconst SEC_CIK=[\s\S]*?(?=\nasync function getSEC)/)[0] + "\nreturn {SEC_CIK,SEC_CAP,SEC_OCF,secURL,secQuarters,secLabel,secCombine};")();
const { aiCashOf } = new Function(core("AICASH") + "\nreturn {aiCashOf};")();
const concept = (rows) => ({ units: { USD: (rows || []).map(([start, end, val, filed]) => ({ start, end, val, filed })) } });
const company = (t) => ({ cap: S.SEC_CAP.filter((g) => FIX.facts[t][g]).map((g) => S.secQuarters(concept(FIX.facts[t][g]))), ocf: S.secQuarters(concept(FIX.facts[t][S.SEC_OCF])) });
const all = () => Object.fromEntries(Object.keys(S.SEC_CIK).map((t) => [t, company(t)]));
const key = (o = {}) => ({ day: "2026-12-22", q: S.secCombine({ ...all(), ...o }) });
const near = (a, b, e = 0.06) => assert.ok(Math.abs(a - b) < e, `${a} против ${b}`);

test("контроль: III кв. 2026 — 230,4 / 198,6 = 116%, II кв. — 97%, III кв. 2025 — 63%", () => {
  const r = aiCashOf(key());
  near(r.c, 230.4); near(r.o, 198.6); assert.equal(r.label, "III кв. 2026");
  assert.deepEqual([r.v, r.prev.v, r.year.v].map(Math.round), [116, 97, 63]); assert.equal(r.year.label, "III кв. 2025"); assert.equal(r.zi, 2);
});
test("квартал из накопленных итогов: год минус девять месяцев, полугодие минус квартал", () => {
  const q = S.secQuarters(concept([["2026-01-01", "2026-03-31", 10, "a"], ["2026-01-01", "2026-06-30", 25, "b"], ["2026-01-01", "2026-09-30", 45, "c"], ["2026-01-01", "2026-12-31", 70, "d"]]));
  assert.deepEqual(q, { "2026-03-31": 10, "2026-06-30": 15, "2026-09-30": 20, "2026-12-31": 25 });
  assert.deepEqual(S.secQuarters(concept([["2026-01-01", "2026-12-31", 70, "d"]])), {}, "без девяти месяцев квартала нет");
  assert.deepEqual(S.secQuarters(null), {});
});
test("уточнённый отчёт заменяет первый", () => {
  assert.equal(S.secQuarters(concept([["2026-01-01", "2026-03-31", 11, "2027-04-30"], ["2026-01-01", "2026-03-31", 10, "2026-04-30"]]))["2026-03-31"], 11);
});
test("квартал Oracle — по среднему месяцу: август → III, ноябрь → IV, февраль → I, май → II", () => {
  assert.deepEqual(["2026-08-31", "2026-11-30", "2027-02-28", "2026-05-31", "2026-09-30", "2026-12-31", "2027-01-31"].map(S.secLabel), ["2026Q3", "2026Q4", "2027Q1", "2026Q2", "2026Q3", "2026Q4", "2026Q4"]);
});
test("квартал показывается, когда отчитались все пять: ноябрьский отчёт Oracle один IV квартала не даёт", () => {
  assert.ok("2026-11-30" in company("ORCL").ocf); assert.equal(key().q.at(-1).q, "2026Q3");
  const late = company("AMZN"); delete late.ocf["2026-09-30"];
  assert.equal(key({ AMZN: late }).q.at(-1).q, "2026Q2");
  assert.equal(key({ AMZN: { cap: [], ocf: {} } }).q.length, 0);
});
test("тег капекса — с самым поздним кварталом", () => {
  const t = { cap: [{ "2024-09-30": 5e9, "2024-12-31": 6e9, "2025-03-31": 7e9 }, { "2026-09-30": 9e9 }], ocf: { "2026-09-30": 1e10, "2024-09-30": 1e10 } };
  assert.deepEqual(S.secCombine({ X: t }).map((r) => [r.q, r.c]), [["2026Q3", 9]]);
});
test("зоны: до 60 — из своих, 60–100, выше 100 — своих не хватает; дата — конец календарного квартала", () => {
  const z = (c) => aiCashOf({ q: [{ q: "2026Q3", end: "2026-09-30", c, o: 100 }] }).zi;
  assert.deepEqual([59.9, 60, 100, 100.1].map(z), [0, 1, 1, 2]);
  assert.equal(key().q.at(-1).end, "2026-09-30");
  assert.equal(aiCashOf(null), null); assert.equal(aiCashOf({ q: [] }), null);
});
test("сборщик: форма ключа, адрес без почты, раз в сутки и не больше трёх попыток, прошлое значение живёт", () => {
  assert.ok(valid("sec:capex", key())); assert.ok(!valid("sec:capex", { day: "2026-12-22", q: key().q.slice(-4) })); assert.ok(!valid("sec:capex", { day: "2026-12-22", q: [] }));
  assert.equal(S.secURL(789019, "X"), "https://data.sec.gov/api/xbrl/companyconcept/CIK0000789019/us-gaap/X.json");
  assert.doesNotMatch(collector, /[\w.]+@(?!anthropic-ai)[\w-]+\.(com|me|ru|org)/, "почты в сборщике нет");
  assert.match(collector, /if\(!\(secPrev&&secPrev\.day===secDay\)&&secTry\.n<3\)\{ secTry\.n\+\+; await put\("sec:capex"/);
  assert.match(collector, /if\(!R\["sec:capex"\]&&secPrev&&valid\("sec:capex",secPrev\)\) R\["sec:capex"\]=secPrev;/);
});
test("карточка: рядом с ценой ставки на ИИ, вне балла, без уведомлений", () => {
  assert.match(page, /addInd\(\{id:"ai_cash",block:"context",info:true,notify:false,/);
  const ids = [...page.matchAll(/addInd\(\{id:"(\w+)"/g)].map((m) => m[1]); assert.equal(ids[ids.indexOf("ai_bet") + 1], "ai_cash");
});

console.log(`деньги под ИИ: ${passed} пройдено, ${failures} провалено`);
process.exit(failures ? 1 : 0);
