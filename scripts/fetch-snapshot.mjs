/* ═══ Монитор рынка США · серверный сборщик снимка ═══
   Запускается расписанием GitHub Actions. Собирает те же данные, что страница
   тянула бы сама, и складывает в docs/snapshot.json под ЛОГИЧЕСКИМИ ключами
   (fred:SOFR, nyfed:rrp, fx:JPY, fh:news:MSFT …) — страница находит их через
   snapKey() и не делает ни одного внешнего запроса.
   Ключи: переменные окружения FRED_KEY и FINNHUB_KEY (секреты репозитория). */

import {writeFileSync, mkdirSync, readFileSync, existsSync} from "node:fs";

const FRED_KEY   = process.env.FRED_KEY   || "";
const FINNHUB_KEY= process.env.FINNHUB_KEY|| "";
/* v4.10: серверный LLM-судья новостных кандидатов (опционально). Секрет ANTHROPIC_API_KEY →
   каждый прогон модель классифицирует НОВЫЕ жёсткие кандидаты (факт/мнение, компания, причина),
   вердикты кэшируются в снимке (fh:newsVer) — страница получает проверенные факты
   без ИИ-ключа во вкладке. Кандидатов обычно 0–3 за прогон.
   28.10.2026: судит Claude Sonnet 5.5 через SDK Anthropic (решение владельца, как и у комментаторов
   Telegram), а не OpenRouter; платный дефолт haiku ушёл вместе с ним. Модель и глубина размышлений —
   JUDGE_MODEL / JUDGE_EFFORT; пустые значения (незаданная переменная) — умолчания. */
const ANTHROPIC_API_KEY=process.env.ANTHROPIC_API_KEY||"";
const JUDGE_MODEL =(process.env.JUDGE_MODEL ||"").trim()||"claude-sonnet-5-5";
const JUDGE_EFFORT=(process.env.JUDGE_EFFORT||"").trim()||"xhigh";
/* суточный предел ЗАПРОСОВ судьи (московские сутки): отказ модели не должен превращаться в запрос
   на каждой сборке — при такте 10–20 минут это 72–99 запросов в сутки (аудит 28.10.2026, D8).
   Счётчик живёт в самом снимке, рядом с кэшем вердиктов (fh:llmDay). Пустое или негодное — 20 (обычный расход — около трёх в сутки). */
const JUDGE_DAILY_MAX=(v=>/^\d+$/.test(v)?Number(v):20)(String(process.env.JUDGE_DAILY_MAX??"").trim());
const OUT        = process.env.OUT || "docs/snapshot.json";
/* v4.13.3: состав корзин извлекается из картриджа CYCLE клиента (docs/index.html) — единый
   источник истины: смена цикла правится в одном месте. При сбое извлечения — зашитый резерв. */
const {CAPEX_TICKERS,BDC_TICKERS}=(()=>{
  const fb={CAPEX_TICKERS:["MSFT","GOOGL","AMZN","META","ORCL","CRWV"],
            BDC_TICKERS:["ARCC","OBDC","FSK","BXSL","GBDC","MFIC"]};
  try{
    const page=readFileSync("docs/index.html","utf-8");
    const g=n=>JSON.parse(page.match(new RegExp(n+":\\s*(\\[[^\\]]*\\])"))[1]);
    const c=g("capexTickers"), b=g("bdcTickers");
    const okArr=a=>Array.isArray(a)&&a.length>=1&&a.every(t=>typeof t==="string"&&/^[A-Z][A-Z0-9.\-]{0,7}$/.test(t));
    if(!okArr(c)||!okArr(b)) throw new Error("картридж не распознан");
    return {CAPEX_TICKERS:c,BDC_TICKERS:b};
  }catch(e){
    console.log("картридж CYCLE не извлечён ("+String(e&&e.message||e)+") — зашитый резерв");
    return fb;
  }
})();
const NEWS_SYMBOLS=[...CAPEX_TICKERS,...BDC_TICKERS];
/* v4.9: грубый серверный префильтр релевантности (шире клиентских RX: NEG/OP/LLM-суд остаются клиенту).
   Совпавшие заголовки копятся отдельным слоем fh:newsHit:SYM с 14-дневным окном и слиянием между
   запусками — иначе у гиперскейлеров фон ~90 заголовков/день выталкивает событие из хвоста 120
   за сутки, и «14-дневное окно» детекторов существовало только на бумаге. */
/* ⚠ HIT_RX обязан быть НАДМНОЖЕСТВОМ клиентских словарей (ядро ⟦NEWS-CORE⟧ в index.html) и
   побайтово равен клиентской копии — оба условия проверяет scripts/news-test.mjs.
   v5.0: + force majeure / stargate / ai campus / ai factory / bankrupt / chapter 11 / tender /
   wrote down — новые формы событий (форс-мажор Oracle 24.09 префильтр пропускал, если в
   заголовке не было «data center»). */
const HIT_RX=/capex|capital expenditure|capital spending|data ?cent|ai infrastructure|gpu|server|chip|spend|investment|depreciat|useful li(fe|ves)|impairment|writ(e|es|ten|ing)?[ -]?downs?|wrote[ -]?down|force majeure|stargate|ai (mega-?)?campus|ai factor|bankrupt|chapter 11|dividend|distribution|payout|redemption|withdrawal|tender|exodus|outflow\w*|\bgat(e|es|ed|ing)\b|non[- ]?accrual|navs?\b|default rate|pik|lease|gigawatt|\bgw\b/i;

/* тот же список серий и глубин, что в странице (SERIES_LIMITS) */
const SERIES={SOFR:40,IORB:60,WALCL:90,WTREGEN:90,WRESBAL:90,
  BAMLH0A0HYM2:520,BAMLC0A0CM:520,SP500:280,VIXCLS:520,SAHMREALTIME:30,CCSA:90,
  T10Y3M:430,DFII10:160,T10YIE:110,DCOILWTICO:300,DGS2:160,CPILFESL:26,CES0500000003:26,
  PAYEMS:20,DTWEXBGS:160,NFCI:120,DRTSCILM:60,GDP:12,DGS10:170,VXVCLS:170,
  THREEFYTP10:160,WMTSECL1:60,FORLTTOTALNET99996:40,CFNAI:40,
  DFEDTARU:240,BAMLH0A3HYC:520,BAMLH0A1HYBB:520,
  UMCSENT:620,W875RX1:26,EXHOSLUSM495S:15,MORTGAGE30US:60,DRCCLACBS:150,DRSFRMACBS:150,
  GDPNOW:8,WEI:20,RRSFS:20,ICSA:60,CPIAUCSL:26,PCEPILFE:26,PERMIT:20}; /* CPI/зарплаты 26: запас на дыры ряда при расчёте г/г по датам;
  v4.15: срочная премия Kim-Wright, кастодия ФРС для иностранных ЦБ, TIC чистые покупки, CFNAI — справочный блок «контекст»;
  v5.0: DCOILWTICO 140 → 300 — нефть меряется отношением к своей средней за год (нужно ≥252 торговых дня);
  DFEDTARU — верх коридора ставки ФРС для карточки «путь ФРС» (2-летка минус ставка);
  BAMLH0A3HYC/BAMLH0A1HYBB — спреды CCC и BB для справочной карточки расслоения кредита;
  v5.3: справочная карточка «Домохозяйства и жильё» — настроения Мичигана (620: все месяцы с 1978 плюс запас),
  реальные доходы без трансфертов, продажи вторичного жилья (NAR отдаёт FRED только ~13 мес.), ипотека 30 лет,
  просрочка по картам и ипотеке (весь ряд с 1991 — ради пика);
  v5.9: «Экономика сейчас» — GDPNow, недельный индекс WEI, реальные продажи, первичные заявки, CPI, базовый PCE, разрешения */
/* v5.3: у новых рядов в снимке остаются только дата и значение (страница больше ничего не читает) —
   ≈40 КБ вместо ≈100 КБ в каждой сборке, а сборки коммитятся раз в 10–20 минут */
const SLIM_FRED=new Set(["UMCSENT","W875RX1","EXHOSLUSM495S","MORTGAGE30US","DRCCLACBS","DRSFRMACBS",
  "GDPNOW","WEI","RRSFS","ICSA","CPIAUCSL","PCEPILFE","PERMIT"]);
const slimFred=(s,j)=>{ if(SLIM_FRED.has(s)&&j&&Array.isArray(j.observations))
  j.observations=j.observations.map(o=>({date:o.date,value:o.value})); return j; };
