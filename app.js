'use strict';

/* Приложение: Карты монтажа автосигнализаций (PWA)
   Данные: data/catalog.json (марки + модели), data/g/<марка>.json (карты по моделям) */

const appEl = document.getElementById('app');
const DATA_URL = 'data/catalog.json';
const GUIDE_BASE = 'data/g/';
const SRC_FILE = 'https://install.starline.ru/file.php?key=';

// ---------- состояние ----------
const S = {
  data: null,
  brands: new Map(),
  models: new Map(),
  brandModels: new Map(),          // brandId -> [model]
  modelGuides: new Map(),          // modelId -> [guide]
  modelAlarms: new Map(),          // modelId -> [{ key, alarm, guides }]
  brandGuidesLoaded: new Set(),
  brandGuidesPending: new Map(),
  brandAsLoaded: new Set(),
  brandAsPending: new Map(),
  modelAs: new Map(),              // modelId -> [{id,title,url,html}] (autosiga)
  brandExtraLoaded: new Set(),
  brandExtraPending: new Map(),
  modelExtra: new Map(),           // modelId -> { pd: [...], sk: [...] } (garage22.ru)
  searchModels: [],
  searchBrands: [],
};
let homeQuery = '';

// ---------- утилиты ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function plural(n, forms) {
  const n10 = n % 10, n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return forms[0];
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return forms[1];
  return forms[2];
}

// ---------- поиск ----------
const TR = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
function translitRu(s) {
  let r = '';
  for (const ch of s) r += (TR[ch] !== undefined ? TR[ch] : ch);
  return r;
}
function sq(s) {
  return String(s).toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
}
// фонетическое упрощение латиницы — чтобы «камри» сходилось с «Camry», «солярис» с «Solaris»
function phonetic(t) {
  return t
    .replace(/sch/g, '5').replace(/ch/g, '4').replace(/sh/g, '5').replace(/zh/g, '6')
    .replace(/ph/g, 'f').replace(/kh/g, 'h')
    .replace(/c/g, 'k').replace(/y/g, 'i').replace(/w/g, 'v')
    .replace(/x/g, 'ks').replace(/q/g, 'k');
}
function snd(str) { return phonetic(translitRu(sq(str))); }
function normVariants(str) { return [snd(str)]; }

// частые русские написания марок → как в каталоге
const ALIASES = {
  'хендай': 'hyundai', 'хёндай': 'hyundai', 'хундай': 'hyundai', 'хюндай': 'hyundai',
  'хенде': 'hyundai', 'шевроле': 'chevrolet', 'шеви': 'chevrolet', 'фольксваген': 'volkswagen',
  'фольцваген': 'volkswagen', 'фольц': 'volkswagen', 'vw': 'volkswagen', 'мерседес': 'mercedes',
  'бмв': 'bmw', 'ваз': 'lada', 'лада': 'lada', 'ниссан': 'nissan', 'мицубиси': 'mitsubishi',
  'митсубиси': 'mitsubishi', 'мазда': 'mazda', 'шкода': 'skoda', 'ауди': 'audi', 'тойота': 'toyota',
  'хонда': 'honda', 'рено': 'renault', 'пежо': 'peugeot', 'опель': 'opel', 'форд': 'ford',
  'киа': 'kia', 'сузуки': 'suzuki', 'субару': 'subaru', 'вольво': 'volvo', 'джили': 'geely',
  'черри': 'chery', 'чери': 'chery', 'хавал': 'haval', 'эксид': 'exeed', 'омода': 'omoda',
  'джетур': 'jetour', 'танк': 'tank', 'уаз': 'uaz', 'газ': 'gaz', 'додж': 'dodge', 'крайслер': 'chrysler',
};
function queryVariants(raw) {
  const base = sq(raw);
  const aliased = base.split(' ').map((w) => ALIASES[w] || w).join(' ');
  return [...new Set([snd(base), snd(aliased)])].filter(Boolean);
}

function lev(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = new Array(b.length + 1);
  let cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    const t = prev; prev = cur; cur = t;
  }
  return prev[b.length];
}

function scoreAgainst(cand, q) {
  if (!q) return -1;
  if (cand === q) return 0;
  const cw = cand.split(' ');
  if (cw.includes(q)) return 0.5;
  if (cand.startsWith(q)) return 1;
  if (cw.some((w) => w.startsWith(q))) return 1.5;
  if (cand.includes(q)) return 2.5;
  const allow = q.length <= 3 ? 0 : q.length <= 5 ? 1 : 2;
  let best = 99;
  for (const w of cw) best = Math.min(best, lev(w, q));
  if (!q.includes(' ') && q.length >= 3) best = Math.min(best, lev(cand.replace(/ /g, ''), q));
  if (best <= allow) return 3 + best;
  return -1;
}

