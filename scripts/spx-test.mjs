// Тест ряда S&P 500 и торговой сессии (v5.9). Без сети и без браузера.
//
// Проверяется ОРИГИНАЛ: ядро ⟦SPX-CORE⟧ (spxFrom, sessionOf) — из docs/index.html, doneSessions и etClock — из
// scripts/fetch-snapshot.mjs, выбор ряда для дневника — snapshotSpx из scripts/notify.mjs. Фикстура — ^GSPC и FRED
// SP500 на 22.12.2026 и ряды вокруг праздника 26.11 и воскресенья 31.05.2026.
// Запуск: node scripts/spx-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { snapshotSpx } from "./notify.mjs";

let failures = 0, passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log("ok  ", name); }
  catch (e) { failures++; console.log("FAIL", name, "\n     ", e && e.message || e); }
};
const page = readFileSync("docs/index.html", "utf-8").replace(/\r\n/g, "\n");
const collector = readFileSync("scripts/fetch-snapshot.mjs", "utf-8").replace(/\r\n/g, "\n");
const FIX = JSON.parse(readFileSync("scripts/fixtures/spx-ledger-2026-12-22.json", "utf-8"));

const { spxFrom, sessionOf } = (() => {
  const m = page.match(/\/\* ⟦SPX-CORE⟧ \*\/\n([\s\S]*?)\n\/\* ⟦\/SPX-CORE⟧ \*\//);
  if (!m) throw new Error("в docs/index.html нет блока ⟦SPX-CORE⟧");
  return new Function(m[1] + "\nreturn {spxFrom,sessionOf};")();
})();
const { doneSessions } = (() => {
  const a = collector.match(/\nconst etClock=[\s\S]*?\};\};\n/), b = collector.match(/\nfunction doneSessions\(rows,nowMs\)\{[\s\S]*?\n\}\n/);
  if (!a || !b) throw new Error("в сборщике нет etClock/doneSessions");
  return new Function(a[0] + b[0] + "\nreturn {doneSessions};")();
})();
const at = (d) => new Date(d + "T00:00:00Z");
const pts = (rows) => rows.filter((r) => r[1] !== ".").map(([d, v]) => ({ d: at(d), v: Number(v) })).sort((a, b) => a.d - b.d);
const YH = FIX.yix.map((r) => ({ d: new Date(r[0] * 1000), c: r[1], a: r[2] })), FR = pts(FIX.fred);
const lastDay = (r) => r.rows.at(-1).d.toISOString().slice(0, 10);

/* ---- сборщик: живая цена незакрытой сессии в ключ не попадает ---- */
const T = (iso) => Date.parse(iso), bar = (iso, c) => [T(iso) / 1000, c, c];
const WINTER = [bar("2026-12-18T14:30:00Z", 7301.33), bar("2026-12-21T14:30:00Z", 7340)];

