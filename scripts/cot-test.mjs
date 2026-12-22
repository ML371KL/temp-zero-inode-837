// Тест недельных точек карточки CFTC (v5.9). Без сети: ядро ⟦COT-CORE⟧ — из docs/index.html.
// С 16.12.2026 отчёт выходит дважды в неделю: в каждой неделе остаётся последняя точка, окно — 170 недель.
// Запуск: node scripts/cot-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let failures = 0, passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log("ok  ", name); }
  catch (e) { failures++; console.log("FAIL", name, "\n     ", e && e.message || e); }
};
const page = readFileSync("docs/index.html", "utf-8").replace(/\r\n/g, "\n");
const collector = readFileSync("scripts/fetch-snapshot.mjs", "utf-8").replace(/\r\n/g, "\n");
const { cotWeekly, COT_WEEKS } = (() => {
  const m = page.match(/\/\* ⟦COT-CORE⟧ \*\/\n([\s\S]*?)\n\/\* ⟦\/COT-CORE⟧ \*\//);
  if (!m) throw new Error("в docs/index.html нет блока ⟦COT-CORE⟧");
  return new Function(m[1] + "\nreturn {cotWeekly,COT_WEEKS};")();
})();
const at = (d, v) => ({ d: new Date(d + "T00:00:00Z"), v });
const days = (r) => r.map((p) => p.d.toISOString().slice(0, 10));

test("снимок 22.12.2026: понедельник 14.12 и среда 16.12 — одна неделя, остаётся 16.12", () => {
  const r = cotWeekly([at("2026-12-01", -2), at("2026-12-08", -3.2), at("2026-12-14", -1.5), at("2026-12-16", -1.7)]);
  assert.deepEqual(days(r), ["2026-12-01", "2026-12-08", "2026-12-16"]);
  assert.equal(r.at(-1).v, -1.7);
});
test("неделя — с понедельника по воскресенье; вторничный ряд прежних лет не меняется", () => {
  assert.deepEqual(days(cotWeekly([at("2026-12-20", 1), at("2026-12-21", 2)])), ["2026-12-20", "2026-12-21"]);
  const tue = Array.from({ length: 170 }, (_, i) => ({ d: new Date(Date.UTC(2023, 8, 5) + i * 7 * 864e5), v: i }));
  assert.deepEqual(cotWeekly(tue), tue);
});
test("два отчёта в неделю, 340 строк — 170 недель", () => {
  const two = Array.from({ length: 340 }, (_, i) => ({ d: new Date(Date.UTC(2026, 11, 14) + (Math.floor(i / 2) * 7 + (i % 2) * 2) * 864e5), v: i }));
  const r = cotWeekly(two);
  assert.equal(r.length, 170); assert.ok(r.every((p) => p.v % 2 === 1), "в каждой неделе — вторая точка");
  assert.equal(COT_WEEKS, 170);
});
test("запрос — 340 строк и на странице, и в сборщике; в подписи нет дней недели", () => {
  const url = (s) => s.match(/const CFTC_ES_URL="([^"]+)"/)[1];
  assert.equal(url(page), url(collector)); assert.match(url(page), /\$limit=340&/);
  assert.doesNotMatch(page.match(/addInd\(\{id:"cot_es"[\s\S]*?\n \}\}\);/)[0], /вторник|пятниц/);
});

console.log(`CFTC: ${passed} пройдено, ${failures} провалено`);
process.exit(failures ? 1 : 0);