function matchScore(cands, qs) {
  let best = -1;
  for (const c of cands) {
    for (const q of qs) {
      if (!q) continue;
      let sc;
      if (q.includes(' ')) {
        const parts = q.split(' ');
        sc = 0;
        for (const part of parts) {
          let m = -1;
          for (const w of c.split(' ')) {
            const v = scoreAgainst(w, part);
            if (v >= 0 && (m < 0 || v < m)) m = v;
          }
          if (m < 0) { sc = -1; break; }
          sc += m;
        }
      } else {
        sc = scoreAgainst(c, q);
      }
      if (sc >= 0 && (best < 0 || sc < best)) best = sc;
    }
  }
  return best;
}

function search(rawQ) {
  const qs = queryVariants(rawQ);
  const models = [];
  const brands = [];
  for (const m of S.searchModels) {
    const sc = matchScore(m.cands, qs);
    if (sc >= 0) models.push({ ...m, score: sc });
  }
  models.sort((a, b) => a.score - b.score || b.count - a.count || a.name.localeCompare(b.name, 'ru'));
  for (const b of S.searchBrands) {
    const sc = matchScore(b.cands, qs);
    if (sc >= 0 && sc < 4) brands.push({ ...b, score: sc }); // марки — только точное/префикс/вхождение, без «опечаток»
  }
  brands.sort((a, b) => a.score - b.score || b.name.localeCompare(b.name, 'ru'));
  return { models: models.slice(0, 60), brands: brands.slice(0, 20) };
}

// ---------- иконки ----------
const ICON = {
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m15 6-6 6 6 6"/></svg>',
  pdf: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 15h6"/><path d="M9 11h2"/></svg>',
};

