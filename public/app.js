const STORAGE_KEY = 'cpv_prefs_v1';
const BOOKMARK_KEY = 'cpv_bookmarks_v1';
const RECENT_REC_KEY = 'cpv_recent_rec_v1';
const REPO_RELEASES_URL = 'https://github.com/xuni288/chinese-poetry-viewer/releases';
const REPO_LATEST_API = 'https://api.github.com/repos/xuni288/chinese-poetry-viewer/releases/latest';
const PROSE_COLS = new Set(['论语', '四书五经', '幽梦影', '蒙学经典']);
const CI_COLS = new Set(['宋词三百首', '全宋词', '南唐二主词', '花间集', '宋詞三百首', '全宋詞', '南唐二主詞', '花間集']);
const VALID_THEMES = ['paper', 'celadon', 'indigo', 'ink'];

const THEME_PALETTES = {
  paper: { labelSimp: '缟羽宣纸', labelTrad: '縞羽宣紙', bg: '#F4EEE1', card: '#FCF9F2', text: '#282019', muted: '#6B5D4F', accent: '#A42C2B', seal: '#B02E2C', rule: 'rgba(164,44,43,0.28)', hill1: 'rgba(154,134,110,0.14)', hill2: 'rgba(122,102,80,0.22)' },
  celadon: { labelSimp: '宋瓷缥碧', labelTrad: '宋瓷縹碧', bg: '#E8F0EA', card: '#F6FAF7', text: '#1B2A21', muted: '#4E6356', accent: '#2B684E', seal: '#A93532', rule: 'rgba(43,104,78,0.28)', hill1: 'rgba(74,124,102,0.14)', hill2: 'rgba(48,96,75,0.22)' },
  indigo: { labelSimp: '潇湘远山', labelTrad: '瀟湘遠山', bg: '#EAEFF5', card: '#F7FAFD', text: '#1C2633', muted: '#506073', accent: '#31547B', seal: '#AD3434', rule: 'rgba(49,84,123,0.28)', hill1: 'rgba(76,109,146,0.15)', hill2: 'rgba(50,82,118,0.23)' },
  ink: { labelSimp: '松烟玄墨', labelTrad: '松煙玄墨', bg: '#141312', card: '#1E1C19', text: '#E7DFD2', muted: '#ADA292', accent: '#D87659', seal: '#C4453C', rule: 'rgba(216,118,89,0.32)', hill1: 'rgba(216,175,130,0.06)', hill2: 'rgba(216,155,110,0.10)' },
};

const IS_ANDROID = typeof window !== 'undefined' && Boolean(window.AndroidBridge);
const BOOT = (typeof window !== 'undefined' && window.__BOOT__) || null;
const APP_VERSION =
  (IS_ANDROID && typeof window.AndroidBridge?.getAppVersion === 'function' && window.AndroidBridge.getAppVersion()) ||
  BOOT?.version ||
  '1.7.2';

const state = {
  view: 'recommend',
  script: 'simp',
  theme: 'paper',
  layout: 'horizontal',
  pinyin: true,
  fontScale: 1.25,
  recGenre: 'any',
  recPool: 'featured',
  currentRec: null,
  searchLoaded: false,
  q: '',
  scope: 'all',
  collection: '',
  dynasty: '',
  author: '',
  rhythmic: '',
  includeEditions: false,
  page: 1,
  pageSize: 20,
  stats: null,
  featuredPoem: null,
  currentReader: null,
  currentCardPoem: null,
  authorPage: 1,
  authorQuery: '',
  authorDynasty: '',
  authorBioOnly: true,
  bookmarks: new Map(),
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function highlightText(str, terms = []) {
  const raw = String(str ?? '');
  const valid = Array.from(new Set((terms || []).map((t) => String(t || '').trim()).filter(Boolean)));
  if (!valid.length) return escapeHtml(raw);
  const pattern = valid
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  // Match on raw plain text BEFORE escaping so HTML entities (&amp;, &quot;) are never corrupted
  const re = new RegExp(`(${pattern})`, 'g');
  let out = '';
  let lastIndex = 0;
  for (const m of raw.matchAll(re)) {
    out += escapeHtml(raw.slice(lastIndex, m.index));
    out += `<mark>${escapeHtml(m[0])}</mark>`;
    lastIndex = m.index + m[0].length;
  }
  out += escapeHtml(raw.slice(lastIndex));
  return out;
}

function isProsePoem(poem) {
  return PROSE_COLS.has(poem.collectionKey || poem.collection) || poem.paragraphs.some((p) => p.length > 48);
}

function dedupPoemTags(poem, limit = 3) {
  const col = poem.collection || '';
  const colKey = poem.collectionKey || '';
  const seen = new Set([col, colKey]);
  const out = [];
  for (const t of poem.tags || []) {
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
      if (out.length >= limit) break;
    }
  }
  return out;
}

function renderAuthorSealHtml(author) {
  const clean = String(author || '').replace(/[·・\s（）()]/g, '');
  const chars = Array.from(clean);
  let four;
  if (!chars.length || clean === '佚名' || clean === '无名氏' || clean === '無名氏' || chars.length > 4) {
    four = ['古', '籍', '雅', '印'];
  } else if (chars.length === 4) {
    four = chars;
  } else if (chars.length === 3) {
    four = [...chars, '印'];
  } else if (chars.length === 2) {
    four = [...chars, '之', '印'];
  } else {
    four = [chars[0], '氏', '之', '印'];
  }
  return `<span class="author-seal" aria-hidden="true">${four.map((c) => `<span>${escapeHtml(c)}</span>`).join('')}</span>`;
}

/** Offline 24 Solar-Term & Seasonal Poetic Kicker (inspired by Jingmo 京墨) */
function getSeasonalKicker() {
  const now = new Date();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const trad = state.script === 'trad';
  const seasonsSimp = ['仲冬', '季冬', '孟春', '仲春', '季春', '孟夏', '仲夏', '季夏', '孟秋', '仲秋', '季秋', '孟冬'];
  const seasonsTrad = ['仲冬', '季冬', '孟春', '仲春', '季春', '孟夏', '仲夏', '季夏', '孟秋', '仲秋', '季秋', '孟冬'];
  const termsSimp = [
    ['小寒', 6, '大寒', 20], ['立春', 4, '雨水', 19], ['惊蛰', 6, '春分', 21],
    ['清明', 5, '谷雨', 20], ['立夏', 6, '小满', 21], ['芒种', 6, '夏至', 21],
    ['小暑', 7, '大暑', 23], ['立秋', 8, '处暑', 23], ['白露', 8, '秋分', 23],
    ['寒露', 8, '霜降', 23], ['立冬', 7, '小雪', 22], ['大雪', 7, '冬至', 22],
  ];
  const termsTrad = [
    ['小寒', 6, '大寒', 20], ['立春', 4, '雨水', 19], ['驚蟄', 6, '春分', 21],
    ['清明', 5, '穀雨', 20], ['立夏', 6, '小滿', 21], ['芒種', 6, '夏至', 21],
    ['小暑', 7, '大暑', 23], ['立秋', 8, '處暑', 23], ['白露', 8, '秋分', 23],
    ['寒露', 8, '霜降', 23], ['立冬', 7, '小雪', 22], ['大雪', 7, '冬至', 22],
  ];
  const table = trad ? termsTrad : termsSimp;
  const [t1, d1, t2, d2] = table[m - 1];
  const prevTerm = table[(m + 10) % 12][2];
  const term = d < d1 ? prevTerm : d < d2 ? t1 : t2;
  const season = (trad ? seasonsTrad : seasonsSimp)[m % 12];
  const pal = THEME_PALETTES[state.theme] || THEME_PALETTES.paper;
  return `${season} · ${term} · ${trad ? pal.labelTrad : pal.labelSimp}`;
}

function updateSeasonKicker() {
  const el = $('season-kicker');
  if (el) el.textContent = getSeasonalKicker();
}

function splitLongVerseSentences(paragraphs, isProse) {
  if (isProse || !Array.isArray(paragraphs)) return paragraphs || [];
  const result = [];
  for (const raw of paragraphs) {
    const line = String(raw ?? '').trim();
    if (!line) continue;
    if (line.length <= 20) {
      result.push(line);
      continue;
    }
    const parts = (line.match(/[^。！？]+[。！？]+[”」』）]?|[^。！？]+$/gu) || [line])
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length <= 1) {
      result.push(line);
      continue;
    }
    let buf = '';
    for (const part of parts) {
      buf += part;
      if (buf.length >= 6) {
        result.push(buf);
        buf = '';
      }
    }
    if (buf) {
      if (result.length > 0) result[result.length - 1] += buf;
      else result.push(buf);
    }
  }
  return result;
}

