// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-purple; icon-glyph: film;

/*
 * Nové filmy na streamu – CZ 🇨🇿 · PL 🇵🇱 · Criterion Channel 🇺🇸
 * --------------------------------------------------------------
 * Aplikace + widget pro Scriptable (iOS). Data: JustWatch (bez API klíče).
 *
 * Aplikace: spusť skript v Scriptable. Ukáže aktuální týden (Po–Ne),
 *   při scrollování dolů načítá starší týdny. Filtry podle země a služby.
 *   Klepnutím na film otevřeš detail (banner, popis v AJ, režie, herci,
 *   IMDb hodnocení, kde je film dostupný).
 * Widget: přidej widget Scriptable a vyber tento skript.
 *   Parametr widgetu (volitelný): CZ | PL | CRC | název služby (např. Netflix)
 *
 * Sdílení: pošli tento .js soubor komukoliv (AirDrop, iMessage, odkaz) –
 *   otevře ho ve Scriptable a funguje hned, nic se nenastavuje.
 * Aktualizace: skript si sám stahuje novou verzi z GitHubu (UPDATE_URL).
 *   Stačí nahrát novou verzi do repozitáře a zvýšit VERSION.
 */

const VERSION = "1.0.0";
const UPDATE_URL = "https://raw.githubusercontent.com/kosoldrich-hash/wroclaw-odjezdy/main/filmy/Nove-filmy-na-streamu.js";
const UPDATE_EVERY_HOURS = 6;

// ===================== NASTAVENÍ =====================
const CONFIG = {
  regions: ["CZ", "PL"],          // země, kde sledujeme nové filmy
  criterion: true,                // přidat nové filmy na Criterion Channel (US)
  language: "en",                 // jazyk názvů a popisů
  monetization: ["FLATRATE"],     // FLATRATE = předplatné; přidej "FREE", "ADS" pro zdarma
  onlyServices: [],               // např. ["Netflix", "HBO Max"] – prázdné = všechny
  maxPerDay: 300,                 // max. titulů na den a zemi
  cacheHoursToday: 2,             // jak často obnovovat dnešek
};
// =====================================================

const API = "https://apis.justwatch.com/graphql";
const IMG = "https://images.justwatch.com";
const FLAGS = { CZ: "🇨🇿", PL: "🇵🇱", US: "🇺🇸" };
const GENRES = {
  act: "Action", ani: "Animation", cmy: "Comedy", crm: "Crime", doc: "Documentary",
  drm: "Drama", eur: "European", fml: "Family", fnt: "Fantasy", hst: "History",
  hrr: "Horror", msc: "Music", rma: "Romance", scf: "Sci-Fi", spt: "Sport",
  trl: "Thriller", war: "War", wsn: "Western", rly: "Reality", mys: "Mystery",
};

// ---------- Cache ----------
const fm = FileManager.local();
const CACHE_DIR = fm.joinPath(fm.cacheDirectory(), "nove-filmy-cache");
if (!fm.fileExists(CACHE_DIR)) fm.createDirectory(CACHE_DIR, true);

function cacheGet(key, maxAgeH) {
  const p = fm.joinPath(CACHE_DIR, key + ".json");
  if (!fm.fileExists(p)) return null;
  if (maxAgeH != null) {
    const age = (Date.now() - fm.modificationDate(p).getTime()) / 36e5;
    if (age > maxAgeH) return null;
  }
  try { return JSON.parse(fm.readString(p)); } catch (e) { return null; }
}
function cacheSet(key, val) {
  fm.writeString(fm.joinPath(CACHE_DIR, key + ".json"), JSON.stringify(val));
}

// ---------- Dates ----------
function ymd(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function mondayOf(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (x.getDay() + 6) % 7; // Po = 0
  return addDays(x, -dow);
}
function weekDates(offset) {
  const today = new Date();
  const mon = addDays(mondayOf(today), -7 * offset);
  const out = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(mon, i);
    if (d <= today) out.push(ymd(d));
  }
  return { start: ymd(mon), end: ymd(addDays(mon, 6)), dates: out };
}