// ---------- данные ----------
async function loadData() {
  const res = await fetch(DATA_URL);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

function buildIndex() {
  const d = S.data;
  S.brands.clear(); S.models.clear(); S.brandModels.clear();
  S.modelGuides.clear(); S.modelAlarms.clear();
  S.brandGuidesLoaded.clear(); S.brandGuidesPending.clear();
  S.brandAsLoaded.clear(); S.brandAsPending.clear(); S.modelAs.clear();
  S.brandExtraLoaded.clear(); S.brandExtraPending.clear(); S.modelExtra.clear();
  for (const b of d.brands) S.brands.set(b.id, b);
  for (const m of d.models) {
    S.models.set(m.id, m);
    if (!S.brandModels.has(m.brandId)) S.brandModels.set(m.brandId, []);
    S.brandModels.get(m.brandId).push(m);
  }

  S.searchModels = d.models.map((m) => {
    const brand = S.brands.get(m.brandId);
    const bn = brand ? brand.name : '';
    const cands = [...new Set([snd(m.name), snd(bn + ' ' + m.name)])];
    return { id: m.id, brandName: bn, name: m.name, count: m.guidesCount || 0, cands };
  });
  S.searchBrands = d.brands.map((b) => ({
    id: b.id, name: b.name, count: (S.brandModels.get(b.id) || []).length,
    cands: [snd(b.name)],
  }));

  const fu = document.getElementById('footUpdated');
  if (fu && d.generatedAt) {
    try { fu.textContent = 'Каталог обновлён: ' + new Date(d.generatedAt).toLocaleDateString('ru-RU'); } catch (e) {}
  }
}

function groupAlarms(guides) {
  const groups = new Map();
  for (const g of guides) {
    const key = g.alarmSlug;
    let grp = groups.get(key);
    if (!grp) { grp = { key, alarm: g.alarm, guides: [] }; groups.set(key, grp); }
    grp.guides.push(g);
  }
  const arr = [...groups.values()];
  for (const grp of arr) {
    grp.guides.sort((a, b) => (b.yearFrom - a.yearFrom) || ((b.yearTo || 0) - (a.yearTo || 0)) || String(a.equipment || '').localeCompare(String(b.equipment || ''), 'ru'));
  }
  arr.sort((a, b) => a.alarm.localeCompare(b.alarm, 'ru', { numeric: true }));
  return arr;
}

function ensureBrandGuides(brandId) {
  if (S.brandGuidesLoaded.has(brandId)) return Promise.resolve();
  if (S.brandGuidesPending.has(brandId)) return S.brandGuidesPending.get(brandId);
  const p = fetch(GUIDE_BASE + encodeURIComponent(brandId) + '.json')
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then((map) => {
      for (const [mid, guides] of Object.entries(map)) {
        S.modelGuides.set(mid, guides);
        S.modelAlarms.set(mid, groupAlarms(guides));
      }
      S.brandGuidesLoaded.add(brandId);
      S.brandGuidesPending.delete(brandId);
    })
    .catch((e) => { S.brandGuidesPending.delete(brandId); throw e; });
  S.brandGuidesPending.set(brandId, p);
  return p;
}

// статьи autosiga.ru для моделей марки (data/as/<brandId>.json; у части марок файла нет)
function ensureBrandAs(brandId) {
  if (S.brandAsLoaded.has(brandId)) return Promise.resolve();
  if (S.brandAsPending.has(brandId)) return S.brandAsPending.get(brandId);
  const p = fetch('data/as/' + encodeURIComponent(brandId) + '.json')
    .then((r) => { if (!r.ok) { if (r.status === 404) return {}; throw new Error('HTTP ' + r.status); } return r.json(); })
    .then((map) => {
      for (const [mid, arts] of Object.entries(map)) S.modelAs.set(mid, arts);
      S.brandAsLoaded.add(brandId);
      S.brandAsPending.delete(brandId);
    })
    .catch((e) => {
      S.brandAsPending.delete(brandId);
      if (!navigator.onLine) { S.brandAsLoaded.add(brandId); return; } // офлайн и нет в кэше — не блокируем экран
      throw e;
    });
  S.brandAsPending.set(brandId, p);
  return p;
}

// другие сигнализации: инструкции с garage22.ru (data/<file>/<brandId>.json)
const EXTRAS = [
  { key: 'pd', name: 'Pandora', file: 'data/pd/', note: 'PDF с сайта garage22.ru — откроется в браузере (нужен интернет).' },
  { key: 'sk', name: 'Scher-Khan', file: 'data/sk/', note: 'PDF с сайта garage22.ru — откроется в браузере (нужен интернет).' },
];
const EXTRA_BY_KEY = {};
for (const e of EXTRAS) EXTRA_BY_KEY[e.key] = e;

function ensureBrandExtra(brandId) {
  if (S.brandExtraLoaded.has(brandId)) return Promise.resolve();
  if (S.brandExtraPending.has(brandId)) return S.brandExtraPending.get(brandId);
  const loadOne = (ex) => fetch(ex.file + encodeURIComponent(brandId) + '.json')
    .then((r) => { if (r.ok) return r.json(); if (r.status === 404) return {}; throw new Error('HTTP ' + r.status); })
    .then((map) => {
      for (const [mid, list] of Object.entries(map)) {
        let cur = S.modelExtra.get(mid);
        if (!cur) { cur = {}; S.modelExtra.set(mid, cur); }
        cur[ex.key] = list;
      }
    });
  const p = Promise.all(EXTRAS.map(loadOne))
    .then(() => { S.brandExtraLoaded.add(brandId); S.brandExtraPending.delete(brandId); })
    .catch((e) => {
      S.brandExtraPending.delete(brandId);
      if (!navigator.onLine) { S.brandExtraLoaded.add(brandId); return; }
      throw e;
    });
  S.brandExtraPending.set(brandId, p);
  return p;
}

// тихая предзагрузка карт всех марок — чтобы работало офлайн
let prefetchStarted = false;
function prefetchAll() {
  if (prefetchStarted || !navigator.onLine) return;
  prefetchStarted = true;
  const ids = [...S.brands.keys()].filter((id) => !S.brandGuidesLoaded.has(id));
  (async () => {
    for (const id of ids) {
      try { await ensureBrandGuides(id); } catch (e) { return; } // нет сети — попробуем позже
      try { await ensureBrandAs(id); } catch (e) {}
      try { await ensureBrandExtra(id); } catch (e) {}
      await new Promise((r) => setTimeout(r, 60));
    }
  })();
}
window.addEventListener('online', () => { if (S.data) prefetchAll(); });

// ---------- роутер ----------
function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  if (!h) return [];
  try { return h.split('/').filter(Boolean).map(decodeURIComponent); } catch (e) { return []; }
}