test("свеча дня входит в ряд с 16:15 по Нью-Йорку, раньше — нет (зима: 21:15 UTC)", () => {
  const n = (iso) => doneSessions(WINTER, T(iso)).length;
  assert.equal(n("2026-12-21T18:00:00Z"), 1, "13:00 ET — живая цена");
  assert.equal(n("2026-12-21T21:00:30Z"), 1, "16:00 ET — закрытие ещё не рассчитано");
  assert.equal(n("2026-12-21T21:14:59Z"), 1);
  assert.equal(n("2026-12-21T21:15:00Z"), 2);
  assert.equal(n("2026-12-22T04:59:00Z"), 2, "23:59 ET того же дня");
  assert.equal(n("2026-12-22T13:00:00Z"), 2, "утро следующего дня");
});
test("летнее время: граница 16:15 ET = 20:15 UTC; две свечи одного дня — последняя", () => {
  const rows = [bar("2026-07-01T13:30:00Z", 100), bar("2026-07-02T13:30:00Z", 101), bar("2026-07-02T20:01:00Z", 102)];
  assert.equal(doneSessions(rows, T("2026-07-02T20:14:00Z")).length, 1);
  assert.deepEqual(doneSessions(rows, T("2026-07-02T20:15:00Z")).map((r) => r[1]), [100, 102]);
});
test("сборщик кладёт yix:GSPC через doneSessions и closesOf, 300 сессий", () => {
  assert.match(collector, /await put\("yix:GSPC",async\(\)=>\{\n\s*const out=doneSessions\(closesOf\(await yahooChart\("\^GSPC","2y","1d"\)\),Date\.now\(\)\);[\s\S]{0,120}return out\.slice\(-300\);/);
});

/* ---- страница: выбор ряда ---- */
test("^GSPC — основной ряд: закрытие 21.12, когда FRED ещё на 18.12; даты — полночь UTC, цена до сотых", () => {
  const r = spxFrom(YH, FR);
  assert.equal(r.src, "Yahoo"); assert.equal(lastDay(r), "2026-12-21"); assert.equal(FR.at(-1).d.toISOString().slice(0, 10), "2026-12-18");
  assert.equal(r.rows.at(-1).v, 7349.16);
  assert.ok(r.rows.every((p) => +p.d % 864e5 === 0));
});
test("на общих датах ^GSPC и FRED совпадают до сотых (кроме единичных уточнений)", () => {
  const f = new Map(FR.map((p) => [+p.d, p.v])), both = spxFrom(YH, FR).rows.filter((p) => f.has(+p.d));
  assert.ok(both.length >= 260, "общих дат " + both.length);
  const diff = both.filter((p) => Math.abs(p.v / f.get(+p.d) - 1) > 1e-4);
  assert.ok(diff.length <= 2, "расхождений больше 0,01%: " + diff.length);
});
test("резерв FRED: ключа нет, ряд короткий или старше FRED", () => {
  assert.deepEqual(spxFrom(null, FR), { rows: FR, src: "FRED" });
  assert.equal(spxFrom(YH.slice(-200), FR).src, "FRED");
  assert.equal(spxFrom(YH.slice(0, -5), FR).src, "FRED", "Yahoo отстал — берётся FRED");
  assert.equal(spxFrom(YH.slice(0, -1), FR).src, "Yahoo", "одна дата — Yahoo");
  assert.equal(spxFrom(YH, null).src, "Yahoo");
  assert.equal(spxFrom(null, null), null);
});
test("дневник берёт тот же ряд из снимка", () => {
  const snap = { responses: { "yix:GSPC": FIX.yix, "fred:SP500": { observations: FIX.fred.map(([date, value]) => ({ date, value })) } } };
  assert.deepEqual(snapshotSpx(snap).at(-1), { d: "2026-12-21", v: 7349.16 });
  const old = { responses: { "yix:GSPC": FIX.yix.slice(0, -5), "fred:SP500": snap.responses["fred:SP500"] } };
  assert.equal(snapshotSpx(old).reduce((m, p) => (p.d > m ? p.d : m), ""), "2026-12-18");
});

/* ---- торговая сессия ---- */
test("праздник 26.11.2026: VIX и HY за День благодарения сессию не двигают", () => {
  const h = FIX.holidays["2026-11-26"], s = pts(h.spx), v = pts(h.vix), hy = pts(h.hy);
  assert.equal(v.at(-1).d.toISOString().slice(0, 10), "2026-11-26", "у VIX есть значение за праздник");
  assert.equal(sessionOf(s, [v, hy], "2026-11-27"), "2026-11-25");
});
test("воскресенье 31.05.2026: HY за конец месяца сессию не двигает", () => {
  const h = FIX.holidays["2026-05-31"], hy = pts(h.hy);
  assert.equal(hy.at(-1).d.toISOString().slice(0, 10), "2026-05-31");
  assert.equal(sessionOf(pts(h.spx), [pts(h.vix), hy], "2026-05-31"), "2026-05-29");
});
test("без S&P — самая поздняя из прочих дат, без всего — сегодня", () => {
  const h = FIX.holidays["2026-05-31"];
  assert.equal(sessionOf(null, [pts(h.vix), null], "2026-06-01"), "2026-05-29");
  assert.equal(sessionOf([], [], "2026-06-01"), "2026-06-01");
});
test("страница: карточки, «Индексы», дневник и сессия читают один ряд", () => {
  assert.equal((page.match(/const \{rows:s,tag\}=await spxSeries\(\);/g) || []).length, 2, "две карточки S&P");
  assert.match(page, /const spx=\(spxNow\(\)\|\|\{\}\)\.rows, asOf=/);
  assert.match(page, /const spx=\(spxNow\(\)\|\|\{\}\)\.rows;\n {4}if\(el\)\{/);
  assert.match(page, /function dataAsOfNow\(\)\{return sessionOf\(\(spxNow\(\)\|\|\{\}\)\.rows,/);
});

console.log(`S&P и сессия: ${passed} пройдено, ${failures} провалено`);
process.exit(failures ? 1 : 0);
