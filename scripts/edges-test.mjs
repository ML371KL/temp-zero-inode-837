// Тест блока «До переключения» (v5.9): пороги карточек, сдвиг балла и сценарии. Без сети и без браузера.
//
// Проверяется ОРИГИНАЛ: реестр карточек (addInd), BLOCKS, ядра ⟦EDGES-CORE⟧ и ⟦PANIC-CORE⟧ и aggregate() исполняются из
// docs/index.html. Порог объявлен рядом с зонами (edge.at), зону считает zone() той же карточки: тест требует, чтобы
// переход через каждый объявленный порог менял зону, а между порогами она не менялась. Контроль — баллы 22.12.2026.
// Запуск: node scripts/edges-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let failures = 0, passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log("ok  ", name); }
  catch (e) { failures++; console.log("FAIL", name, "\n     ", e && e.message || e); }
};
const page = readFileSync("docs/index.html", "utf-8").replace(/\r\n/g, "\n");
const cut = (a, b) => { const i = page.indexOf(a), j = page.indexOf(b, i); if (i < 0 || j < 0) throw new Error("нет участка " + a); return page.slice(i, j); };
const core = (n) => cut(`/* ⟦${n}-CORE⟧ */`, `/* ⟦/${n}-CORE⟧ */`);
const P = new Function([
  "const CONFIG={CYCLE:{capexTickers:[],bdcTickers:[]}};",
  cut("/* ============ РЕЕСТР ИНДИКАТОРОВ", "\nconst BLOCKS={"), cut("\nconst BLOCKS={", "/* ---------- ИНДЕКСЫ"),
  core("EDGES"), core("PANIC"), cut("\nconst scoreOf=", "\n/* ============ ОБЛИК v6"), cut("\nfunction aggregate(over){", "\n/* v5.9: два измерения"),
  "return {IND,BLOCKS,state,aggregate,scoreOf,edgeRows,SCENARIOS,scenarioOver,slowOf,panicOf,PANIC};"].join("\n"))();
const { IND, BLOCKS, state, aggregate, scoreOf, edgeRows, SCENARIOS, scenarioOver, slowOf, panicOf, PANIC } = P;
const scored = IND.filter((i) => !i.info), by = Object.fromEntries(IND.map((i) => [i.id, i]));

/* Условия, при которых порог действует: у части карточек зона зависит не только от измерителя. */
const CTX = {
  srf: [{ win: false, days: 0 }, { win: true, days: 1 }], spx: [{ rising: true }, { rising: false }],
  curve: [{ inv: false }, { inv: true, steep: false }, { inv: true, steep: true, bull: true }],
  real10: [{ mkt: true }], goldreal: [{ dn: true, up: false }, { dn: true, up: true }], btc: [{ calm: true }, { calm: false }],
  stagf: [{ dn: true }], oil: [{ m: 0, mkt: true }],
};