let routeSeq = 0;
async function route() {
  if (!S.data) return;
  const seq = ++routeSeq;
  const p = parseHash();
  try {
    if (p.length === 0) {
      renderHome();
    } else if (p[0] === 'b' && p[1]) {
      renderBrand(p[1]);
    } else if (p[0] === 'm' && p[1]) {
      const model = S.models.get(p[1]);
      if (!model) return renderNotFound();
      await Promise.all([ensureBrandGuides(model.brandId), ensureBrandAs(model.brandId), ensureBrandExtra(model.brandId)]);
      if (seq !== routeSeq) return;
      if (p[2]) renderAlarm(p[1], p[2]);
      else renderModel(p[1]);
    } else if (p[0] === 'x' && p[1] && p[2]) {
      const model = S.models.get(p[2]);
      if (!model) return renderNotFound();
      await ensureBrandExtra(model.brandId);
      if (seq !== routeSeq) return;
      renderExtra(p[2], p[1]);
    } else {
      renderNotFound();
    }
  } catch (e) {
    if (seq === routeSeq) renderGuidesError();
  }
  window.scrollTo(0, 0);
}

// ---------- экраны ----------
function renderHome() {
  appEl.innerHTML = `
    <div class="searchwrap">
      <div class="search-box" id="searchBox">
        ${ICON.search}
        <input id="q" type="search" placeholder="Марка или модель: Camry, Гранта…" autocomplete="off" enterkeyhint="search" value="${esc(homeQuery)}" aria-label="Поиск по марке или модели">
        <button class="search-clear" id="qClear" aria-label="Очистить" type="button">×</button>
      </div>
    </div>
    <div id="homeList"></div>`;

  const input = document.getElementById('q');
  const box = document.getElementById('searchBox');
  const clearBtn = document.getElementById('qClear');
  const syncBox = () => box.classList.toggle('has-text', input.value.length > 0);
  syncBox();

  input.addEventListener('input', () => {
    homeQuery = input.value;
    syncBox();
    renderHomeList();
  });
  clearBtn.addEventListener('click', () => {
    input.value = '';
    homeQuery = '';
    syncBox();
    renderHomeList();
    input.focus();
  });
  renderHomeList();
}

function brandRowHtml(b) {
  const n = (S.brandModels.get(b.id) || []).length;
  return `<li><a class="row" href="#/b/${encodeURIComponent(b.id)}">
    <span class="row-main"><span class="row-title">${esc(b.name)}</span></span>
    <span class="row-right"><span class="row-sub">${n} ${plural(n, ['модель', 'модели', 'моделей'])}</span>${ICON.chev}</span>
  </a></li>`;
}

function renderHomeList() {
  const box = document.getElementById('homeList');
  if (!box) return;
  const q = homeQuery.trim();

  if (!q) {
    const brands = [...S.data.brands].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    box.innerHTML = `<div class="section-label">Марки — ${brands.length}</div>
      <ul class="rows">${brands.map(brandRowHtml).join('')}</ul>`;
    return;
  }

  const res = search(q);
  if (!res.models.length && !res.brands.length) {
    box.innerHTML = `<div class="empty">Ничего не найдено.<br>Попробуйте марку (Toyota) или модель (Camry).</div>`;
    return;
  }

  let html = '';
  if (res.models.length) {
    html += `<div class="section-label">Модели — ${res.models.length}</div><ul class="rows">`;
    for (const m of res.models) {
      html += `<li><a class="row" href="#/m/${encodeURIComponent(m.id)}">
        <span class="row-main"><span class="row-title">${esc(m.brandName)} ${esc(m.name)}</span>
        <span class="row-sub">${m.count} ${plural(m.count, ['карта', 'карты', 'карт'])} монтажа</span></span>
        <span class="row-right">${ICON.chev}</span>
      </a></li>`;
    }
    html += '</ul>';
  }
  if (res.brands.length) {
    html += `<div class="section-label">Марки</div><ul class="rows">${res.brands.map((b) => brandRowHtml({ id: b.id, name: b.name })).join('')}</ul>`;
  }
  box.innerHTML = html;
}

function renderBrand(brandId) {
  const brand = S.brands.get(brandId);
  if (!brand) return renderNotFound();
  const models = (S.brandModels.get(brandId) || []).slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'ru'));

  appEl.innerHTML = `
    <div class="page-head">
      <a class="back" href="#/">${ICON.back}Все марки</a>
      <h1 class="title">${esc(brand.name)}</h1>
      <p class="sub">${models.length} ${plural(models.length, ['модель', 'модели', 'моделей'])} · выберите модель</p>
    </div>
    <ul class="rows">
      ${models.map((m) => `<li><a class="row" href="#/m/${encodeURIComponent(m.id)}">
        <span class="row-main"><span class="row-title">${esc(m.name)}</span></span>
        <span class="row-right"><span class="badge">${m.guidesCount || 0}</span>${ICON.chev}</span>
      </a></li>`).join('')}
    </ul>`;
}

