// Регрессионный тест движка панели: страница исполняется в настоящем Chrome на текущем снимке.
//
// Движок живёт в браузере (docs/index.html), и Node-тест логики без браузера проверял бы копию, а не
// оригинал. Поэтому страница поднимается целиком (свой статический сервер, Chrome из CHROME_PATH) и
// проверяется то, что видит пользователь и что читают уведомления и сервер ступени:
//   1) страница досчитывается без ошибок JS;
//   2) решение state.decision внутренне согласовано (доля ∈ {0, 50, 100}, режим ↔ ступень, риск
//      просадки в (0, 1), действие и границы на месте, общий балл = агрегация карточек + детекторы);
//   3) машина ступеней в режиме писателя: кандидат ждёт следующей торговой сессии, шаг — одна
//      ступень, откат внутри гистерезиса снимает кандидата, долгий перерыв не «протухает» сигнал,
//      память браузера в режиме писателя не трогается.
// Запуск: CHROME_PATH=/path/to/chrome node scripts/engine-test.mjs  (нужен puppeteer-core).
import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { PAGE_EXTRACTOR } from "./notify.mjs";   /* v5.3: тот же текст, что уведомитель исполняет в Chrome */

const require = createRequire(import.meta.url);
const DIR = process.env.ENGINE_TEST_DIR || "docs";
const PAGE = readFileSync(join(DIR, "index.html"), "utf-8").replace(/\r\n/g, "\n");
const CHROME = process.env.CHROME_PATH;
if (!CHROME) { console.error("нужен CHROME_PATH"); process.exit(2); }
let puppeteer;
try { puppeteer = require("puppeteer-core"); }
catch { puppeteer = require(join(process.env.PUPPETEER_DIR || "", "node_modules/puppeteer-core")); }

const TYPES = { ".html": "text/html; charset=utf-8", ".json": "application/json", ".js": "text/javascript", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const path = decodeURIComponent(req.url.split("?")[0]);
  const file = join(DIR, path === "/" ? "index.html" : path);
  if (!file.startsWith(join(DIR)) || !existsSync(file)) { res.writeHead(404); res.end(); return; }  /* join: абсолютный путь Windows со слэшами */
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream" });
  res.end(readFileSync(file));
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const URL = `http://127.0.0.1:${server.address().port}/index.html`;
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
/* исполняется на странице: пересечения подписей #hero с линиями балла, S&P, сеткой и между собой */
const HERO_CHECK = String.raw`()=>{ const svg=document.getElementById("hero"), T=[...svg.querySelectorAll("text")].map(t=>{const b=t.getBBox(); return {t:t.textContent,x:b.x,y:b.y+b.height*.18,X:b.x+b.width,Y:b.y+b.height*.84};}), bad=[], R=svg.getBoundingClientRect();
  const segs=[]; for(const [q,n] of [[".h-line:not(.hh)","балл"],[".h-spx","S&P"],[".h-ax","сетка"],[".h-th","порог"]]) for(const e of svg.querySelectorAll(q)){ if(e.tagName==="line"){segs.push([n,+e.getAttribute("x1"),+e.getAttribute("y1"),+e.getAttribute("x2"),+e.getAttribute("y2")]);continue;} let c=null; for(const m of e.getAttribute("d").matchAll(/([MLHV])\s*(-?[\d.]+)(?:[ ,]+(-?[\d.]+))?/g)){ const p=m[1]==="H"?[+m[2],c[1]]:m[1]==="V"?[c[0],+m[2]]:[+m[2],+m[3]]; if(m[1]!=="M") segs.push([n,...c,...p]); c=p; } }
  for(const t of T){ if(t.x<-1||t.X>R.width+1) bad.push("за краем: "+t.t); for(const [n,a,b,c,d] of segs){ let k0=0,k1=1; const dx=c-a,dy=d-b; let ok=true; for(const [p,q] of [[-dx,a-t.x],[dx,t.X-a],[-dy,b-t.y],[dy,t.Y-b]]){ if(p===0){if(q<0) ok=false;} else {const r=q/p; if(p<0) k0=Math.max(k0,r); else k1=Math.min(k1,r);} } if(ok&&k0<k1){bad.push(t.t+" × "+n);break;} } for(const u of T) if(u!==t&&t.t<u.t&&t.x<u.X&&u.x<t.X&&t.y<u.Y&&u.y<t.Y) bad.push(t.t+" × "+u.t); } return [...new Set(bad)]; }`;
let failures = 0;
const test = async (name, fn) => {
  try { await fn(); console.log("ok  ", name); }
  catch (e) { failures++; console.log("FAIL", name, "\n     ", e && e.message || e); }
};

async function open(writerMemory) {
  /* у каждого прогона свой чистый контекст: иначе память ступени, записанная страницей-читателем,
     видна странице-писателю того же origin */
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(String(e && e.message || e)));
  if (writerMemory !== undefined)
    await page.evaluateOnNewDocument(m => { window.__RUNG_WRITER = { memory: m }; }, writerMemory);
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => typeof state !== "undefined" && state.settled === true, { timeout: 150000 });
  return { page, errors };
}