test("у каждой из 28 карточек с баллом есть zone() и пороги; у справочных — нет", () => {
  assert.equal(scored.length, 28);
  for (const i of scored) {
    assert.equal(typeof i.zone, "function", i.id + ": нет zone()");
    assert.ok(i.edge && i.edge.n && i.edge.mv > 0 && Array.isArray(i.edge.at) && i.edge.at.length, i.id + ": нет edge");
    assert.deepEqual(i.edge.at, i.edge.at.slice().sort((a, b) => a - b), i.id + ": пороги по возрастанию");
  }
  assert.ok(IND.filter((i) => i.info).every((i) => !i.edge));
});
test("переход через каждый объявленный порог меняет зону, между порогами зона одна", () => {
  let n = 0;
  for (const i of scored) for (const c of CTX[i.id] || [{}]) {
    const eps = i.edge.mv * 1e-6, at = i.edge.at;
    for (const v of at) { assert.notEqual(i.zone(v - eps, c), i.zone(v + eps, c), `${i.id}: порог ${v} не меняет зону при ${JSON.stringify(c)}`); n++; }
    const pts = [at[0] - i.edge.mv * 20, ...at, at.at(-1) + i.edge.mv * 20];
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k] + eps, b = pts[k + 1] - eps, z = i.zone((a + b) / 2, c);
      for (let s = 0; s <= 50; s++) assert.equal(i.zone(a + (b - a) * s / 50, c), z, `${i.id}: необъявленный порог между ${pts[k]} и ${pts[k + 1]}`);
    }
  }
  assert.ok(n >= 80, "проверено переходов " + n);
});
test("зона — всегда индекс подписи карточки; балл считает та же zone()", () => {
  for (const i of scored) for (const c of CTX[i.id] || [{}]) for (let x = -200; x <= 800; x += 0.37) assert.ok(i.zones[i.zone(x, c)], `${i.id} при ${x}`);
  assert.equal((page.match(/zi=this\.zone\(/g) || []).length, 28);
});

/* ---- контроль 22.12.2026 ---- */
const LIVE = { sofr_iorb: [2.667], netliq: [0.443], reserves: [9.0625], rrp: [0.3], nfci: [-0.433], srf: [0.002, { win: false, days: 0 }], ratevol: [5.98],
  hy: [365], hy_mom: [18], ig: [97], sloos: [1.7], spx: [-0.5, { rising: true }], spx_mom: [5.7], vix: [-7.2], vixterm: [0.857],
  payrolls: [47], sahm: [-0.03], claims: [-3.6], curve: [57, { inv: false }], real10: [4, { mkt: true }], policy: [56],
  jpy: [2.9], goldreal: [0.7, { dn: false, up: false }], btc: [-48.2, { calm: true }], stagf: [0, { dn: false }], oil: [-5, { m: -6.7, mkt: true }], cny: [0.4], dxy: [3.8] };
const load = (o = {}) => { for (const i of scored) { const [x, c] = o[i.id] || LIVE[i.id]; state.data[i.id] = { x, c, zi: i.zone(x, c || {}) }; } };
const rowsNow = () => { const base = aggregate({}).composite; return edgeRows(IND, state.data, (i, s) => aggregate({ [i.id]: s }).composite - base); };
const r1 = (v) => Math.round(v * 10) / 10;

test("22.12.2026: балл +19,01 и сдвиги за порогом — как в отчёте", () => {
  load();
  assert.equal(aggregate({}).composite.toFixed(2), "19.01");
  const R = rowsNow(), ds = (id, at) => { const r = R.find((x) => x.id === id && x.at === at); assert.ok(r, id + " " + at); return r1(r.ds); };
  assert.deepEqual([ds("ig", 100), ds("nfci", -0.3), ds("hy", 450), ds("hy", 350), ds("reserves", 9), ds("spx", 0), ds("vixterm", 0.85)], [-4.2, -4.2, -2.1, 4.2, -1.4, 5, -3.3]);
});
test("строки: только соседние пороги, без нулевых сдвигов; выше — близкие с большим сдвигом", () => {
  const R = rowsNow();
  for (const r of R) { assert.ok(Math.abs(r.ds) >= 0.05); assert.ok(R.filter((x) => x.id === r.id).length <= 2); }
  const top = R.map((r) => Math.abs(r.ds) / (1 + r.near)), pos = (id, at) => R.findIndex((r) => r.id === id && r.at === at);
  assert.deepEqual(top, top.slice().sort((a, b) => b - a));
  assert.ok(pos("ig", 100) < 8 && pos("hy", 350) < 8, "IG 100 и HY 350 — среди видимых строк");
  assert.ok(!R.some((r) => r.id === "rrp" && r.at === 50), "RRP 50 балла не меняет — строки нет");
  assert.ok(!R.some((r) => r.id === "stagf"), "рынок растёт — порог стагфляции балла не меняет");
  assert.ok(R.find((r) => r.id === "ig").near < 1 && R.find((r) => r.id === "nfci").near > 4);
});
test("ровно на пороге: строка есть и ведёт в другую зону", () => {
  load({ hy: [350], vix: [5], payrolls: [0], nfci: [0] });
  const R = rowsNow();
  for (const [id, at] of [["hy", 350], ["vix", 5], ["payrolls", 0], ["nfci", 0]]) { const r = R.find((x) => x.id === id && x.at === at); assert.ok(r && r.near === 0 && r.ds !== 0, id); }
  load();
});
test("карточка без данных строк не даёт, остальные считаются", () => {
  state.data.ig = null; const R = rowsNow(); assert.ok(!R.some((r) => r.id === "ig") && R.length > 20); load();
});
test("сценарии: +7,3 → +1,1 → −12,1 → −22,2; рецессия −19,3 — с плавной поправкой паники", () => {
  const scores = Object.fromEntries(scored.map((i) => [i.id, scoreOf(i, state.data[i.id])]));
  const sc = scenarioOver(SCENARIOS, scores).map((o) => {
    const slow = slowOf(BLOCKS, IND, state.data, (i, r) => o[i.id] ?? scoreOf(i, r)).score;
    return r1(aggregate(o).composite + panicOf(17, o.vixterm === -2 ? PANIC.term : 0.857, slow).pts);
  });
  assert.deepEqual(sc, [7.3, 1.1, -12.1, -22.2, -19.3]);
});
test("сценарий не улучшает карточку, которая уже хуже", () => {
  const o = scenarioOver(SCENARIOS, { ig: -2, nfci: -1, hy: -2, spx: -2 });
  assert.equal(o[2].ig, -2); assert.equal(o[3].nfci, -1); assert.equal(o[4].ig, -2);
  assert.ok(!("vix" in o[0]), "карточки без данных в сценарий не входят");
});
test("страница: просчёт сценариев — движком, сбой блока не задевает решение, таблица вне балла", () => {
  assert.match(page, /while\(r>0&&passDn\(sc,l,r\)\) r--;/);
  assert.match(page, /scen:cur===2\?SCENARIOS\.map/);
  assert.match(page, /\}catch\(e\)\{ dbg\("до переключения"/);
});

console.log(`до переключения: ${passed} пройдено, ${failures} провалено`);
process.exit(failures ? 1 : 0);