function renderModel(modelId) {
  const model = S.models.get(modelId);
  if (!model) return renderNotFound();
  const brand = S.brands.get(model.brandId) || { id: model.brandId, name: '' };
  const alarms = S.modelAlarms.get(modelId) || [];
  const total = alarms.reduce((s, a) => s + a.guides.length, 0);

  appEl.innerHTML = `
    <div class="page-head">
      <a class="back" href="#/b/${encodeURIComponent(brand.id)}">${ICON.back}${esc(brand.name)}</a>
      <h1 class="title">${esc(brand.name)} ${esc(model.name)}</h1>
      <p class="sub">Выберите сигнализацию · ${total} ${plural(total, ['карта', 'карты', 'карт'])} монтажа</p>
    </div>
    <ul class="rows">
      ${alarms.map((a) => `<li><a class="row" href="#/m/${encodeURIComponent(modelId)}/${encodeURIComponent(a.key)}">
        <span class="row-main"><span class="row-title">${esc(a.alarm)}</span></span>
        <span class="row-right"><span class="badge">${a.guides.length}</span>${ICON.chev}</span>
      </a></li>`).join('')}
    </ul>
    ${extraRowsHtml(modelId)}`;
}

// строки «Другие сигнализации» на экране выбора сигнализации (Pandora, Scher-Khan…)
function extraRowsHtml(modelId) {
  const ex = S.modelExtra.get(modelId) || {};
  const rows = EXTRAS.filter((e) => (ex[e.key] || []).length).map((e) => {
    const n = ex[e.key].length;
    return `<li><a class="row" href="#/x/${e.key}/${encodeURIComponent(modelId)}">
      <span class="row-main"><span class="row-title">${esc(e.name)}</span>
      <span class="row-sub">${n} ${plural(n, ['инструкция', 'инструкции', 'инструкций'])} по установке</span></span>
      <span class="row-right">${ICON.chev}</span>
    </a></li>`;
  });
  if (!rows.length) return '';
  return `<div class="section-label">Другие сигнализации</div><ul class="rows">${rows.join('')}</ul>`;
}

function renderExtra(modelId, type) {
  const info = EXTRA_BY_KEY[type];
  const model = S.models.get(modelId);
  if (!info || !model) return renderNotFound();
  const brand = S.brands.get(model.brandId) || { id: model.brandId, name: '' };
  const list = ((S.modelExtra.get(modelId) || {})[type]) || [];
  if (!list.length) return renderNotFound();

  appEl.innerHTML = `
    <div class="page-head">
      <a class="back" href="#/m/${encodeURIComponent(modelId)}">${ICON.back}${esc(brand.name)} ${esc(model.name)}</a>
      <h1 class="title">${esc(info.name)}</h1>
      <p class="sub">${esc(brand.name)} ${esc(model.name)} · ${list.length} ${plural(list.length, ['инструкция', 'инструкции', 'инструкций'])} по установке</p>
    </div>
    <div class="cards">
      ${list.map((p) => `
        <div class="guide-card">
          <div class="pd-title">${esc(p.title)}</div>
          <div class="guide-actions">
            <a class="btn primary" href="${esc(p.url)}" target="_blank" rel="noopener">${ICON.pdf}Инструкция ${esc(info.name)} (PDF)</a>
          </div>
        </div>`).join('')}
    </div>
    <p class="note" style="margin-top:14px">${esc(info.note)}</p>`;
}

function yearText(g) {
  if (g.yearTo && g.yearTo !== g.yearFrom) return `${g.yearFrom}–${g.yearTo}`;
  return String(g.yearFrom);
}

// статья autosiga.ru → отдельные посты: вступление + карточка на каждый <h2>
function asArticleHtml(a) {
  const parts = a.html.split(/<h2\b[^>]*>/i);
  const intro = (parts.shift() || '').trim();
  const posts = parts.map((p) => {
    const end = p.indexOf('</h2>');
    if (end < 0) return { title: '', body: p.trim() };
    const title = p.slice(0, end).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    return { title, body: p.slice(end + 5).trim() };
  }).filter((p) => p.title || p.body);

  return `<div class="as-article">
    ${intro ? `<div class="as-intro as-body">${intro}</div>` : ''}
    ${posts.map((p) => `<div class="as-post">
      ${p.title ? `<div class="as-post-title">${esc(p.title)}</div>` : ''}
      ${p.body ? `<div class="as-body">${p.body}</div>` : ''}
    </div>`).join('')}
    <p class="as-src"><a href="${esc(a.url)}" target="_blank" rel="noopener">Открыть статью на autosiga.ru →</a></p>
  </div>`;
}