function renderRubyText(text) {
  const str = String(text ?? '');
  if (!state.pinyin || typeof window.getRarePinyin !== 'function') return escapeHtml(str);
  let out = '';
  for (const ch of str) {
    const py = window.getRarePinyin(ch);
    if (py) {
      out += `<ruby class="rare-ruby">${escapeHtml(ch)}<rp>(</rp><rt>${escapeHtml(py)}</rt><rp>)</rp></ruby>`;
    } else {
      out += escapeHtml(ch);
    }
  }
  return out;
}

function renderVerseParagraphsHtml(paragraphs, isProse, withPinyin = false) {
  const fmt = withPinyin ? renderRubyText : escapeHtml;
  return splitLongVerseSentences(paragraphs, isProse)
    .map((line) => {
      if (isProse || line.length <= 18) return `<p>${fmt(line)}</p>`;
      const clauses = line.match(/[^，,；;：:、]+[，,；;：:、]?/gu);
      if (!clauses || clauses.length <= 1) return `<p>${fmt(line)}</p>`;
      return `<p>${clauses.map((c) => `<span class="verse-seg">${fmt(c)}</span>`).join('')}</p>`;
    })
    .join('');
}

function buildCompanionHtml(poem, authorBio, relatedPoems, relAttr) {
  const trad = state.script === 'trad';
  const blocks = [];
  if (poem.prologue) {
    blocks.push(
      `<details class="extra-fold"><summary class="extra-fold-summary"><span class="extra-fold-label">${trad ? '導讀 / 賞析' : '导读 / 赏析'}</span><span class="extra-fold-hint">${trad ? '展開賞析' : '展开赏析'}</span></summary><div class="extra-fold-body"><p>${escapeHtml(poem.prologue)}</p></div></details>`
    );
  }
  if (poem.notes?.length) {
    blocks.push(
      `<details class="extra-fold"><summary class="extra-fold-summary"><span class="extra-fold-label">${trad ? '注釋 / 評點' : '注释 / 评点'}</span><span class="extra-fold-hint">${poem.notes.length} ${trad ? '條' : '条'}</span></summary><div class="extra-fold-body"><ul>${poem.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul></div></details>`
    );
  }
  if (authorBio?.bio) {
    blocks.push(
      `<details class="extra-fold"><summary class="extra-fold-summary"><span class="extra-fold-label">${trad ? '作者小傳' : '作者小传'} · ${escapeHtml(authorBio.name)}</span><span class="extra-fold-hint">${trad ? '點擊查看' : '点击查看'}</span></summary><div class="extra-fold-body"><p>${escapeHtml(authorBio.bio)}</p></div></details>`
    );
  }
  if (relatedPoems?.length) {
    blocks.push(
      `<details class="extra-fold"><summary class="extra-fold-summary"><span class="extra-fold-label">${escapeHtml(poem.author)}${trad ? '其他佳作' : '其他佳作'}</span><span class="extra-fold-hint">${relatedPoems.length} 篇</span></summary><div class="extra-fold-body"><div class="related-pills">${relatedPoems
        .map((r) => `<button type="button" class="chip-btn" ${relAttr}="${r.id}">${escapeHtml(r.title)}</button>`)
        .join('')}</div></div></details>`
    );
  }
  return blocks.join('');
}

// --- Storage & Preferences ---
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (p) {
      if (VALID_THEMES.includes(p.theme)) state.theme = p.theme;
      if (['horizontal', 'vertical'].includes(p.layout)) state.layout = p.layout;
      if (typeof p.pinyin === 'boolean') state.pinyin = p.pinyin;
      if (typeof p.fontScale === 'number') state.fontScale = Math.min(1.8, Math.max(0.95, p.fontScale));
      if (['any', 'shi', 'ci'].includes(p.recGenre)) state.recGenre = p.recGenre;
      if (['featured', 'all'].includes(p.recPool)) state.recPool = p.recPool;
    }
  } catch { /* ignore */ }

  try {
    const arr = JSON.parse(localStorage.getItem(BOOKMARK_KEY) || '[]');
    if (Array.isArray(arr)) {
      for (const item of arr) if (item?.id) state.bookmarks.set(item.id, item);
    }
  } catch { /* ignore */ }
}

function savePrefs() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        theme: state.theme,
        layout: state.layout,
        pinyin: state.pinyin,
        fontScale: state.fontScale,
        recGenre: state.recGenre,
        recPool: state.recPool,
      })
    );
  } catch { /* ignore */ }
}

function syncBookmarkCount() {
  $('bookmark-count').textContent = String(state.bookmarks.size);
}

function saveBookmarks() {
  try {
    localStorage.setItem(BOOKMARK_KEY, JSON.stringify(Array.from(state.bookmarks.values())));
  } catch { /* ignore */ }
  syncBookmarkCount();
}

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2300);
}

// --- Offline OpenCC & API Fetch ---
let androidT2SPromise = null;
let androidS2TPromise = null;

function getAndroidT2S() {
  if (!androidT2SPromise) androidT2SPromise = import('/vendor/t2cn.js').then((m) => m.Converter({ from: 't', to: 'cn' }));
  return androidT2SPromise;
}

function getAndroidS2T() {
  if (!androidS2TPromise) androidS2TPromise = import('/vendor/cn2t.js').then((m) => m.Converter({ from: 'cn', to: 't' }));
  return androidS2TPromise;
}

function convertPayloadToTrad(data, s2t) {
  if (!data || typeof data !== 'object') return data;
  const cvt = (v) => (v ? s2t(String(v)) : v || '');
  const cvtPoem = (p) => ({
    ...p,
    collectionKey: p.collectionKey || p.collection,
    dynastyKey: p.dynastyKey || p.dynasty,
    authorKey: p.authorKey || p.author,
    rhythmicKey: p.rhythmicKey || p.rhythmic,
    collection: cvt(p.collection),
    dynasty: cvt(p.dynasty),
    title: cvt(p.title),
    author: cvt(p.author),
    rhythmic: cvt(p.rhythmic),
    section: cvt(p.section),
    prologue: cvt(p.prologue),
    preview: cvt(p.preview),
    paragraphs: Array.isArray(p.paragraphs) ? p.paragraphs.map(cvt) : [],
    notes: Array.isArray(p.notes) ? p.notes.map(cvt) : [],
    tags: Array.isArray(p.tags) ? p.tags.map(cvt) : [],
  });
  const cvtBio = (b) => ({
    ...b,
    nameKey: b.nameKey || b.name,
    dynastyKey: b.dynastyKey || b.dynasty,
    name: cvt(b.name),
    dynasty: cvt(b.dynasty),
    bio: cvt(b.bio),
  });

  if (data.poem) data.poem = cvtPoem(data.poem);
  if (data.genreLabel) data.genreLabel = cvt(data.genreLabel);
  if (data.authorBio) data.authorBio = cvtBio(data.authorBio);
  if (Array.isArray(data.relatedPoems)) {
    data.relatedPoems = data.relatedPoems.map((r) => ({
      ...r,
      title: cvt(r.title),
      author: cvt(r.author),
      dynasty: cvt(r.dynasty),
      collection: cvt(r.collection),
      rhythmic: cvt(r.rhythmic),
      preview: cvt(r.preview),
    }));
  }
  if (Array.isArray(data.items)) {
    data.items = data.items.map((item) => (Array.isArray(item.paragraphs) ? cvtPoem(item) : cvtBio(item)));
  }
  if (Array.isArray(data.highlightTerms)) data.highlightTerms = data.highlightTerms.map(cvt);
  if (Array.isArray(data.collections)) data.collections = data.collections.map((c) => ({ ...c, key: c.key || c.name, name: cvt(c.name) }));
  if (Array.isArray(data.dynasties)) data.dynasties = data.dynasties.map((d) => ({ ...d, key: d.key || d.name, name: cvt(d.name) }));
  if (Array.isArray(data.topAuthors)) {
    data.topAuthors = data.topAuthors.map((a) => ({ ...a, key: a.key || a.name, name: cvt(a.name), dynasty: cvt(a.dynasty) }));
  }
  if (Array.isArray(data.topRhythmics)) data.topRhythmics = data.topRhythmics.map((r) => ({ ...r, key: r.key || r.name, name: cvt(r.name) }));
  if (Array.isArray(data.imageryChips)) data.imageryChips = data.imageryChips.map(cvt);
  return data;
}

