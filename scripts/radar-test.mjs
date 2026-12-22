// Тест радара ИИ вне корзины (v5.9). Без сети: ⟦NEWS-CORE⟧ и ⟦RADAR-CORE⟧ исполняются из docs/index.html.
// Фикстура — заголовки и вердикты судьи из снимка 22.12.2026. Запуск: node scripts/radar-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let failures = 0, passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log("ok  ", name); }
  catch (e) { failures++; console.log("FAIL", name, "\n     ", e && e.message || e); }
};
const page = readFileSync("docs/index.html", "utf-8").replace(/\r\n/g, "\n");
const core = (n) => { const m = page.match(new RegExp("/\\* ⟦" + n + "-CORE⟧ \\*/\\n([\\s\\S]*?)\\n/\\* ⟦/" + n + "-CORE⟧ \\*/")); if (!m) throw new Error("в docs/index.html нет ядра " + n); return m[1]; };
const FIX = JSON.parse(readFileSync("scripts/fixtures/radar-2026-12-22.json", "utf-8"));
const cycle = (n) => JSON.parse(page.match(new RegExp(n + ":\\s*(\\[[^\\]]*\\])"))[1]);
const CONFIG = { CYCLE: { capexTickers: cycle("capexTickers"), bdcTickers: cycle("bdcTickers") } }, NAMES = cycle("radarNames");
const N = new Function("CONFIG", core("NEWS") + "\n" + core("RADAR") + "\nreturn {newsMatch,newsClass,newsSubject,newsDriver,verEntry,newsTally,newsDet,radarOf};")(CONFIG);
const VER = new Map(FIX.ver.map((e) => [e[0], N.verEntry(e)]));
/* та же сборка записи, что в applyVer страницы */
const item = (h, t = 1, feed = "MSFT", src = "Yahoo", ver = VER) => { const m = N.newsMatch(h, [feed], src).capex; if (!m) return null; const v = ver.get(h);
  return { h, t, src, m, cls: N.newsClass(m, h, src, v), sym: N.newsSubject(m, "capex", v), driver: N.newsDriver(m, h, v) }; };
const live = FIX.news.map(([h, t, feed, src]) => item(h, t, feed, src)).filter(Boolean);
const judged = (h, driver = "retreat", cls = "fact", subject = "none") => item(h, 1, "MSFT", "Yahoo", new Map([[h, { cls, subject, driver }]]));

test("девять имён в картридже цикла", () => assert.deepEqual(NAMES, ["Nscale", "Nebius", "IREN", "TeraWulf", "Applied Digital", "Crusoe", "OpenAI", "Anthropic", "xAI"]));
test("снимок 22.12.2026: два факта-отступления про Nscale — одно событие", () => {
  const facts = live.filter((x) => x.cls === "fact" && x.driver === "retreat" && !x.sym);
  assert.equal(facts.length, 2); assert.ok(facts.every((x) => /Nscale/.test(x.h)));
  const r = N.radarOf(live, NAMES);
  assert.deepEqual(r.map((e) => [e.co, e.n]), [["Nscale", 2]]); assert.equal(r[0].t, Math.max(...facts.map((x) => x.t)));
});
test("пункты и состояние капекса радар не меняет: в счёт детектора эти события не входят", () => {
  const T = N.newsTally(live), D = N.newsDet(T, "capex");
  assert.deepEqual([D.st, D.pts, D.fT], ["calm", 0, 0]);
});
test("компания события — ближайшее имя перед глаголом, иначе первое в заголовке", () => {
  const who = (h) => N.radarOf([judged(h)], NAMES).map((e) => e.co)[0];
  assert.equal(who("Nscale halts construction of data center for Anthropic amid funding squeeze"), "Nscale");
  assert.equal(who("Anthropic partner Crusoe scraps data center in Texas on financing"), "Crusoe");
  assert.equal(who("Data center delays hit OpenAI as financing dries up"), "OpenAI");
});
test("не отступление, не факт и компания корзины — в радар не идут", () => {
  const h = "Nscale halts construction of data center on financing";
  assert.deepEqual(N.radarOf([judged(h, "friction")], NAMES).length, 0);
  assert.equal(N.radarOf([judged(h, "retreat", "opinion")], NAMES).length, 0);
  assert.equal(N.radarOf([judged("Oracle scraps data center for OpenAI on financing", "retreat", "fact", "ORCL")], NAMES).length, 0);
  assert.equal(N.radarOf([judged("Vantage halts construction of data center on financing")], NAMES).length, 0, "имени из списка нет");
  assert.deepEqual(N.radarOf([], NAMES), []); assert.deepEqual(N.radarOf(undefined, NAMES), []);
});
test("имя — целым словом: Irene и xAIR не считаются", () => {
  assert.equal(N.radarOf([judged("Irene Storm halts data center construction on financing")], NAMES).length, 0);
  assert.equal(N.radarOf([judged("xAIR halts data center construction on financing")], NAMES).length, 0);
});
test("страница: строка в карточке капекса и в «Повышенном внимании», в пункты и рубильник не входит", () => {
  assert.match(page, /state\.radar=radarOf\(\(state\.newsRaw\|\|\{\}\)\.capex,CONFIG\.CYCLE\.radarNames\);/);
  assert.match(page, /if\(\(state\.radar\|\|\[\]\)\.length\) watch\.push\(/);
  assert.match(page, /Отступают вне корзины \(0 пунктов\): /);
});

console.log(`радар: ${passed} пройдено, ${failures} провалено`);
process.exit(failures ? 1 : 0);