// блок «общая схема установки» с autosiga.ru (для конкретной модели авто)
function asBlockHtml(modelId) {
  const arts = S.modelAs.get(modelId) || [];
  if (!arts.length) return '';
  return `<div class="as-block">
    <div class="section-label">Общая схема установки · autosiga.ru</div>
    ${arts.map(asArticleHtml).join('')}
  </div>`;
}

function renderAlarm(modelId, alarmKey) {
  const model = S.models.get(modelId);
  if (!model) return renderNotFound();
  const brand = S.brands.get(model.brandId) || { id: model.brandId, name: '' };
  const alarms = S.modelAlarms.get(modelId) || [];
  const group = alarms.find((a) => a.key === alarmKey);
  if (!group) return renderNotFound();

  appEl.innerHTML = `
    <div class="page-head">
      <a class="back" href="#/m/${encodeURIComponent(modelId)}">${ICON.back}${esc(brand.name)} ${esc(model.name)}</a>
      <h1 class="title">${esc(group.alarm)}</h1>
      <p class="sub">${esc(brand.name)} ${esc(model.name)} · ${group.guides.length} ${plural(group.guides.length, ['карта', 'карты', 'карт'])}</p>
    </div>
    ${asBlockHtml(modelId)}
    <div class="cards">
      ${group.guides.map((g) => {
        const mapUrl = g.mapKey ? SRC_FILE + g.mapKey : null;
        const cfgUrl = g.configKey ? SRC_FILE + g.configKey : null;
        return `
        <div class="guide-card">
          <div class="guide-top">
            <div class="guide-year">${yearText(g)}</div>
            ${g.equipment ? `<div class="guide-equip">${esc(g.equipment)}</div>` : ''}
          </div>
          <div class="guide-actions">
            ${mapUrl ? `<a class="btn primary" href="${esc(mapUrl)}" target="_blank" rel="noopener">${ICON.pdf}Карта монтажа (PDF)</a>` : ''}
            ${cfgUrl ? `<a class="btn ghost" href="${esc(cfgUrl)}" target="_blank" rel="noopener">Конфигурация</a>` : ''}
          </div>
        </div>`;
      }).join('')}
    </div>
    <p class="note" style="margin-top:14px">Откроется официальный файл StarLine (install.starline.ru). Для этого нужен интернет.</p>`;
}

function renderGuidesError() {
  appEl.innerHTML = `
    <div class="page-head">
      <a class="back" href="#/">${ICON.back}На главную</a>
      <h1 class="title">Нет связи</h1>
      <p class="sub">Не удалось загрузить карты монтажа. Проверьте интернет и попробуйте ещё раз.</p>
    </div>
    <p><button class="btn primary" id="retryBtn" type="button">Повторить</button></p>`;
  const b = document.getElementById('retryBtn');
  if (b) b.addEventListener('click', () => route());
}

function renderNotFound() {
  appEl.innerHTML = `
    <div class="page-head">
      <a class="back" href="#/">${ICON.back}На главную</a>
      <h1 class="title">Не найдено</h1>
      <p class="sub">Такой страницы нет — вернитесь к списку марок.</p>
    </div>`;
}

function renderLoading() {
  appEl.innerHTML = `<div class="loading"><div class="spinner"></div><div>Загружаю каталог…</div></div>`;
}

function renderError(e) {
  appEl.innerHTML = `<div class="empty">Не удалось загрузить каталог.<br><span class="note">${esc((e && e.message) || e)}</span><br><br>Проверьте интернет и обновите страницу.</div>`;
}

// ---------- запуск ----------
async function start() {
  renderLoading();
  try {
    S.data = await loadData();
    buildIndex();
    window.addEventListener('hashchange', route);
    route();
    registerSW();
    // после первог�� отображения — тихо догружаем карты для офлайна
    setTimeout(() => prefetchAll(), 1500);
  } catch (e) {
    renderError(e);
  }
}

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  const doReg = () => navigator.serviceWorker.register('sw.js').catch(() => {});
  if (document.readyState === 'complete') doReg();
  else window.addEventListener('load', doReg);
}

start();