async function fetchJson(url) {
  let finalUrl = url;
  let wantTrad = false;
  if (IS_ANDROID) {
    const u = new URL(url, window.location.origin);
    wantTrad = u.searchParams.get('script') === 'trad';
    const normKeys = ['q', 'collection', 'dynasty', 'author', 'rhythmic'];
    if (normKeys.some((k) => Boolean(u.searchParams.get(k)))) {
      const t2s = await getAndroidT2S();
      for (const k of normKeys) {
        const val = u.searchParams.get(k);
        if (val) u.searchParams.set(k, t2s(val));
      }
    }
    finalUrl = `${u.pathname}${u.search}`;
  }

  const res = await fetch(finalUrl);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return IS_ANDROID && wantTrad ? convertPayloadToTrad(data, await getAndroidS2T()) : data;
}

async function copyPoem(p) {
  if (!p) return;
  const text = `${p.title}\n〔${p.dynasty}〕${p.author}\n\n${p.paragraphs.join('\n')}`;
  if (IS_ANDROID && typeof window.AndroidBridge?.copyText === 'function') {
    window.AndroidBridge.copyText(text);
    showToast('已复制全文到剪贴板');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast('已复制全文到剪贴板');
  } catch {
    showToast('复制失败，请手动选取复制');
  }
}

function openExternalUrl(url) {
  if (!url) return;
  if (IS_ANDROID && typeof window.AndroidBridge?.openExternalUrl === 'function') {
    window.AndroidBridge.openExternalUrl(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

// --- Theme, Layout & Responsive Filter Drawer ---
function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.theme);
  document.querySelectorAll('[data-theme-btn]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.themeBtn === state.theme);
  });
  updateSeasonKicker();
  if (IS_ANDROID && typeof window.AndroidBridge?.setThemeMode === 'function') {
    window.AndroidBridge.setThemeMode(state.theme);
  }
}

function applyScriptButtons() {
  document.querySelectorAll('[data-script]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.script === state.script);
  });
  updateSeasonKicker();
}

function applyReaderLayout() {
  const scrollArea = $('reader-scroll-area');
  const isVert = state.layout === 'vertical';
  scrollArea.classList.toggle('is-vertical', isVert);
  scrollArea.style.setProperty('--reader-scale', String(state.fontScale));
  $('rec-scroll-wrap')?.classList.toggle('is-vertical', isVert);
  document.querySelectorAll('[data-layout]').forEach((b) => b.classList.toggle('is-active', b.dataset.layout === state.layout));
  document.querySelectorAll('[data-rec-layout]').forEach((b) => b.classList.toggle('is-active', b.dataset.recLayout === state.layout));
}

function applyRecControls() {
  document.querySelectorAll('[data-rec-genre]').forEach((b) => b.classList.toggle('is-active', b.dataset.recGenre === state.recGenre));
  document.querySelectorAll('[data-rec-pool]').forEach((b) => b.classList.toggle('is-active', b.dataset.recPool === state.recPool));
}

function applyPinyinToggle() {
  document.documentElement.classList.toggle('has-pinyin', state.pinyin);
  document.querySelectorAll('[data-pinyin-toggle]').forEach((btn) => {
    btn.classList.toggle('is-active', state.pinyin);
    btn.setAttribute('aria-pressed', state.pinyin ? 'true' : 'false');
  });
}

const mobileFilterMq =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 900px)')
    : null;

const isCompactViewport = () => Boolean(mobileFilterMq?.matches);

function updateFilterDrawerBadge() {
  const badge = $('filter-drawer-badge');
  const drawer = $('filter-drawer');
  if (!badge || !drawer) return;
  const activeCount = [state.dynasty, state.collection].filter(Boolean).length;
  badge.textContent = drawer.open ? '收起筛选' : activeCount > 0 ? `已选 ${activeCount} 项` : '展开筛选';
}

function syncFilterDrawerForViewport() {
  const drawer = $('filter-drawer');
  if (!drawer) return;
  drawer.open = !isCompactViewport();
  updateFilterDrawerBadge();
}

function closeFilterDrawerOnMobile() {
  const drawer = $('filter-drawer');
  if (drawer && isCompactViewport()) {
    drawer.open = false;
    updateFilterDrawerBadge();
  }
}

