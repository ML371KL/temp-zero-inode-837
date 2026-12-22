// Тест доходностей с treasury.gov в сборщике (v5.9): DGS2, DGS10, DFII10. Без сети.
//
// parseUST, addUST и UST_COL исполняются из scripts/fetch-snapshot.mjs. Фикстура — CSV Минфина за декабрь 2026 года и
// ряды FRED на 22.12.2026. Главное: вечером точка Минфина на месте, а когда FRED догоняет, ряд побайтно по числам тот же —
// уведомления пересмотра не видят.
// Запуск: node scripts/ust-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let failures = 0, passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log("ok  ", name); }
  catch (e) { failures++; console.log("FAIL", name, "\n     ", e && e.message || e); }
};
const src = readFileSync("scripts/fetch-snapshot.mjs", "utf-8").replace(/\r\n/g, "\n");
const { UST_COL, ustURL, parseUST, addUST } = (() => {
  const m = src.match(/\nconst UST_COL=[\s\S]*?\nfunction addUST\([\s\S]*?\n\}\n/);
  if (!m) throw new Error("в сборщике нет блока UST_COL…addUST");
  return new Function(m[0] + "\nreturn {UST_COL,ustURL,parseUST,addUST};")();
})();
const FIX = JSON.parse(readFileSync("scripts/fixtures/ust-2026-12.json", "utf-8"));
const obsOf = (k) => FIX.fred[k].map(([date, value]) => ({ date, value }));
const rowsOf = (k) => { const [kind, col] = UST_COL[k]; return parseUST(FIX[kind], [col])[col]; };
const nums = (obs) => obs.filter((o) => o.value !== ".").map((o) => [o.date, Number(o.value)]);

test("адрес Минфина: месяц в пути и в параметре, реальные — свой тип", () => {
  assert.equal(ustURL("nominal", "202612"), "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/2026/202612?type=daily_treasury_yield_curve&field_tdr_date_value_month=202612&page&_format=csv");
  assert.match(ustURL("real", "202701"), /csv\/2027\/202701\?type=daily_treasury_real_yield_curve&field_tdr_date_value_month=202701&/);
});
test("разбор: 21.12.2026 — 2 года 4,86, 10 лет 5,02, реальная 2,87", () => {
  const top = Object.fromEntries(Object.keys(UST_COL).map((k) => [k, rowsOf(k)[0]]));
  assert.deepEqual(top, { DGS2: ["2026-12-21", 4.86], DGS10: ["2026-12-21", 5.02], DFII10: ["2026-12-21", 2.87] });
});
test("не CSV и пропавшая колонка — ошибка, пустая ячейка — пропуск", () => {
  assert.throws(() => parseUST("<!doctype html><html>", ["2 Yr"]), /нет колонки/);
  assert.throws(() => parseUST('Date,"1 Mo"\n12/21/2026,4.31', ["2 Yr"]), /нет колонки «2 Yr»/);
  assert.deepEqual(parseUST('Date,"2 Yr"\n12/21/2026,\n12/18/2026,4.81', ["2 Yr"])["2 Yr"], [["2026-12-18", 4.81]]);
});
test("вечер 21.12: точка Минфина добавлена, прежние точки FRED не тронуты", () => {
  for (const k of Object.keys(UST_COL)) {
    const base = obsOf(k), out = addUST(base, rowsOf(k), null);
    assert.equal(base[0].date, "2026-12-18");
    assert.equal(out[0].date, "2026-12-21"); assert.equal(out[0].src, "ust");
    assert.deepEqual(out.slice(1), base, k);
  }
});
test("декабрь по дням: ряд «FRED до вчера + Минфин сегодня» = ряду, когда FRED догнал — пересмотра нет", () => {
  let checked = 0;
  for (const k of Object.keys(UST_COL)) {
    const full = obsOf(k), ust = rowsOf(k);
    for (let i = 0; i < full.length && full[i].date >= "2026-12-01"; i++) {
      if (full[i].value === ".") continue;
      const evening = addUST(full.slice(i + 1), ust.filter((r) => r[0] <= full[i].date), null);
      assert.deepEqual(nums(evening), nums(full.slice(i)), `${k} ${full[i].date}`); checked++;
    }
  }
  assert.ok(checked >= 40, "сверено точек: " + checked);
});
test("FRED догнал — его точка вместо точки Минфина; «.» за дату Минфина замещается", () => {
  const full = [{ date: "2026-12-21", value: "4.86" }, ...obsOf("DGS2")];
  assert.deepEqual(addUST(full, rowsOf("DGS2"), addUST(obsOf("DGS2"), rowsOf("DGS2"), null)), full);
  const dot = [{ date: "2026-12-21", value: "." }, ...obsOf("DGS2")], out = addUST(dot, rowsOf("DGS2"), null);
  assert.equal(out.filter((o) => o.date === "2026-12-21").length, 1); assert.equal(out[0].value, "4.86");
});
test("сайт Минфина не ответил: точка из прошлого снимка остаётся, дата карточки не откатывается", () => {
  const prev = addUST(obsOf("DGS10"), rowsOf("DGS10"), null);
  assert.deepEqual(addUST(obsOf("DGS10"), undefined, prev)[0], { date: "2026-12-21", value: "5.02", src: "ust" });
  assert.deepEqual(addUST(obsOf("DGS10"), undefined, null), obsOf("DGS10"), "нечего добавить — ряд прежний");
  const fixed = addUST(obsOf("DGS10"), [["2026-12-21", 5.03]], prev);
  assert.equal(fixed[0].value, "5.03", "новое значение Минфина сильнее прошлого снимка");
});
test("сборка: точки ставятся после слияния с прошлым снимком, для всех трёх рядов", () => {
  assert.ok(src.indexOf("R[\"fred:\"+k]={...j,observations:addUST(") > src.indexOf("merge с прошлым снимком пропущен"));
  assert.deepEqual(Object.keys(UST_COL), ["DGS2", "DGS10", "DFII10"]);
});

console.log(`доходности Минфина: ${passed} пройдено, ${failures} провалено`);
process.exit(failures ? 1 : 0);