// ---------- GraphQL ----------
const TITLE_FIELDS = `
  __typename
  ... on Movie {
    id
    objectId
    content(country: $country, language: $language) {
      title
      fullPath
      originalReleaseYear
      runtime
      shortDescription
      posterUrl
      backdrops { backdropUrl }
      scoring { imdbScore imdbVotes }
      externalIds { imdbId }
      genres { shortName }
      credits { role name }
    }
    offCZ: offers(country: $cz, platform: $platform) { monetizationType package { clearName } }
    offPL: offers(country: $pl, platform: $platform) { monetizationType package { clearName } }
    offUS: offers(country: $us, platform: $platform) { monetizationType package { clearName } }
  }`;

const VARS_DEF = `$country: Country!, $date: Date!, $language: Language!, $filter: TitleFilter, $after: String, $first: Int!, $platform: Platform!, $cz: Country!, $pl: Country!, $us: Country!`;

const Q_FULL = `query NewTitles(${VARS_DEF}, $priceDrops: Boolean!, $pageType: NewPageType!) {
  newTitles(country: $country, date: $date, filter: $filter, after: $after, first: $first, priceDrops: $priceDrops, pageType: $pageType) {
    pageInfo { endCursor hasNextPage }
    edges {
      newOffer(platform: $platform) { monetizationType package { clearName shortName } }
      node { ${TITLE_FIELDS} }
    }
  }
}`;
// záložní varianta, kdyby JustWatch změnil povinné argumenty
const Q_LITE = `query NewTitles(${VARS_DEF}) {
  newTitles(country: $country, date: $date, filter: $filter, after: $after, first: $first) {
    pageInfo { endCursor hasNextPage }
    edges {
      newOffer(platform: $platform) { monetizationType package { clearName shortName } }
      node { ${TITLE_FIELDS} }
    }
  }
}`;
let useLite = false;

async function gql(query, variables) {
  const r = new Request(API);
  r.method = "POST";
  r.timeoutInterval = 30;
  r.headers = {
    "Content-Type": "application/json",
    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
  };
  r.body = JSON.stringify({ query, variables });
  const res = await r.loadJSON();
  if (res.errors && !res.data) throw new Error(res.errors.map((e) => e.message).join("; "));
  return res.data;
}

async function gqlNewTitles(vars) {
  if (!useLite) {
    try {
      return await gql(Q_FULL, { ...vars, priceDrops: false, pageType: "NEW" });
    } catch (e) {
      console.warn("Plný dotaz selhal, zkouším zjednodušený: " + e.message);
      useLite = true;
    }
  }
  return gql(Q_LITE, vars);
}

let criterionShortName = null;
async function getCriterionShortName() {
  if (criterionShortName) return criterionShortName;
  const c = cacheGet("crc-package", 24 * 30);
  if (c) return (criterionShortName = c);
  try {
    const d = await gql(
      `query P($country: Country!, $platform: Platform!) { packages(country: $country, platform: $platform) { clearName shortName } }`,
      { country: "US", platform: "WEB" }
    );
    const p = (d.packages || []).find((x) => /criterion/i.test(x.clearName));
    criterionShortName = p ? p.shortName : "crc";
  } catch (e) {
    criterionShortName = "crc";
  }
  cacheSet("crc-package", criterionShortName);
  return criterionShortName;
}