/* v4.15: бесключевые источники справочного блока — CFTC (Socrata JSON, спекулятивная позиция в E-mini S&P,
   170 недель: с 16.12.2026 отчёт выходит дважды в неделю, поэтому 340 строк) и CBOE (CSV подразумеваемой корреляции COR1M). Оба без ключей и без CORS-проблем
   на сервере; страница читает их из снимка по ключам cftc:es и cboe:cor1m (см. snapKey в index.html). */
const CFTC_ES_URL="https://publicreporting.cftc.gov/resource/6dca-aqww.json?market_and_exchange_names=E-MINI%20S%26P%20500%20-%20CHICAGO%20MERCANTILE%20EXCHANGE&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=340&$select=report_date_as_yyyy_mm_dd,open_interest_all,noncomm_positions_long_all,noncomm_positions_short_all";
const CBOE_COR1M_URL="https://cdn.cboe.com/api/global/us_indices/daily_prices/COR1M_History.csv";
/* v5.5: избыточная премия облигаций ФРС (EBP, Gilchrist–Zakrajšek) — месячный CSV с 1973 года, лаг ~месяц.
   В снимок — только [дата, ebp] (~15 КБ); справка к карточке расслоения кредита, в балл не идёт */
const FRB_EBP_URL="https://www.federalreserve.gov/econres/notes/feds-notes/ebp_csv.csv";
/* v5.9: доходности — с treasury.gov в вечер сессии. FRED отдаёт H.15 на следующий день (медиана 24 часа), а это тот же ряд:
   за 14 дней декабря 2026 года — ни одного расхождения. Точки Минфина ставятся ТОЛЬКО на даты новее последнего значения
   FRED; когда FRED догоняет, его точка встаёт на место такой же — пересмотра уведомления не видят. */
const UST_COL={DGS2:["nominal","2 Yr"],DGS10:["nominal","10 Yr"],DFII10:["real","10 YR"]};
const ustURL=(kind,ym)=>"https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/"+ym.slice(0,4)+"/"+ym
  +"?type=daily_treasury_"+(kind==="real"?"real_yield_curve":"yield_curve")+"&field_tdr_date_value_month="+ym+"&page&_format=csv";
/* CSV Минфина → {колонка: [[ГГГГ-ММ-ДД, доходность]]}; не CSV или нет нужной колонки — ошибка, а не пустой ряд */
function parseUST(csv,cols){
  const lines=String(csv).trim().split(/\r?\n/), cell=l=>l.split(",").map(x=>x.trim().replace(/^"|"$/g,"")), h=cell(lines[0]), out={};
  for(const c of cols){ const i=h.indexOf(c); if(h[0]!=="Date"||i<0) throw new Error("нет колонки «"+c+"»");
    out[c]=lines.slice(1).map(cell).map(r=>{const m=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(r[0]||""), v=r[i]===""?NaN:Number(r[i]);
      return m&&v>-5&&v<25?[m[3]+"-"+m[1]+"-"+m[2],v]:null;}).filter(Boolean); }
  return out;
}
/* наблюдения FRED (по убыванию даты) + точки Минфина новее последнего значения FRED; прежние точки Минфина из прошлого
   снимка (src:"ust") переживают сбой сайта, иначе дата карточки откатывалась бы на сутки назад */
function addUST(obs,rows,prevObs){
  const last=(obs.find(o=>o.value!==".")||{}).date||"", by=new Map();
  for(const o of prevObs||[]) if(o.src==="ust"&&o.date>last) by.set(o.date,Number(o.value));
  for(const [d,v] of rows||[]) if(d>last) by.set(d,v);
  if(!last||!by.size) return obs;
  const add=[...by].sort((a,b)=>a[0]<b[0]?1:-1).map(([date,v])=>({date,value:String(v),src:"ust"}));
  return [...add,...obs.filter(o=>!by.has(o.date))];
}
/* ленивые резервы — добираются, если упал первичный путь */
/* v5.0: резерв SRF — RPONTTLD (все виды обеспечения), а не RPONTSYD (только казначейские): в стрессовые
   дни заметная часть обращений идёт под MBS — 31.10.2025 это 50,35 против 29,4 млрд */
const LAZY={RRPONTSYD:300,RPONTTLD:20,DEXJPUS:70,DEXCHUS:70,UNRATE:30};

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
/* v4.13.4: глобальный дедлайн сборки. Воркфлоу обрубается на 15-й минуте БЕЗ коммита —
   один зависший источник с полными ретраями терял всю сборку.
   v4.13.5 (гранд-аудит): 11 минут не сходились с бюджетами. Во-первых, после дедлайна
   оставался хвост коротких попыток (~40 запросов × 8 с ≈ 5–6 мин) при бюджете 15−11 ≈ 3,5 мин
   до timeout-minutes — узел всё равно умирал без коммита, т.е. ровно тот отказ, который
   правка должна была снять. Во-вторых, в быстрой полосе (такт 10 мин) concurrency
   cancel-in-progress отменял затянувшийся прогон РАНЬШЕ 11-й минуты — механизм не успевал
   включиться вовсе. Теперь дедлайн 8 минут и он жёсткий: за ним источники не добираются, а
   ПРОПУСКАЮТСЯ (put() сразу пишет их в failed) — их значения подкладывает merge из прошлого
   снимка, и сборка публикует то, что успела, к ~8-й минуте. Хвост нулевой: укладываемся и в
   10-минутный такт, и в 15-минутный таймаут. Здоровый прогон занимает ~30 с — дедлайна не
   видит никогда. */
const T0=Date.now(), DEADLINE_MS=8*60*1000;
const late=()=>Date.now()-T0>DEADLINE_MS;
async function getJSON(url,tries=3,hdrs){
  let last;
  if(late()) tries=1;
  for(let i=0;i<tries;i++){
    try{
      const r=await fetch(url,{signal:AbortSignal.timeout(late()?8000:15000),
        headers:hdrs||{"User-Agent":"razlom26-snapshot/1.0"}});
      if(!r.ok) throw new Error("HTTP "+r.status);
      return await r.json();
    }catch(e){last=e; if(i<tries-1) await sleep(1200*(i+1));}
  }
  throw last;
}

async function getTEXT(url,tries=3){
  let last;
  if(late()) tries=1;                                    /* v4.13.4: см. дедлайн выше */
  for(let i=0;i<tries;i++){
    try{
      const r=await fetch(url,{signal:AbortSignal.timeout(late()?8000:12000),headers:{"User-Agent":"razlom26-snapshot/1.0"}});
      if(!r.ok) throw new Error("HTTP "+r.status);
      return await r.text();
    }catch(e){last=e; if(i<tries-1) await sleep(1000*(i+1));}
  }
  throw last;
}

/* ── Yahoo v8 chart: рабочая лошадка интрадея и крипто-резерва ──
   Балансируется между query1/query2; требует браузерный User-Agent.
   Ответ нормализуем в ЛЕГАСИ-CSV формата Stooq: клиент читает те же ключи
   тем же парсером — ни одна строка страницы не меняется. */
/* v4.9: Windows-UA вместо X11/Linux — Yahoo стал отдавать 404/429 на «линуксовые» UA с
   датацентровых IP (подтверждено сутками stq:cl.f/usdjpy в failed); с Windows-UA проходит */
const YUA={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
           "Accept":"application/json"};
