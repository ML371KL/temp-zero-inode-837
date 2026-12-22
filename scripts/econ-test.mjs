// Тест блока «Экономика сейчас» (v5.9) и его рядов в сборщике. Без сети и без браузера.
// Ядра ⟦ECON-CORE⟧ и ⟦HOUSEHOLDS-CORE⟧ (общие помощники) и зона карточки «Пейроллы» — из docs/index.html, списки рядов и
// valid() — из scripts/fetch-snapshot.mjs. Фикстура — ряды FRED и вероятность рецессии ФРС на 22.12.2026.
// Запуск: node scripts/econ-test.mjs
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
const FIX = JSON.parse(readFileSync("scripts/fixtures/econ-2026-12-22.json", "utf-8"));
const { econOf, ECON_KEYS } = new Function(core("HOUSEHOLDS") + "\n" + core("ECON") + "\nreturn {econOf,ECON_KEYS};")();
const hire = new Function("return " + page.match(/addInd\(\{id:"payrolls"[\s\S]*?\n zone:(x=>[^\n]*),\n/)[1])();
const NOW = Date.UTC(2026, 11, 22, 9), D = (d) => new Date(d + "T00:00:00Z");
const src = (o = {}) => ({ ...Object.fromEntries(ECON_KEYS.map((k) => [k, FIX.fred[k].map(([d, v]) => ({ d: D(d), v }))])), ...o });
const run = (o, prob = FIX.prob) => econOf(src(o), prob, hire, NOW);
const LINE = "Рост умеренный, замедляется · инфляция ускоряется · найм слабый, увольнений нет · вероятность рецессии 17% — обычный уровень";
const part = (r, k) => r.value.toLowerCase().split(" · ")[k];

test("контроль 22.12.2026: строка вывода", () => assert.equal(run().value, LINE));
test("контроль 22.12.2026: строки таблицы", () => {
  const got = Object.fromEntries(run().rows.map((r) => [r.k, [r.val, r.was, r.date]]));
  assert.deepEqual(got, {
    GDPNOW: ["1,5%", "3,3%", "IV кв. 2026"], WEI: ["2,6", "3,2", "12 дек 2026"], RRSFS: ["+0,8%", "+2,4%", "ноя 2026"],
    PAYEMS: ["+47", "+63", "ноя 2026"], ICSA: ["187 тыс.", "223 тыс.", "12 дек 2026"], CPIAUCSL: ["3,7%", "3,7%", "ноя 2026"],
    CPILFESL: ["3,6%", "2,9%", "ноя 2026"], PCEPILFE: ["3,3%", "3,0%", "окт 2026"], PERMIT: ["−15,8%", "+4,2%", "ноя 2026"],
    DFII10: ["2,84%", "2,68%", "18 дек 2026"], RECPROB: ["17%", "12%", "ноя 2026"] });
  assert.ok(run().rows.every((r) => !r.stale), "при обычном лаге устаревших строк нет: " + run().rows.filter((r) => r.stale).map((r) => r.k));
});
test("рост: границы 1 и 2,5, сдвиг к прошлому кварталу ±1", () => {
  const g = (a, b) => part(run({ GDPNOW: [{ d: D("2026-07-01"), v: b }, { d: D("2026-10-01"), v: a }] }), 0);
  assert.deepEqual([g(0.9, 1), g(1, 1), g(2.5, 2.5), g(2.6, 2.6)], ["рост слабый", "рост умеренный", "рост умеренный", "рост сильный"]);
  assert.deepEqual([g(2, 3), g(2, 2.9), g(3, 2), g(3, 2.1)], ["рост умеренный, замедляется", "рост умеренный", "рост сильный, ускоряется", "рост сильный"]);
});
test("инфляция: темп за 3 месяца против года, ±0,4", () => {
  /* год ровным темпом y, последние три месяца — темпом m */
  const f = (y, m) => { let v = 300; const s = [{ d: D("2025-11-01"), v }]; for (let k = 1; k <= 12; k++) { v *= Math.pow(1 + (k > 9 ? m : y) / 100, 1 / 12); s.push({ d: new Date(Date.UTC(2025, 10 + k, 1)), v }); } return part(run({ CPILFESL: s }), 1); };
  assert.deepEqual([f(3, 3), f(3, 4), f(3, 2)], ["инфляция ровная", "инфляция ускоряется", "инфляция замедляется"]);
});
test("найм — зоны карточки «Пейроллы», увольнения — заявки к году назад +10%", () => {
  const p = (x) => Array.from({ length: 16 }, (_, k) => ({ d: new Date(Date.UTC(2025, 7 + k, 1)), v: 158000 + x * k }));
  const h = (x) => part(run({ PAYEMS: p(x) }), 2).split(", ")[0];
  assert.deepEqual([h(150), h(47), h(10), h(-20)], ["найм сильный", "найм слабый", "найм почти остановился", "занятость сокращается"]);
  const c = (k) => part(run({ ICSA: FIX.fred.ICSA.map(([d, v], i, a) => ({ d: D(d), v: i >= a.length - 4 ? 223250 * k : v })) }), 2).split(", ")[1];
  assert.deepEqual([c(1.09), c(1.11)], ["увольнений нет", "увольнения растут"]);
});
test("рецессия: до 28% обычный уровень, 28–50 повышена, выше высокая", () => {
  const q = (v) => part(run({}, [["2026-10-01", 0.12], ["2026-11-01", v]]), 3);
  assert.deepEqual([q(0.279), q(0.28), q(0.5), q(0.51)], ["вероятность рецессии 28% — обычный уровень", "вероятность рецессии 28% — повышена", "вероятность рецессии 50% — повышена", "вероятность рецессии 51% — высокая"]);
});
test("пропавший ряд — строка «нет данных», вывод без него; без всех рядов — null", () => {
  const r = run({ GDPNOW: null, WEI: null }, null);
  assert.deepEqual(r.rows.filter((x) => x.miss).map((x) => x.k), ["GDPNOW", "WEI", "RECPROB"]);
  assert.equal(r.value, "Инфляция ускоряется · найм слабый, увольнений нет"); assert.equal(r.rows.length, 11);
  assert.equal(econOf({}, null, hire, NOW), null);
});
test("дыра в ряду и короткий ряд дают «—», а не чужой месяц", () => {
  const cut = (k, m) => src()[k].filter((p) => p.d.toISOString().slice(0, 7) !== m);
  const row = (o, k) => run(o).rows.find((x) => x.k === k);
  assert.equal(row({ PERMIT: cut("PERMIT", "2025-11") }, "PERMIT").val, "—");
  assert.equal(row({ RRSFS: cut("RRSFS", "2026-08") }, "RRSFS").val, "—");
  assert.equal(row({ ICSA: src().ICSA.slice(-20) }, "ICSA").was, "—");
});
test("v6.0: вывод об экономике решают рост и занятость, цены и ставка — нет; инфляция называется отдельно", () => {
  const { econVerdictOf, econDir, ECON_VOTE } = new Function(core("ECON-VERDICT") + "\nreturn {econVerdictOf,econDir,ECON_VOTE};")();
  assert.deepEqual(ECON_VOTE, ["GDPNOW", "WEI", "RRSFS", "PAYEMS", "ICSA", "PERMIT"]);
  const r = run(), v = econVerdictOf(r.rows, r.value), PRICE = ["CPIAUCSL", "CPILFESL", "PCEPILFE", "DFII10", "RECPROB"];
  assert.deepEqual([v.w, v.b, v.n, v.q, v.full], [5, 1, 6, -1, "Экономика слабеет, инфляция ускоряется"], "22.12.2026");
  const set = (keys, val, was) => r.rows.map((x) => (keys.includes(x.k) ? { ...x, val, was } : x));
  /* цены, ставка и рецессия в любую сторону — вывод тот же */
  for (const [val, was] of [["1,0%", "9,0%"], ["9,0%", "1,0%"], ["2,0%", "2,0%"]]) assert.deepEqual([econVerdictOf(set(PRICE, val, was), r.value).q, econVerdictOf(set(PRICE, val, was), r.value).w], [-1, 5]);
  /* рост и занятость стоят, все цены хуже — «без явного сдвига», а не «слабеет» */
  const flat = set(ECON_VOTE, "5,0", "5,0").map((x) => (PRICE.includes(x.k) ? { ...x, val: "9,0%", was: "1,0%" } : x));
  assert.ok(flat.filter((x) => PRICE.includes(x.k)).every((x) => econDir(x).q < 0)); assert.equal(econVerdictOf(flat, "Инфляция ускоряется").full, "Экономика без явного сдвига, инфляция ускоряется");
  /* рост и занятость лучше (заявки — вниз) — «крепнет» при тех же ценах */
  const up = set(ECON_VOTE.filter((k) => k !== "ICSA"), "50,0", "1,0").map((x) => (x.k === "ICSA" ? { ...x, val: "100 тыс.", was: "200 тыс." } : x));
  assert.deepEqual([econVerdictOf(up, "").q, econVerdictOf(up, "").b, econVerdictOf(up, "").full], [1, 6, "Экономика крепнет"], "нет строки вывода — инфляция не называется");
  /* перевес нужен в три ряда */
  const bal = ECON_VOTE.map((k, i) => ({ k, val: i < 4 ? "1,0" : "50,0", was: i < 4 ? "50,0" : "1,0" })).map((x) => (x.k === "ICSA" ? { ...x, val: "200", was: "100" } : x));
  assert.deepEqual([econVerdictOf(bal, "").w, econVerdictOf(bal, "").b, econVerdictOf(bal, "").q], [5, 1, -1]); bal[0] = { ...bal[0], val: "50,0", was: "1,0" };
  assert.deepEqual([econVerdictOf(bal, "").w, econVerdictOf(bal, "").b, econVerdictOf(bal, "").q], [4, 2, 0], "4 против 2 — сдвига нет");
  /* пропавшие ряды: из шести нужны четыре */
  const miss = (n) => r.rows.map((x) => (ECON_VOTE.slice(0, n).includes(x.k) ? { k: x.k, name: x.name, miss: true } : x));
  assert.equal(econVerdictOf(miss(2), r.value).n, 4); assert.equal(econVerdictOf(miss(3), r.value), null); assert.equal(econVerdictOf(null, ""), null);
  for (const w of ["замедляется", "ровная"]) assert.equal(econVerdictOf(r.rows, "Рост слабый · инфляция " + w + " · найм слабый").inf, w);
});
test("устаревшая строка помечена", () => assert.ok(econOf(src(), FIX.prob, hire, NOW + 40 * 864e5).rows.find((r) => r.k === "WEI").stale));

test("ряды: одна глубина в сборщике и на странице, диапазоны пропускают настоящие значения, ужаты", () => {
  const lit = (s, n) => new Function("return {" + s.match(new RegExp("const " + n + "=\\{([\\s\\S]*?)\\};"))[1].replace(/\/\*[\s\S]*?\*\//g, "") + "};")();
  const coll = lit(collector, "SERIES"), pg = lit(page, "SERIES_LIMITS"), san = lit(page, "SANITY"), slim = collector.match(/const SLIM_FRED=new Set\(\[([\s\S]*?)\]\)/)[1];
  for (const k of ECON_KEYS) { assert.ok(coll[k] > 0 && coll[k] === pg[k], k); for (const [, v] of FIX.fred[k]) assert.ok(v >= san[k][0] && v <= san[k][1], k + " " + v); }
  for (const k of ["GDPNOW", "WEI", "RRSFS", "ICSA", "CPIAUCSL", "PCEPILFE", "PERMIT"]) assert.ok(slim.includes(`"${k}"`), k);
  assert.ok(coll.ICSA >= 57, "заявки: 4 недели и те же 4 год назад");
});
test("вероятность рецессии — из файла EBP, форма ключа", () => {
  assert.match(collector, /put\("frb:recprob",async\(\)=>\(await ebpCol\("est_prob",4\)\)\.slice\(-14\)\)/);
  assert.ok(valid("frb:recprob", FIX.prob)); assert.ok(!valid("frb:recprob", [["2026-11-01", 17.4]])); assert.ok(!valid("frb:recprob", []));
});
test("карточка: вне балла, без уведомлений, раздел сразу под вердиктом", () => {
  assert.match(page, /addInd\(\{id:"econ",block:"econ",info:true,notify:false,/);
  assert.match(page, /econ:\{title:"Экономика сейчас",w:0,ctx:true,top:true,/);
  assert.ok(page.indexOf('id="verdictBox"') < page.indexOf('id="blocksTop"') && page.indexOf('id="blocksTop"') < page.indexOf("Источники и ключи"));
});

console.log(`экономика: ${passed} пройдено, ${failures} провалено`);
process.exit(failures ? 1 : 0);