// ---------- Normalizace ----------
function img(tpl, profile) {
  if (!tpl) return null;
  return IMG + tpl.replace("{profile}", profile).replace("{format}", "jpg");
}
function services(offers) {
  const ok = new Set(["FLATRATE", "FREE", "ADS"]);
  const s = new Set();
  for (const o of offers || []) if (ok.has(o.monetizationType) && o.package) s.add(o.package.clearName);
  return [...s];
}
function normalize(node) {
  const c = node.content || {};
  const credits = c.credits || [];
  const us = services(node.offUS);
  return {
    id: node.objectId || node.id,
    title: c.title,
    year: c.originalReleaseYear,
    runtime: c.runtime,
    desc: c.shortDescription,
    poster: img(c.posterUrl, "s332"),
    posterLarge: img(c.posterUrl, "s592"),
    backdrop: img(((c.backdrops || [])[0] || {}).backdropUrl, "s1440"),
    imdb: c.scoring ? c.scoring.imdbScore : null,
    imdbVotes: c.scoring ? c.scoring.imdbVotes : null,
    imdbId: c.externalIds ? c.externalIds.imdbId : null,
    jw: c.fullPath ? "https://www.justwatch.com" + c.fullPath : null,
    genres: (c.genres || []).map((g) => GENRES[g.shortName] || g.shortName),
    directors: credits.filter((x) => x.role === "DIRECTOR").map((x) => x.name),
    cast: credits.filter((x) => x.role === "ACTOR").slice(0, 8).map((x) => x.name),
    avail: {
      CZ: services(node.offCZ),
      PL: services(node.offPL),
      US: us.filter((n) => /criterion/i.test(n)),
    },
  };
}

// Načte nové filmy pro jeden den a jednu "zemi" (CZ, PL, nebo CRC = Criterion US)
async function fetchDay(region, date) {
  const key = `${region}_${date}_${CONFIG.monetization.join("-")}`;
  const isToday = date === ymd(new Date());
  const cached = cacheGet(key, isToday ? CONFIG.cacheHoursToday : null);
  if (cached) return cached;

  const country = region === "CRC" ? "US" : region;
  const filter = { objectTypes: ["MOVIE"], monetizationTypes: CONFIG.monetization };
  if (region === "CRC") filter.packages = [await getCriterionShortName()];

  const out = [];
  let after = null;
  do {
    const d = await gqlNewTitles({
      country, date, language: CONFIG.language, filter, after, first: 100,
      platform: "WEB", cz: "CZ", pl: "PL", us: "US",
    });
    const nt = d.newTitles;
    for (const e of nt.edges || []) {
      if (!e.node || e.node.__typename !== "Movie") continue;
      const service = e.newOffer && e.newOffer.package ? e.newOffer.package.clearName : "Ostatní";
      if (region === "CRC" && !/criterion/i.test(service)) continue;
      out.push({ date, region, service, movie: normalize(e.node) });
    }
    after = nt.pageInfo && nt.pageInfo.hasNextPage ? nt.pageInfo.endCursor : null;
  } while (after && out.length < CONFIG.maxPerDay);

  cacheSet(key, out);
  return out;
}

async function pool(tasks, n) {
  const res = new Array(tasks.length);
  let i = 0;
  async function worker() {
    while (i < tasks.length) { const k = i++; res[k] = await tasks[k](); }
  }
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, worker));
  return res;
}

// Vrátí týden: { start, end, groups: [{service, items:[{movie, date, regions[]}]}] }
async function getWeek(offset) {
  const w = weekDates(offset);
  const regions = [...CONFIG.regions, ...(CONFIG.criterion ? ["CRC"] : [])];
  const tasks = [];
  const errors = [];
  for (const r of regions) for (const d of w.dates)
    tasks.push(() => fetchDay(r, d).catch((e) => { errors.push(`${r} ${d}: ${e.message}`); return []; }));
  const all = (await pool(tasks, 4)).flat();

  // sloučit stejný film na stejné službě (např. Netflix CZ + PL)
  const map = new Map();
  for (const e of all) {
    if (CONFIG.onlyServices.length && !CONFIG.onlyServices.some((s) => e.service.toLowerCase().includes(s.toLowerCase()))) continue;
    const svc = e.region === "CRC" ? "Criterion Channel" : e.service;
    const k = svc + "|" + e.movie.id;
    const reg = e.region === "CRC" ? "US" : e.region;
    if (!map.has(k)) map.set(k, { service: svc, movie: e.movie, date: e.date, regions: [reg] });
    else {
      const x = map.get(k);
      if (!x.regions.includes(reg)) x.regions.push(reg);
      if (e.date < x.date) x.date = e.date;
    }
  }
  const byService = {};
  for (const x of map.values()) (byService[x.service] = byService[x.service] || []).push(x);
  const groups = Object.keys(byService).map((service) => ({
    service,
    items: byService[service].sort((a, b) => b.date.localeCompare(a.date) || (b.movie.imdb || 0) - (a.movie.imdb || 0)),
  })).sort((a, b) => b.items.length - a.items.length);

  return { offset, start: w.start, end: w.end, groups, errors };
}