function openModalDialog(dialog) {
  if (!dialog || dialog.open) return;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

// --- Opening Recommendation (开卷雅荐) ---
function getRecentRecIds() {
  try {
    const arr = JSON.parse(localStorage.getItem(RECENT_REC_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter(Number.isInteger) : [];
  } catch {
    return [];
  }
}

function pushRecentRecId(id) {
  try {
    const list = getRecentRecIds().filter((x) => x !== id);
    list.push(id);
    localStorage.setItem(RECENT_REC_KEY, JSON.stringify(list.slice(-30)));
  } catch { /* ignore */ }
}

function acceptRecommendation(data) {
  state.currentRec = data;
  if (data?.poem?.id) pushRecentRecId(data.poem.id);
  renderRecommendationStage();
}

let recReqSeq = 0;
async function loadRecommendation() {
  const seq = ++recReqSeq;
  const article = $('rec-article');
  if (!state.currentRec && article) article.innerHTML = '<p class="rec-loading">正在为您挑选一首佳作…</p>';
  const params = new URLSearchParams({
    genre: state.recGenre,
    pool: state.recPool,
    script: state.script,
    exclude: getRecentRecIds().join(','),
    _t: String(Date.now()),
  });
  try {
    const data = await fetchJson(`/api/recommend?${params.toString()}`);
    if (seq !== recReqSeq) return;
    acceptRecommendation(data);
  } catch (err) {
    if (seq !== recReqSeq) return;
    console.error('loadRecommendation error:', err);
    if (!state.currentRec && article) article.innerHTML = '<p class="rec-loading">加载推荐失败，请重试。</p>';
    else showToast('换一首失败，请稍后重试');
  }
}

async function loadSpecificIntoRecommend(id) {
  const seq = ++recReqSeq;
  try {
    const data = await fetchJson(`/api/poems/${id}?script=${state.script}`);
    if (seq !== recReqSeq) return;
    const isCi = Boolean(data.poem.rhythmic) || CI_COLS.has(data.poem.collectionKey || data.poem.collection);
    state.currentRec = {
      ...data,
      genre: isCi ? 'ci' : 'shi',
      genreLabel: state.script === 'trad' ? (isCi ? '詞' : '詩') : isCi ? '词' : '诗',
      pool: state.recPool,
    };
    renderRecommendationStage();
    $('recommend-stage').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    console.error('loadSpecificIntoRecommend error:', err);
    showToast('加载该篇失败，请重试');
  }
}

function updateRecBookmarkBtn() {
  const btn = $('rec-bookmark-btn');
  if (!btn || !state.currentRec) return;
  const saved = state.bookmarks.has(state.currentRec.poem.id);
  btn.textContent = saved ? '★ 已收藏' : '☆ 收藏本篇';
  btn.classList.toggle('is-saved', saved);
}

function renderRecommendationStage() {
  if (!state.currentRec) return;
  const { poem, authorBio, relatedPoems, genreLabel } = state.currentRec;
  applyReaderLayout();
  updateRecBookmarkBtn();

  const isProse = isProsePoem(poem);
  const longTitle = poem.title.length > 14;
  const extraTags = dedupPoemTags(poem, 3);
  const subInfo = [
    poem.rhythmic && poem.rhythmic !== poem.title ? `${state.script === 'trad' ? '詞牌' : '词牌'}：${poem.rhythmic}` : '',
    poem.section || '',
  ].filter(Boolean).join(' · ');

  const article = $('rec-article');
  article.classList.remove('rec-fade-in');
  void article.offsetWidth;
  article.classList.add('rec-fade-in');

  article.innerHTML = `
    <div class="rec-badge-row">
      <span class="rec-genre-seal">${escapeHtml(genreLabel || '诗')}</span>
      <span class="pill-badge">${escapeHtml(poem.collection)}</span>
      ${extraTags.map((t) => `<span class="tag-badge">${escapeHtml(t)}</span>`).join('')}
    </div>
    <h2 class="rec-title ${longTitle ? 'is-long' : ''}">${renderRubyText(poem.title)}</h2>
    <div class="rec-byline">
      <span class="dynasty-rubric">〔${escapeHtml(poem.dynasty)}〕</span>
      <button type="button" class="author-link" data-jump-author="${escapeHtml(poem.authorKey || poem.author)}">${renderRubyText(poem.author)}</button>
      ${renderAuthorSealHtml(poem.author)}
      ${subInfo ? `<span>· ${renderRubyText(subInfo)}</span>` : ''}
    </div>
    <div class="fishetail-divider" aria-hidden="true">❖</div>
    <div class="rec-verses ${isProse ? 'is-prose' : ''}">
      ${renderVerseParagraphsHtml(poem.paragraphs, isProse, true)}
    </div>
  `;

  const companion = $('rec-companion');
  const html = buildCompanionHtml(poem, authorBio, relatedPoems, 'data-rec-related-id');
  companion.hidden = !html;
  companion.innerHTML = html;
}

// --- High-DPI Poetic Art Share Card (诗词书签雅笺生成与保存，参考《吟诗》《几枝》) ---
function wrapCanvasLines(ctx, text, maxWidth) {
  const lines = [];
  let cur = '';
  for (const ch of String(text || '')) {
    const test = cur + ch;
    if (ctx.measureText(test).width > maxWidth && cur) {
      lines.push(cur);
      cur = ch;
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function openPoemShareCard(poem) {
  if (!poem) return;
  state.currentCardPoem = poem;
  const canvas = $('poem-card-canvas');
  const ctx = canvas.getContext('2d');
  const pal = THEME_PALETTES[state.theme] || THEME_PALETTES.paper;
  const W = 800;
  const serif = '"LXGW WenKai", "Noto Serif SC", "Songti SC", "KaiTi", Georgia, serif';

  ctx.font = `700 38px ${serif}`;
  const titleLines = wrapCanvasLines(ctx, poem.title, W - 180);

  const isProse = isProsePoem(poem);
  const allLines = splitLongVerseSentences(poem.paragraphs, isProse);
  const rawParas = allLines.slice(0, 14);
  let truncated = allLines.length > 14;
  ctx.font = `400 28px ${serif}`;
  const verseLines = [];
  for (const p of rawParas) {
    for (const wl of wrapCanvasLines(ctx, p, W - 170)) {
      if (verseLines.length >= 22) {
        truncated = true;
        break;
      }
      verseLines.push(wl);
    }
    if (verseLines.length >= 22) break;
  }
  if (truncated) verseLines.push('……');

  const H = Math.min(2000, Math.max(880, 340 + titleLines.length * 52 + verseLines.length * 54 + 180));
  canvas.width = W;
  canvas.height = H;

  // 1. Traditional paper background
  ctx.fillStyle = pal.card;
  ctx.fillRect(0, 0, W, H);

  // 2. Layered distant mountains at bottom (《几枝》风远山剪影)
  ctx.fillStyle = pal.hill1;
  ctx.beginPath();
  ctx.moveTo(0, H - 150);
  ctx.bezierCurveTo(W * 0.25, H - 220, W * 0.55, H - 110, W, H - 185);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = pal.hill2;
  ctx.beginPath();
  ctx.moveTo(0, H - 95);
  ctx.bezierCurveTo(W * 0.35, H - 155, W * 0.68, H - 65, W, H - 120);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fill();

  // 3. Song-woodblock double border & corner brackets
  ctx.strokeStyle = pal.rule;
  ctx.lineWidth = 2;
  ctx.strokeRect(32, 32, W - 64, H - 64);
  ctx.lineWidth = 1;
  ctx.strokeRect(42, 42, W - 84, H - 84);

  ctx.strokeStyle = pal.accent;
  ctx.lineWidth = 3;
  const cLen = 22;
  for (const [cx, cy, dx, dy] of [[42, 42, 1, 1], [W - 42, 42, -1, 1], [42, H - 42, 1, -1], [W - 42, H - 42, -1, -1]]) {
    ctx.beginPath();
    ctx.moveTo(cx, cy + dy * cLen);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + dx * cLen, cy);
    ctx.stroke();
  }

  // 4. Seasonal header kicker
  ctx.fillStyle = pal.muted;
  ctx.font = `400 20px ${serif}`;
  ctx.textAlign = 'center';
  ctx.fillText(getSeasonalKicker(), W / 2, 98);

  // 5. Title & Byline
  let y = 162;
  ctx.fillStyle = pal.text;
  ctx.font = `700 ${titleLines.length > 2 ? 32 : 38}px ${serif}`;
  for (const tl of titleLines) {
    ctx.fillText(tl, W / 2, y);
    y += 50;
  }

  y += 10;
  ctx.fillStyle = pal.muted;
  ctx.font = `400 23px ${serif}`;
  ctx.fillText(`〔${poem.dynasty}〕${poem.author} · 《${poem.collection}》`, W / 2, y);

  // Fishetail ornament
  y += 40;
  ctx.fillStyle = pal.accent;
  ctx.font = `400 18px ${serif}`;
  ctx.fillText('───  ❖  ───', W / 2, y);

  // 6. Poem Verses
  y += 56;
  ctx.fillStyle = pal.text;
  ctx.font = `400 28px ${serif}`;
  ctx.textAlign = isProse ? 'left' : 'center';
  for (const vl of verseLines) {
    ctx.fillText(vl, isProse ? 90 : W / 2, y);
    y += 54;
  }

  // 7. Carved vermilion square seal stamp & footer signature
  const sealSize = 54;
  const sx = W / 2 - sealSize / 2;
  const sy = H - 148;
  ctx.fillStyle = pal.seal;
  ctx.fillRect(sx, sy, sealSize, sealSize);
  ctx.strokeStyle = 'rgba(255,250,242,0.55)';
  ctx.lineWidth = 2;
  ctx.strokeRect(sx + 4, sy + 4, sealSize - 8, sealSize - 8);
  ctx.fillStyle = '#FFFAF2';
  ctx.textAlign = 'center';
  ctx.font = `700 18px ${serif}`;
  ctx.fillText('诗词', W / 2, sy + 24);
  ctx.fillText('雅集', W / 2, sy + 44);

  ctx.fillStyle = pal.muted;
  ctx.font = `400 17px ${serif}`;
  ctx.fillText('中华古典诗词全库 · 本地离线雅笺', W / 2, H - 64);

  openModalDialog($('card-dialog'));
}

function savePoemShareCard() {
  const canvas = $('poem-card-canvas');
  const poem = state.currentCardPoem;
  if (!canvas || !poem) return;
  const safeTitle = String(poem.title || '诗词').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 24);
  const filename = `诗词雅笺_${safeTitle}.png`;
  let dataUrl;
  try {
    dataUrl = canvas.toDataURL('image/png');
  } catch (err) {
    console.error('savePoemShareCard error:', err);
    showToast('生成图片失败，请重试');
    return;
  }

  if (IS_ANDROID && typeof window.AndroidBridge?.saveImageDataUrl === 'function') {
    const ok = window.AndroidBridge.saveImageDataUrl(dataUrl, filename);
    showToast(ok ? '雅笺已保存至手机系统相册' : '保存失败，请重试');
    return;
  }

  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('已导出高清诗词雅笺 PNG');
}

// --- Stats & Sidebar ---
function applyStatsPayload(stats) {
  state.stats = stats;
  const totalWan = (stats.totalAll / 10000).toFixed(1);
  const primaryWan = (stats.totalPrimary / 10000).toFixed(1);
  $('corpus-badge').textContent = `去重主库 ${primaryWan}万篇（含别本共 ${totalWan}万篇）· ${stats.totalAuthors.toLocaleString()} 位作者`;

  $('imagery-chips').innerHTML = (stats.imageryChips || [])
    .map((chip) => `<button type="button" class="chip-btn" data-imagery="${escapeHtml(chip)}">${escapeHtml(chip)}</button>`)
    .join('');

  renderSidebar();
  renderAuthorDynastyOptions();
  if (state.view === 'rhythmics') renderRhythmics();
}

async function loadStats() {
  applyStatsPayload(await fetchJson(`/api/stats?script=${state.script}`));
}

function renderSidebar() {
  if (!state.stats) return;
  $('dynasty-list').innerHTML = [
    `<li><button type="button" class="filter-item-btn ${!state.dynasty ? 'is-active' : ''}" data-dynasty="">
      <span>全部朝代</span><span class="filter-count">${state.stats.totalPrimary.toLocaleString()}</span>
    </button></li>`,
    ...state.stats.dynasties.map((d) => {
      const key = d.key || d.name;
      return `<li><button type="button" class="filter-item-btn ${state.dynasty === key ? 'is-active' : ''}" data-dynasty="${escapeHtml(key)}">
        <span>${escapeHtml(d.name)}</span><span class="filter-count">${d.count.toLocaleString()}</span>
      </button></li>`;
    }),
  ].join('');

  const groups = [
    { label: '经典选本', names: ['唐诗三百首', '宋词三百首', '水墨唐诗', '诗经', '楚辞', '花间集', '南唐二主词', '曹操诗集', '纳兰性德', '幽梦影'] },
    { label: '全集巨编', names: ['全唐诗', '全宋诗', '全宋词', '元曲', '御定全唐诗'] },
    { label: '经史蒙学', names: ['论语', '四书五经', '蒙学经典'] },
  ];

  const colMap = new Map(state.stats.collections.map((c) => [c.key || c.name, c]));
  const parts = [
    `<ul class="filter-list"><li><button type="button" class="filter-item-btn ${!state.collection ? 'is-active' : ''}" data-collection="">
      <span>全部典籍（去重主库）</span><span class="filter-count">${state.stats.totalPrimary.toLocaleString()}</span>
    </button></li></ul>`,
  ];

  for (const grp of groups) {
    const valid = grp.names.map((k) => colMap.get(k)).filter(Boolean);
    if (!valid.length) continue;
    parts.push(`<div class="collection-group-label">${escapeHtml(grp.label)}</div><ul class="filter-list">`);
    for (const c of valid) {
      const key = c.key || c.name;
      parts.push(`<li><button type="button" class="filter-item-btn ${state.collection === key ? 'is-active' : ''}" data-collection="${escapeHtml(key)}">
        <span>${escapeHtml(c.name)}</span><span class="filter-count">${c.count.toLocaleString()}</span>
      </button></li>`);
    }
    parts.push('</ul>');
  }
  $('collection-groups').innerHTML = parts.join('');
}

function renderAuthorDynastyOptions() {
  if (!state.stats) return;
  const select = $('author-dynasty-select');
  const current = select.value;
  select.innerHTML = [
    '<option value="">全部朝代</option>',
    ...state.stats.dynasties.map((d) => `<option value="${escapeHtml(d.key || d.name)}">${escapeHtml(d.name)}</option>`),
  ].join('');
  select.value = current;
}

// --- Featured Poem & Search ---
async function loadFeaturedPoem(mode = 'featured') {
  const params = new URLSearchParams({ mode, script: state.script });
  if (state.collection) params.set('collection', state.collection);
  if (state.dynasty) params.set('dynasty', state.dynasty);
  state.featuredPoem = await fetchJson(`/api/random?${params.toString()}`);
  renderFeaturedCard();
}

function renderFeaturedCard() {
  const card = $('featured-card');
  const shouldShow =
    state.view === 'search' &&
    !isCompactViewport() &&
    !state.q && !state.collection && !state.dynasty && !state.author && !state.rhythmic &&
    state.page === 1 &&
    Boolean(state.featuredPoem);

  card.hidden = !shouldShow;
  if (!shouldShow) return;

  const p = state.featuredPoem.poem;
  const lines = p.paragraphs.slice(0, 6);
  const more = p.paragraphs.length > 6 ? `<p class="featured-meta">……（共 ${p.paragraphs.length} 句，点击“展开精读”查看全文）</p>` : '';
  $('featured-body').innerHTML = `
    <div class="featured-title-row">
      <h3>${escapeHtml(p.title)}</h3>
      <span class="featured-meta">〔${escapeHtml(p.dynasty)}〕${escapeHtml(p.author)} · ${escapeHtml(p.collection)}</span>
    </div>
    <div class="featured-verses">${renderVerseParagraphsHtml(lines, false)}${more}</div>
  `;
}

function renderActiveChips() {
  const wrap = $('active-chips');
  const chips = [];
  if (state.q) chips.push({ label: `关键词：${state.q}`, clear: () => { state.q = ''; $('search-input').value = ''; $('clear-search-btn').hidden = true; } });
  if (state.collection) chips.push({ label: `典籍：${state.collection}`, clear: () => { state.collection = ''; } });
  if (state.dynasty) chips.push({ label: `朝代：${state.dynasty}`, clear: () => { state.dynasty = ''; } });
  if (state.author) chips.push({ label: `作者：${state.author}`, clear: () => { state.author = ''; } });
  if (state.rhythmic) chips.push({ label: `词牌：${state.rhythmic}`, clear: () => { state.rhythmic = ''; } });

  wrap.innerHTML = chips
    .map((c, i) => `<span class="active-chip">${escapeHtml(c.label)} <button type="button" data-clear-chip="${i}" aria-label="移除筛选">✕</button></span>`)
    .join('');

  wrap.querySelectorAll('[data-clear-chip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      chips[Number(btn.dataset.clearChip)].clear();
      state.page = 1;
      syncSearchAndSidebar();
    });
  });
}

function renderPoemCardHtml(p, highlightTerms = []) {
  const saved = state.bookmarks.has(p.id);
  const extraTags = dedupPoemTags(p, 3);
  const subText = [
    p.rhythmic && p.rhythmic !== p.title ? `词牌：${p.rhythmic}` : '',
    p.section || '',
  ].filter(Boolean).join(' · ');

  return `
    <article class="poem-card" data-poem-id="${p.id}" tabindex="0">
      <div class="poem-card-top">
        <h3 class="poem-card-title">${highlightText(p.title, highlightTerms)}</h3>
        <button type="button" class="star-btn ${saved ? 'is-saved' : ''}" data-bookmark-id="${p.id}" aria-label="${saved ? '取消收藏' : '收藏'}">${saved ? '★' : '☆'}</button>
      </div>
      <div class="poem-card-meta">
        <span class="dynasty-rubric">〔${escapeHtml(p.dynasty)}〕</span>
        <button type="button" class="author-link" data-jump-author="${escapeHtml(p.authorKey || p.author)}">${highlightText(p.author, highlightTerms)}</button>
        <span class="pill-badge">${escapeHtml(p.collection)}</span>
        ${subText ? `<span class="meta-label">${highlightText(subText, highlightTerms)}</span>` : ''}
      </div>
      <p class="poem-card-preview">${highlightText(p.preview || p.paragraphs.join(' '), highlightTerms)}</p>
      ${extraTags.length ? `<div class="poem-card-tags">${extraTags.map((t) => `<span class="tag-badge">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
    </article>
  `;
}

function renderPagination(containerId, page, pageSize, total, onPageChange) {
  const el = $(containerId);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (totalPages <= 1) {
    el.innerHTML = '';
    return;
  }
  const btns = [`<button type="button" class="page-btn" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>上一页</button>`];
  const sorted = Array.from(new Set([1, totalPages, page - 2, page - 1, page, page + 1, page + 2]))
    .filter((n) => n >= 1 && n <= totalPages)
    .sort((a, b) => a - b);

  let prev = 0;
  for (const n of sorted) {
    if (prev && n - prev > 1) btns.push('<span class="meta-label">…</span>');
    btns.push(`<button type="button" class="page-btn ${n === page ? 'is-active' : ''}" data-page="${n}">${n}</button>`);
    prev = n;
  }
  btns.push(`<button type="button" class="page-btn" data-page="${page + 1}" ${page >= totalPages ? 'disabled' : ''}>下一页</button>`);
  el.innerHTML = btns.join('');

  el.querySelectorAll('[data-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = Number(btn.dataset.page);
      if (target >= 1 && target <= totalPages && target !== page) onPageChange(target);
    });
  });
}