try {
  const { page, errors } = await open();
  await test("страница досчитывается без ошибок JS", async () => {
    assert.deepEqual(errors, []);
  });
  const d = await page.evaluate(() => state.decision);
  // Точные балл и опережающие (в решении они округлены до сотых): та же арифметика, что в compute().
  const exact = await page.evaluate(() => ({ score: Math.max(-100, Math.min(100, aggregate({}).composite + state.detPts)), lead: state.leadScore }));
  await test("решение на месте и согласовано", async () => {
    assert.equal(d.v, 5);
    assert.equal(d.settled, true);
    assert.ok([0, 50, 100].includes(d.pct), "доля " + d.pct);
    assert.ok(["low", "moderate", "elevated", "crisis", "nodata"].includes(d.regime));
    // v5.2.1: правило страницы — режим считается по СИГНАЛЬНОЙ ступени: сырая, если сдвиг к ней прошёл запас ±HYST,
    // иначе исполненная. Исполненная может отставать от сигнальной законно — при заморозке повышения или ожидании
    // подтверждения на следующей сессии; прежняя проверка «режим по исполненной ступени» ложно падала на настоящем
    // журнале прода (50% при «умеренном» из-за заморозки). Пороги — из страницы, само правило записано здесь заново.
    const m = PAGE.match(/const T1=(-?\d+), T2=(-?\d+), G=(-?\d+), HYST=(\d+), PCT=\[[^\]]*\], LOW=(\d+), LOWLEAD=(\d+);/);
    assert.ok(m, "на странице нет строки порогов лестницы");
    const [T1, T2, G, HYST, LOW, LOWLEAD] = m.slice(1).map(Number);
    const rungFrom = (c, l) => (c >= T1 ? 2 : c >= T2 ? 1 : l <= G ? 0 : 1);
    if (!d.noData) {
      const { score, lead } = exact, cur = d.rung;
      assert.equal(d.raw, d.override ? 0 : rungFrom(score, lead), "сырая ступень не по порогам");
      const passes = (d.raw > cur && rungFrom(score - HYST, lead - HYST) > cur) || (d.raw < cur && rungFrom(score + HYST, lead + HYST) < cur);
      const sig = d.override ? 0 : passes ? d.raw : cur;
      const want = sig === 0 ? "crisis" : sig === 1 ? "elevated" : score >= LOW && lead >= LOWLEAD ? "low" : "moderate";
      assert.equal(d.regime, want, `режим ${d.regime} при исполненной ступени ${cur}, сырой ${d.raw}, сигнальной ${sig}`);
      if (sig !== cur) assert.ok(d.pend != null || d.frozen || (d.freezeBy || []).length,
        `доля ${d.pct}% отстаёт от сигнальной ступени ${sig} без кандидата и без заморозки`);
    }
    assert.ok(d.tail == null || (d.tail.p > 0 && d.tail.p < 1), "риск просадки вне (0, 1)");
    assert.ok(typeof d.action === "string" && d.action.length > 10, "нет текста действия");
    assert.match(d.dataAsOf, /^\d{4}-\d{2}-\d{2}$/);
    if (d.rung === 2 && !d.noData && !d.override) assert.equal(d.triggers.down.composite, -13);
  });
  await test("общий балл = агрегация карточек + детекторы", async () => {
    const r = await page.evaluate(() => ({ agg: aggregate({}).composite, det: state.detPts, comp: state.decision.composite }));
    assert.ok(Math.abs(Math.max(-100, Math.min(100, r.agg + r.det)) - r.comp) < 0.01, JSON.stringify(r));
  });
  await test("на экране нет прежних противоречивых указаний", async () => {
    const t = await page.evaluate(() => document.getElementById("verdictBox").innerText);
    assert.ok(!/Сигнал сокращать/.test(t), "статичный «сигнал сокращать» вернулся");
    assert.ok(!/ПОКУПАТЬ|ДОКУПАТЬ ВЫБОРОЧНО/.test(t), "глагольные вердикты вернулись");
  });
  await test("блок «Индексы»: строка S&P совпадает с карточками, блок вне ИИ-разбора и покрытия", async () => {
    const r = await page.evaluate(() => {
      const rows = [...document.querySelectorAll("#card_indices tbody tr")].map(tr => [...tr.children].map(td => td.textContent));
      const snap = buildSnapshot();
      return { rows, vTail: Math.round(state.decision.tail.p * 100) + "%", spxDelta: (state.data.spx || {}).delta || "",
        cover: state.decision.coverage, total: IND.filter(i => !i.optional && !i.info).length,
        ai: Object.keys(snap.block_scores).some(t => /^Индексы/.test(t)) || snap.indicators.some(i => /^Индексы/.test(i.block)),
        flagHidden: document.getElementById("idxFlag").hidden };
    });
    assert.deepEqual(r.rows.map(x => x[0]), ["S&P 500", "Dow Jones", "Nasdaq-100", "Russell 2000", "S&P равновзв."]);
    assert.equal(r.rows[0][3], r.vTail, "риск −10% строки S&P = модель вердикта");
    const m = /^([+−-]?)(\d+,\d)%/.exec(r.spxDelta);
    if (m) assert.equal(r.rows[0][2].replace("−", "-"), (m[1] === "+" ? "+" : m[1] ? "-" : "") + m[2] + "%", "к 200-дн. строки S&P = карточка тренда");
    for (const row of r.rows) assert.ok(row.slice(1).every(c => c === "—" || /^[+−]?\d+(,\d)?%$/.test(c)), "формат чисел: " + row.join(" | "));
    assert.equal(r.cover.total, r.total, "блок не меняет покрытие");
    assert.equal(r.ai, false, "блок «Индексы» не должен попадать в ИИ-разбор");
  });
  await test("v5.3: «Домохозяйства и жильё» — балл, доля, режим и покрытие без карточки те же; ИИ видит, уведомитель нет", async () => {
    const r = await page.evaluate((EX) => {
      const ind = IND.find(i => i.id === "households");
      if (!ind) return { missing: true };
      const pick = () => { const d = state.decision;
        return JSON.stringify({ comp: d.composite, lead: d.lead, pct: d.pct, rung: d.rung, raw: d.raw, regime: d.regime, cover: d.coverage,
          agg: aggregate({}).composite, bd: state.breakdown && state.breakdown.total, tiles: state.tiles, badges: state.blockBadges }); };
      const withCard = pick(), k = IND.indexOf(ind), saved = state.data.households;
      IND.splice(k, 1); delete state.data.households; compute();
      const without = pick();
      IND.splice(k, 0, ind); state.data.households = saved; compute();
      const again = pick();
      /* ИИ-снимок и уведомитель — на загруженной карточке; если снимок ещё без рядов, подставляется её форма */
      const fake = { value: "48,1", delta: "перцентиль <1 с 1978 года", note: "", zi: 0, date: new Date(), series: [], rows: [] };
      state.data.households = saved || fake;
      const snap = buildSnapshot(), ext = new Function("return " + EX)();
      state.data.households = saved;
      const card = document.getElementById("card_households");
      return { info: ind.info, notify: ind.notify, block: ind.block, withCard, without, again, loaded: !!saved,
        ai: snap.indicators.find(i => i.name === ind.name) || null, ext: ext.indicators.map(i => i.id),
        rows: [...card.querySelectorAll(".hh-tab tbody tr")].map(tr => [...tr.children].map(td => td.textContent)),
        text: card.innerText, wide: getComputedStyle(card).gridColumnEnd };
    }, PAGE_EXTRACTOR);
    assert.ok(!r.missing, "карточки households нет в IND");
    assert.deepEqual([r.info, r.notify, r.block], [true, false, "context"]);
    assert.equal(r.without, r.withCard, "без карточки балл/доля/режим/покрытие другие");
    assert.equal(r.again, r.withCard, "повторный расчёт с карточкой разошёлся");
    assert.ok(r.ai && r.ai.type === "info" && /справочно/.test(r.ai.score) && /^Контекст/.test(r.ai.block), "в ИИ-снимке — как прочие карточки «Контекста»");
    assert.ok(!r.ext.includes("households"), "уведомитель не должен видеть карточку");
    if (r.loaded) {
      assert.equal(r.rows.length, 6, "шесть строк");
      for (const row of r.rows) assert.ok(row.length === 2 && row[1] === "нет данных" || row.length === 4, "строка: " + row.join(" | "));
      assert.ok(!/(^|[\s(])-\d/.test(r.text), "дефис перед числом на карточке");
    } else console.log("      (в снимке пока нет рядов карточки — проверены расчёт без неё, ИИ и уведомитель)");
  });
  await test("v5.9: «Экономика сейчас», «Деньги под ИИ» и «До переключения» — вне балла, доли и покрытия; ИИ видит, уведомитель нет", async () => {
    /* снимок может быть ещё без новых ключей: ряды подставляются из фикстур на время проверки */
    const EC = JSON.parse(readFileSync("scripts/fixtures/econ-2026-12-22.json", "utf-8"));
    const r = await page.evaluate(async (EX, ec) => {
      const pick = () => { const d = state.decision; return JSON.stringify({ comp: d.composite, lead: d.lead, coin: d.coin, pct: d.pct, rung: d.rung, raw: d.raw, regime: d.regime, tail: d.tail, cover: d.coverage, mem: d.memory,
        bd: state.breakdown && state.breakdown.total, tiles: state.tiles, strip: document.getElementById("actionStrip").innerHTML }); };
      const ids = ["econ", "ai_cash"], inds = ids.map(id => IND.find(i => i.id === id)), before = pick();
      const saved = Object.fromEntries(ids.map(id => [id, state.data[id]])), R = SNAP.responses, had = Object.fromEntries(["frb:recprob", "sec:capex"].map(k => [k, R[k]])), fc = {};
      for (const k in ec.fred) { fc[k] = FREDCACHE[k]; FREDCACHE[k] = { obs: ec.fred[k].map(([d, v]) => ({ d: new Date(d + "T00:00:00Z"), v })), ts: Date.now() }; }
      R["frb:recprob"] = ec.prob; R["sec:capex"] = { day: "2026-12-22", q: [{ q: "2025Q3", end: "2025-09-30", c: 105.8, o: 167.1 }, { q: "2026Q2", end: "2026-06-30", c: 181.5, o: 186.4 }, { q: "2026Q3", end: "2026-09-30", c: 230.4, o: 198.6 }] };
      for (const i of inds) await loadOne(i);
      const txt = Object.fromEntries(ids.map(id => [id, document.getElementById("card_" + id).textContent]));
      const rows = document.querySelectorAll("#card_econ .it[data-k] svg").length;
      for (const k in fc) if (fc[k]) FREDCACHE[k] = fc[k]; else delete FREDCACHE[k];
      compute(); const withCards = pick(), snap = buildSnapshot(), ext = new Function("return " + EX)();
      const at = inds.map(i => IND.indexOf(i)); inds.forEach(i => IND.splice(IND.indexOf(i), 1)); ids.forEach(id => delete state.data[id]); compute(); const without = pick();
      at.forEach((k, n) => IND.splice(k, 0, inds[n])); Object.assign(state.data, saved); for (const k in had) if (had[k] === undefined) delete R[k]; else R[k] = had[k];
      for (const i of inds) await loadOne(i); compute();
      const w = state.switch, base = aggregate({}).composite;
      const step = w && w.edges.map(e => { const i = IND.find(x => x.id === e.id), x = state.data[e.id], z = i.zone(e.at + (e.at > x.x || (e.at === x.x && i.zone(e.at - i.edge.mv * 1e-6, x.c || {}) === x.zi) ? 1 : -1) * i.edge.mv * 1e-6, x.c || {}); return Math.abs(aggregate({ [e.id]: i.zones[z].s }).composite - base - e.ds); });
      return { before, withCards, without, after: pick(), flags: inds.map(i => [i.info, i.notify]), ai: ids.map(id => (snap.indicators.find(i => i.name === IND.find(x => x.id === id).name) || {}).type), aiRows: (snap.indicators.find(i => i.name === "Экономика сейчас") || {}).rows,
        toSwitch: !!snap.to_switch, ext: ext.indicators.map(i => i.id), txt, rows, step, top: document.querySelectorAll("#vSwitch > table.near tr:not(:has(th))").length, all: document.querySelectorAll("#vSwitch table.near tr:not(:has(th))").length, steps: document.querySelectorAll("#vSwitch .steps .k i").length,
        scen: w && w.scen, cur: state.decision.rung, ok: !state.decision.override && !state.decision.noData, order: [...document.querySelectorAll("main > section")].map(s => s.id).join(" "),
        zones: IND.filter(i => !i.info && state.data[i.id]).every(i => i.zone(state.data[i.id].x, state.data[i.id].c || {}) === state.data[i.id].zi) };
    }, PAGE_EXTRACTOR, EC);
    assert.equal(r.withCards, r.before, "с новыми карточками решение другое"); assert.equal(r.without, r.before, "без новых карточек решение другое"); assert.equal(r.after, r.before);
    assert.deepEqual(r.flags, [[true, false], [true, false]]); assert.deepEqual(r.ai, ["info", "info"], "в ИИ-снимке");
    assert.ok(!r.ext.includes("econ") && !r.ext.includes("ai_cash"), "уведомитель не должен видеть карточки");
    assert.match(r.txt.econ, /Рост умеренный, замедляется · инфляция ускоряется · найм слабый, увольнений нет · вероятность рецессии 17% — обычный уровень/);
    assert.equal(r.rows, 11, "одиннадцать показателей, у каждого график"); assert.ok(r.aiRows.length === 11 && /^ВВП, оценка GDPNow: 1,5%, было 3,3% прошлый кв\., данные за IV кв\. 2026$/.test(r.aiRows[0]), r.aiRows[0]);
    assert.match(r.txt.ai_cash, /116\s*%[\s\S]*III кв\. 2026: капекс 230, поток 199 млрд \$ · квартал назад 97% · год назад 63%/);
    assert.equal(r.order, "reason change econ monitors alarms risk why", "порядок страницы — ход решения");
    assert.ok(r.zones, "зона карточки не равна zone(x)");
    if (r.ok) { assert.ok(r.toSwitch && (r.cur === 2 ? r.top === 0 : r.top > 0 && r.top <= 7) && r.all === r.step.length && r.step.every(x => x < 1e-9), "пороги: ближайшие на виду, остальные раскрываются, сдвиг — разница агрегаций");
      if (r.cur === 2) assert.ok(r.scen.length === 5 && r.steps === 6 && r.scen.every(s => [0, 50, 100].includes(s.pct))); else assert.equal(r.scen, null); }
  });
  await test("v5.9: риск падения не зависит от поправки паники; поправка входит в общий балл", async () => {
    const r = await page.evaluate(() => {
      const keep = [state.vix, state.vixTerm], rec = () => ({ c: state.decision.composite, p: state.decision.tail && state.decision.tail.p, pts: state.panicPts, idx: document.querySelector("#idx_spx td:last-child").textContent, small: document.getElementById("vTail").textContent, avg: document.getElementById("vTailAvg").textContent, want: tailRange(state.decision.tail.p, TAIL_HIST.find(b => b[2] === state.decision.tail.band)), note: !document.getElementById("vTailNote").hidden });
      state.vix = 18; state.vixTerm = 0.9; compute(); const calm = rec();
      state.vix = 36; state.vixTerm = 1.2; compute(); const panic = rec();
      [state.vix, state.vixTerm] = keep; compute(); return { calm, panic, slow: state.slowScore };
    });
    if (r.calm.p == null) return;
    const want = Math.round(15 * Math.max(0, Math.min(1, (r.slow - 5) / 10)) + 1e-9);
    assert.equal(r.panic.pts, want); assert.ok(Math.abs(r.panic.c - r.calm.c - want) < 0.011, JSON.stringify(r));
    assert.equal(r.panic.p, r.calm.p, "риск на плитке"); assert.equal(r.panic.idx, r.calm.idx, "риск в «Индексах»");
    const [lo, hi] = r.calm.want; assert.equal(r.calm.small, (lo === hi ? lo : lo + "–" + hi) + "%", "риск — один диапазон"); assert.ok(lo <= Math.round(r.calm.p * 100) && Math.round(r.calm.p * 100) <= hi, "модель внутри диапазона"); assert.equal(r.calm.avg, (hi < 17 ? "Ниже обычного" : lo > 17 ? "Выше обычного" : "Как обычно") + ": в среднем 17%"); assert.equal(r.calm.note, false);
    assert.equal(r.panic.small, r.calm.small, "диапазон — по баллу без поправки паники"); assert.equal(r.panic.note, want > 0, "пометка «без поправки паники»");
  });
  await test("v6.0.1: вердикт говорит, что видит панель, а не куда пойдёт рынок; виден и на телефоне", async () => {
    const r = await page.evaluate(() => {
      const keep = [state.vix, state.vixTerm], rec = () => { const d = state.decision, F = state.detFired || {}, el = document.querySelector("#actionStrip .as-act");
        return { a: d.action, shown: !!el && el.innerText.includes(d.action) && getComputedStyle(el).display !== "none", c: d.composite, pts: state.panicPts, plain: d.rung === 2 && d.pend == null && !d.override && !d.noData && !d.frozen, det: !!(F.fund || F.capex || F.bdc) }; };
      state.vix = 18; state.vixTerm = 0.9; compute(); const calm = rec();
      state.vix = 36; state.vixTerm = 1.2; compute(); const panic = rec();
      [state.vix, state.vixTerm] = keep; compute(); return { calm, panic };
    });
    for (const [k, x] of Object.entries(r)) {
      assert.ok(x.shown, k + ": вердикт не показан"); assert.doesNotMatch(x.a, /полную долю/);
      if (!x.plain || / → \d+% нормы/.test(x.a)) continue;
      const want = x.c < -10 || x.det ? /^Риск вырос, но до порога/ : x.pts ? /^На рынке паника, но кредит и экономика держатся — 100% нормы/ : /^Кризиса не видно — 100% нормы\. Обычная коррекция на 10–15% возможна\.$/;
      assert.match(x.a, want, k + ": " + JSON.stringify(x));
    }
    await page.setViewport({ width: 375, height: 800 });
    const phone = await page.evaluate(() => { const e = document.querySelector("#actionStrip .as-act"), b = e.getBoundingClientRect(); return { h: b.height, over: document.documentElement.scrollWidth - innerWidth }; });
    await page.setViewport({ width: 1280, height: 900 });
    assert.ok(phone.h > 10 && phone.over <= 0, "на телефоне: " + JSON.stringify(phone));
  });
  await test("v5.4: новостные детекторы считают только отступления; заморозку дают только сработавшие", async () => {
    const r = await page.evaluate(() => {
      const last = id => (DETECTORS.find(d => d.id === id) || {}).last || {};
      const cap = last("d_capex"), Tc = newsTally(state.news.capex || []);
      return { st: cap.st, pts: cap.pts, inputs: cap.inputs || "", want: newsDet(Tc, "capex"), retreat: Tc.fN + Tc.uN, latched: !!cap.latched,
        fric: Tc.fric, fired: state.detFired || {}, freezeBy: state.decision.freezeBy || [], newsAt: !!state.newsAt };
    });
    assert.ok(r.newsAt, "сканер новостей не отработал");
    /* v5.8.0: без новостей СРАБОТАЛ может держаться до развязки — тогда это −15 и строка удержания */
    if (r.latched) assert.deepEqual([r.st, r.pts], ["fired", -15], "удержание капекса — СРАБОТАЛ, −15");
    else assert.deepEqual([r.st, r.pts], [r.want.st, r.want.pts], "капекс считает не по правилу v5.4");
    if (!r.retreat && !r.latched) assert.deepEqual([r.st, r.pts], ["calm", 0], "без отступлений капекс СПОКОЙНО, 0");
    if (!r.fired.capex) assert.ok(!r.freezeBy.includes("Капекс"), "заморозка капексом без срабатывания");
    if (!r.fired.bdc) assert.ok(!r.freezeBy.includes("Стресс BDC"), "заморозка BDC без срабатывания");
    assert.match(r.inputs, r.latched ? /^удержание до развязки: / : /^отступление: фактов \d+/, "строка детектора начинается с отступлений или удержания");
    console.log("      капекс:", r.st, r.pts, "·", r.inputs.replace(/\s+/g, " ").slice(0, 160));
  });
  await test("v5.5: поправка владельца — выключенная не меняет вывода, включённая: min(модель, cap), модель прежняя", async () => {
    const r = await page.evaluate(() => {
      const strip = () => document.getElementById("actionStrip").innerHTML;
      const snapDec = () => JSON.stringify(buildSnapshot().decision);
      const cfg0 = state.ownerCfg;
      const fileOff = { dec: JSON.stringify(state.decision), strip: strip(), ai: snapDec(), cfg: JSON.stringify(cfg0) };
      state.ownerCfg = null; compute();
      const noFile = { dec: JSON.stringify(state.decision), strip: strip(), ai: snapDec() };
      const day = etToday(), sh = n => new Date(Date.parse(day + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
      state.ownerCfg = { cap: 50, since: sh(-10), until: sh(10), reason: "тест поправки" }; compute();
      const on = { owner: state.decision.owner, pct: state.decision.pct, rung: state.decision.rung, memory: JSON.stringify(state.decision.memory),
        composite: state.decision.composite, strip: document.getElementById("actionStrip").innerText, cut: document.querySelector("#actionStrip .share").classList.contains("cut"), ai: buildSnapshot().decision.owner_override || "" };
      state.ownerCfg = { cap: 50, since: sh(-20), until: sh(-1), reason: "истекла" }; compute();
      const expired = !("owner" in state.decision);
      state.ownerCfg = cfg0; compute();
      return { fileOff, noFile, on, expired, back: JSON.stringify(state.decision) === fileOff.dec };
    });
    assert.equal(r.fileOff.cfg, JSON.stringify({ cap: null }), "docs/owner.json — выключенная поправка");
    assert.ok(!JSON.parse(r.fileOff.dec).owner && !/Вы держите/.test(r.fileOff.strip) && !/owner_override/.test(r.fileOff.ai), "выключенная поправка — полей нет");
    assert.equal(r.noFile.dec, r.fileOff.dec, "решение побайтно то же, что без файла");
    assert.equal(r.noFile.strip, r.fileOff.strip, "полоса доли побайтно та же");
    assert.equal(r.noFile.ai, r.fileOff.ai, "ИИ-снимок решения побайтно тот же");
    assert.equal(r.on.owner.eff, Math.min(r.on.pct, 50), "действующая доля = min(модель, cap)");
    assert.equal(r.on.owner.limiting, r.on.pct > 50);
    assert.equal(r.on.pct, JSON.parse(r.fileOff.dec).pct, "доля модели не меняется");
    assert.equal(r.on.memory, JSON.stringify(JSON.parse(r.fileOff.dec).memory), "память ступени не меняется");
    assert.equal(r.on.composite, JSON.parse(r.fileOff.dec).composite, "балл не меняется");
    if (r.on.owner.limiting) assert.match(r.on.strip, /Вы держите 50% — поправка до \d\d\.\d\d: тест поправки\. С \d\d\.\d\d: [+−]?\d+,\d п\.п\. к модели \(модель — 100%\)/);
    if (r.on.owner.limiting) { assert.match(r.on.strip, /По вашей поправке с \d/, "дата на карточке — поправки, а не ступени модели"); assert.ok(r.on.cut, "карточка с долей 50% бордовая и при обычном режиме"); }
    assert.match(r.on.ai, /поправка владельца: держать не больше 50%/);
    assert.ok(r.expired, "истёкшая поправка выключена");
    assert.ok(r.back, "после возврата файла решение прежнее");
  });
  await test("v5.6: «Всплеск покупок инсайдеров» — справка: балл, доля, режим и покрытие без карточки те же; уведомитель её не видит", async () => {
    const FIX = JSON.parse(readFileSync("scripts/fixtures/insider-breadth-2026-11-04.json", "utf-8"));
    const r = await page.evaluate(async (EX, fix) => {
      const ind = IND.find(i => i.id === "insider_surge");
      if (!ind) return { missing: true };
      /* карточка читает ТОЛЬКО снимок: если ключа ещё нет (сборщик не выкатан), подставляем фикстуру формы 840 на время проверки */
      const injected = !(SNAP && SNAP.responses && SNAP.responses["insider:breadth"] !== undefined);
      if (injected) { SNAP = SNAP || { responses: {} }; SNAP.responses["insider:breadth"] = fix.breadth; }
      const pick = () => { const d = state.decision;
        return JSON.stringify({ comp: d.composite, lead: d.lead, pct: d.pct, rung: d.rung, raw: d.raw, regime: d.regime, cover: d.coverage, mem: d.memory,
          agg: aggregate({}).composite, bd: state.breakdown && state.breakdown.total, tiles: state.tiles, badges: state.blockBadges, strip: document.getElementById("actionStrip").innerHTML }); };
      const k = IND.indexOf(ind), saved = state.data.insider_surge;
      await loadOne(ind); compute();
      const withCard = pick(), loaded = state.data.insider_surge;
      IND.splice(k, 1); delete state.data.insider_surge; compute();
      const without = pick();
      IND.splice(k, 0, ind); state.data.insider_surge = loaded; compute();
      const again = pick();
      const snap = buildSnapshot(), ext = new Function("return " + EX)();
      const card = document.getElementById("card_insider_surge");
      const out = { info: ind.info, notify: ind.notify, block: ind.block, withCard, without, again, loaded: !!loaded && loaded.zi != null,
        ai: snap.indicators.find(i => i.name === ind.name) || null, ext: ext.indicators.map(i => i.id),
        val: card.querySelector(".c-val").innerText, delta: card.querySelector(".c-delta").textContent, note: card.querySelector(".c-note").textContent,
        badge: card.querySelector(".c-score").innerText + " " + card.querySelector(".c-score").title, spark: !!card.querySelector(".c-spark svg path"), text: card.innerText };
      if (injected) delete SNAP.responses["insider:breadth"];
      state.data.insider_surge = saved; compute();
      return out;
    }, PAGE_EXTRACTOR, FIX);
    assert.ok(!r.missing, "карточки insider_surge нет в IND");
    assert.deepEqual([r.info, r.notify, r.block], [true, false, "context"], "info:true, notify:false — иначе уведомитель разошлёт релизы");
    assert.equal(r.without, r.withCard, "без карточки балл/доля/режим/покрытие/полоса другие");
    assert.equal(r.again, r.withCard, "повторный расчёт с карточкой разошёлся");
    assert.ok(r.loaded, "карточка не загрузилась из снимка");
    assert.ok(r.ai && r.ai.type === "info" && /справочно/.test(r.ai.score) && /^Контекст/.test(r.ai.block), "в ИИ-снимке — как прочие карточки «Контекста»");
    assert.ok(!r.ext.includes("insider_surge"), "уведомитель не должен видеть карточку");
    assert.equal(r.badge, "— вне балла");
    assert.match(r.val, /^[−-]?\d+,\d\d\s*z$/);
    assert.match(r.delta, /^порог 2 · (всплеск: [а-я]{3} \d{4}|всплесков за \d+ мес\. не было) · правило выкл\.$/);
    assert.ok(r.spark, "линия z нарисована");
    assert.ok(!/(^|[\s(])-\d/.test(r.text), "дефис перед числом на карточке");
  });
  /* сценарий правила инсайдеров на странице pg: данные подставляются в state.data, выключатель и поправка владельца — в state */
  const insiderRun = (pg) => pg.evaluate(() => {
      const strip = () => document.getElementById("actionStrip").innerHTML;
      const snapDec = () => JSON.stringify(buildSnapshot().decision);
      const day = etToday(), cfg0 = state.insiderCfg, own0 = state.ownerCfg, data0 = state.data.insider_surge;
      const mAdd = (m, n) => { const i = +m.slice(0, 4) * 12 + (+m.slice(5, 7) - 1) + n; return Math.floor(i / 12) + "-" + String(i % 12 + 1).padStart(2, "0"); };
      const cur = day.slice(0, 7);
      /* история: 30 полных месяцев до прошлого; всплеск surgeM; неполный текущий месяц */
      const mk = (surgeM, partialZ) => { const h = []; for (let k = 30; k >= 1; k--) { const m = mAdd(cur, -k); h.push({ m, z: m === surgeM ? 2.6 : 0.3, p: 0 }); }
        h.push({ m: cur, z: partialZ ?? 0.3, p: 1 }); return h; };
      const put = h => { state.data.insider_surge = { zi: 1, value: "0,30", date: new Date(), hist: h, series: [] }; };
      const rec = () => ({ dec: JSON.stringify(state.decision), strip: strip(), ai: snapDec(), decObj: state.decision, stripText: document.getElementById("actionStrip").innerText, aiObj: buildSnapshot().decision });
      const fileOff = rec(), cfgFile = JSON.stringify(cfg0);
      state.insiderCfg = null; compute(); const noFile = rec();
      put(mk(mAdd(cur, -3))); compute(); const offWithData = rec();                       /* данные есть, выключатель — файл репозитория */
      state.insiderCfg = { on: false }; compute(); const explicitOff = rec();
      state.insiderCfg = { on: true }; compute(); const on = rec();
      state.ownerCfg = { cap: 50, since: mAdd(cur, -1) + "-01", until: mAdd(cur, 1) + "-28", reason: "тест" }; compute(); const both = rec();
      state.ownerCfg = { cap: 0, since: mAdd(cur, -1) + "-01", until: mAdd(cur, 1) + "-28", reason: "тест" }; compute(); const bothZero = rec();
      state.ownerCfg = own0;
      put(mk(mAdd(cur, -20))); compute(); const oldSurge = rec();                          /* всплеск 20 месяцев назад — окно кончилось */
      put(mk(null, 3.5)); compute(); const partial = rec();                                /* z ≥ 2 только в неполном текущем месяце */
      state.data.insider_surge = null; compute(); const noData = rec();
      state.data.insider_surge = data0; state.insiderCfg = cfg0; state.ownerCfg = own0; compute();
      return { fileOff, noFile, offWithData, explicitOff, on, both, bothZero, oldSurge, partial, noData, cfgFile, back: JSON.stringify(state.decision) === fileOff.dec };
  });
  const insiderCheck = (r, wantPct) => {
    const base = JSON.parse(r.fileOff.dec);
    if (wantPct != null) assert.equal(base.pct, wantPct, "ступень модели в сценарии");
    assert.equal(r.cfgFile, JSON.stringify({ on: false }), "docs/insider-surge.json — выключенное правило");
    assert.ok(!base.insider && !/Правило инсайдеров/.test(r.fileOff.strip) && !/insider_rule/.test(r.fileOff.ai), "выключенное правило — полей нет");
    for (const k of ["noFile", "offWithData", "explicitOff", "oldSurge", "partial", "noData"]) {
      assert.equal(r[k].dec, r.fileOff.dec, k + ": решение побайтно то же");
      assert.equal(r[k].strip, r.fileOff.strip, k + ": полоса доли побайтно та же");
      assert.equal(r[k].ai, r.fileOff.ai, k + ": ИИ-снимок решения побайтно тот же");
    }
    /* включено */
    const o = r.on.decObj, ins = o.insider;
    assert.ok(ins, "правило включено, окно действует — поле decision.insider");
    assert.equal(ins.share, 100); assert.equal(ins.eff, 100); assert.equal(ins.final, 100);
    assert.equal(ins.lifting, base.pct < 100, "поднимает долю, только если модель ниже 100%");
    for (const k of ["pct", "rung", "composite", "lead", "raw", "regime", "since", "pend", "frozen", "action"]) assert.deepEqual(o[k], base[k], "модель не меняется: " + k);
    assert.deepEqual(o.memory, base.memory, "память ступени не меняется");
    assert.match(ins.since, /^\d{4}-\d{2}-01$/); assert.match(ins.until, /^\d{4}-\d{2}-\d{2}$/);
    if (ins.lifting) {
      assert.match(r.on.stripText, /Правило инсайдеров: 100% нормы до [а-я]{3} \d{4} \(всплеск покупок: [а-я]{3} \d{4}, z 2,6\)\. С [а-я]{3} \d{4}: [+−]?\d+,\d п\.п\. к модели \(модель — \d+%\)\./);
      assert.match(r.on.stripText, /^доля акций от вашей нормы\s*100%/i);
      assert.match(r.on.stripText, /По модели: /);
    } else assert.ok(!/Правило инсайдеров/.test(r.on.stripText), "модель уже 100% — строки нет");
    assert.match(r.on.aiObj.insider_rule, /правило всплеска покупок инсайдеров \(включено владельцем\): 100% нормы с /);
    /* поправка владельца старше */
    for (const [name, x, cap] of [["both", r.both, 50], ["bothZero", r.bothZero, 0]]) {
      assert.equal(x.decObj.owner.eff, cap, name + ": поправка — потолок над результатом правила");
      assert.equal(x.decObj.owner.limiting, true, name);
      assert.equal(x.decObj.insider.eff, 100, name + ": доля после правила");
      assert.equal(x.decObj.insider.final, cap, name + ": итоговая доля");
      assert.equal(x.decObj.pct, base.pct, name + ": доля модели прежняя");
      assert.match(x.stripText, new RegExp("^доля акций от вашей нормы\\s*" + cap + "%", "i"));
      assert.match(x.stripText, /Вы держите/, name);
      if (x.decObj.insider.lifting) assert.match(x.stripText, /Поправка владельца старше правила\./, name);
    }
    assert.ok(r.back, "после возврата данных и выключателя решение прежнее");
    if (wantPct != null && wantPct < 100) assert.equal(ins.lifting, true, "модель ниже 100% — правило поднимает долю");
  };
  await test("v5.6: правило инсайдеров — выключенное не меняет вывода побайтно; включённое: 100% при любой ступени модели, модель прежняя, поправка владельца старше", async () => {
    insiderCheck(await insiderRun(page));
  });
  for (const rung of [0, 1]) await test(`v5.6: правило инсайдеров при модели ${rung ? 50 : 0}% — поднимает до 100%, строка на полосе доли, поправка владельца старше`, async () => {
    const w = await open({ v: 2, rung, since: "2026-01-02", pend: null, pendSession: null });
    try { insiderCheck(await insiderRun(w.page), rung ? 50 : 0); } finally { await w.page.close(); }
  });
  await test("полосы блоков: Σ пунктов + детекторы = общий балл, баллы блоков = плашкам разделов", async () => {
    const r = await page.evaluate(() => {
      const bd = state.breakdown, el = document.getElementById("blockBars");
      return { total: bd.total, blocksSum: bd.blocksSum, det: bd.det, detPts: state.detPts, agg: aggregate({}).composite, comp: state.decision.composite, tw: bd.tw,
        rows: bd.rows.map(x => ({ id: x.id, score: x.score, pts: x.pts, w: x.w, famPts: x.fams.reduce((a, f) => a + f.pts, 0), badge: document.getElementById("bs_" + x.id).textContent })),
        blocks: Object.fromEntries(bd.rows.map(x => [x.id, document.getElementById("bp_" + x.id).textContent])),
        shown: [...el.querySelectorAll(".bars > .v")].map(b => b.textContent), fams: bd.rows.flatMap(x => x.fams.map(f => f.pts)).concat(bd.dets.map(d => d.pts)), sum: el.querySelector(".bars .z").textContent };
    });
    assert.ok(Math.abs(r.blocksSum - r.agg) < 1e-9, `Σ блоков ${r.blocksSum} ≠ композит движка ${r.agg}`);
    assert.ok(Math.abs(r.det - r.detPts) < 1e-9, "детекторы ≠ state.detPts");
    assert.ok(Math.abs(Math.max(-100, Math.min(100, r.total)) - r.comp) < 0.006, `итог ${r.total} ≠ решение ${r.comp}`);
    for (const x of r.rows) {
      if (x.score == null) { assert.equal(x.badge, "нет данных"); continue; }
      assert.equal(Number(x.badge.replace("+", "").replace("−", "-")), Math.round(x.score) + 0, `${x.id}: плашка ${x.badge} ≠ балл ${x.score}`);
      assert.ok(Math.abs(x.pts - x.score * x.w / r.tw) < 1e-9 && Math.abs(x.famPts - x.pts) < 1e-9, x.id);
    }
    const n = t => Number(t.replace("+", "").replace("−", "-").replace(",", "."));
    for (const x of r.rows) if (x.score != null) assert.ok(Math.abs(n(r.blocks[x.id]) - x.pts) <= 0.051, x.id + ": вклад блока в заголовке");
    const want = r.fams.filter(v => Math.abs(v) >= 0.05).sort((a, b) => b - a);
    assert.equal(r.shown.length, want.length, "полосы — все ненулевые вклады"); want.forEach((v, i) => assert.ok(Math.abs(n(r.shown[i]) - v) <= 0.051, "полоса " + i));
    assert.ok(Math.abs(n(r.sum.match(/^Сумма — ([+−]?\d+,\d)/)[1]) - r.total) <= 0.051, r.sum);
  });
  await test("v8: первый экран — балл, доля, что делать, шкала, четыре факта; режим красит карточку доли; все карточки на месте; вбок не едет", async () => {
    const r = await page.evaluate(async () => {
      for (let i = 0; i < 40 && !state.hist; i++) await new Promise(ok => setTimeout(ok, 50));
      const t = id => document.getElementById(id).textContent, d = state.decision, D = diaryRows();
      const out = { big: t("hScore"), score: sg(d.composite), cur: document.querySelectorAll("#hero .h-cur").length, pct: document.querySelector("#actionStrip .as-pct").textContent, word: t("vWord"), regime: document.documentElement.dataset.regime, d, hist: !!state.hist,
        line: document.querySelectorAll("#hero .h-line:not(.hh)").length, title: t("heroTitle"), change: t("chTitle") + t("colChange"), why: t("whyTitle") + t("whyRows"), near: t("vSwitch"), todo: document.querySelector("#actionStrip .as-todo").textContent,
        gauge: ["rect", ".on", ".q-pin"].map(q => document.querySelectorAll("#gauge " + q).length), gaugeText: t("gauge"), facts: [...document.querySelectorAll(".facts > div")].map(e => [e.querySelector("b").textContent, e.querySelector("p").textContent]), links: [...document.querySelectorAll("#whyRows a")].filter(a => !document.querySelector(a.getAttribute("href"))).length,
        cards: IND.filter(i => !document.getElementById("card_" + i.id)).map(i => i.id), dets: document.querySelectorAll("#detGrid .det").length, detN: DETECTORS.length, wide: document.documentElement.scrollWidth - innerWidth,
        diary: D.length, was: rowAgo(1) && ptsAt(rowAgo(1)), sum: null, prev: rowAgo(1) };
      if (out.was) out.sum = Object.entries(out.was).filter(([k]) => k === "det" || k.includes("|")).reduce((a, [, v]) => a + v, 0);
      return out;
    });
    assert.ok(r.pct === "—" || /^\d+%$/.test(r.pct)); assert.equal(r.word, r.d.regimeWord); assert.equal(r.regime, r.d.regime);
    assert.equal(r.big, r.d.noData ? "—" : r.score, "крупный балл на первом экране"); assert.equal(r.cur, 1, "участок балла с нынешней долей");
    assert.equal(r.line, 1, "линия балла"); assert.ok(r.hist, "docs/history.json загружен"); assert.deepEqual(r.cards, [], "карточки без места на странице"); assert.equal(r.dets, r.detN); assert.ok(r.wide <= 0, "страница едет вбок");
    if (!r.d.noData) { for (const k of ["title", "change", "why", "near", "todo"]) assert.ok(r[k].length > 10, "пустой ответ: " + k);
      assert.deepEqual(r.gauge, [3, 2, 1], "шкала: три зоны, одна яркая, одна отметка"); assert.ok(r.gaugeText.includes("сегодня"), r.gaugeText); assert.equal(r.links, 0, "«Почему»: ссылка в никуда");
      assert.equal(r.facts.length, 4); for (const [b, p] of r.facts) assert.ok(b && b !== "—" && p.length > 5, "пустой факт: " + b + " / " + p); }
    if (r.sum != null && r.prev) assert.ok(Math.abs(r.sum - r.prev.c) < 1.1, `баллы карточек за ${r.prev.d}: сумма ${r.sum} против ${r.prev.c} в дневнике`);
    /* баллы карточек по сессиям (docs/history.json) дают тот же общий балл, что записан в дневнике */
    const LF = JSON.parse(readFileSync("scripts/fixtures/spx-ledger-2026-12-22.json", "utf-8")).ledger.diary;
    const off = await page.evaluate(rows => rows.filter(x => state.hist.cards[x.d]).map(x => { const p = ptsAt(x); let s = p.det; for (const k in p) if (k.includes("|")) s += p[k]; return [x.d, +(Math.max(-100, Math.min(100, s)) - x.c).toFixed(2)]; }), LF);
    assert.ok(off.length > 40, "сессий сверено: " + off.length); assert.deepEqual(off.filter(x => Math.abs(x[1]) > 0.1), [], "баллы карточек не сходятся с дневником");
    /* вывод об экономике звучит одинаково на первом экране и в разделе */
    const ec = await page.evaluate(() => ({ v: econVerdict(), now: "Экономика " + document.getElementById("fEco").textContent.toLowerCase(), note: document.getElementById("fEcoT").textContent.toLowerCase(), head: document.querySelector("#card_econ h2").textContent }));
    if (ec.v) { assert.equal(ec.now, ec.v.t); assert.ok(!ec.v.inf || ec.note.startsWith("инфляция " + ec.v.inf), ec.note); assert.equal(ec.head, ec.v.full); }
    /* подписи главного графика не задевают линии и друг друга: дневник из фикстуры, доли 100 и 50%, три периода */
    const over = await page.evaluate(async (rows, src) => { const check = new Function("return (" + src + ")()"), keep = [state.ledger, state.decision], bad = [];
      for (const rung of [2, 1]) { state.ledger = { diary: rows.map((x, i) => rung === 1 && i >= rows.length - 3 ? { ...x, c: [-8, -16, -19][i - rows.length + 3], r: 1 } : x) };
        state.decision = { ...keep[1], dataAsOf: rows.at(-1).d, composite: rung === 1 ? -16.2 : rows.at(-1).c, rung, noData: false, override: false, triggers: rung === 1 ? { down: { composite: -33 }, up: { composite: -7 } } : { down: { composite: -13 }, up: null } };
        for (const m of ["y3", "all", "q"]) { document.querySelector(`#heroSeg [data-r=${m}]`).click(); for (const x of check()) bad.push(rung + " " + m + ": " + x); } }
      [state.ledger, state.decision] = keep; compute(); return bad; }, LF, HERO_CHECK);
    assert.deepEqual(over, [], "наложения на главном графике");
    /* цвет карточки доли — за режимом */
    const c = await page.evaluate(() => { const at = g => { document.documentElement.dataset.regime = g; return getComputedStyle(document.querySelector("#actionStrip .share")).backgroundImage; }, a = ["moderate", "elevated", "crisis", "nodata"].map(at); compute(); return a; });
    assert.equal(new Set(c).size, 4, "карточка доли одного цвета в разных режимах"); assert.equal(c[3], "none", "без данных карточка не цветная");
    /* слова и цвет — за долей: подпись над графиком, цвет участка, имена и числа порогов, светящаяся часть шкалы, карточка */
    const say = await page.evaluate(async (rows) => {
      const keep = [state.ledger, state.decision, zoneEdges(state.decision)], out = {}, at = rows.at(-1).d, up = c => ({ composite: c }), D = {
        100: { rung: 2, pct: 100, composite: 15, triggers: { down: up(-13), up: null } }, 50: { rung: 1, pct: 50, composite: -20, triggers: { down: up(-33), up: up(-7) } }, 0: { rung: 0, pct: 0, composite: -45, triggers: { down: null, up: up(-27) } },
        пауза: { rung: 1, pct: 50, composite: 5, frozen: true, freezeBy: ["Капекс"], triggers: { down: up(-33), up: up(-7) } }, выключатель: { rung: 0, pct: 0, composite: 6, override: true, triggers: { down: null, up: null } },
        нет: { rung: 2, pct: 100, composite: 0, noData: true, triggers: { down: null, up: null } }, поправка: { rung: 2, pct: 100, composite: 15, triggers: { down: up(-13), up: null }, owner: { eff: 50, limiting: true } } };
      state.ledger = { diary: rows };
      for (const k in D) { state.decision = { ...keep[1], owner: undefined, insider: undefined, dataAsOf: at, noData: false, override: false, frozen: false, freezeBy: [], pend: null, ...D[k] }; paintView(state.breakdown); document.querySelector("#heroSeg [data-r=q]").click();
        const T = [...document.querySelectorAll("#hero text")], v = T.filter(t => /h-v/.test(t.getAttribute("class"))), n = T.filter(t => /h-n/.test(t.getAttribute("class")));
        out[k] = { title: document.getElementById("heroTitle").textContent, cur: document.querySelector("#hero .h-cur").getAttribute("class").trim(), on: [...document.querySelectorAll("#gauge rect")].map(e => +/ on/.test(e.getAttribute("class"))).join(""), zone: [...document.querySelectorAll("#gauge .zt.on")].map(e => e.textContent).join(), dot: document.getElementById("stickyBar").classList.contains("cut"),
          side: v.map(t => { const m = n.find(x => Math.abs(x.getAttribute("y") - t.getAttribute("y")) < 2); return t.textContent + " " + (m ? m.textContent : ""); }) }; }
      [state.ledger, state.decision] = keep; compute(); return out; }, LF);
    const side = k => say[k].side.map(x => x.trim());
    assert.match(say[100].title, /Синий участок балла — с тех пор, как доля 100%$/); assert.match(say[50].title, /Бордовый участок балла — с тех пор, как доля 50%$/); assert.match(say[0].title, /Бордовый .* доля 0%$/); assert.match(say.поправка.title, /Синий .* доля по модели 100%$/);
    assert.match(say.пауза.title, /возврат доли на паузе: Капекс/); assert.match(say.выключатель.title, /доля 0% при любом балле/); assert.match(say.нет.title, /данных недостаточно/);
    assert.deepEqual(Object.values(say).map(x => x.cur), ["h-cur neg", "h-cur neg", "h-cur pos", "h-cur neg", "h-cur neg", "h-cur", "h-cur pos"], "цвет участка балла: доли 0, 50, 100, пауза, выключатель, нет данных, поправка");
    assert.deepEqual(Object.values(say).map(x => x.on), ["100", "010", "001", "010", "100", "000", "001"], "светится часть шкалы с нынешней долей"); assert.deepEqual(Object.values(say).map(x => x.zone), ["доля 0%", "доля 50%", "доля 100%", "доля 50%", "доля 0%", "", "доля 100%"]);
    assert.deepEqual(Object.values(say).map(x => x.dot), [true, true, false, true, true, false, true], "точка в шапке бордовая, когда действующая доля ниже 100%");
    assert.ok(side(100).includes("+15 балл сейчас") && side(100).includes("−13 ниже — доля 50%"), side(100).join(" | ")); for (const x of ["−20 балл сейчас", "−7 выше — доля 100%", "−33 ниже — доля 0%"]) assert.ok(side(50).includes(x), side(50).join(" | "));
    for (const x of ["−45 балл сейчас", "−27 выше — доля 50%", "−7 выше — доля 100%"]) assert.ok(side(0).includes(x), side(0).join(" | ")); assert.ok(side("пауза").includes("−7 порог возврата"), side("пауза").join(" | "));
    assert.ok(!/доля/.test(side("выключатель").join()), "выключатель: порога возврата нет — " + side("выключатель").join(" | ")); assert.ok(!/сейчас/.test(side("нет").join()) && /балл за \d+ /.test(side("нет").join()), "без данных последний балл назван днём: " + side("нет").join(" | "));
    /* «Показатели»: два вида одного раздела, строка карты открывает карточку */
    const vw = await page.evaluate(() => { const vis = () => ["blocks", "map"].map(id => !document.getElementById(id).hidden), out = { ok: state.mapOk, now: vis() }; if (!out.ok) return out;
      document.querySelector("#viewSeg [data-v=map]").click(); out.map = vis(); const row = document.querySelector("#mapBox .m-r"); out.row = !!row; if (row) row.dispatchEvent(new MouseEvent("click", { bubbles: true })); out.back = vis(); out.open = !!row && document.getElementById("card_" + row.dataset.id).open; return out; });
    assert.deepEqual(vw.now, [true, false]); if (vw.ok) { assert.deepEqual(vw.map, [false, true]); assert.ok(vw.row && vw.open, "строка карты не открыла карточку"); assert.deepEqual(vw.back, [true, false]); }
  });
  await test("плитки и плашки: на экране «−», ИИ-снимок получает прежний вид из state", async () => {
    const r = await page.evaluate(() => {
      const ids = { score: "vScore", lead: "vLead", coin: "vCoin", det: "vDet" }, s = buildSnapshot();
      return { tiles: state.tiles, shown: Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, document.getElementById(id).textContent])),
        ai: { score: s.composite_score, lead: s.leading_score, coin: s.confirming_score, det: s.detectors_adjustment }, aiBlocks: s.block_scores,
        badges: Object.fromEntries(Object.keys(BLOCKS).filter(b => !BLOCKS[b].ref).map(b => [BLOCKS[b].title, [state.blockBadges[b], BLOCKS[b].ctx ? state.blockBadges[b] : document.getElementById("bs_" + b).textContent]])),
        lead: state.leadScore, score: state.decision.composite };
    });
    for (const k of ["score", "lead", "coin", "det"]) {
      assert.match(r.tiles[k], /^[+-]?\d+(,\d)?$/, `state.tiles.${k} — прежний машинный вид`);
      assert.equal(r.shown[k], r.tiles[k].replace("-", "−"), `плитка ${k} на экране`);
      assert.equal(r.ai[k], r.tiles[k], `ИИ-снимок ${k}`);
    }
    for (const [t, [ascii, shown]] of Object.entries(r.badges)) { assert.equal(shown, ascii.replace("-", "−"), t); assert.equal(r.aiBlocks[t], ascii, "ИИ: " + t); }
    assert.ok(Math.abs(Number(r.tiles.lead.replace(",", ".")) - r.lead) <= 0.5, `плитка «куда клонится» ${r.tiles.lead} ≠ опережающие ${r.lead}`);
  });
  await page.close();

  // машина ступеней: режим писателя, балл двигается подменой зон, сессии — новыми датами рыночных рядов
  const w = await open({ v: 2, rung: 2, since: "2026-01-02", pend: null, pendSession: null });
  await w.page.evaluate(() => {
    window.__orig = Object.fromEntries(Object.entries(state.data).map(([k, v]) => [k, v ? v.zi : null]));
    window.force = target => {
      for (const i of IND) { const r = state.data[i.id]; if (r && __orig[i.id] != null) r.zi = __orig[i.id]; }
      const cards = IND.filter(i => !i.info && state.data[i.id] && state.data[i.id].zi != null);
      for (let it = 0; it < 300; it++) {
        const c = aggregate({}).composite + state.detPts; if (Math.abs(c - target) < 2) return;
        const dir = c > target ? -1 : 1; let moved = false;
        for (const i of cards) { const r = state.data[i.id]; const s0 = i.zones[r.zi].s;
          const cand = i.zones.map((z, k) => ({ k, s: z.s })).filter(z => dir < 0 ? z.s < s0 : z.s > s0)
            .sort((a, b) => dir < 0 ? b.s - a.s : a.s - b.s)[0];
          if (cand) { r.zi = cand.k; moved = true; if (Math.abs(aggregate({}).composite + state.detPts - target) < 2) return; } }
        if (!moved) return;
      }
    };
    let day = new Date(state.decision.dataAsOf + "T00:00:00Z");
    window.nextSession = () => { day = new Date(day.getTime() + 864e5);
      for (const k of ["SP500", "VIXCLS", "BAMLH0A0HYM2"]) { const s = FREDCACHE[k].obs; s.push({ d: new Date(day), v: s[s.length - 1].v }); }
      const y = SNAP.responses["yix:GSPC"]; if (y) y.push([(day.getTime() + 14.5 * 36e5) / 1000, y[y.length - 1][1], y[y.length - 1][2]]); };   // v5.9: сессия — дата S&P
    window.run = target => { force(target); compute(); const d = state.decision; window.__RUNG_WRITER.memory = d.memory;
      return { c: d.composite, rung: d.rung, pend: d.pend, src: d.source, todo: document.querySelector("#actionStrip .as-todo").textContent }; };
  });
  const S = (fn, ...a) => w.page.evaluate(fn, ...a);
  await test("режим писателя", async () => assert.equal((await S(() => run(20))).src, "writer"));
  await test("кандидат ждёт следующей сессии", async () => {
    const a = await S(() => run(-20)); assert.equal(a.rung, 2); assert.equal(a.pend, 1); assert.match(a.todo, /готовьтесь сократить/);
    const b = await S(() => run(-20)); assert.equal(b.rung, 2, "в ту же сессию доля не меняется");
    await S(() => nextSession());
    const c = await S(() => run(-20)); assert.equal(c.rung, 1, "на следующей сессии — 50%"); assert.equal(c.todo, "Сократите долю до 50%", "карточка говорит, что сделать");
  });
  await test("шаг — одна ступень за сессию", async () => {
    const a = await S(() => run(-50)); assert.equal(a.rung, 1); assert.equal(a.pend, 0);
    await S(() => nextSession());
    const b = await S(() => run(-50)); assert.equal(b.rung, 0);
  });
  await test("гистерезис: кандидат на 50% — только при балле ниже −13", async () => {
    /* свойство, а не точка: подбор зон попадает в цель с точностью ±2, поэтому проверяется правило
       «кандидат ⇔ балл < −13» на фактически получившемся балле */
    await S(() => { window.__RUNG_WRITER.memory = { v: 2, rung: 2, since: "2026-01-02", pend: null, pendSession: null }; });
    for (const t of [-6, -9, -11, -12, -13, -14, -16]) {
      await S(() => { window.__RUNG_WRITER.memory = { v: 2, rung: 2, since: "2026-01-02", pend: null, pendSession: null }; });
      const a = await S(x => run(x), t);
      assert.equal(a.rung, 2);
      assert.equal(a.pend, a.c < -13 ? 1 : null, `балл ${a.c}: кандидат ${a.pend}`);
    }
  });
  await test("долгий перерыв не «протухает» сигнал", async () => {
    for (let k = 0; k < 9; k++) await S(() => nextSession());
    const a = await S(() => run(-20)); assert.equal(a.rung, 1);
  });
  await test("в режиме писателя память браузера не трогается", async () => {
    assert.equal(await S(() => localStorage.getItem("razlom26.rung.v2")), null);
  });
  await test("сценарии без ошибок JS", async () => assert.deepEqual(w.errors, []));

  /* v5.8.0–v5.8.1: удержание СРАБОТАЛ капекса до развязки. Писатель получает эпизод в памяти ступени (cx); ряды корзины
     и SPY подменяются в снимке страницы: корзина отстаёт — держится; корзина отыграла или S&P выше закрытия дня
     срабатывания — снято; срок вышел — снято; свеча незакрытой сессии после сессии данных в счёт не идёт. */
  const L = await open({ v: 2, rung: 2, since: "2026-01-02", pend: null, pendSession: null });
  const LS = (fn, ...a) => L.page.evaluate(fn, ...a);
  await test("v5.8.1: капекс держит СРАБОТАЛ до развязки, снимает по корзине, по S&P и по сроку; эпизод — в памяти ступени", async () => {
    const r = await LS(() => {
      const newsFired = newsDet(newsTally(state.news.capex || []), "capex").st === "fired";
      const day = state.decision.dataAsOf, t1 = Date.parse(day + "T14:30:00Z") / 1000;
      const back = n => new Date((t1 - n * 86400) * 1000).toISOString().slice(0, 10);
      const put = (sym, f, live) => { const rows = []; for (let k = 119; k >= 0; k--) { const v = f(k); rows.push([t1 - k * 86400, v, v]); }
        if (live != null) rows.push([t1 + 86400, live, live]); SNAP.responses["ypx:" + sym] = rows; };
      const runWith = (cx, basket, o = {}) => {
        put("SPY", o.spy || (() => 100), o.spyLive);
        for (const t of CONFIG.CYCLE.capexTickers) put(t, basket, o.live);
        window.__RUNG_WRITER.memory = { v: 2, rung: 2, since: "2026-01-02", pend: null, pendSession: null, cx };
        compute();
        const cap = DETECTORS.find(d => d.id === "d_capex").last;
        return { st: cap.st, pts: cap.pts, latched: !!cap.latched, inputs: cap.inputs, fired: !!(state.detFired || {}).capex,
          freeze: state.decision.freezeBy || [], cx: state.decision.memory.cx };
      };
      const cx = { since: back(30), last: back(10) };
      const lag = k => k >= 30 ? 100 : 80;                                              // корзина с since −20%
      return { newsFired, cx,
        hold: runWith(cx, lag),
        live: runWith(cx, lag, { live: 130, spyLive: 100 }),                             // днём корзина +62% — не в счёт
        resolved: runWith(cx, k => k >= 30 ? 100 : 101),                                // корзина выше дня срабатывания
        market: runWith(cx, lag, { spy: k => k >= 30 ? 100 : 101 }),                     // S&P выше закрытия дня срабатывания
        term: runWith({ since: back(100), last: back(80) }, k => k >= 100 ? 100 : 80),   // 80 сессий без новых фактов
        none: runWith(null, () => 80) };
    });
    if (r.newsFired) { console.log("      (в снимке капекс срабатывает по новостям — сценарий удержания пропущен)"); return; }
    assert.deepEqual([r.hold.st, r.hold.pts, r.hold.latched, r.hold.fired], ["fired", -15, true, true], "корзина отстаёт — СРАБОТАЛ держится");
    assert.ok(r.hold.freeze.includes("Капекс"), "удержанный капекс замораживает повышения");
    assert.deepEqual(r.hold.cx, r.cx, "эпизод остаётся в памяти ступени");
    assert.match(r.hold.inputs, /^удержание до развязки: СРАБОТАЛ с \d{2}\.\d{2}\.\d{4}, последний факт \d{2}\.\d{2}\.\d{4} · корзина с \d{2}\.\d{2}\.\d{4} к S&P [−-]20,0 п\.п\. · S&P с \d{2}\.\d{2}\.\d{4} \+?0,0% · сессий после факта 10 из 63 · /);
    assert.deepEqual([r.live.st, r.live.latched, r.live.cx], ["fired", true, r.cx], "свеча незакрытой сессии удержание не снимает");
    assert.deepEqual([r.resolved.latched, r.resolved.cx], [false, null], "корзина отыграла — удержание снято");
    assert.notEqual(r.resolved.st, "fired");
    assert.match(r.resolved.inputs, /удержание снято: корзина отыграла отставание от S&P \(\+1,0 п\.п\. с /);
    assert.deepEqual([r.market.latched, r.market.cx], [false, null], "S&P выше закрытия дня срабатывания — удержание снято");
    assert.match(r.market.inputs, /удержание снято: S&P закрылся выше закрытия дня срабатывания \(\+1,0% с /);
    assert.deepEqual([r.term.latched, r.term.cx], [false, null], "срок вышел — удержание снято");
    assert.match(r.term.inputs, /удержание снято по сроку: 63 сессий без новых фактов/);
    assert.deepEqual([r.none.latched, r.none.cx], [false, null], "без эпизода удержания нет");
  });
  await test("v5.8.1: сценарии удержания без ошибок JS", async () => assert.deepEqual(L.errors, []));

  /* v5.5.1: ставка ФРС на дату раньше окна её ряда — неизвестна. 17.09.2026 ФРС подняла ставку (IORB 3,65 → 3,90,
     верх коридора 3,75 → 4,00); когда окно ряда ставки ушло за 17.09, страница подставляла в 14–16.09 самую позднюю
     (SOFR − IORB: −3 → −28) или самую раннюю (путь ФРС: 90 → 65) ставку окна, и уведомления разослали это как
     пересчёт истории. Карточки исполняются на подставленном кэше FRED в отдельной странице. */
  const r = await open();
  const R = (fn, ...a) => r.page.evaluate(fn, ...a);
  await test("rateAt: раньше окна — неизвестно, внутри — последнее значение не позже даты", async () => {
    const out = await R(() => {
      const rows = [{ d: new Date("2026-09-17T00:00:00Z"), v: 3.9 }, { d: new Date("2026-09-20T00:00:00Z"), v: 4.15 }];
      return ["2026-09-16", "2026-09-17", "2026-09-19", "2026-09-20", "2026-09-30"].map(d => rateAt(rows, new Date(d + "T00:00:00Z")));
    });
    assert.deepEqual(out, [null, 3.9, 3.9, 4.15, 4.15]);
  });
  await test("SOFR − IORB и путь ФРС: даты раньше окна ставки выпадают из ряда, а не получают чужую ставку", async () => {
    const res = await R(async () => {
      const days = ["2026-09-10", "2026-09-11", "2026-09-14", "2026-09-15", "2026-09-16", "2026-09-17", "2026-09-18", "2026-09-21", "2026-09-22"];
      const at = (d) => new Date(d + "T00:00:00Z");
      const put = (k, rows) => { FREDCACHE[k] = { obs: rows.map(([d, v]) => ({ d: at(d), v })), ts: Date.now() }; };
      put("SOFR", days.map(d => [d, d < "2026-09-17" ? 3.62 : 3.85]));
      put("DGS2", days.map(d => [d, 4.5]));
      // окно ставки начинается ПОСЛЕ повышения: дат 10–16.09 в нём нет
      put("IORB", ["2026-09-17", "2026-09-18", "2026-09-19", "2026-09-20", "2026-09-21", "2026-09-22"].map(d => [d, 3.9]));
      put("DFEDTARU", ["2026-09-17", "2026-09-18", "2026-09-19", "2026-09-20", "2026-09-21", "2026-09-22"].map(d => [d, 4.0]));
      const load = async (id) => { const o = await IND.find(i => i.id === id).load(); return o.series.map(p => [p.d.toISOString().slice(0, 10), Math.round(p.v)]); };
      return { sofr: await load("sofr_iorb"), policy: await load("policy") };
    });
    assert.deepEqual(res.sofr, [["2026-09-17", -5], ["2026-09-18", -5], ["2026-09-21", -5], ["2026-09-22", -5]], "SOFR − IORB: 10–16.09 без IORB — без точки (было −28)");
    assert.deepEqual(res.policy.map(p => p[0]), ["2026-09-17", "2026-09-18", "2026-09-21", "2026-09-22"], "путь ФРС: 10–16.09 без верха коридора — без точки");
    assert.ok(res.policy.every(p => p[1] === 50), `путь ФРС: 2-летка 4,5 % минус верх коридора 4,0 % = +50 б.п.: ${JSON.stringify(res.policy)}`);
  });
  await test("глубина рядов ставки на странице и в сборщике одна и покрывает окна SOFR и 2-летки", async () => {
    const lit = (src, name) => { const m = src.match(new RegExp("const " + name + "=\\{([\\s\\S]*?)\\};")); assert.ok(m, name);
      return Object.fromEntries([...m[1].matchAll(/([A-Z0-9]+):(\d+)/g)].map(x => [x[1], Number(x[2])])); };
    const pg = lit(PAGE, "SERIES_LIMITS"), coll = lit(readFileSync("scripts/fetch-snapshot.mjs", "utf-8"), "SERIES");
    for (const k of ["SOFR", "IORB", "DGS2", "DFEDTARU"]) assert.equal(pg[k], coll[k], `${k}: глубина на странице ≠ сборщику`);
    // ставка — ряд по календарным дням, SOFR и 2-летка — по торговым сессиям (≈ 7/5 календарного дня на сессию)
    assert.ok(pg.IORB >= Math.ceil(pg.SOFR * 7 / 5) + 3, `IORB ${pg.IORB} дн. не покрывает ${pg.SOFR} сессий SOFR`);
    assert.ok(pg.DFEDTARU >= Math.ceil(pg.DGS2 * 7 / 5) + 3, `DFEDTARU ${pg.DFEDTARU} дн. не покрывает ${pg.DGS2} сессий 2-летки`);
  });
  await test("проверки ставки без ошибок JS", async () => assert.deepEqual(r.errors, []));
} finally {
  await browser.close();
  server.close();
}
if (failures) { console.error(`\nпровалено: ${failures}`); process.exit(1); }
console.log("\nдвижок: все проверки пройдены");