// ===================== WIDGET =====================
async function loadImg(url) {
  if (!url) return null;
  const key = "img_" + url.replace(/[^a-z0-9]/gi, "_").slice(-120);
  const p = fm.joinPath(CACHE_DIR, key);
  if (fm.fileExists(p)) return fm.readImage(p);
  try {
    const im = await new Request(url).loadImage();
    fm.writeImage(p, im);
    return im;
  } catch (e) { return null; }
}

// ztmaví spodní část obrázku, aby byl čitelný text
function darken(image) {
  const ctx = new DrawContext();
  ctx.size = image.size;
  ctx.drawImageInRect(image, new Rect(0, 0, image.size.width, image.size.height));
  const h = image.size.height;
  for (let i = 0; i < 20; i++) {
    ctx.setFillColor(new Color("#000", 0.04 * i));
    ctx.fillRect(new Rect(0, h * (0.4 + i * 0.03), image.size.width, h * 0.03 + 1));
  }
  return ctx.getImage();
}

function flagsFor(m) {
  let s = "";
  if (m.avail.CZ.length) s += FLAGS.CZ;
  if (m.avail.PL.length) s += FLAGS.PL;
  if (m.avail.US.length) s += FLAGS.US;
  return s;
}

async function buildWidget() {
  const size = config.widgetFamily || "large";
  const param = (args.widgetParameter || "").trim();
  const count = { small: 1, medium: 4, large: 8 }[size] || 8;

  let items = [];
  for (let off = 0; off < 3 && items.length < count; off++) {
    const wk = await getWeek(off);
    for (const g of wk.groups) for (const it of g.items) items.push(it);
  }
  if (param) {
    const P = param.toUpperCase();
    items = items.filter((it) =>
      P === "CRC" ? it.service === "Criterion Channel"
      : P === "CZ" || P === "PL" ? it.regions.includes(P)
      : it.service.toLowerCase().includes(param.toLowerCase()));
  }
  // nejnovější nahoře, v rámci dne podle IMDb; bez duplicit napříč službami
  const seen = new Set();
  items = items.sort((a, b) => b.date.localeCompare(a.date) || (b.movie.imdb || 0) - (a.movie.imdb || 0))
    .filter((it) => (seen.has(it.movie.id) ? false : (seen.add(it.movie.id), true)))
    .slice(0, count);

  const w = new ListWidget();
  w.backgroundColor = new Color("#121018");
  w.url = URLScheme.forRunningScript();
  w.refreshAfterDate = new Date(Date.now() + 3 * 36e5);

  if (!items.length) {
    const t = w.addText("Žádné nové filmy");
    t.textColor = Color.white(); t.font = Font.mediumSystemFont(13);
    return w;
  }

  if (size === "small") {
    const it = items[0];
    const bg = await loadImg(it.movie.backdrop || it.movie.poster);
    if (bg) w.backgroundImage = darken(bg);
    w.addSpacer();
    const t = w.addText(it.movie.title || "");
    t.font = Font.boldSystemFont(14); t.textColor = Color.white(); t.lineLimit = 2;
    t.shadowColor = Color.black(); t.shadowRadius = 3;
    const s = w.addText(`${it.service} ${flagsFor(it.movie)}`);
    s.font = Font.systemFont(10); s.textColor = new Color("#eee"); s.lineLimit = 1;
    s.shadowColor = Color.black(); s.shadowRadius = 3;
    if (it.movie.jw) w.url = it.movie.jw;
    return w;
  }

  const head = w.addStack();
  const ht = head.addText("🎬 Nové na streamu");
  ht.font = Font.boldSystemFont(13); ht.textColor = Color.white();
  head.addSpacer();
  const hp = head.addText(param || "CZ · PL · CC");
  hp.font = Font.systemFont(11); hp.textColor = new Color("#999");
  w.addSpacer(6);

  const rows = size === "large" ? 2 : 1;
  const perRow = 4;
  const posterW = 68, posterH = 100;
  const imgs = await Promise.all(items.map((it) => loadImg(it.movie.poster)));
  for (let r = 0; r < rows; r++) {
    const row = w.addStack();
    row.spacing = 8;
    for (let c = 0; c < perRow; c++) {
      const i = r * perRow + c;
      const col = row.addStack();
      col.layoutVertically();
      col.size = new Size(posterW, 0);
      if (i >= items.length) continue;
      const it = items[i];
      if (it.movie.jw) col.url = it.movie.jw;
      if (imgs[i]) {
        const im = col.addImage(imgs[i]);
        im.imageSize = new Size(posterW, posterH);
        im.cornerRadius = 6;
      } else {
        const ph = col.addStack(); ph.size = new Size(posterW, posterH);
        ph.backgroundColor = new Color("#333"); ph.cornerRadius = 6;
      }
      col.addSpacer(3);
      const t = col.addText(it.movie.title || "");
      t.font = Font.semiboldSystemFont(9); t.textColor = Color.white(); t.lineLimit = 1;
      const s = col.addText(`${flagsFor(it.movie)} ${it.service}`);
      s.font = Font.systemFont(8); s.textColor = new Color("#aaa"); s.lineLimit = 1;
    }
    if (r < rows - 1) w.addSpacer(8);
  }
  return w;
}