async function yahooChart(sym,range,interval){
  let last;
  for(const host of ["query1","query2"]){
    try{
      const j=await getJSON(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=${interval}`,2,YUA);
      const r=j&&j.chart&&j.chart.result&&j.chart.result[0];
      if(r) return r;
      throw new Error("пустой chart");
    }catch(e){last=e;}
  }
  throw last||new Error("yahoo недоступен");
}
const isoD=t=>new Date(t*1000).toISOString().slice(0,10);
async function yahooQuoteCSV(ySym,legacySym,lo,hi){       /* одна строка-котировка в форме Stooq q/l */
  const r=await yahooChart(ySym,"5d","1d");
  let px=r.meta&&r.meta.regularMarketPrice, t=r.meta&&r.meta.regularMarketTime;
  if(!(px>0)){ const c=(r.indicators&&r.indicators.quote&&r.indicators.quote[0]&&r.indicators.quote[0].close)||[];
    for(let i=c.length-1;i>=0;i--) if(c[i]>0){px=c[i];t=r.timestamp[i];break;} }
  if(!(px>lo&&px<hi&&t>0)) throw new Error("вне диапазона/пусто");
  return "Symbol,Date,Time,Open,High,Low,Close,Volume\n"
        +legacySym.toUpperCase()+","+isoD(t)+",00:00:00,"+px+","+px+","+px+","+px+",0";
}
async function yahooDailyCSV(ySym,days){                  /* дневная история в форме Stooq q/d/l */
  const r=await yahooChart(ySym,"6mo","1d");
  const ts=r.timestamp||[], cl=(r.indicators&&r.indicators.quote&&r.indicators.quote[0]&&r.indicators.quote[0].close)||[];
  const rows=["Date,Open,High,Low,Close,Volume"];
  for(let i=0;i<ts.length;i++){const v=cl[i]; if(v>0) rows.push(isoD(ts[i])+","+v+","+v+","+v+","+v+",0");}
  if(rows.length<10) throw new Error("битая форма ответа");
  return [rows[0],...rows.slice(1).slice(-days)].join("\n");
}
/* [[ts, close, adjclose]] из ответа chart — ряды ypx (корзины капекса и BDC, BIZD, SPY) и yix (индексные фонды).
   v5.8.2: Yahoo изредка отдаёт свечу прошедшей сессии с пустым закрытием (15.12.2026 свеча 15.12 была пустой ещё
   утром 16.12), а пустые свечи отбрасываются — и строки фондов в блоке «Индексы» стояли на сессию раньше строки S&P
   под её датой. Пустая ПОСЛЕДНЯЯ свеча заполняется котировкой meta.regularMarketPrice, если время котировки — в тот
   же биржевой день, что свеча, и не раньше её начала (после закрытия это закрытие сессии; днём — живая цена, как
   у обычной последней свечи). Пустая свеча нового дня до открытия (котировка ещё вчерашняя) отбрасывается, как прежде. */
function closesOf(r){
  const ts=r.timestamp||[], q=(r.indicators&&r.indicators.quote&&r.indicators.quote[0])||{};
  const adj=(r.indicators&&r.indicators.adjclose&&r.indicators.adjclose[0]&&r.indicators.adjclose[0].adjclose)||[];
  const out=[];
  for(let i=0;i<ts.length;i++){ const c=q.close&&q.close[i], a=adj[i]; if(c>0) out.push([ts[i],+c.toFixed(4),+(a>0?a:c).toFixed(4)]); }
  const n=ts.length-1, m=r.meta||{}, px=+m.regularMarketPrice, t=+m.regularMarketTime, off=+m.gmtoffset||0;
  const day=s=>Math.floor((s+off)/86400);
  if(n>=0&&!(q.close&&q.close[n]>0)&&px>0&&t>=ts[n]&&day(t)===day(ts[n])) out.push([ts[n],+px.toFixed(4),+px.toFixed(4)]);
  return out;
}

/* v5.9: завершённые сессии ряда свечей — для S&P 500 (^GSPC, ключ yix:GSPC), который идёт в балл. Свеча текущего дня до
   16:15 по Нью-Йорку — живая цена: в снимок она не попадает, и всё, что читает ключ (страница, уведомитель, дневник),
   получает только закрытия. 15 минут — на расчёт закрытия; если Yahoo уточнит его позже, следующая сборка возьмёт
   уточнённое. Две свечи одного дня — остаётся последняя. */
const etClock=ms=>{const p={};new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"})
  .formatToParts(new Date(ms)).forEach(x=>{p[x.type]=x.value;}); return {day:p.year+"-"+p.month+"-"+p.day,min:(+p.hour)*60+(+p.minute)};};
function doneSessions(rows,nowMs){
  const et=etClock(nowMs), by=new Map();
  for(const r of rows){ const d=new Date(r[0]*1000).toISOString().slice(0,10);
    if(d<et.day||(d===et.day&&et.min>=16*60+15)) by.set(d,r); }
  return [...by.values()];
}

/* v5.6: сигнал «всплеск покупок инсайдеров» из панели 840 (SEC Form 4). Файл data/stats.json публикуется раз в сутки
   (~33 КБ, из них нужно поле breadth); в снимок кладётся только оно и в сжатом виде: asOf (последний ПОЛНЫЙ месяц),
   z, surge, thr и история [{m,z,p?}] за ~60 месяцев — p:1 помечает неполный текущий месяц. Страница читает ключ
   insider:breadth (snapKey) и на балл, покрытие и лестницу он не влияет; правило под выключателем docs/insider-surge.json
   читает ту же историю. Условный запрос: ETag прошлого удачного ответа лежит в meta.insider_etag, 304 — прежнее значение. */
const INSIDER_URL=process.env.INSIDER_URL||"https://ml371kl.github.io/temp-zero-inode-840/data/stats.json";
function slimBreadth(j){
  const b=j&&typeof j==="object"&&j.breadth&&typeof j.breadth==="object"?j.breadth:null;
  if(!b||!Array.isArray(b.history)) return null;
  const MON=/^\d{4}-(0[1-9]|1[0-2])$/, num=v=>v==null||v===""?null:Number(v);   /* мусор → NaN → valid() откажет, прежнее значение останется */
  return {asOf:String(b.asOf||""), z:num(b.z), surge:b.surge===true, thr:Number(b.thr),
    history:b.history.filter(x=>x&&MON.test(x.m||"")).map(x=>({m:x.m,z:num(x.z),...(x.p?{p:1}:{})}))};
}
const R={};                     /* responses под логическими ключами */
const failed=[];
/* валидатор формы: пустой/битый ответ = сбой источника, а не «успех» */
function valid(key,j){
  if(key.startsWith("stqd:")) return typeof j==="string"&&j.trim().split(/\r?\n/).length>10; /* дневная история CSV */
  if(key.startsWith("stq:")) return typeof j==="string"&&j.split(",").length>=7; /* интрадей — CSV-строка */
  if(key==="cboe:cor1m")        return typeof j==="string"&&j.trim().split(/\r?\n/).length>260&&/^DATE,/i.test(j.trim()); /* v4.15: CSV-строка, ≥ год дневных точек — ДО отсечения «не объект» */
  if(!j||typeof j!=="object") return false;
  if(key.startsWith("fred:"))   return Array.isArray(j.observations)&&j.observations.length>3;
  if(key.startsWith("fx:"))     return j.rates&&Object.keys(j.rates).length>10;
  if(key.startsWith("cg:"))     return Array.isArray(j.prices)&&j.prices.length>5;
  if(key.startsWith("bin:"))    return Array.isArray(j)&&j.length>5;
  if(key==="nyfed:rrp"||key==="nyfed:srf")
    return !!(((j.repo||{}).operations||j.operations||[]).length);
  if(key==="nyfed:sofr")        return Array.isArray(j.refRates)&&j.refRates.length>2;
  if(key==="fiscal:tga")        return Array.isArray(j.data)&&j.data.length>20;
  if(key.startsWith("fh:news")) return Array.isArray(j);
  if(key.startsWith("ydiv:"))   return Array.isArray(j)&&j.length>=5;  /* клиентской ноге нужно >=5 */
  if(key.startsWith("ypx:"))    return Array.isArray(j)&&j.length>=150&&j.every(r=>Array.isArray(r)&&r.length===3&&r[1]>0); /* v5.0: год дневных закрытий */
  if(key.startsWith("yix:"))    return Array.isArray(j)&&j.length>=260&&j.every(r=>Array.isArray(r)&&r.length===3&&r[0]>0&&r[1]>0&&r[2]>0); /* v5.1: ≥260 сессий — 52-нед. максимум и 200-дневная */
  if(key.startsWith("fh:quote"))return typeof j.c==="number"&&j.c>0;
  if(key==="frb:ebp")           return Array.isArray(j)&&j.length>=400&&j.every(r=>Array.isArray(r)&&r.length===2&&/^\d{4}-\d{2}-\d{2}$/.test(r[0])&&Number.isFinite(r[1])); /* v5.5: ≥400 месяцев */
  if(key==="insider:breadth")   return /^\d{4}-(0[1-9]|1[0-2])$/.test(j.asOf||"")&&(j.z===null||Number.isFinite(j.z))&&typeof j.surge==="boolean"&&Number.isFinite(j.thr)&&j.thr>0
    &&Array.isArray(j.history)&&j.history.length>=24&&j.history.every((r,i,a)=>r&&/^\d{4}-(0[1-9]|1[0-2])$/.test(r.m||"")&&(r.z===null||Number.isFinite(r.z))&&(i===0||a[i-1].m<r.m))
    &&j.history.some(r=>r.m===j.asOf&&!r.p); /* v5.6: ≥2 лет, месяцы по возрастанию без повторов, asOf — полный месяц истории */
  if(key==="frb:recprob")       return Array.isArray(j)&&j.length>=2&&j.every(r=>Array.isArray(r)&&/^\d{4}-\d{2}-\d{2}$/.test(r[0])&&r[1]>=0&&r[1]<=1); /* v5.9 */
  if(key==="sec:capex")         return /^\d{4}-\d{2}-\d{2}$/.test(j.day||"")&&Array.isArray(j.q)&&j.q.length>=5&&j.q.every(r=>r&&/^\d{4}Q[1-4]$/.test(r.q||"")&&r.c>0&&r.o>0&&Object.keys(r.co||{}).length===5); /* v5.9: ≥5 кварталов — нужен год назад */
  if(key==="cftc:es")           return Array.isArray(j)&&j.length>=52&&j.every(r=>r&&r.report_date_as_yyyy_mm_dd&&+r.open_interest_all>0); /* v4.15: ≥1 год недельных отчётов */
  if(key==="cboe:vixpair")      return /^\d{4}-\d{2}-\d{2}$/.test(j.day||"")&&j.vix>5&&j.vix<150&&j.vix3m>5&&j.vix3m<150; /* v5.6.2: пара VIX/VIX3M одной даты */
  return true;
}
/* v5.6.2: последняя пара котировок VIX и VIX3M ОДНОЙ даты — {day,vix,vix3m} (ключ cboe:vixpair). Кладётся, когда свежие
   котировки stq:^vix и stq:^vix3m этого прогона одной даты; после закрытия сессии это закрытия. Когда даты разошлись
   (с ~08:30 UTC VIX идёт внебиржевыми часами новой даты, а у VIX3M их нет), пара переходит из прошлого снимка как есть:
   это штатное утро, а не сбой источника, поэтому ни в failed, ни в stale_keys она не попадает — иначе страница каждое утро
   печатала бы «сбои серверной сборки». Пара старше 7 суток и пара старше прошлой не кладутся. Страница берёт её в termLive
   (⟦VIXTERM-CORE⟧), пока FRED не выложил закрытие этой даты: 20.11.2026 с 08:46 до 14:46 UTC карточка без неё откатывалась
   с 1,05 (19.11) к 1,01 (18.11). Исполняет и scripts/vixterm-test.mjs. */
function vixPair(vixCsv,vix3mCsv,prev,nowMs){
  const row=c=>{ if(typeof c!=="string") return null;
    const p=c.trim().split(/\r?\n/).pop().split(","), day=p[1], v=+p[6];
    return /^\d{4}-\d{2}-\d{2}$/.test(day||"")&&v>5&&v<150?{day,v}:null; };
  const ok=!!prev&&typeof prev==="object"&&/^\d{4}-\d{2}-\d{2}$/.test(prev.day||"")&&prev.vix>5&&prev.vix<150&&prev.vix3m>5&&prev.vix3m<150
    &&nowMs-Date.parse(prev.day+"T00:00:00Z")<=7*86400e3;
  const a=row(vixCsv), b=row(vix3mCsv);
  if(a&&b&&a.day===b.day&&!(ok&&prev.day>a.day)) return {day:a.day,vix:a.v,vix3m:b.v};
  return ok?{day:prev.day,vix:+prev.vix,vix3m:+prev.vix3m}:null;
}
/* v5.9: «Деньги под ИИ» — капекс и операционный поток пяти компаний по отчётности SEC (XBRL companyconcept), ключ sec:capex:
   {day, q:[{q:"2026Q3", end, c, o, co:{MSFT:[капекс, поток],…}}]}, млрд $, 13 кварталов. Квартал попадает в ряд, когда отчитались
   все пять. У Oracle свой финансовый год: квартал берётся по среднему месяцу (июнь–август → III кв.). Запрос — раз в сутки
   (до трёх попыток), прошлое значение живёт до следующего отчёта. SEC просит представляться; почты в запросе нет. */
const SEC_CIK={MSFT:789019,GOOGL:1652044,AMZN:1018724,META:1326801,ORCL:1341439};
const SEC_CAP=["PaymentsToAcquirePropertyPlantAndEquipment","PaymentsToAcquireProductiveAssets","PaymentsToAcquireOtherPropertyPlantAndEquipment"];
const SEC_OCF="NetCashProvidedByUsedInOperatingActivities";
const secURL=(cik,tag)=>"https://data.sec.gov/api/xbrl/companyconcept/CIK"+String(cik).padStart(10,"0")+"/us-gaap/"+tag+".json";
/* ответ companyconcept → {конец квартала: сумма}: квартал как есть (80–100 дней) или разница накопленных итогов одного года */
function secQuarters(j){
  const D=s=>Date.parse(s+"T00:00:00Z")/864e5, best=new Map(), q={};
  for(const x of (j&&j.units&&j.units.USD)||[]){ if(!x.start||!x.end||!Number.isFinite(x.val)) continue;
    const k=x.start+"|"+x.end, p=best.get(k); if(!p||String(x.filed)>=String(p.filed)) best.set(k,x); }      /* уточнённый отчёт — вместо первого */
  const all=[...best.values()].map(x=>({s:x.start,e:x.end,v:x.val,n:D(x.end)-D(x.start)}));
  for(const x of all) if(x.n>=80&&x.n<=100) q[x.e]=x.v;
  for(const x of all) if(!(x.e in q)&&[[170,190],[260,285],[350,380]].some(([a,b])=>x.n>=a&&x.n<=b)){
    const p=all.find(y=>y.s===x.s&&D(x.e)-D(y.e)>=80&&D(x.e)-D(y.e)<=100); if(p) q[x.e]=x.v-p.v; }
  return q;
}
const secLabel=end=>{const m=+end.slice(5,7)-2, y=+end.slice(0,4)+(m<0?-1:0); return y+"Q"+(Math.floor(((m+12)%12)/3)+1);};
/* {MSFT:{cap:[{…},…по тегам], ocf:{…}},…} → кварталы, где есть все компании; тег капекса — с самым поздним кварталом */
function secCombine(co){
  const names=Object.keys(co), T={};
  for(const t of names){
    const cap=co[t].cap.filter(q=>Object.keys(q).length).sort((a,b)=>{const x=Object.keys(a).sort().pop(),y=Object.keys(b).sort().pop(); return x<y?1:x>y?-1:Object.keys(b).length-Object.keys(a).length;})[0]||{};
    for(const e of Object.keys(cap)) if(e in co[t].ocf){ const r=T[secLabel(e)]=T[secLabel(e)]||{co:{},end:""}; r.co[t]=[cap[e]/1e9,co[t].ocf[e]/1e9]; if(t!=="ORCL"&&e>r.end) r.end=e; } }
  const r3=v=>+v.toFixed(3);
  return Object.keys(T).sort().filter(k=>names.every(t=>T[k].co[t])).slice(-13).map(k=>{const v=Object.values(T[k].co);
    return {q:k,end:T[k].end,c:r3(v.reduce((a,x)=>a+x[0],0)),o:r3(v.reduce((a,x)=>a+x[1],0)),co:Object.fromEntries(Object.entries(T[k].co).map(([t,x])=>[t,x.map(r3)]))};});
}
async function getSEC(day){
  const co={};
  for(const [t,cik] of Object.entries(SEC_CIK)){ co[t]={cap:[],ocf:{}};
    for(const tag of [...SEC_CAP,SEC_OCF]){ await sleep(150);                    /* SEC просит не чаще 10 запросов в секунду */
      let j=null; try{ j=await getJSON(secURL(cik,tag),2); }catch(e){ if(!/HTTP 404/.test(String(e&&e.message))) throw new Error(t+" "+(e&&e.message||e)); }   /* 404 — компания тегом не пользуется */
      if(tag===SEC_OCF) co[t].ocf=secQuarters(j); else if(j) co[t].cap.push(secQuarters(j)); } }
  return {day,q:secCombine(co)};
}

/* условный запрос к stats.json панели 840: prev — прошлая копия из снимка, etag — ETag её ответа. Условие шлётся только при годной
   прошлой копии; 304 → копия как есть. Повторы — на сетевой сбой и HTTP-ошибку; «поля ещё нет» повтором не лечится. */
async function getInsider(prev,etag){
  const cond=etag&&prev&&valid("insider:breadth",prev);
  let r,last;
  for(let i=0;i<(late()?1:3)&&!r;i++){
    try{
      const x=await fetch(INSIDER_URL,{signal:AbortSignal.timeout(late()?8000:15000),
        headers:{"User-Agent":"razlom26-snapshot/1.0",...(cond?{"If-None-Match":etag}:{})}});
      if(x.status!==304&&!x.ok) throw new Error("HTTP "+x.status);
      if(x.status===304&&!cond) throw new Error("304 без условного запроса");
      r=x;
    }catch(e){last=e; if(i<2) await sleep(1200*(i+1));}
  }
  if(!r) throw last;
  if(r.status===304) return {j:prev,etag};
  const slim=slimBreadth(await r.json());
  if(!slim) throw new Error("в stats.json нет поля breadth");
  return {j:slim,etag:r.headers.get("etag")||""};
}
async function put(key,fn){
  /* v4.13.5: за дедлайном источник не добирается вовсе — попадает в failed, где его значение
     подкладывает merge из прошлого снимка (капы 3/7/45 сут.). Так сборка гарантированно
     доходит до записи и коммита, а недобор чинит следующий прогон через 10–20 минут. */
  if(late()){ failed.push(key+" — пропущен: дедлайн сборки ("+Math.round((Date.now()-T0)/1000)+" с)"); return; }
  try{
    const j=await fn();
    if(!valid(key,j)) throw new Error("битая форма ответа");
    R[key]=j;
  }catch(e){ failed.push(key+" — "+(e&&e.message||e)); }
}

const iso=d=>d.toISOString().slice(0,10);
const fredURL=(s,lim)=>`https://api.stlouisfed.org/fred/series/observations?series_id=${s}&api_key=${FRED_KEY}&file_type=json&sort_order=desc&limit=${lim}`;

async function main(){
  if(!FRED_KEY) throw new Error("нет секрета FRED_KEY");
  let prevSnap=null;                                   /* v5.6: читается первым — нужен блоку инсайдеров ниже и новостному слою */
  try{ if(existsSync(OUT)) prevSnap=JSON.parse(readFileSync(OUT,"utf-8")); }catch(e){}

  /* ── FRED: параллельно пачками по 4 ── */
  const fredList=Object.entries(SERIES);
  for(let i=0;i<fredList.length;i+=4)
    await Promise.all(fredList.slice(i,i+4).map(([s,l])=>put("fred:"+s,async()=>slimFred(s,await getJSON(fredURL(s,l))))));

  /* ── NY Fed ── */
  await put("nyfed:rrp", ()=>getJSON("https://markets.newyorkfed.org/api/rp/reverserepo/all/results/last/320.json"));
  await put("nyfed:srf", ()=>getJSON("https://markets.newyorkfed.org/api/rp/repo/all/results/last/6.json"));
  await put("nyfed:sofr",()=>getJSON("https://markets.newyorkfed.org/api/rates/secured/sofr/last/10.json"));

  /* ── Минфин (дневная касса) ── */
  await put("fiscal:tga",()=>getJSON("https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/operating_cash_balance?fields=record_date,account_type,open_today_bal&filter=account_type:in:(Treasury%20General%20Account%20(TGA)%20Closing%20Balance)&sort=-record_date&page[size]=260"));
  /* v4.15: справочный блок «контекст» — позиционирование и корреляция (без ключей) */
  await put("cftc:es",()=>getJSON(CFTC_ES_URL));
  await put("cboe:cor1m",async()=>{
    const t=String(await getTEXT(CBOE_COR1M_URL)).trim();
    const lines=t.split(/\r?\n/);                       /* полная история с 2006 — ~5 200 строк; в снимке держим ~1,5 года */
    return [lines[0],...lines.slice(-400)].join("\n");
  });

  /* v5.9: из того же файла — вероятность рецессии на 12 месяцев (est_prob), последние 14 месяцев */
  let ebpCSV=null;
  const ebpCol=async(col,k)=>{
    if(ebpCSV==null) ebpCSV=String(await getTEXT(FRB_EBP_URL));
    const lines=ebpCSV.trim().split(/\r?\n/), h=lines[0].split(",").map(x=>x.trim().toLowerCase()), di=h.indexOf("date"), ei=h.indexOf(col);
    if(di<0||ei<0) throw new Error("нет колонок date/"+col);
    return lines.slice(1).map(l=>{const c=l.split(",");return [String(c[di]||"").trim(),String(c[ei]||"").trim()===""?NaN:+(+c[ei]).toFixed(k)];})
      .filter(r=>/^\d{4}-\d{2}-\d{2}$/.test(r[0])&&Number.isFinite(r[1]));
  };
  await put("frb:ebp",()=>ebpCol("ebp",4));
  await put("frb:recprob",async()=>(await ebpCol("est_prob",4)).slice(-14));

  /* v5.9: отчётность SEC — раз в сутки, не больше трёх попыток; день и число попыток — в meta.sec. Между запросами — прошлая копия. */
  const secDay=iso(new Date()), secPrev=prevSnap&&prevSnap.responses&&prevSnap.responses["sec:capex"], secM=(prevSnap&&prevSnap.meta&&prevSnap.meta.sec)||{};
  const secTry={day:secDay,n:secM.day===secDay&&Number.isInteger(secM.n)?secM.n:0};
  if(!(secPrev&&secPrev.day===secDay)&&secTry.n<3){ secTry.n++; await put("sec:capex",()=>getSEC(secDay)); }
  if(!R["sec:capex"]&&secPrev&&valid("sec:capex",secPrev)) R["sec:capex"]=secPrev;

  /* v5.6: всплеск покупок инсайдеров — одно обращение за прогон, условное по ETag */
  let insiderEtag=(prevSnap&&prevSnap.meta&&typeof prevSnap.meta.insider_etag==="string"&&prevSnap.meta.insider_etag)||"", insiderNew=null;
  await put("insider:breadth",async()=>{
    const o=await getInsider(prevSnap&&prevSnap.responses&&prevSnap.responses["insider:breadth"],insiderEtag);
    insiderNew=o.etag; return o.j;
  });
  if(R["insider:breadth"]!==undefined&&insiderNew!==null) insiderEtag=insiderNew;   /* сбой — ETag прежний, как и значение */

  /* ── Крипто/золото: CoinGecko, резерв Binance ── */
  await put("cg:bitcoin", ()=>getJSON("https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=90&interval=daily"));
  await put("cg:pax-gold",()=>getJSON("https://api.coingecko.com/api/v3/coins/pax-gold/market_chart?vs_currency=usd&days=35&interval=daily"));
  if(!R["cg:bitcoin"])  await put("bin:BTCUSDT", ()=>getJSON("https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=91"));
  if(!R["cg:pax-gold"]) await put("bin:PAXGUSDT",()=>getJSON("https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval=1d&limit=36"));
  /* с раннеров GitHub (США) Binance отвечает 451 — третий эшелон: дневная история Stooq */
  const stooqDaily=async sym=>{
    const csv=await getTEXT("https://stooq.com/q/d/l/?s="+sym+"&i=d");
    const lines=String(csv).trim().split(/\r?\n/);
    if(lines.length<10) throw new Error("битая форма ответа");
    return [lines[0],...lines.slice(-100)].join("\n");   /* полная история xauusd — десятилетия; храним хвост */
  };
  const cryptoDailyCSV=async(ySym,stSym)=>{
    await sleep(600+Math.random()*900);
    try{ return await yahooDailyCSV(ySym,100); }            /* Yahoo: работает с раннеров, где Binance=451, Stooq=блок */
    catch(e){ return await stooqDaily(stSym); }
  };
  if(!R["cg:bitcoin"]&&!R["bin:BTCUSDT"])   await put("stqd:btcusd", ()=>cryptoDailyCSV("BTC-USD","btcusd"));
  if(!R["cg:pax-gold"]&&!R["bin:PAXGUSDT"]) await put("stqd:xauusd",async()=>{
    await sleep(600+Math.random()*900);
    try{ return await yahooDailyCSV("PAXG-USD",100); }        /* тот же актив, что первичный путь карточки — без роллов GC=F */
    catch(e){ try{ return await yahooDailyCSV("GC=F",100); }
      catch(e2){ return await stooqDaily("xauusd"); } }
  });

  /* ── Валюты: Frankfurter (два хоста), резерв FRED H.10 ── */
  const end=iso(new Date()), start=iso(new Date(Date.now()-100*864e5));
  for(const cur of ["JPY","CNY"]){
    await put("fx:"+cur, async()=>{
      try{
        const j=await getJSON(`https://api.frankfurter.dev/v1/${start}..${end}?base=USD&symbols=${cur}`);
        if(j&&j.rates&&Object.keys(j.rates).length>10) return j; throw new Error("пустой dev");
      }catch(e){ return await getJSON(`https://api.frankfurter.app/${start}..${end}?from=USD&to=${cur}`); }
    });
    if(!R["fx:"+cur]) await put("fred:"+(cur==="JPY"?"DEXJPUS":"DEXCHUS"),
      ()=>getJSON(fredURL(cur==="JPY"?"DEXJPUS":"DEXCHUS",(cur==="JPY"?LAZY.DEXJPUS:LAZY.DEXCHUS))));
  }

  /* ── резервы каскадов, если первичный путь упал ── */
  if(!R["nyfed:rrp"]) await put("fred:RRPONTSYD",()=>getJSON(fredURL("RRPONTSYD",LAZY.RRPONTSYD)));
  if(!R["nyfed:srf"]) await put("fred:RPONTTLD", ()=>getJSON(fredURL("RPONTTLD", LAZY.RPONTTLD)));
  if(!R["fred:SAHMREALTIME"]) await put("fred:UNRATE",()=>getJSON(fredURL("UNRATE",LAZY.UNRATE)));

  /* ── Finnhub: новости и котировки (если задан ключ) ──
     v4.9: секция general-новостей (гео/тарифы) удалена — на балл не влияла;
     добавлен слой fh:newsHit:SYM — все релевантные заголовки за 14 дней с
     накоплением между запусками (дедуп по url+datetime).
     v4.10: slim сохраняет source (клиент различает мнение-источники);
     жёсткие кандидаты собираются для серверного LLM-судьи. */
  /* v5.0: ядро сканера исполняется ЦЕЛИКОМ со страницы — блок ⟦NEWS-CORE⟧…⟦/NEWS-CORE⟧ из
     docs/index.html (кандидаты по клаузам, атрибуция компании по алиасам, якоря, промпт и разбор
     ответа судьи). v4.13.5 выдирал отдельные регэкспы по шаблонам строк — схема ломалась от
     любой перестройки словарей, а рукописная копия расходилась с оригиналом. Корзины — те же,
     что выше из картриджа CYCLE. Сбой извлечения → кандидатов нет, судья пропускается, слой
     fh:newsHit (HIT_RX ниже) собирается как обычно. */
  const CL=(()=>{
    try{
      const page=readFileSync("docs/index.html","utf-8").replace(/\r\n/g,"\n");
      const m=page.match(/\/\* ⟦NEWS-CORE⟧ \*\/\n([\s\S]*?)\n\/\* ⟦\/NEWS-CORE⟧ \*\//);
      if(!m) throw new Error("нет блока ⟦NEWS-CORE⟧");
      const core=new Function("CONFIG",m[1]+"\nreturn {newsMatch,judgePrompt,parseJudge,JUDGE_SYS,VER_TTL};")
        ({CYCLE:{capexTickers:CAPEX_TICKERS,bdcTickers:BDC_TICKERS}});
      if(typeof core.newsMatch!=="function") throw new Error("ядро без newsMatch");
      return core;
    }catch(e){console.log("извлечение ядра сканера не удалось:",String(e&&e.message||e));return null;}
  })();
  const CAND=[];                                       /* кандидаты для LLM-судьи: {h,kind:"C"|"B",sym,t} */
  let LLM_JUDGED=0;                                    /* рассужено в ЭТОМ прогоне (для meta.llm) */
  if(FINNHUB_KEY){
    const from=iso(new Date(Date.now()-14*864e5)), to=iso(new Date());
    const syms=NEWS_SYMBOLS;
    const slim=a=>(Array.isArray(a)?a:[]).map(n=>({headline:n.headline,url:n.url,datetime:n.datetime,source:n.source||""}));
    const cutoff=Date.now()/1000-14*86400;
    for(const s of syms)
      await put("fh:news:"+s,async()=>{
        const full=slim(await getJSON(`https://finnhub.io/api/v1/company-news?symbol=${s}&from=${from}&to=${to}&token=${FINNHUB_KEY}`));
        /* релевантный слой: свежие совпадения + унаследованные из прошлого снимка, окно 14 дн. */
        const prevHit=(prevSnap&&prevSnap.responses&&prevSnap.responses["fh:newsHit:"+s])||[];
        const seen=new Set();
        const hits=[...full.filter(n=>HIT_RX.test(n.headline||"")),...prevHit]
          .filter(n=>(n.datetime||0)>cutoff)
          .filter(n=>{const k=(n.url||n.headline||"")+"|"+(n.datetime||0);if(seen.has(k))return false;seen.add(k);return true;})
          .sort((a,b)=>(b.datetime||0)-(a.datetime||0)).slice(0,400);
        R["fh:newsHit:"+s]=hits;                       /* пишем слой напрямую: valid() к нему не применяем */
        /* v5.0: оба словаря по любой ленте — компанию события называет заголовок (newsMatch держит
           кандидата без компании корзины только в ленте своей корзины, как и страница) */
        if(CL) hits.forEach(n=>{const h=n.headline||"";const m=CL.newsMatch(h,[s],n.source||"");
          if(m.capex||m.bdc) CAND.push({h,kind:m.capex?"C":"B",sym:(m.capex||m.bdc).sym,t:n.datetime||0});});
        return full.slice(0,120);                      /* фон для ленты — как раньше */
      });
    for(const s of ["BIZD","SMH","SPY","RSP"])
      await put("fh:quote:"+s,()=>getJSON(`https://finnhub.io/api/v1/quote?symbol=${s}&token=${FINNHUB_KEY}`));
  }

  /* ── дивидендная data-нога BDC-детектора (v4.11): история выплат из Yahoo (events=div) ──
     Срезку дивиденда клиент вычисляет ИЗ ДАННЫХ (последняя выплата < модальной за 4 прежних),
     независимо от новостей и LLM — детерминированная вторая нога детектора. */
  for(const s of BDC_TICKERS){                           /* BDC-корзина из картриджа */
    await sleep(400+Math.random()*600);
    await put("ydiv:"+s,async()=>{
      const j=await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${s}?range=2y&interval=1mo&events=div`,2,YUA);
      const ev=j&&j.chart&&j.chart.result&&j.chart.result[0]&&j.chart.result[0].events;
      const list=ev&&ev.dividends?Object.values(ev.dividends).filter(x=>x&&x.amount>0&&x.date>0)
        .sort((a,b)=>a.date-b.date).map(x=>[x.date,x.amount]).slice(-10):[];
      if(list.length<5) throw new Error("мало точек ("+list.length+")");
      return list;
    });
  }

  /* ── v5.0: цена самой ставки — дневные закрытия корзин капекса и BDC за год (Yahoo, с поправкой на
     дивиденды: adjclose). Радары-детекторы видят события и забывают их через 14/45 дней; цена носителей
     ставки помнит всё: просадка от пика, доля бумаг ниже 200-дневной, относительная доходность против
     S&P. BIZD здесь же — его дневное изменение по полной доходности не рисует ложный «обвал» в
     экс-дивидендные даты. Справочный слой: в балл не идёт. */
  for(const s of [...CAPEX_TICKERS,...BDC_TICKERS,"BIZD","SPY"]){
    await sleep(300+Math.random()*500);
    await put("ypx:"+s,async()=>{
      const out=closesOf(await yahooChart(s,"1y","1d"));
      if(out.length<150) throw new Error("мало точек ("+out.length+")");
      return out;
    });
  }
  /* ── v5.1: справочный блок «Индексы» (вне балла) — дневные закрытия индексных фондов за ~300 сессий:
     от 52-недельного максимума и к 200-дневной. Dow — DIA, Nasdaq-100 — QQQ, Russell 2000 — IWM,
     равновзвешенный S&P — RSP. Котировки самих индексов в публичный снимок не кладём — кроме S&P 500: он и так лежал
     там рядом FRED. v5.9: S&P — ^GSPC (yix:GSPC), закрытие в вечер сессии; FRED SP500 приходит через 17–95 часов и
     остаётся резервом. На 2 511 днях ряды расходятся больше чем на 0,01% дважды. */
  for(const s of ["DIA","QQQ","IWM","RSP"]){
    await sleep(300+Math.random()*500);
    await put("yix:"+s,async()=>{
      const out=closesOf(await yahooChart(s,"2y","1d"));
      if(out.length<260) throw new Error("мало точек ("+out.length+")");
      return out.slice(-300);
    });
  }
  await put("yix:GSPC",async()=>{
    const out=doneSessions(closesOf(await yahooChart("^GSPC","2y","1d")),Date.now());
    if(out.length<260) throw new Error("мало точек ("+out.length+")");
    return out.slice(-300);
  });

  /* ── серверный LLM-судья кандидатов ──
     fh:newsVer: [заголовок, "fact"|"opinion"|"unverified", tсуда, subject, type, driver]; старые записи
     [h,"fact"|"opinion",t] страница читает как есть (subject нет → атрибуция по алиасам).
     v5.0: судья возвращает класс, компанию-подлежащее (тикер корзины или "none") и тип события;
     ленту ему НЕ сообщаем — именно она путала атрибуцию. Отказ («opinion»/«unverified») живёт в
     кэше 3 суток, факт — всё 14-дневное окно: одна ошибка free-модели больше не немит заголовок
     на всё окно. Первыми судятся кандидаты с компанией корзины (они двигают порог), затем свежие. */
  {
    const nowSec=Math.floor(Date.now()/1000);
    const ttl=(CL&&CL.VER_TTL)||{fact:14*86400,neg:3*86400};
    const prevVer=((prevSnap&&prevSnap.responses&&prevSnap.responses["fh:newsVer"])||[])
      .filter(e=>Array.isArray(e)&&e.length>=3&&e[2]>nowSec-(e[1]==="fact"?ttl.fact:ttl.neg));
    const known=new Map(prevVer.map(e=>[e[0],e]));
    /* v5.4: у факта кэша без причины (driver — шестой элемент) судья переспрашивается ОДИН раз: новая запись
       получает шестой элемент всегда ("" — судья причину не дал, тогда страница берёт правила) */
    const noDriver=e=>e&&e[1]==="fact"&&e.length<6;
    const fresh=[]; const seenH=new Set();
    for(const c of CAND.slice().sort((a,b)=>(!!b.sym-!!a.sym)||(!!noDriver(known.get(b.h))-!!noDriver(known.get(a.h)))||((b.t||0)-(a.t||0))))
      if((!known.has(c.h)||noDriver(known.get(c.h)))&&!seenH.has(c.h)){seenH.add(c.h);fresh.push(c);}
    /* 28.10.2026: суточный счётчик запросов судьи (московские сутки) — из прошлого снимка; запись прошлых
       суток или чужой формы — счёт с нуля. Причина пропуска называется честно: ключа нет, дедлайн или предел. */
    const mskDay=new Date(Date.now()+3*3600e3).toISOString().slice(0,10);
    const pd=prevSnap&&prevSnap.responses&&prevSnap.responses["fh:llmDay"];
    const llmDay={day:mskDay,n:pd&&pd.day===mskDay&&Number.isInteger(pd.n)&&pd.n>=0?pd.n:0};
    const skip=!fresh.length?"":!ANTHROPIC_API_KEY?"нет ANTHROPIC_API_KEY":late()?"дедлайн сборки":llmDay.n>=JUDGE_DAILY_MAX?"суточный предел "+JUDGE_DAILY_MAX+" запросов исчерпан":"";
    if(fresh.length&&!skip){        /* v4.13.5: за дедлайном судья ждёт следующей сборки — вердикты кэша не теряются */
      /* SDK — динамическим импортом: без пакета сборка идёт как обычно, судья пропускается строкой в failed */
      let Anthropic=null;
      try{ ({default:Anthropic}=await import("@anthropic-ai/sdk")); }
      catch(e){ failed.push("fh:newsVer — LLM-судья: SDK Anthropic не установлен (кэш вердиктов сохранён)"); }
      if(Anthropic) try{
        /* v5.4: пачка 15 (было 40) — промпт с причинами длиннее; остаток досудят следующие сборки */
        const batch=fresh.slice(0,15), rows=batch.map((c,i)=>[c.kind+i,c.h]);
        llmDay.n++;                                       /* в предел идёт сам запрос, а не его исход: отказ тоже тратит его */
        const t0=Date.now();
        /* тот же вызов, что у комментаторов Telegram: адаптивные размышления, серверный резерв при отказе по
           политике (fallbacks "default"), повторы перегрузки 408/409/429/5xx/529 — внутри SDK; temperature — 400 */
        const client=new Anthropic({apiKey:ANTHROPIC_API_KEY,maxRetries:2,timeout:170000,fetch:(...a)=>globalThis.fetch(...a)});
        const msg=await client.beta.messages.create({model:JUDGE_MODEL,max_tokens:16000,betas:["server-side-fallback-2026-07-01"],fallbacks:"default",
          thinking:{type:"adaptive"},output_config:{effort:JUDGE_EFFORT},system:CL.JUDGE_SYS,messages:[{role:"user",content:CL.judgePrompt(rows)}]},
          {signal:AbortSignal.timeout(late()?30000:170000)});  /* v4.13.4: за дедлайном судья ждёт меньше; 170 с — как у самопроверки: 13 строк в 90 с уже не укладывались */
        const u=msg.usage||{}, usd=((u.input_tokens||0)*2+(u.output_tokens||0)*10)/1e6;   /* $2 / $10 за миллион — Sonnet 5.5 */
        console.log("LLM-судья: "+msg.model+" · вход "+u.input_tokens+" · выход "+u.output_tokens+", из них размышления "+(u.output_tokens_details&&u.output_tokens_details.thinking_tokens)
          +" · $"+usd.toFixed(4)+" · "+((Date.now()-t0)/1000).toFixed(1)+" с · stop_reason "+msg.stop_reason+" · запрос "+llmDay.n+" из "+JUDGE_DAILY_MAX+" за сутки");
        if(msg.stop_reason==="refusal") throw new Error("модель отказалась отвечать (категория "+((msg.stop_details&&msg.stop_details.category)||"не указана")+")");
        if(msg.stop_reason==="max_tokens") throw new Error("не хватило max_tokens — ответ оборван");
        /* только текстовые блоки: размышления (thinking) — черновик, а не ответ */
        const txt=(msg.content||[]).filter(b=>b&&b.type==="text").map(b=>b.text||"").join("").trim();
        /* v4.12/v4.13.4: reasoning-модели пишут {...} в рассуждениях и цитируют пример формата —
           parseJudge берёт плоские объекты по id и при повторе id — ПОСЛЕДНИЙ */
        const got=CL.parseJudge(txt,rows.map(x=>x[0]));
        if(!got.size) throw new Error("нет JSON");
        batch.forEach((c,i)=>{const v=got.get(c.kind+i);    /* не вернувшийся в ответе — досудится следующей сборкой */
          if(v) known.set(c.h,v.subject?[c.h,v.cls,nowSec,v.subject,v.type,v.driver||""]:[c.h,v.cls,nowSec]);});
        LLM_JUDGED=got.size;
        console.log("LLM-судья: рассужено "+LLM_JUDGED+" из "+batch.length+" новых кандидатов ("+msg.model+")");
      }catch(e){
        /* классы ошибок SDK — от частного к общему: срок и обрыв — подклассы APIConnectionError, а тот — APIError;
           в строку идут код, тип и текст ошибки из тела ответа — ключа в них нет */
        const why=e instanceof Anthropic.APIUserAbortError||e instanceof Anthropic.APIConnectionTimeoutError?"срок ответа вышел"
          :e instanceof Anthropic.APIConnectionError?"нет связи с API Anthropic"
          :e instanceof Anthropic.APIError?"API Anthropic ответил "+e.status+(e.type?" "+e.type:"")+" — "+String((e.error&&e.error.error&&e.error.error.message)||e.message).slice(0,160)
          :String(e&&e.message||e);
        failed.push("fh:newsVer — LLM-судья: "+why+" (кэш вердиктов сохранён)");
      }
    } else if(skip){ console.log("LLM-судья пропущен ("+skip+"): несуженных кандидатов "+fresh.length+" — страница классифицирует правилами/своим ключом"); }
    if(known.size||CAND.length) R["fh:newsVer"]=[...known.values()];
    if(ANTHROPIC_API_KEY) R["fh:llmDay"]=llmDay;          /* счётчик предела переживает сборку только в снимке */
  }

  /* ── Интрадей Stooq (без ключей): WTI-фьючерс, VIX, USD/JPY ── */
  async function cboeVixCSV(idx="_VIX",legacy="^VIX"){   /* официальный delayed-CDN CBOE; поля парсим защитно */
    const j=await getJSON("https://cdn.cboe.com/api/global/delayed_quotes/quotes/"+idx+".json",2,YUA);
    const d=(j&&j.data)||{};
    const px=[d.current_price,d.last,d.close,d.price,d.last_price].find(v=>typeof v==="number"&&v>0);
    if(!(px>5&&px<150)) throw new Error("CBOE: вне диапазона/форма");
    const raw=String(d.last_trade_time||d.timestamp||"");
    const day=/^\d{4}-\d{2}-\d{2}/.test(raw)? raw.slice(0,10) : new Date().toISOString().slice(0,10);
    return "Symbol,Date,Time,Open,High,Low,Close,Volume\n"+legacy+","+day+",00:00:00,"+px+","+px+","+px+","+px+",0";
  }
  /* v5.6.1: ^vix3m — знаменатель термструктуры той же даты, что и VIX (страница: termLive в ⟦VIXTERM-CORE⟧). Раньше
     вечером шокового дня сегодняшний VIX делился на вчерашнее закрытие VIX3M из FRED. Ключ идёт сразу за ^vix: обе
     котировки снимаются с разницей в секунды. */
  const IQ={ "cl.f":{y:"CL=F",lo:15,hi:300}, "^vix":{y:"^VIX",lo:5,hi:150,cboe:"_VIX"}, "^vix3m":{y:"^VIX3M",lo:5,hi:150,cboe:"_VIX3M"},
             "usdjpy":{y:"JPY=X",lo:80,hi:250} };
  for(const sym of Object.keys(IQ)){
    await sleep(700+Math.random()*1300);            /* залп с одного IP — худший паттерн для троттлинга */
    await put("stq:"+sym, async()=>{
      const q=IQ[sym];
      if(q.cboe){ try{ return await cboeVixCSV(q.cboe,sym.toUpperCase()); }catch(e){} }    /* эшелон 0 (VIX, VIX3M): официальный CBOE */
      try{ return await yahooQuoteCSV(q.y,sym,q.lo,q.hi); }              /* эшелон 1–2: Yahoo query1/query2 */
      catch(e){                                                          /* эшелон 3: легаси Stooq (вдруг оживёт) */
        const csv=await getTEXT("https://stooq.com/q/l/?s="+encodeURIComponent(sym)+"&f=sd2t2ohlcv&h&e=csv");
        const c=String(csv).trim().split(/\r?\n/).pop().split(",");
        if(c.length<7||!(+c[6]>q.lo&&+c[6]<q.hi)) throw new Error("Yahoo и Stooq недоступны/вне диапазона");
        return csv;
      }
    });
  }
  /* v5.6.2: пара VIX/VIX3M одной даты — из СВЕЖИХ котировок этого прогона (до слияния с прошлым снимком), иначе прежняя */
  { const vp=vixPair(R["stq:^vix"],R["stq:^vix3m"],prevSnap&&prevSnap.responses&&prevSnap.responses["cboe:vixpair"],Date.now());
    if(vp&&valid("cboe:vixpair",vp)) R["cboe:vixpair"]=vp; }

  /* ── v5.9: доходности Минфина (UST_COL). Первые 10 дней месяца нужен и прошлый месяц; страницы нового месяца до первой
     публикации нет (404) — в эти дни это не сбой. Точки ставятся ниже, после слияния с прошлым снимком. ── */
  const UST={};
  { const et=etClock(Date.now()).day, dd=+et.slice(8), prevM=new Date(Date.UTC(+et.slice(0,4),+et.slice(5,7)-2,1)).toISOString().slice(0,7);
    const months=[et.slice(0,7),...(dd<=10?[prevM]:[])].map(m=>m.replace("-",""));
    for(const kind of ["nominal","real"]){
      if(late()){ failed.push("ust:"+kind+" — пропущен: дедлайн сборки"); continue; }
      const keys=Object.keys(UST_COL).filter(k=>UST_COL[k][0]===kind);
      try{ for(let i=0;i<months.length;i++){
        let csv; try{ csv=await getTEXT(ustURL(kind,months[i])); }catch(e){ if(i===0&&dd<=5&&/HTTP 404/.test(String(e&&e.message))) continue; throw e; }
        const p=parseUST(csv,keys.map(k=>UST_COL[k][1]));
        for(const k of keys) (UST[k]=UST[k]||[]).push(...p[UST_COL[k][1]]);
      } }catch(e){ failed.push("ust:"+kind+" — "+(e&&e.message||e)); }
    } }

  /* ── слияние с последним удачным снимком: сбой источника ≠ дырка на сайте ──
     v4.9: критерий здоровья fredOk считается ДО подкладок (раньше протухший ключ FRED
     вечно публиковал стареющие данные «успешно»); возраст подкладки меряется от ПЕРВОГО
     появления данных (цепочка stale_keys), а не от прошлого снимка, который всегда свеж:
     новости — максимум 3 суток, интрадей — 3 суток, остальные ряды — 7 суток. */
  const fredFresh=Object.keys(R).filter(k=>k.startsWith("fred:")).length;
  const stale_keys={};
  try{
    if(prevSnap){
      const prev=prevSnap;
      const failedKeys=failed.map(f=>String(f).split(" — ")[0]);
      /* v5.0: устаревшая подложка первоисточника не должна заслонять СВЕЖИЙ резерв того же ряда.
         Страница берёт первоисточник, если его ключ есть, и до резерва не доходит — поэтому при
         многодневном сбое NY Fed она видела SRF/RRP недельной давности, хотя свежий FRED-резерв лежал
         рядом в том же снимке. Если резерв этого прогона собран, первоисточник не подкладываем. */
      const FALLBACK={"nyfed:srf":["fred:RPONTTLD"],"nyfed:rrp":["fred:RRPONTSYD"],
        "cg:bitcoin":["bin:BTCUSDT","stqd:btcusd"],"cg:pax-gold":["bin:PAXGUSDT","stqd:xauusd"],
        "fx:JPY":["fred:DEXJPUS"],"fx:CNY":["fred:DEXCHUS"],"fred:SAHMREALTIME":["fred:UNRATE"]};
      for(const k of failedKeys){
        if((FALLBACK[k]||[]).some(f=>R[f]!==undefined)) continue;
        const origin=new Date((prev.stale_keys&&prev.stale_keys[k])||prev.generated_at).getTime();
        const age=Date.now()-origin;
        const cap=(k.startsWith("ydiv:")||k.startsWith("insider:"))?45*86400e3:     /* v5.6: insider — месячный сигнал, как история выплат */
                  (k.startsWith("ypx:")||k.startsWith("yix:"))?3*86400e3:             /* v5.0: цены корзин и (v5.1) индексных фондов — как интрадей, 3 сут. */                                  /* ydiv: история выплат меняется раз в квартал — держим до окна свежести (45 дн.) */
                  (k.startsWith("fh:")||k.startsWith("stq:"))?3*86400e3:7*86400e3;  /* stq: (интрадей) — 3 сут.; stqd: (дневная история, резерв крипто) — 7 сут. */
        if(age>cap) continue;                       /* слишком старое не подкладываем: пусть карточка честно скажет о сбое */
        if(prev.responses&&prev.responses[k]!==undefined&&R[k]===undefined){
          R[k]=prev.responses[k];
          stale_keys[k]=(prev.stale_keys&&prev.stale_keys[k])||prev.generated_at;
          const i=failed.findIndex(f=>String(f).startsWith(k+" "));
          if(i>=0) failed[i]+=" (подложено из снимка "+String(stale_keys[k]).slice(0,16)+")";
        }
      }
    }
  }catch(e){console.log("merge с прошлым снимком пропущен:",String(e&&e.message||e));}
  for(const k of Object.keys(UST_COL)){                  /* v5.9: точки Минфина поверх ряда FRED — и поверх подложенного из прошлого снимка */
    const j=R["fred:"+k], pj=prevSnap&&prevSnap.responses&&prevSnap.responses["fred:"+k];
    if(j&&Array.isArray(j.observations)) R["fred:"+k]={...j,observations:addUST(j.observations,UST[k],pj&&pj.observations)};
  }
  /* v4.9: слой fh:newsHit не проходит через put()/failed — наследуем его явно при сбое
     Finnhub (иначе один неудачный запуск стирал накопленное 14-дневное окно детекторов) */
  try{
    const cut=Date.now()/1000-14*86400;
    for(const s of NEWS_SYMBOLS){const k="fh:newsHit:"+s;
      if(R[k]===undefined&&prevSnap&&prevSnap.responses&&Array.isArray(prevSnap.responses[k]))
        R[k]=prevSnap.responses[k].filter(n=>(n.datetime||0)>cut);}
  }catch(e){}

  /* ── запись ── */
  mkdirSync(OUT.split("/").slice(0,-1).join("/")||".",{recursive:true});
  writeFileSync(OUT,JSON.stringify({generated_at:new Date().toISOString(),
    ok:Object.keys(R).length, failed, stale_keys,
    meta:{symbols:NEWS_SYMBOLS,
      llm:ANTHROPIC_API_KEY?{model:JUDGE_MODEL,verdicts:(R["fh:newsVer"]||[]).length,judged_now:LLM_JUDGED}:null,
      sec:secTry,...(insiderEtag?{insider_etag:insiderEtag}:{})},
    responses:R}));
  console.log(`снимок: ${Object.keys(R).length} источников (fred свежих: ${fredFresh}), сбоев: ${failed.length}`);
  failed.forEach(f=>console.log("  ! "+f));
  if(fredFresh<18) { console.error("критично мало СВЕЖИХ серий FRED — помечаю запуск неудачным"); process.exit(1); }
}
main().catch(e=>{console.error("сборщик упал:",e);process.exit(1);});