let searchReqSeq = 0;
let currentGridItems = new Map();

async function runSearch() {
  const seq = ++searchReqSeq;
  const statsEl = $('result-stats');
  statsEl.textContent = '检索中…';
  renderActiveChips();

  const hasActiveQuery = Boolean(state.q || state.author || state.rhythmic || state.collection || state.dynasty);
  $('imagery-row')?.classList.toggle('is-compact-hidden', hasActiveQuery);

  const params = new URLSearchParams({
    q: state.q,
    scope: state.scope,
    collection: state.collection,
    dynasty: state.dynasty,
    author: state.author,
    rhythmic: state.rhythmic,
    include_editions: state.includeEditions ? '1' : '0',
    script: state.script,
    page: String(state.page),
    pageSize: String(state.pageSize),
  });

  let data;
  try {
    data = await fetchJson(`/api/search?${params.toString()}`);
  } catch (err) {
    if (seq !== searchReqSeq) return;
    console.error('runSearch error:', err);
    statsEl.textContent = '检索失败，请稍后重试';
    return;
  }
  if (seq !== searchReqSeq) return;
  renderFeaturedCard();

  const banner = $('author-banner');
  if (data.authorBio?.bio) {
    banner.hidden = false;
    banner.innerHTML = `<h3>${escapeHtml(data.authorBio.name)}〔${escapeHtml(data.authorBio.dynasty)}〕 · 收录 ${data.authorBio.poemCount.toLocaleString()} 篇</h3><p>${escapeHtml(data.authorBio.bio)}</p>`;
  } else {
    banner.hidden = true;
  }

  const countLabel = data.totalCapped ? `${data.total.toLocaleString()}+` : data.total.toLocaleString();
  statsEl.textContent = `共 ${countLabel} 篇 · 耗时 ${data.elapsedMs} ms`;

  const grid = $('poem-grid');
  currentGridItems = new Map(data.items.map((item) => [item.id, item]));
  grid.innerHTML = data.items.length
    ? data.items.map((p) => renderPoemCardHtml(p, data.highlightTerms)).join('')
    : '<div class="empty-state">未找到符合条件的诗词。可尝试缩短关键词、切换“全文”范围，或清除筛选条件。</div>';

  renderPagination('pagination', data.page, data.pageSize, data.total, (nextPage) => {
    state.page = nextPage;
    runSearch();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

function toggleBookmark(id, poem) {
  if (state.bookmarks.has(id)) {
    state.bookmarks.delete(id);
    showToast('已移出收藏');
  } else if (poem) {
    state.bookmarks.set(id, {
      id: poem.id,
      title: poem.title,
      author: poem.author,
      authorKey: poem.authorKey || poem.author,
      dynasty: poem.dynasty,
      collection: poem.collection,
      rhythmic: poem.rhythmic || '',
      section: poem.section || '',
      preview: poem.preview || (poem.paragraphs || []).slice(0, 3).join(' '),
      tags: poem.tags || [],
    });
    showToast('已加入本地收藏');
  }
  saveBookmarks();
  updateReaderBookmarkBtn();
  updateRecBookmarkBtn();
}

function syncSearchAndSidebar() {
  state.searchLoaded = true;
  renderSidebar();
  updateFilterDrawerBadge();
  runSearch();
}

function jumpToAuthor(authorKey) {
  if (!authorKey) return;
  const dialog = $('reader-dialog');
  if (dialog?.open) {
    dialog.close();
    // Intentional programmatic close for navigation should not suppress normal toolbar interactions
    suppressUnderlyingClickUntil = 0;
  }
  state.author = authorKey;
  state.page = 1;
  state.searchLoaded = true;
  switchView('search');
  closeFilterDrawerOnMobile();
  syncSearchAndSidebar();
}

// --- Reader Modal ---
let readerReqSeq = 0;
async function openReaderById(id) {
  if (!Number.isInteger(id) || id <= 0) return;
  const seq = ++readerReqSeq;
  try {
    const payload = await fetchJson(`/api/poems/${id}?script=${state.script}`);
    if (seq !== readerReqSeq) return;
    openReaderWithPayload(payload);
  } catch (err) {
    if (seq !== readerReqSeq) return;
    console.error('openReaderById error:', err);
    showToast('加载诗词详情失败，请重试');
  }
}

function openReaderWithPayload(payload) {
  state.currentReader = payload;
  renderReaderModal();
  openModalDialog($('reader-dialog'));
  $('reader-scroll-area').scrollTop = 0;
}

function updateReaderBookmarkBtn() {
  const btn = $('reader-bookmark-btn');
  if (!state.currentReader || !btn) return;
  const saved = state.bookmarks.has(state.currentReader.poem.id);
  btn.textContent = saved ? '★ 已收藏' : '☆ 收藏';
  btn.classList.toggle('is-saved', saved);
}

function renderReaderModal() {
  if (!state.currentReader) return;
  const { poem, authorBio, relatedPoems } = state.currentReader;
  applyReaderLayout();
  updateReaderBookmarkBtn();

  const isProse = isProsePoem(poem);
  const longTitle = poem.title.length > 14;
  const extraHtml = buildCompanionHtml(poem, authorBio, relatedPoems, 'data-related-id');

  $('reader-article').innerHTML = `
    <div class="reader-poem-focus">
      <header class="reader-header">
        <h1 class="reader-title ${longTitle ? 'is-long' : ''}" id="reader-title">${renderRubyText(poem.title)}</h1>
        <div class="reader-byline">
          <span class="dynasty-rubric">〔${escapeHtml(poem.dynasty)}〕</span>
          <button type="button" class="author-link" data-jump-author="${escapeHtml(poem.authorKey || poem.author)}">${renderRubyText(poem.author)}</button>
          ${renderAuthorSealHtml(poem.author)}
          <span class="pill-badge">${escapeHtml(poem.collection)}</span>
          ${poem.section ? `<span>${renderRubyText(poem.section)}</span>` : ''}
        </div>
        <div class="fishetail-divider" aria-hidden="true">❖</div>
      </header>
      <div class="reader-verses ${isProse ? 'is-prose' : ''}">
        ${renderVerseParagraphsHtml(poem.paragraphs, isProse, true)}
      </div>
    </div>
    ${extraHtml ? `<div class="reader-extra">${extraHtml}</div>` : ''}
  `;
}

// --- Authors, Rhythmics & Bookmarks Directories ---
let authorReqSeq = 0;
async function loadAuthorsDirectory() {
  const seq = ++authorReqSeq;
  const params = new URLSearchParams({
    q: state.authorQuery,
    dynasty: state.authorDynasty,
    has_bio: state.authorBioOnly ? '1' : '0',
    script: state.script,
    page: String(state.authorPage),
    pageSize: '36',
  });
  let data;
  try {
    data = await fetchJson(`/api/authors?${params.toString()}`);
  } catch (err) {
    if (seq !== authorReqSeq) return;
    console.error('loadAuthorsDirectory error:', err);
    $('author-stats').textContent = '加载作者目录失败，请重试';
    return;
  }
  if (seq !== authorReqSeq) return;
  $('author-stats').textContent = `共 ${data.total.toLocaleString()} 位作者 · ${data.elapsedMs} ms`;

  $('author-grid').innerHTML = data.items.length
    ? data.items
        .map(
          (a) => `<article class="author-card" data-jump-author="${escapeHtml(a.nameKey)}">
            <div class="author-card-head">
              <div class="author-title-wrap">
                <span class="author-monogram" aria-hidden="true">${escapeHtml(Array.from(a.name || '')[0] || '')}</span>
                <h3>${escapeHtml(a.name)}</h3>
              </div>
              <span class="pill-badge">${escapeHtml(a.dynasty)} · ${a.poemCount.toLocaleString()} 篇</span>
            </div>
            <p class="author-card-bio">${escapeHtml(a.bio || '暂未收录生平小传，点击查看其名下作品。')}</p>
          </article>`
        )
        .join('')
    : '<div class="empty-state">未找到匹配的作者。</div>';

  renderPagination('author-pagination', data.page, data.pageSize, data.total, (nextPage) => {
    state.authorPage = nextPage;
    loadAuthorsDirectory();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

function renderRhythmics() {
  $('rhythmic-grid').innerHTML = (state.stats?.topRhythmics || [])
    .map(
      (r) => `<button type="button" class="rhythmic-card" data-rhythmic="${escapeHtml(r.key || r.name)}">
        <span>${escapeHtml(r.name)}</span>
        <span class="filter-count">${r.count.toLocaleString()}</span>
      </button>`
    )
    .join('');
}

function renderBookmarksView() {
  const items = Array.from(state.bookmarks.values());
  $('bookmark-grid').innerHTML = items.length
    ? items.map((p) => renderPoemCardHtml(p, [])).join('')
    : '<div class="empty-state">暂无收藏。阅读任意诗词时点击“☆ 收藏”即可保存到本地。</div>';
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll('.nav-tab').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.view === view));
  $('view-recommend').hidden = view !== 'recommend';
  $('search-hero').hidden = view !== 'search';
  $('view-search').hidden = view !== 'search';
  $('view-authors').hidden = view !== 'authors';
  $('view-rhythmics').hidden = view !== 'rhythmics';
  $('view-bookmarks').hidden = view !== 'bookmarks';

  if (view === 'recommend' && !state.currentRec) loadRecommendation();
  else if (view === 'authors') loadAuthorsDirectory();
  else if (view === 'rhythmics') renderRhythmics();
  else if (view === 'bookmarks') renderBookmarksView();
  else if (view === 'search') {
    if (!state.searchLoaded) {
      state.searchLoaded = true;
      if (!isCompactViewport()) loadFeaturedPoem('featured');
      runSearch();
    } else {
      renderFeaturedCard();
    }
  }
}

// --- Version Update Checker & GitHub Releases Jump ---
function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

let updateChecking = false;
async function checkLatestRelease() {
  if (updateChecking) return;
  updateChecking = true;
  const pill = $('update-status-pill');
  const detail = $('update-detail-box');
  const directApk = $('btn-direct-apk');
  const releasesBtn = $('btn-open-releases');

  pill.className = 'update-status-pill';
  pill.textContent = '正在检查…';
  detail.textContent = '正在连接 GitHub Releases 查询最新版本信息…';
  directApk.hidden = true;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6500);
  try {
    const res = await fetch(REPO_LATEST_API, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: ctrl.signal,
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rel = await res.json();
    const latestTag = String(rel.tag_name || '').trim();
    const htmlUrl = rel.html_url || REPO_RELEASES_URL;
    releasesBtn.href = htmlUrl;

    const apkAsset = (rel.assets || []).find((a) => String(a.name || '').endsWith('.apk'));
    const hasNewer = latestTag && compareVersions(latestTag, APP_VERSION) > 0;

    if (hasNewer) {
      pill.className = 'update-status-pill is-new';
      pill.textContent = `发现新版本 ${latestTag}`;
      $('btn-open-update').classList.add('has-update');
      if (apkAsset?.browser_download_url) {
        directApk.href = apkAsset.browser_download_url;
        directApk.textContent = `⬇ 直接下载 ${apkAsset.name}`;
        directApk.hidden = false;
      }
      const notes = String(rel.body || '').replace(/#{1,6}\s*/g, '').trim().slice(0, 360);
      detail.textContent = `最新版本：${latestTag}\n${notes || '点击下方按钮直接下载新版安装包或打开 GitHub 发布页。'}`;
    } else {
      pill.className = 'update-status-pill is-ok';
      pill.textContent = '已是最新版本';
      detail.textContent = `当前版本 v${APP_VERSION} 已是最新发版（GitHub 最新标签：${latestTag || `v${APP_VERSION}`}）。如需重新下载安装包或查看历史版本，可点击下方按钮打开 GitHub 发布界面。`;
    }
  } catch {
    pill.className = 'update-status-pill';
    pill.textContent = '离线 / 暂不可达';
    releasesBtn.href = REPO_RELEASES_URL;
    detail.textContent = `当前处于离线状态或当前网络无法直连 GitHub API。\n点击下方「打开 GitHub 发布界面」可直接在系统浏览器中跳转至仓库 Releases 页面查看并下载最新安装包。`;
  } finally {
    clearTimeout(timer);
    updateChecking = false;
  }
}

function openUpdateDialog() {
  openModalDialog($('update-dialog'));
  checkLatestRelease();
}

// --- Event Wiring & Modal Close Priority ---
const DIALOG_PRIORITY_IDS = ['card-dialog', 'update-dialog', 'reader-dialog'];
let suppressUnderlyingClickUntil = 0;

function armDialogCloseShield(ms = 380) {
  suppressUnderlyingClickUntil = Math.max(suppressUnderlyingClickUntil, performance.now() + ms);
}

function getTopOpenDialog() {
  for (const id of DIALOG_PRIORITY_IDS) {
    const dlg = $(id);
    if (dlg?.open) return dlg;
  }
  return null;
}

function isOutsideDialogRect(e, dialog) {
  const r = dialog.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

function initDialogClosePriority() {
  const pressedOutsideMap = new WeakMap();
  const supportsClosedBy = 'closedBy' in HTMLDialogElement.prototype;

  document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
    // Arm ghost-click shield whenever any dialog closes (covers native closedby="any", Esc, Back, and X button)
    dialog.addEventListener('close', () => {
      pressedOutsideMap.set(dialog, false);
      armDialogCloseShield(380);
    });

    dialog.addEventListener('pointerdown', (e) => {
      pressedOutsideMap.set(dialog, e.target === dialog && isOutsideDialogRect(e, dialog));
    });

    // Fallback for browsers without native closedby: dismiss on click (never pointerup) to avoid click-through
    if (!supportsClosedBy) {
      dialog.addEventListener('click', (e) => {
        const startedOutside = pressedOutsideMap.get(dialog);
        pressedOutsideMap.set(dialog, false);
        if (startedOutside && e.target === dialog && isOutsideDialogRect(e, dialog)) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          armDialogCloseShield(380);
          dialog.close();
        }
      });
    }
  });

  // Capture-phase priority guard: closing a modal always wins over clicking any underlying poem card/list item
  // without blocking deliberate navigation tabs, toolbar buttons, or controls inside another open dialog.
  document.addEventListener('click', (e) => {
    const topDialog = getTopOpenDialog();
    if (performance.now() < suppressUnderlyingClickUntil) {
      const targetEl = e.target instanceof Element ? e.target : null;
      const isInsideOpenDialog = Boolean(topDialog && targetEl && topDialog.contains(targetEl) && !(e.target === topDialog && isOutsideDialogRect(e, topDialog)));
      const hitsUnderlyingContent = Boolean(
        targetEl && targetEl.closest('.poem-card[data-poem-id], .author-card[data-jump-author], [data-rhythmic], [data-bookmark-id]')
      );
      if (!isInsideOpenDialog && hitsUnderlyingContent) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        return;
      }
    }

    if (!topDialog) return;

    const clickedOutside = !topDialog.contains(e.target) || (e.target === topDialog && isOutsideDialogRect(e, topDialog));
    if (clickedOutside) {
      const startedOutside = pressedOutsideMap.get(topDialog);
      pressedOutsideMap.set(topDialog, false);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (startedOutside !== false) {
        armDialogCloseShield(380);
        topDialog.close();
      }
    }
  }, true);
}

function initEvents() {
  initDialogClosePriority();

  const searchInput = $('search-input');
  const clearBtn = $('clear-search-btn');

  document.addEventListener('click', (e) => {
    const extLink = e.target.closest('a[data-ext-link]');
    if (extLink && IS_ANDROID && typeof window.AndroidBridge?.openExternalUrl === 'function') {
      e.preventDefault();
      openExternalUrl(extLink.href);
      return;
    }

    const jumpBtn = e.target.closest('[data-jump-author]');
    if (jumpBtn) {
      e.stopPropagation();
      jumpToAuthor(jumpBtn.dataset.jumpAuthor);
      return;
    }

    const recRel = e.target.closest('[data-rec-related-id]');
    if (recRel) {
      loadSpecificIntoRecommend(Number(recRel.dataset.recRelatedId));
      return;
    }

    const readerRel = e.target.closest('[data-related-id]');
    if (readerRel) {
      openReaderById(Number(readerRel.dataset.relatedId));
      return;
    }

    const bmBtn = e.target.closest('[data-bookmark-id]');
    if (bmBtn) {
      e.stopPropagation();
      const id = Number(bmBtn.dataset.bookmarkId);
      const poem = currentGridItems.get(id) || state.bookmarks.get(id);
      toggleBookmark(id, poem);
      const saved = state.bookmarks.has(id);
      bmBtn.classList.toggle('is-saved', saved);
      bmBtn.textContent = saved ? '★' : '☆';
      if (state.view === 'bookmarks') renderBookmarksView();
      return;
    }

    const card = e.target.closest('.poem-card[data-poem-id]');
    if (card) {
      openReaderById(Number(card.dataset.poemId));
      return;
    }

    const rhyBtn = e.target.closest('[data-rhythmic]');
    if (rhyBtn) {
      state.rhythmic = rhyBtn.dataset.rhythmic;
      state.page = 1;
      switchView('search');
      syncSearchAndSidebar();
    }
  });

  document.addEventListener('keydown', (e) => {
    const card = e.target.closest?.('.poem-card[data-poem-id]');
    if (card && e.key === 'Enter' && !e.target.closest('button')) {
      openReaderById(Number(card.dataset.poemId));
      return;
    }
    if ($('reader-dialog').open || $('update-dialog').open || $('card-dialog').open) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === '/') {
      e.preventDefault();
      if (state.view === 'recommend') $('rec-quick-search-input').focus();
      else { switchView('search'); searchInput.focus(); }
    } else if ((e.key === 'r' || e.key === 'R') && state.view === 'recommend' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      loadRecommendation();
    }
  });

  $('btn-open-update').addEventListener('click', openUpdateDialog);
  $('btn-recheck-update').addEventListener('click', checkLatestRelease);

  $('rec-card-btn').addEventListener('click', () => openPoemShareCard(state.currentRec?.poem));
  $('reader-card-btn').addEventListener('click', () => openPoemShareCard(state.currentReader?.poem));
  $('btn-save-card').addEventListener('click', savePoemShareCard);

  searchInput.addEventListener('input', () => { clearBtn.hidden = !searchInput.value; });
  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    clearBtn.hidden = true;
    state.q = '';
    state.page = 1;
    runSearch();
    searchInput.focus();
  });

  $('search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    state.q = searchInput.value.trim();
    state.page = 1;
    closeFilterDrawerOnMobile();
    runSearch();
  });

  $('brand-reset').addEventListener('click', (e) => {
    e.preventDefault();
    switchView('recommend');
    loadRecommendation();
  });

  $('rec-quick-search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('rec-quick-search-input').value.trim();
    state.q = q;
    state.page = 1;
    searchInput.value = q;
    clearBtn.hidden = !q;
    state.searchLoaded = true;
    switchView('search');
    closeFilterDrawerOnMobile();
    syncSearchAndSidebar();
  });

  document.querySelectorAll('[data-rec-genre]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.recGenre = btn.dataset.recGenre;
      savePrefs();
      applyRecControls();
      loadRecommendation();
    });
  });

  document.querySelectorAll('[data-rec-pool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.recPool = btn.dataset.recPool;
      savePrefs();
      applyRecControls();
      loadRecommendation();
    });
  });

  document.querySelectorAll('[data-rec-layout], [data-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.layout = btn.dataset.recLayout || btn.dataset.layout;
      savePrefs();
      applyReaderLayout();
    });
  });

  document.querySelectorAll('[data-pinyin-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.pinyin = !state.pinyin;
      savePrefs();
      applyPinyinToggle();
      if (state.currentRec) renderRecommendationStage();
      if (state.currentReader && $('reader-dialog').open) renderReaderModal();
      showToast(state.pinyin ? '已开启生僻字拼音注音' : '已关闭生僻字拼音注音');
    });
  });

  $('btn-next-recommend').addEventListener('click', loadRecommendation);
  $('rec-bookmark-btn').addEventListener('click', () => { if (state.currentRec) toggleBookmark(state.currentRec.poem.id, state.currentRec.poem); });
  $('rec-copy-btn').addEventListener('click', () => copyPoem(state.currentRec?.poem));
  $('rec-author-works-btn').addEventListener('click', () => {
    const p = state.currentRec?.poem;
    if (p) jumpToAuthor(p.authorKey || p.author);
  });
  $('rec-enter-search-btn').addEventListener('click', () => switchView('search'));

  document.querySelectorAll('.nav-tab').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));

  document.querySelectorAll('[data-script]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (state.script === btn.dataset.script) return;
      state.script = btn.dataset.script;
      applyScriptButtons();
      await loadStats();
      if (state.currentRec) await loadSpecificIntoRecommend(state.currentRec.poem.id);
      if (state.featuredPoem) await loadFeaturedPoem('featured');
      if (state.view === 'search') await runSearch();
      if (state.view === 'authors') await loadAuthorsDirectory();
      if (state.currentReader && $('reader-dialog').open) await openReaderById(state.currentReader.poem.id);
    });
  });

  document.querySelectorAll('[data-theme-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.theme = btn.dataset.themeBtn;
      savePrefs();
      applyTheme();
    });
  });

  document.querySelectorAll('[data-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.scope = btn.dataset.scope;
      document.querySelectorAll('[data-scope]').forEach((b) => b.classList.toggle('is-active', b === btn));
      if (state.q) { state.page = 1; runSearch(); }
    });
  });

  $('include-editions-toggle').addEventListener('change', (e) => {
    state.includeEditions = e.target.checked;
    state.page = 1;
    runSearch();
  });

  $('imagery-chips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-imagery]');
    if (!btn) return;
    const term = btn.dataset.imagery;
    searchInput.value = term;
    clearBtn.hidden = false;
    state.q = term;
    state.scope = 'body';
    document.querySelectorAll('[data-scope]').forEach((b) => b.classList.toggle('is-active', b.dataset.scope === 'body'));
    state.page = 1;
    closeFilterDrawerOnMobile();
    runSearch();
  });

  $('filter-drawer')?.addEventListener('toggle', updateFilterDrawerBadge);
  if (mobileFilterMq) {
    const onMq = () => { syncFilterDrawerForViewport(); renderFeaturedCard(); };
    if (typeof mobileFilterMq.addEventListener === 'function') mobileFilterMq.addEventListener('change', onMq);
    else if (typeof mobileFilterMq.addListener === 'function') mobileFilterMq.addListener(onMq);
  }

  $('dynasty-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-dynasty]');
    if (!btn) return;
    state.dynasty = btn.dataset.dynasty;
    state.page = 1;
    closeFilterDrawerOnMobile();
    syncSearchAndSidebar();
  });

  $('collection-groups').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-collection]');
    if (!btn) return;
    state.collection = btn.dataset.collection;
    state.page = 1;
    closeFilterDrawerOnMobile();
    syncSearchAndSidebar();
  });

  $('btn-random-featured').addEventListener('click', async () => {
    closeFilterDrawerOnMobile();
    try {
      openReaderWithPayload(await fetchJson(`/api/random?mode=featured&script=${state.script}`));
    } catch {
      showToast('随机赏读加载失败，请重试');
    }
  });
  $('btn-random-all').addEventListener('click', async () => {
    closeFilterDrawerOnMobile();
    try {
      openReaderWithPayload(await fetchJson(`/api/random?mode=all&script=${state.script}`));
    } catch {
      showToast('全库盲盒加载失败，请重试');
    }
  });
  $('btn-refresh-featured').addEventListener('click', () => loadFeaturedPoem('featured'));
  $('btn-open-featured').addEventListener('click', () => { if (state.featuredPoem) openReaderWithPayload(state.featuredPoem); });

  let authorTimer = null;
  $('author-filter-input').addEventListener('input', (e) => {
    state.authorQuery = e.target.value.trim();
    state.authorPage = 1;
    clearTimeout(authorTimer);
    authorTimer = setTimeout(loadAuthorsDirectory, 180);
  });
  $('author-dynasty-select').addEventListener('change', (e) => {
    state.authorDynasty = e.target.value;
    state.authorPage = 1;
    loadAuthorsDirectory();
  });
  $('author-bio-only').addEventListener('change', (e) => {
    state.authorBioOnly = e.target.checked;
    state.authorPage = 1;
    loadAuthorsDirectory();
  });

  $('btn-clear-bookmarks').addEventListener('click', () => {
    if (!state.bookmarks.size) return;
    state.bookmarks.clear();
    saveBookmarks();
    renderBookmarksView();
    showToast('已清空本地收藏');
  });

  $('font-dec-btn').addEventListener('click', () => { state.fontScale = Math.max(0.95, Number((state.fontScale - 0.1).toFixed(2))); savePrefs(); applyReaderLayout(); });
  $('font-reset-btn').addEventListener('click', () => { state.fontScale = 1.25; savePrefs(); applyReaderLayout(); });
  $('font-inc-btn').addEventListener('click', () => { state.fontScale = Math.min(1.8, Number((state.fontScale + 0.1).toFixed(2))); savePrefs(); applyReaderLayout(); });

  $('reader-bookmark-btn').addEventListener('click', () => {
    if (!state.currentReader) return;
    toggleBookmark(state.currentReader.poem.id, state.currentReader.poem);
    if (state.view === 'search') runSearch();
    if (state.view === 'bookmarks') renderBookmarksView();
  });
  $('reader-copy-btn').addEventListener('click', () => copyPoem(state.currentReader?.poem));
}