// ===================== APLIKACE (WebView) =====================
const HTML = `<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<style>
:root{--bg:#0f0e14;--card:#1b1924;--muted:#9a96a8;--acc:#b28cff}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;background:var(--bg);color:#eee;font:15px -apple-system,system-ui,sans-serif;padding-bottom:40px}
header{position:sticky;top:0;z-index:5;background:rgba(15,14,20,.92);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);padding:14px 14px 8px}
h1{font-size:22px;margin:0 0 8px}
.chips{display:flex;gap:6px;overflow-x:auto;padding-bottom:6px;scrollbar-width:none}
.chips::-webkit-scrollbar{display:none}
.chip{flex:none;padding:6px 11px;border-radius:16px;background:var(--card);color:#ddd;font-size:13px;border:1px solid #2a2735}
.chip.on{background:var(--acc);color:#111;border-color:var(--acc);font-weight:600}
.week{padding:4px 14px}
.week h2{font-size:17px;margin:18px 0 4px;color:#fff}
.svc{margin:14px 0 6px;font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--acc)}
.svc span{color:var(--muted);font-weight:500}
.card{display:flex;gap:11px;background:var(--card);border-radius:12px;padding:9px;margin-bottom:8px}
.card img{width:62px;height:92px;border-radius:7px;object-fit:cover;background:#2a2735;flex:none}
.card .t{font-weight:650;font-size:15px;line-height:1.25}
.meta{color:var(--muted);font-size:12px;margin-top:3px}
.flags{font-size:15px;margin-top:5px;letter-spacing:2px}
.imdb{display:inline-block;background:#f5c518;color:#000;font-weight:700;font-size:11px;padding:1px 5px;border-radius:4px;margin-right:6px}
.empty,.status{color:var(--muted);text-align:center;padding:16px;font-size:13px}
.err{color:#ff8a8a;font-size:11px;padding:4px 14px;white-space:pre-wrap}
#sentinel{height:60px}
.spin{width:22px;height:22px;border:3px solid #333;border-top-color:var(--acc);border-radius:50%;animation:s 1s linear infinite;margin:10px auto}
@keyframes s{to{transform:rotate(360deg)}}
#modal{position:fixed;inset:0;background:var(--bg);z-index:20;overflow-y:auto;display:none}
#modal .banner{width:100%;aspect-ratio:16/9;object-fit:cover;display:block;background:#222}
#modal .bwrap{position:relative}
#modal .bwrap:after{content:"";position:absolute;inset:0;background:linear-gradient(transparent 50%,var(--bg))}
#modal .close{position:fixed;top:12px;right:12px;z-index:30;background:rgba(0,0,0,.6);color:#fff;border:0;border-radius:50%;width:34px;height:34px;font-size:18px}
#modal .body{padding:0 16px 40px;margin-top:-40px;position:relative;z-index:2}
#modal .top{display:flex;gap:14px;align-items:flex-end}
#modal .top img{width:96px;border-radius:9px;box-shadow:0 6px 20px rgba(0,0,0,.5)}
#modal h3{font-size:22px;margin:0}
#modal p{line-height:1.45;color:#ddd}
#modal .row{margin:6px 0;font-size:14px}
#modal .row b{color:var(--muted);font-weight:500;display:inline-block;min-width:78px}
#modal .av{background:var(--card);border-radius:10px;padding:10px 12px;margin-top:12px}
#modal .av div{margin:4px 0;font-size:14px}
#modal .btns{display:flex;gap:8px;margin-top:16px}
#modal .btns button{flex:1;padding:11px;border-radius:10px;border:0;font-weight:600;font-size:14px}
.b-imdb{background:#f5c518;color:#000}.b-jw{background:#2a2735;color:#fff}
</style></head><body>
<header><h1>🎬 Nové filmy na streamu</h1>
<div class="chips" id="regions"></div><div class="chips" id="services"></div></header>
<div id="list"></div><div id="status" class="status"><div class="spin"></div>Načítám…</div><div id="sentinel"></div>
<div id="modal"><button class="close" onclick="closeModal()">✕</button><div id="mbody"></div></div>
<script>
const FLAGS={CZ:"🇨🇿",PL:"🇵🇱",US:"🇺🇸"};
const weeks=[];let loading=true,done=false,fRegion="ALL",fService="ALL";const movies={};
let __q=[],__w=null;
function send(m){const s=JSON.stringify(m);if(__w){const w=__w;__w=null;w(s)}else __q.push(s)}
window.__next=function(cb){if(__q.length)cb(__q.shift());else __w=cb};
function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]))}
function fmtD(s){const [y,m,d]=s.split("-");return (+d)+". "+(+m)+"."}
function flags(m){let s="";if(m.avail.CZ.length)s+=FLAGS.CZ;if(m.avail.PL.length)s+=FLAGS.PL;if(m.avail.US.length)s+=FLAGS.US+'<small style="font-size:10px;letter-spacing:0;color:#9a96a8"> CC</small>';return s}
function okRegion(it){
  if(fRegion==="CRC"&&it.service!=="Criterion Channel")return false;
  if((fRegion==="CZ"||fRegion==="PL")&&!it.regions.includes(fRegion))return false;return true}
function okItem(it){return okRegion(it)&&(fService==="ALL"||it.service===fService)}
function chips(){
  const R=[["ALL","Vše"],["CZ","🇨🇿 Česko"],["PL","🇵🇱 Polsko"],["CRC","🇺🇸 Criterion"]];
  document.getElementById("regions").innerHTML=R.map(([k,l])=>'<div class="chip'+(fRegion===k?' on':'')+'" onclick="setR(\\''+k+'\\')">'+l+'</div>').join("");
  const cnt={};for(const w of weeks)for(const g of w.groups)for(const it of g.items)if(okRegion(it))cnt[g.service]=(cnt[g.service]||0)+1;
  const svcs=Object.keys(cnt).sort((a,b)=>cnt[b]-cnt[a]);
  document.getElementById("services").innerHTML=['<div class="chip'+(fService==="ALL"?' on':'')+'" onclick="setS(\\'ALL\\')">Všechny služby</div>'].concat(svcs.map(s=>'<div class="chip'+(fService===s?' on':'')+'" onclick="setS('+esc(JSON.stringify(s)).replace(/"/g,"&quot;")+')">'+esc(s)+' <span style="opacity:.6">'+cnt[s]+'</span></div>')).join("")}
function setR(k){fRegion=k;fService="ALL";render()}
function setS(s){fService=s;render()}
function render(){
  chips();let h="";
  for(const w of weeks){
    h+='<div class="week"><h2>'+(w.offset===0?"Tento týden":w.offset===1?"Minulý týden":"Týden")+' · '+fmtD(w.start)+' – '+fmtD(w.end)+'</h2>';
    let any=false;
    for(const g of w.groups){const its=g.items.filter(okItem);if(!its.length)continue;any=true;
      h+='<div class="svc">'+esc(g.service)+' <span>· '+its.length+'</span></div>';
      for(const it of its){const m=it.movie;movies[m.id]=m;
        h+='<div class="card" onclick="openM(\\''+m.id+'\\',\\''+esc(it.service)+'\\',\\''+it.date+'\\')"><img loading="lazy" src="'+esc(m.poster||"")+'"><div>'
        +'<div class="t">'+esc(m.title)+'</div>'
        +'<div class="meta">'+(m.imdb?'<span class="imdb">IMDb '+m.imdb.toFixed(1)+'</span>':'')+esc([m.year,m.genres.slice(0,2).join(", ")].filter(Boolean).join(" · "))+'</div>'
        +(m.directors.length?'<div class="meta">Režie: '+esc(m.directors.slice(0,2).join(", "))+'</div>':'')
        +'<div class="meta">Přidáno '+fmtD(it.date)+' '+it.regions.map(r=>FLAGS[r]).join("")+'</div>'
        +'<div class="flags">'+flags(m)+'</div></div></div>'}}
    if(!any)h+='<div class="empty">Žádné filmy pro zvolený filtr</div>';
    if(w.errors&&w.errors.length)h+='<div class="err">⚠️ '+esc(w.errors.slice(0,3).join("\\n"))+'</div>';
    h+='</div>'}
  document.getElementById("list").innerHTML=h}
function openM(id,svc,date){const m=movies[id];
  const av=["CZ","PL","US"].map(r=>m.avail[r].length?'<div>'+FLAGS[r]+' '+esc(m.avail[r].join(", "))+'</div>':'').join("")||'<div style="color:#9a96a8">Momentálně nikde na předplatném</div>';
  document.getElementById("mbody").innerHTML=
   '<div class="bwrap"><img class="banner" src="'+esc(m.backdrop||m.posterLarge||"")+'"></div><div class="body"><div class="top">'
   +(m.posterLarge?'<img src="'+esc(m.posterLarge)+'">':'')+'<div><h3>'+esc(m.title)+'</h3><div class="meta">'+esc([m.year,m.runtime?m.runtime+" min":null].filter(Boolean).join(" · "))+'</div>'
   +(m.imdb?'<div style="margin-top:6px"><span class="imdb">IMDb '+m.imdb.toFixed(1)+'</span><span class="meta">'+(m.imdbVotes?m.imdbVotes.toLocaleString("cs-CZ")+" hlasů":"")+'</span></div>':'')+'</div></div>'
   +'<div class="flags" style="font-size:20px;margin-top:12px">'+flags(m)+'</div>'
   +(m.desc?'<p>'+esc(m.desc)+'</p>':'<p class="meta">No description available.</p>')
   +(m.directors.length?'<div class="row"><b>Režie</b>'+esc(m.directors.join(", "))+'</div>':'')
   +(m.cast.length?'<div class="row"><b>Hrají</b>'+esc(m.cast.join(", "))+'</div>':'')
   +(m.genres.length?'<div class="row"><b>Žánr</b>'+esc(m.genres.join(", "))+'</div>':'')
   +'<div class="row"><b>Nově na</b>'+esc(svc)+' · '+fmtD(date)+'</div>'
   +'<div class="av"><div style="color:#9a96a8;font-size:12px">KDE JE K DISPOZICI (předplatné/zdarma)</div>'+av+'</div>'
   +'<div class="btns">'+(m.imdbId?'<button class="b-imdb" onclick="send({type:\\'open\\',url:\\'https://www.imdb.com/title/'+m.imdbId+'/\\'})">IMDb</button>':'')
   +(m.jw?'<button class="b-jw" onclick="send({type:\\'open\\',url:'+esc(JSON.stringify(m.jw)).replace(/"/g,"&quot;")+'})">JustWatch</button>':'')+'</div></div>';
  const md=document.getElementById("modal");md.style.display="block";md.scrollTop=0;document.body.style.overflow="hidden"}
function closeModal(){document.getElementById("modal").style.display="none";document.body.style.overflow=""}
function receive(w){weeks.push(w);loading=false;
  document.getElementById("status").innerHTML="";render();check()}
function fail(msg){loading=false;document.getElementById("status").innerHTML='<div class="err">⚠️ '+esc(msg)+'</div><div class="chip" style="display:inline-block;margin-top:8px" onclick="more()">Zkusit znovu</div>'}
function more(){if(loading||done)return;loading=true;document.getElementById("status").innerHTML='<div class="spin"></div>Načítám starší týden…';send({type:"more",offset:weeks.length})}
function check(){const r=document.getElementById("sentinel").getBoundingClientRect();if(r.top<innerHeight+600)more()}
addEventListener("scroll",check,{passive:true});
</script></body></html>`;

async function runApp() {
  const wv = new WebView();
  await wv.loadHTML(HTML);
  let open = true;
  const presented = wv.present(true).then(() => { open = false; });

  async function sendWeek(offset) {
    try {
      const wk = await getWeek(offset);
      await wv.evaluateJavaScript(`receive(${JSON.stringify(wk)})`);
    } catch (e) {
      await wv.evaluateJavaScript(`fail(${JSON.stringify(String(e.message || e))})`);
    }
  }
  await sendWeek(0);

  while (open) {
    const raw = await Promise.race([wv.evaluateJavaScript("__next(completion)", true), presented]);
    if (!open || !raw) break;
    let msg; try { msg = JSON.parse(raw); } catch (e) { continue; }
    if (msg.type === "more") await sendWeek(msg.offset);
    else if (msg.type === "open") Safari.open(msg.url);
  }
}

// ===================== AKTUALIZACE =====================
function newer(a, b) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}
// Vrátí novou verzi (string), pokud se skript aktualizoval, jinak null.
async function selfUpdate(force) {
  if (!UPDATE_URL) return null;
  const stamp = fm.joinPath(CACHE_DIR, "last-update-check");
  if (!force && fm.fileExists(stamp) && (Date.now() - fm.modificationDate(stamp).getTime()) / 36e5 < UPDATE_EVERY_HOURS) return null;
  fm.writeString(stamp, String(Date.now()));
  try {
    const r = new Request(UPDATE_URL + "?t=" + Date.now());
    r.timeoutInterval = 10;
    const code = await r.loadString();
    const m = code.match(/const VERSION = "([0-9.]+)"/);
    if (!m || !code.includes("getWeek(") || !newer(m[1], VERSION)) return null;
    const self = module.filename;
    const target = FileManager.iCloud().isFileStoredIniCloud(self) ? FileManager.iCloud() : FileManager.local();
    target.writeString(self, code);
    console.log(`Aktualizováno ${VERSION} → ${m[1]}`);
    return m[1];
  } catch (e) {
    console.warn("Kontrola aktualizace selhala: " + e.message);
    return null;
  }
}

// ===================== START =====================
if (config.runsInWidget) {
  await selfUpdate(false); // nová verze se projeví při dalším obnovení widgetu
  const w = await buildWidget();
  Script.setWidget(w);
} else if (args.queryParameters && args.queryParameters.preview) {
  const w = await buildWidget();
  await w[{ small: "presentSmall", medium: "presentMedium" }[args.queryParameters.preview] || "presentLarge"]();
} else {
  const upd = await selfUpdate(true);
  if (upd) {
    const a = new Alert();
    a.title = "Aktualizováno";
    a.message = `Nová verze ${upd} je nainstalovaná. Spusť skript znovu.`;
    a.addAction("OK");
    await a.present();
  } else {
    await runApp();
  }
}
Script.complete();