async function bootstrap() {
  window.__handleAndroidBack = () => {
    const topDialog = getTopOpenDialog();
    if (topDialog) {
      armDialogCloseShield(380);
      topDialog.close();
      return true;
    }
    if (state.view !== 'recommend') { switchView('recommend'); return true; }
    return false;
  };

  $('header-ver-tag').textContent = `v${APP_VERSION}`;
  $('update-current-ver').textContent = `v${APP_VERSION}`;

  loadPrefs();
  applyTheme();
  applyScriptButtons();
  applyReaderLayout();
  applyPinyinToggle();
  applyRecControls();
  syncFilterDrawerForViewport();
  syncBookmarkCount();
  initEvents();

  const tasks = [];
  if (BOOT?.stats && state.script === 'simp') {
    applyStatsPayload(BOOT.stats);
  } else {
    tasks.push(loadStats());
  }

  const canUseBootRec =
    BOOT?.rec?.poem &&
    state.script === 'simp' &&
    state.recPool === 'featured' &&
    (state.recGenre === 'any' || state.recGenre === BOOT.rec.genre) &&
    !getRecentRecIds().includes(BOOT.rec.poem.id);

  if (canUseBootRec) {
    acceptRecommendation(BOOT.rec);
  } else {
    tasks.push(loadRecommendation());
  }

  if (tasks.length) await Promise.all(tasks);
}

bootstrap().catch((err) => {
  console.error(err);
  const recArticle = $('rec-article');
  if (recArticle) recArticle.innerHTML = '<p class="rec-loading">加载失败，请确认本地数据库已构建并启动服务。</p>';
  $('result-stats').textContent = '加载失败，请确认本地数据库已构建并启动服务。';
});
