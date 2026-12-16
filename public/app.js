const STORAGE_KEY = 'cpv_prefs_v1';
const BOOKMARK_KEY = 'cpv_bookmarks_v1';
const RECENT_REC_KEY = 'cpv_recent_rec_v1';

const state = {
  view: 'recommend',
  script: 'simp',
  theme: 'paper',
  layout: 'horizontal',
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
  authorPage: 1,
  authorQuery: '',
  authorDynasty: '',
  authorBioOnly: true,
  bookmarks: new Map(),
};

// --- Safe HTML Escaping & Highlighting ---
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitLongVerseSentences(paragraphs, isProse) {
  if (isProse || !Array.isArray(paragraphs)) return paragraphs || [];
  const result = [];
  for (const raw of paragraphs) {
    const line = String(raw ?? '').trim();
    if (!line || line.length <= 20) {
      if (line) result.push(line);
      continue;
    }
    // Split merged multi-sentence couplets (e.g. two couplets joined after ？ or ！ or 。) without lookbehind regex
    const rawParts = line.match(/[^。！？]+[。！？]+[”」』）]?|[^。！？]+$/gu);
    const parts = (rawParts || [line]).map((s) => s.trim()).filter(Boolean);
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

function renderVerseParagraphsHtml(paragraphs, isProse) {
  const lines = splitLongVerseSentences(paragraphs, isProse);
  return lines
    .map((line) => {
      if (isProse || line.length <= 18) {
        return `<p>${escapeHtml(line)}</p>`;
      }
      // Wrap comma/pause clauses so multi-clause long verses wrap cleanly at punctuation boundaries
      const clauses = line.match(/[^，,；;：:、]+[，,；;：:、]?/gu);
      if (!clauses || clauses.length <= 1) {
        return `<p>${escapeHtml(line)}</p>`;
      }
      return `<p>${clauses.map((c) => `<span class="verse-seg">${escapeHtml(c)}</span>`).join('')}</p>`;
    })
    .join('');
}

function highlightText(str, terms = []) {
  const safe = escapeHtml(str);
  const validTerms = (terms || []).map((t) => String(t || '').trim()).filter(Boolean);
  if (validTerms.length === 0) return safe;
  const escapedTerms = validTerms
    .sort((a, b) => b.length - a.length)
    .map((t) => escapeRegExp(escapeHtml(t)));
  const re = new RegExp(`(${escapedTerms.join('|')})`, 'g');
  return safe.replace(re, '<mark>$1</mark>');
}

// --- Preferences & Bookmarks ---
function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      if (p.theme === 'paper' || p.theme === 'celadon' || p.theme === 'ink') state.theme = p.theme;
      if (p.layout === 'horizontal' || p.layout === 'vertical') state.layout = p.layout;
      if (typeof p.fontScale === 'number') state.fontScale = Math.min(1.8, Math.max(0.95, p.fontScale));
      if (p.recGenre === 'any' || p.recGenre === 'shi' || p.recGenre === 'ci') state.recGenre = p.recGenre;
      if (p.recPool === 'featured' || p.recPool === 'all') state.recPool = p.recPool;
    }
  } catch {
    // Ignore storage errors
  }

  try {
    const rawBm = localStorage.getItem(BOOKMARK_KEY);
    if (rawBm) {
      const arr = JSON.parse(rawBm);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item && item.id) state.bookmarks.set(item.id, item);
        }
      }
    }
  } catch {
    // Ignore storage errors
  }
}

function savePrefs() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        theme: state.theme,
        layout: state.layout,
        fontScale: state.fontScale,
        recGenre: state.recGenre,
        recPool: state.recPool,
      })
    );
  } catch {
    // Ignore storage errors
  }
}

function saveBookmarks() {
  try {
    localStorage.setItem(BOOKMARK_KEY, JSON.stringify(Array.from(state.bookmarks.values())));
  } catch {
    // Ignore storage errors
  }
  document.getElementById('bookmark-count').textContent = String(state.bookmarks.size);
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2200);
}

const IS_ANDROID = typeof window !== 'undefined' && Boolean(window.AndroidBridge);
let androidT2SPromise = null;
let androidS2TPromise = null;

async function getAndroidT2S() {
  if (!androidT2SPromise) {
    androidT2SPromise = import('/vendor/t2cn.js').then((m) => m.Converter({ from: 't', to: 'cn' }));
  }
  return androidT2SPromise;
}

async function getAndroidS2T() {
  if (!androidS2TPromise) {
    androidS2TPromise = import('/vendor/cn2t.js').then((m) => m.Converter({ from: 'cn', to: 't' }));
  }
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
  if (Array.isArray(data.highlightTerms)) {
    data.highlightTerms = data.highlightTerms.map(cvt);
  }
  if (Array.isArray(data.collections)) {
    data.collections = data.collections.map((c) => ({ ...c, key: c.key || c.name, name: cvt(c.name) }));
  }
  if (Array.isArray(data.dynasties)) {
    data.dynasties = data.dynasties.map((d) => ({ ...d, key: d.key || d.name, name: cvt(d.name) }));
  }
  if (Array.isArray(data.topAuthors)) {
    data.topAuthors = data.topAuthors.map((a) => ({
      ...a,
      key: a.key || a.name,
      name: cvt(a.name),
      dynasty: cvt(a.dynasty),
    }));
  }
  if (Array.isArray(data.topRhythmics)) {
    data.topRhythmics = data.topRhythmics.map((r) => ({ ...r, key: r.key || r.name, name: cvt(r.name) }));
  }
  if (Array.isArray(data.imageryChips)) {
    data.imageryChips = data.imageryChips.map(cvt);
  }
  return data;
}

async function copyPoemText(text) {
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

async function fetchJson(url) {
  let finalUrl = url;
  let wantTrad = false;

  if (IS_ANDROID) {
    const u = new URL(url, window.location.origin);
    wantTrad = u.searchParams.get('script') === 'trad';
    const normKeys = ['q', 'collection', 'dynasty', 'author', 'rhythmic'];
    const hasNonEmpty = normKeys.some((k) => Boolean(u.searchParams.get(k)));
    if (hasNonEmpty) {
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

  if (IS_ANDROID && wantTrad) {
    const s2t = await getAndroidS2T();
    return convertPayloadToTrad(data, s2t);
  }
  return data;
}

// --- Theme & Script Application ---
function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.theme);
  document.querySelectorAll('[data-theme-btn]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.themeBtn === state.theme);
  });
  if (IS_ANDROID && typeof window.AndroidBridge?.setThemeMode === 'function') {
    window.AndroidBridge.setThemeMode(state.theme);
  }
}

function applyScriptButtons() {
  document.querySelectorAll('[data-script]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.script === state.script);
  });
}

function applyReaderLayout() {
  const scrollArea = document.getElementById('reader-scroll-area');
  scrollArea.classList.toggle('is-vertical', state.layout === 'vertical');
  scrollArea.style.setProperty('--reader-scale', String(state.fontScale));
  document.querySelectorAll('[data-layout]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.layout === state.layout);
  });
  const recScroll = document.getElementById('rec-scroll-wrap');
  if (recScroll) recScroll.classList.toggle('is-vertical', state.layout === 'vertical');
  document.querySelectorAll('[data-rec-layout]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.recLayout === state.layout);
  });
}

const mobileFilterMq =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 900px)')
    : null;

function isCompactSearchViewport() {
  return Boolean(mobileFilterMq && mobileFilterMq.matches);
}

function syncFilterDrawerForViewport() {
  const drawer = document.getElementById('filter-drawer');
  if (!drawer) return;
  drawer.open = !isCompactSearchViewport();
  updateFilterDrawerBadge();
}

function closeFilterDrawerOnMobile() {
  const drawer = document.getElementById('filter-drawer');
  if (drawer && isCompactSearchViewport()) {
    drawer.open = false;
    updateFilterDrawerBadge();
  }
}

function updateFilterDrawerBadge() {
  const badge = document.getElementById('filter-drawer-badge');
  const drawer = document.getElementById('filter-drawer');
  if (!badge || !drawer) return;
  const activeParts = [state.dynasty, state.collection].filter(Boolean);
  if (drawer.open) {
    badge.textContent = '收起筛选';
  } else if (activeParts.length > 0) {
    badge.textContent = `已选 ${activeParts.length} 项`;
  } else {
    badge.textContent = '展开筛选';
  }
}

function applyRecControls() {
  document.querySelectorAll('[data-rec-genre]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.recGenre === state.recGenre);
  });
  document.querySelectorAll('[data-rec-pool]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.recPool === state.recPool);
  });
}

// --- Opening Recommendation (开卷雅荐) ---
function getRecentRecIds() {
  try {
    const raw = localStorage.getItem(RECENT_REC_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((n) => Number.isInteger(n)) : [];
  } catch {
    return [];
  }
}

function pushRecentRecId(id) {
  try {
    const list = getRecentRecIds().filter((x) => x !== id);
    list.push(id);
    localStorage.setItem(RECENT_REC_KEY, JSON.stringify(list.slice(-30)));
  } catch {
    // Ignore storage errors
  }
}

async function loadRecommendation() {
  const article = document.getElementById('rec-article');
  if (!state.currentRec && article) {
    article.innerHTML = '<p class="rec-loading">正在为您挑选一首佳作…</p>';
  }
  const exclude = getRecentRecIds().join(',');
  const params = new URLSearchParams({
    genre: state.recGenre,
    pool: state.recPool,
    script: state.script,
    exclude,
    _t: String(Date.now()),
  });
  const data = await fetchJson(`/api/recommend?${params.toString()}`);
  state.currentRec = data;
  if (data?.poem?.id) pushRecentRecId(data.poem.id);
  renderRecommendationStage();
}

async function loadSpecificIntoRecommend(id) {
  const data = await fetchJson(`/api/poems/${id}?script=${state.script}`);
  const isCi =
    Boolean(data.poem.rhythmic) ||
    ['宋词三百首', '全宋词', '南唐二主词', '花间集', '宋詞三百首', '全宋詞', '南唐二主詞', '花間集'].includes(
      data.poem.collectionKey || data.poem.collection
    );
  state.currentRec = {
    ...data,
    genre: isCi ? 'ci' : 'shi',
    genreLabel: state.script === 'trad' ? (isCi ? '詞' : '詩') : isCi ? '词' : '诗',
    pool: state.recPool,
  };
  renderRecommendationStage();
  document.getElementById('recommend-stage').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function updateRecBookmarkBtn() {
  const btn = document.getElementById('rec-bookmark-btn');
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

  const isProse =
    poem.paragraphs.some((p) => p.length > 48) ||
    ['论语', '四书五经', '幽梦影', '蒙学经典'].includes(poem.collectionKey);

  const subInfo = [
    poem.rhythmic && poem.rhythmic !== poem.title ? `${state.script === 'trad' ? '詞牌' : '词牌'}：${poem.rhythmic}` : '',
    poem.section || '',
  ]
    .filter(Boolean)
    .join(' · ');

  const article = document.getElementById('rec-article');
  article.innerHTML = `
    <div class="rec-badge-row">
      <span class="rec-genre-seal">${escapeHtml(genreLabel || '诗')}</span>
      <span class="pill-badge">${escapeHtml(poem.collection)}</span>
      ${poem.tags
        .slice(0, 3)
        .map((t) => `<span class="tag-badge">${escapeHtml(t)}</span>`)
        .join('')}
    </div>
    <h2 class="rec-title">${escapeHtml(poem.title)}</h2>
    <div class="rec-byline">
      <span class="pill-badge">${escapeHtml(poem.dynasty)}</span>
      <button type="button" class="author-link" id="rec-author-jump">${escapeHtml(poem.author)}</button>
      ${subInfo ? `<span>${escapeHtml(subInfo)}</span>` : ''}
    </div>
    <div class="rec-verses ${isProse ? 'is-prose' : ''}">
      ${renderVerseParagraphsHtml(poem.paragraphs, isProse)}
    </div>
  `;

  document.getElementById('rec-author-jump').addEventListener('click', () => {
    state.author = poem.authorKey || poem.author;
    state.page = 1;
    navigateToSearch();
  });

  const companion = document.getElementById('rec-companion');
  const blocks = [];
  if (poem.prologue) {
    blocks.push(`
      <section class="extra-block">
        <h4>${state.script === 'trad' ? '導讀 / 賞析' : '导读 / 赏析'}</h4>
        <p>${escapeHtml(poem.prologue)}</p>
      </section>
    `);
  }
  if (poem.notes && poem.notes.length > 0) {
    blocks.push(`
      <section class="extra-block">
        <h4>${state.script === 'trad' ? '注釋 / 評點' : '注释 / 评点'}</h4>
        <ul>${poem.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>
      </section>
    `);
  }
  if (authorBio && authorBio.bio) {
    blocks.push(`
      <section class="extra-block">
        <h4>${state.script === 'trad' ? '作者小傳' : '作者小传'} · ${escapeHtml(authorBio.name)}</h4>
        <p>${escapeHtml(authorBio.bio)}</p>
      </section>
    `);
  }
  if (relatedPoems && relatedPoems.length > 0) {
    blocks.push(`
      <section class="extra-block">
        <h4>${escapeHtml(poem.author)}${state.script === 'trad' ? '其他佳作' : '其他佳作'}</h4>
        <div class="related-pills">
          ${relatedPoems
            .map((r) => `<button type="button" class="chip-btn" data-rec-related-id="${r.id}">${escapeHtml(r.title)}</button>`)
            .join('')}
        </div>
      </section>
    `);
  }

  if (blocks.length > 0) {
    companion.hidden = false;
    companion.innerHTML = blocks.join('');
    companion.querySelectorAll('[data-rec-related-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        loadSpecificIntoRecommend(Number(btn.dataset.recRelatedId));
      });
    });
  } else {
    companion.hidden = true;
    companion.innerHTML = '';
  }
}

// --- Stats & Sidebar ---
async function loadStats() {
  const stats = await fetchJson(`/api/stats?script=${state.script}`);
  state.stats = stats;

  const totalWan = (stats.totalAll / 10000).toFixed(1);
  const primaryWan = (stats.totalPrimary / 10000).toFixed(1);
  document.getElementById('corpus-badge').textContent =
    `去重主库 ${primaryWan}万篇（含别本共 ${totalWan}万篇）· ${stats.totalAuthors.toLocaleString()} 位作者`;

  renderImageryChips();
  renderSidebar();
  renderAuthorDynastyOptions();
  if (state.view === 'rhythmics') renderRhythmics();
}

function renderImageryChips() {
  const wrap = document.getElementById('imagery-chips');
  const chips = state.stats?.imageryChips || [];
  wrap.innerHTML = chips
    .map((chip) => `<button type="button" class="chip-btn" data-imagery="${escapeHtml(chip)}">${escapeHtml(chip)}</button>`)
    .join('');
}

function renderSidebar() {
  if (!state.stats) return;

  // Dynasties
  const dynastyEl = document.getElementById('dynasty-list');
  const dyItems = [
    `<li ><button type="button" class="filter-item-btn ${!state.dynasty ? 'is-active' : ''}" data-dynasty="">
      <span>全部朝代</span><span class="filter-count">${state.stats.totalPrimary.toLocaleString()}</span>
    </button></li>`,
    ...state.stats.dynasties.map((d) => {
      const key = d.key || d.name;
      const active = state.dynasty === key;
      return `<li><button type="button" class="filter-item-btn ${active ? 'is-active' : ''}" data-dynasty="${escapeHtml(key)}">
        <span>${escapeHtml(d.name)}</span><span class="filter-count">${d.count.toLocaleString()}</span>
      </button></li>`;
    }),
  ];
  dynastyEl.innerHTML = dyItems.join('');

  // Collections grouped
  const groups = [
    {
      label: '经典选本',
      names: ['唐诗三百首', '宋词三百首', '水墨唐诗', '诗经', '楚辞', '花间集', '南唐二主词', '曹操诗集', '纳兰性德', '幽梦影'],
    },
    {
      label: '全集巨编',
      names: ['全唐诗', '全宋诗', '全宋词', '元曲', '御定全唐诗'],
    },
    {
      label: '经史蒙学',
      names: ['论语', '四书五经', '蒙学经典'],
    },
  ];

  const colMap = new Map(state.stats.collections.map((c) => [c.key || c.name, c]));
  const parts = [
    `<ul class="filter-list"><li><button type="button" class="filter-item-btn ${!state.collection ? 'is-active' : ''}" data-collection="">
      <span>全部典籍（去重主库）</span><span class="filter-count">${state.stats.totalPrimary.toLocaleString()}</span>
    </button></li></ul>`,
  ];

  for (const grp of groups) {
    const valid = grp.names.map((k) => colMap.get(k)).filter(Boolean);
    if (valid.length === 0) continue;
    parts.push(`<div class="collection-group-label">${escapeHtml(grp.label)}</div><ul class="filter-list">`);
    for (const c of valid) {
      const key = c.key || c.name;
      const active = state.collection === key;
      parts.push(
        `<li><button type="button" class="filter-item-btn ${active ? 'is-active' : ''}" data-collection="${escapeHtml(key)}">
          <span>${escapeHtml(c.name)}</span><span class="filter-count">${c.count.toLocaleString()}</span>
        </button></li>`
      );
    }
    parts.push(`</ul>`);
  }

  document.getElementById('collection-groups').innerHTML = parts.join('');
}

function renderAuthorDynastyOptions() {
  const select = document.getElementById('author-dynasty-select');
  if (!state.stats) return;
  const current = select.value;
  const opts = [`<option value="">全部朝代</option>`];
  for (const d of state.stats.dynasties) {
    const key = d.key || d.name;
    opts.push(`<option value="${escapeHtml(key)}">${escapeHtml(d.name)}</option>`);
  }
  select.innerHTML = opts.join('');
  select.value = current;
}

// --- Featured Poem ---
async function loadFeaturedPoem(mode = 'featured') {
  const params = new URLSearchParams({ mode, script: state.script });
  if (state.collection) params.set('collection', state.collection);
  if (state.dynasty) params.set('dynasty', state.dynasty);
  const data = await fetchJson(`/api/random?${params.toString()}`);
  state.featuredPoem = data;
  renderFeaturedCard();
}

function renderFeaturedCard() {
  const card = document.getElementById('featured-card');
  const shouldShow =
    state.view === 'search' &&
    !isCompactSearchViewport() &&
    !state.q &&
    !state.collection &&
    !state.dynasty &&
    !state.author &&
    !state.rhythmic &&
    state.page === 1 &&
    Boolean(state.featuredPoem);

  card.hidden = !shouldShow;
  if (!shouldShow) return;

  const p = state.featuredPoem.poem;
  const lines = p.paragraphs.slice(0, 6);
  const more = p.paragraphs.length > 6 ? `<p class="featured-meta">……（共 ${p.paragraphs.length} 句，点击“展开精读”查看全文）</p>` : '';
  document.getElementById('featured-body').innerHTML = `
    <div class="featured-title-row">
      <h3>${escapeHtml(p.title)}</h3>
      <span class="featured-meta">〔${escapeHtml(p.dynasty)}〕${escapeHtml(p.author)} · ${escapeHtml(p.collection)}</span>
    </div>
    <div class="featured-verses">
      ${renderVerseParagraphsHtml(lines, false)}
      ${more}
    </div>
  `;
}

// --- Search & Results ---
function renderActiveChips() {
  const wrap = document.getElementById('active-chips');
  const chips = [];
  if (state.q) {
    chips.push({ label: `关键词：${state.q}`, clear: () => { state.q = ''; document.getElementById('search-input').value = ''; } });
  }
  if (state.collection) {
    chips.push({ label: `典籍：${state.collection}`, clear: () => { state.collection = ''; } });
  }
  if (state.dynasty) {
    chips.push({ label: `朝代：${state.dynasty}`, clear: () => { state.dynasty = ''; } });
  }
  if (state.author) {
    chips.push({ label: `作者：${state.author}`, clear: () => { state.author = ''; } });
  }
  if (state.rhythmic) {
    chips.push({ label: `词牌：${state.rhythmic}`, clear: () => { state.rhythmic = ''; } });
  }

  wrap.innerHTML = chips
    .map(
      (c, i) =>
        `<span class="active-chip">${escapeHtml(c.label)} <button type="button" data-clear-chip="${i}" aria-label="移除筛选">✕</button></span>`
    )
    .join('');

  wrap.querySelectorAll('[data-clear-chip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.clearChip);
      chips[idx].clear();
      state.page = 1;
      syncSearchAndSidebar();
    });
  });
}

function renderAuthorBanner(authorBio) {
  const banner = document.getElementById('author-banner');
  if (!authorBio || !authorBio.bio) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  banner.innerHTML = `
    <h3>${escapeHtml(authorBio.name)}〔${escapeHtml(authorBio.dynasty)}〕 · 收录 ${authorBio.poemCount.toLocaleString()} 篇</h3>
    <p>${escapeHtml(authorBio.bio)}</p>
  `;
}

function renderPoemCardHtml(p, highlightTerms = []) {
  const saved = state.bookmarks.has(p.id);
  const subParts = [];
  if (p.rhythmic && p.rhythmic !== p.title) subParts.push(`词牌：${p.rhythmic}`);
  if (p.section) subParts.push(p.section);
  const subText = subParts.join(' · ');

  return `
    <article class="poem-card" data-poem-id="${p.id}" tabindex="0">
      <div class="poem-card-top">
        <h3 class="poem-card-title">${highlightText(p.title, highlightTerms)}</h3>
        <button type="button" class="star-btn ${saved ? 'is-saved' : ''}" data-bookmark-id="${p.id}" aria-label="${saved ? '取消收藏' : '收藏'}">
          ${saved ? '★' : '☆'}
        </button>
      </div>
      <div class="poem-card-meta">
        <span class="pill-badge">${escapeHtml(p.dynasty)}</span>
        <button type="button" class="author-link" data-filter-author="${escapeHtml(p.authorKey || p.author)}">
          ${highlightText(p.author, highlightTerms)}
        </button>
        <span class="pill-badge">${escapeHtml(p.collection)}</span>
        ${subText ? `<span class="meta-label">${highlightText(subText, highlightTerms)}</span>` : ''}
      </div>
      <p class="poem-card-preview">${highlightText(p.preview || p.paragraphs.join(' '), highlightTerms)}</p>
      ${
        p.tags && p.tags.length > 0
          ? `<div class="poem-card-tags">${p.tags
              .slice(0, 4)
              .map((t) => `<span class="tag-badge">${escapeHtml(t)}</span>`)
              .join('')}</div>`
          : ''
      }
    </article>
  `;
}

function renderPagination(containerId, page, pageSize, total, onPageChange) {
  const el = document.getElementById(containerId);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (totalPages <= 1) {
    el.innerHTML = '';
    return;
  }

  const btns = [];
  btns.push(`<button type="button" class="page-btn" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>上一页</button>`);

  const windowSet = new Set([1, totalPages, page - 2, page - 1, page, page + 1, page + 2]);
  const sorted = Array.from(windowSet)
    .filter((n) => n >= 1 && n <= totalPages)
    .sort((a, b) => a - b);

  let prev = 0;
  for (const n of sorted) {
    if (prev && n - prev > 1) {
      btns.push(`<span class="meta-label">…</span>`);
    }
    btns.push(
      `<button type="button" class="page-btn ${n === page ? 'is-active' : ''}" data-page="${n}">${n}</button>`
    );
    prev = n;
  }

  btns.push(`<button type="button" class="page-btn" data-page="${page + 1}" ${page >= totalPages ? 'disabled' : ''}>下一页</button>`);
  el.innerHTML = btns.join('');

  el.querySelectorAll('[data-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = Number(btn.dataset.page);
      if (target >= 1 && target <= totalPages && target !== page) {
        onPageChange(target);
      }
    });
  });
}

async function runSearch() {
  const statsEl = document.getElementById('result-stats');
  statsEl.textContent = '检索中…';
  renderActiveChips();
  const imageryRow = document.getElementById('imagery-row');
  if (imageryRow) {
    const hasActiveQuery = Boolean(state.q || state.author || state.rhythmic || state.collection || state.dynasty);
    imageryRow.classList.toggle('is-compact-hidden', hasActiveQuery);
  }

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

  const data = await fetchJson(`/api/search?${params.toString()}`);
  renderFeaturedCard();
  renderAuthorBanner(data.authorBio);

  const countLabel = data.totalCapped ? `${data.total.toLocaleString()}+` : data.total.toLocaleString();
  statsEl.textContent = `共 ${countLabel} 篇 · 耗时 ${data.elapsedMs} ms`;

  const grid = document.getElementById('poem-grid');
  if (data.items.length === 0) {
    grid.innerHTML = `<div class="empty-state">未找到符合条件的诗词。可以尝试缩短关键词、切换“全文”范围，或清除左侧分类筛选。</div>`;
  } else {
    grid.innerHTML = data.items.map((p) => renderPoemCardHtml(p, data.highlightTerms)).join('');
    bindPoemGridEvents(grid, data.items);
  }

  renderPagination('pagination', data.page, data.pageSize, data.total, (nextPage) => {
    state.page = nextPage;
    runSearch();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

function bindPoemGridEvents(container, items) {
  const byId = new Map(items.map((item) => [item.id, item]));

  container.querySelectorAll('.poem-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-bookmark-id]') || e.target.closest('[data-filter-author]')) return;
      const id = Number(card.dataset.poemId);
      openReaderById(id);
    });
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.target.closest('button')) {
        openReaderById(Number(card.dataset.poemId));
      }
    });
  });

  container.querySelectorAll('[data-filter-author]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.author = btn.dataset.filterAuthor;
      state.page = 1;
      navigateToSearch();
    });
  });

  container.querySelectorAll('[data-bookmark-id]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = Number(btn.dataset.bookmarkId);
      const poem = byId.get(id);
      toggleBookmark(id, poem);
      const saved = state.bookmarks.has(id);
      btn.classList.toggle('is-saved', saved);
      btn.textContent = saved ? '★' : '☆';
      if (state.view === 'bookmarks') renderBookmarksView();
    });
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

function navigateToSearch() {
  state.searchLoaded = true;
  switchView('search');
  syncSearchAndSidebar();
}

// --- Reader Modal ---
async function openReaderById(id) {
  const data = await fetchJson(`/api/poems/${id}?script=${state.script}`);
  openReaderWithPayload(data);
}

function openReaderWithPayload(payload) {
  state.currentReader = payload;
  renderReaderModal();
  const dialog = document.getElementById('reader-dialog');
  if (!dialog.open) {
    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }
  document.getElementById('reader-scroll-area').scrollTop = 0;
}

function updateReaderBookmarkBtn() {
  const btn = document.getElementById('reader-bookmark-btn');
  if (!state.currentReader) return;
  const saved = state.bookmarks.has(state.currentReader.poem.id);
  btn.textContent = saved ? '★ 已收藏' : '☆ 收藏';
  btn.classList.toggle('is-saved', saved);
}

function renderReaderModal() {
  if (!state.currentReader) return;
  const { poem, authorBio, relatedPoems } = state.currentReader;
  applyReaderLayout();
  updateReaderBookmarkBtn();

  const isProse =
    poem.paragraphs.some((p) => p.length > 48) ||
    ['论语', '四书五经', '幽梦影', '蒙学经典'].includes(poem.collectionKey);

  const extraParts = [];
  if (poem.prologue) {
    extraParts.push(`
      <section class="extra-block">
        <h4>导读 / 赏析</h4>
        <p>${escapeHtml(poem.prologue)}</p>
      </section>
    `);
  }
  if (poem.notes && poem.notes.length > 0) {
    extraParts.push(`
      <section class="extra-block">
        <h4>注释 / 评点</h4>
        <ul>${poem.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>
      </section>
    `);
  }
  if (authorBio && authorBio.bio) {
    extraParts.push(`
      <section class="extra-block">
        <h4>作者小传 · ${escapeHtml(authorBio.name)}</h4>
        <p>${escapeHtml(authorBio.bio)}</p>
      </section>
    `);
  }
  if (relatedPoems && relatedPoems.length > 0) {
    extraParts.push(`
      <section class="extra-block">
        <h4>${escapeHtml(poem.author)}其他作品</h4>
        <div class="related-pills">
          ${relatedPoems
            .map(
              (r) =>
                `<button type="button" class="chip-btn" data-related-id="${r.id}">${escapeHtml(r.title)}</button>`
            )
            .join('')}
        </div>
      </section>
    `);
  }

  const article = document.getElementById('reader-article');
  article.innerHTML = `
    <header class="reader-header">
      <h2 class="reader-title" id="reader-title">${escapeHtml(poem.title)}</h2>
      <div class="reader-byline">
        <span class="pill-badge">${escapeHtml(poem.dynasty)}</span>
        <button type="button" class="author-link" id="reader-author-jump">${escapeHtml(poem.author)}</button>
        <span class="pill-badge">${escapeHtml(poem.collection)}</span>
        ${poem.section ? `<span>${escapeHtml(poem.section)}</span>` : ''}
      </div>
    </header>
    <div class="reader-verses ${isProse ? 'is-prose' : ''}">
      ${renderVerseParagraphsHtml(poem.paragraphs, isProse)}
    </div>
    ${extraParts.length > 0 ? `<div class="reader-extra">${extraParts.join('')}</div>` : ''}
  `;

  document.getElementById('reader-author-jump').addEventListener('click', () => {
    document.getElementById('reader-dialog').close();
    state.author = poem.authorKey || poem.author;
    state.page = 1;
    navigateToSearch();
  });

  article.querySelectorAll('[data-related-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openReaderById(Number(btn.dataset.relatedId));
    });
  });
}

// --- Authors, Rhythmics, Bookmarks Views ---
async function loadAuthorsDirectory() {
  const params = new URLSearchParams({
    q: state.authorQuery,
    dynasty: state.authorDynasty,
    has_bio: state.authorBioOnly ? '1' : '0',
    script: state.script,
    page: String(state.authorPage),
    pageSize: '36',
  });
  const data = await fetchJson(`/api/authors?${params.toString()}`);
  document.getElementById('author-stats').textContent = `共 ${data.total.toLocaleString()} 位作者 · ${data.elapsedMs} ms`;

  const grid = document.getElementById('author-grid');
  if (data.items.length === 0) {
    grid.innerHTML = `<div class="empty-state">未找到匹配的作者。</div>`;
  } else {
    grid.innerHTML = data.items
      .map(
        (a) => `
      <article class="author-card" data-dir-author="${escapeHtml(a.nameKey)}">
        <div class="author-card-head">
          <h3>${escapeHtml(a.name)}</h3>
          <span class="pill-badge">${escapeHtml(a.dynasty)} · ${a.poemCount.toLocaleString()} 篇</span>
        </div>
        <p class="author-card-bio">${escapeHtml(a.bio || '暂未收录生平小传，点击查看其名下作品。')}</p>
      </article>`
      )
      .join('');

    grid.querySelectorAll('[data-dir-author]').forEach((card) => {
      card.addEventListener('click', () => {
        state.author = card.dataset.dirAuthor;
        state.page = 1;
        navigateToSearch();
      });
    });
  }

  renderPagination('author-pagination', data.page, data.pageSize, data.total, (nextPage) => {
    state.authorPage = nextPage;
    loadAuthorsDirectory();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

function renderRhythmics() {
  const list = state.stats?.topRhythmics || [];
  const grid = document.getElementById('rhythmic-grid');
  grid.innerHTML = list
    .map((r) => {
      const key = r.key || r.name;
      return `
      <button type="button" class="rhythmic-card" data-rhythmic="${escapeHtml(key)}">
        <span>${escapeHtml(r.name)}</span>
        <span class="filter-count">${r.count.toLocaleString()}</span>
      </button>`;
    })
    .join('');

  grid.querySelectorAll('[data-rhythmic]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.rhythmic = btn.dataset.rhythmic;
      state.page = 1;
      navigateToSearch();
    });
  });
}

function renderBookmarksView() {
  const grid = document.getElementById('bookmark-grid');
  const items = Array.from(state.bookmarks.values());
  if (items.length === 0) {
    grid.innerHTML = `<div class="empty-state">暂无收藏。阅读任意诗词时点击右上角“☆ 收藏”即可保存到本地。</div>`;
    return;
  }
  grid.innerHTML = items.map((p) => renderPoemCardHtml(p, [])).join('');
  bindPoemGridEvents(grid, items);
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.view === view);
  });

  document.getElementById('view-recommend').hidden = view !== 'recommend';
  document.getElementById('search-hero').hidden = view !== 'search';
  document.getElementById('view-search').hidden = view !== 'search';
  document.getElementById('view-authors').hidden = view !== 'authors';
  document.getElementById('view-rhythmics').hidden = view !== 'rhythmics';
  document.getElementById('view-bookmarks').hidden = view !== 'bookmarks';

  if (view === 'recommend' && !state.currentRec) loadRecommendation();
  if (view === 'authors') loadAuthorsDirectory();
  if (view === 'rhythmics') renderRhythmics();
  if (view === 'bookmarks') renderBookmarksView();
  if (view === 'search') {
    if (!state.searchLoaded) {
      state.searchLoaded = true;
      loadFeaturedPoem('featured');
      runSearch();
    } else {
      renderFeaturedCard();
    }
  }
}

// --- Event Wiring ---
function initEvents() {
  const searchInput = document.getElementById('search-input');
  const clearBtn = document.getElementById('clear-search-btn');

  searchInput.addEventListener('input', () => {
    clearBtn.hidden = !searchInput.value;
  });

  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    clearBtn.hidden = true;
    state.q = '';
    state.page = 1;
    runSearch();
    searchInput.focus();
  });

  document.getElementById('search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    state.q = searchInput.value.trim();
    state.page = 1;
    closeFilterDrawerOnMobile();
    runSearch();
  });

  document.getElementById('brand-reset').addEventListener('click', (e) => {
    e.preventDefault();
    switchView('recommend');
    loadRecommendation();
  });

  // Opening recommendation controls
  document.getElementById('rec-quick-search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const recInput = document.getElementById('rec-quick-search-input');
    const q = recInput.value.trim();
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

  document.querySelectorAll('[data-rec-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.layout = btn.dataset.recLayout;
      savePrefs();
      applyReaderLayout();
    });
  });

  document.getElementById('btn-next-recommend').addEventListener('click', () => {
    loadRecommendation();
  });

  document.getElementById('rec-bookmark-btn').addEventListener('click', () => {
    if (!state.currentRec) return;
    toggleBookmark(state.currentRec.poem.id, state.currentRec.poem);
  });

  document.getElementById('rec-copy-btn').addEventListener('click', async () => {
    if (!state.currentRec) return;
    const p = state.currentRec.poem;
    const text = `${p.title}\n〔${p.dynasty}〕${p.author}\n\n${p.paragraphs.join('\n')}`;
    await copyPoemText(text);
  });

  document.getElementById('rec-author-works-btn').addEventListener('click', () => {
    if (!state.currentRec) return;
    const p = state.currentRec.poem;
    state.author = p.authorKey || p.author;
    state.page = 1;
    state.searchLoaded = true;
    switchView('search');
    syncSearchAndSidebar();
  });

  document.getElementById('rec-enter-search-btn').addEventListener('click', () => {
    switchView('search');
  });

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  document.querySelectorAll('[data-script]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (state.script === btn.dataset.script) return;
      state.script = btn.dataset.script;
      savePrefs();
      applyScriptButtons();
      await loadStats();
      if (state.currentRec) await loadSpecificIntoRecommend(state.currentRec.poem.id);
      if (state.featuredPoem) await loadFeaturedPoem('featured');
      if (state.view === 'search') await runSearch();
      if (state.view === 'authors') await loadAuthorsDirectory();
      if (state.currentReader && document.getElementById('reader-dialog').open) {
        await openReaderById(state.currentReader.poem.id);
      }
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
      if (state.q) {
        state.page = 1;
        runSearch();
      }
    });
  });

  document.getElementById('include-editions-toggle').addEventListener('change', (e) => {
    state.includeEditions = e.target.checked;
    state.page = 1;
    runSearch();
  });

  document.getElementById('imagery-chips').addEventListener('click', (e) => {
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

  const filterDrawer = document.getElementById('filter-drawer');
  if (filterDrawer) {
    filterDrawer.addEventListener('toggle', () => {
      updateFilterDrawerBadge();
    });
  }
  if (mobileFilterMq) {
    const onViewportChange = () => {
      syncFilterDrawerForViewport();
      renderFeaturedCard();
    };
    if (typeof mobileFilterMq.addEventListener === 'function') {
      mobileFilterMq.addEventListener('change', onViewportChange);
    } else if (typeof mobileFilterMq.addListener === 'function') {
      mobileFilterMq.addListener(onViewportChange);
    }
  }

  document.getElementById('dynasty-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-dynasty]');
    if (!btn) return;
    state.dynasty = btn.dataset.dynasty;
    state.page = 1;
    closeFilterDrawerOnMobile();
    syncSearchAndSidebar();
    loadFeaturedPoem('featured');
  });

  document.getElementById('collection-groups').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-collection]');
    if (!btn) return;
    state.collection = btn.dataset.collection;
    state.page = 1;
    closeFilterDrawerOnMobile();
    syncSearchAndSidebar();
    loadFeaturedPoem('featured');
  });

  document.getElementById('btn-random-featured').addEventListener('click', async () => {
    closeFilterDrawerOnMobile();
    const data = await fetchJson(`/api/random?mode=featured&script=${state.script}`);
    openReaderWithPayload(data);
  });

  document.getElementById('btn-random-all').addEventListener('click', async () => {
    closeFilterDrawerOnMobile();
    const data = await fetchJson(`/api/random?mode=all&script=${state.script}`);
    openReaderWithPayload(data);
  });

  document.getElementById('btn-refresh-featured').addEventListener('click', () => loadFeaturedPoem('featured'));
  document.getElementById('btn-open-featured').addEventListener('click', () => {
    if (state.featuredPoem) openReaderWithPayload(state.featuredPoem);
  });

  // Author directory controls
  let authorTimer = null;
  document.getElementById('author-filter-input').addEventListener('input', (e) => {
    state.authorQuery = e.target.value.trim();
    state.authorPage = 1;
    clearTimeout(authorTimer);
    authorTimer = setTimeout(loadAuthorsDirectory, 180);
  });

  document.getElementById('author-dynasty-select').addEventListener('change', (e) => {
    state.authorDynasty = e.target.value;
    state.authorPage = 1;
    loadAuthorsDirectory();
  });

  document.getElementById('author-bio-only').addEventListener('change', (e) => {
    state.authorBioOnly = e.target.checked;
    state.authorPage = 1;
    loadAuthorsDirectory();
  });

  document.getElementById('btn-clear-bookmarks').addEventListener('click', () => {
    if (state.bookmarks.size === 0) return;
    state.bookmarks.clear();
    saveBookmarks();
    renderBookmarksView();
    showToast('已清空本地收藏');
  });

  // Reader dialog controls
  const dialog = document.getElementById('reader-dialog');
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  document.getElementById('reader-close-btn').addEventListener('click', () => dialog.close());

  document.querySelectorAll('[data-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.layout = btn.dataset.layout;
      savePrefs();
      applyReaderLayout();
    });
  });

  document.getElementById('font-dec-btn').addEventListener('click', () => {
    state.fontScale = Math.max(0.95, Number((state.fontScale - 0.1).toFixed(2)));
    savePrefs();
    applyReaderLayout();
  });
  document.getElementById('font-reset-btn').addEventListener('click', () => {
    state.fontScale = 1.25;
    savePrefs();
    applyReaderLayout();
  });
  document.getElementById('font-inc-btn').addEventListener('click', () => {
    state.fontScale = Math.min(1.8, Number((state.fontScale + 0.1).toFixed(2)));
    savePrefs();
    applyReaderLayout();
  });

  document.getElementById('reader-bookmark-btn').addEventListener('click', () => {
    if (!state.currentReader) return;
    toggleBookmark(state.currentReader.poem.id, state.currentReader.poem);
    if (state.view === 'search') runSearch();
    if (state.view === 'bookmarks') renderBookmarksView();
  });

  document.getElementById('reader-copy-btn').addEventListener('click', async () => {
    if (!state.currentReader) return;
    const p = state.currentReader.poem;
    const text = `${p.title}\n〔${p.dynasty}〕${p.author}\n\n${p.paragraphs.join('\n')}`;
    await copyPoemText(text);
  });

  // Keyboard "/" to focus search, "r" to refresh recommendation
  document.addEventListener('keydown', (e) => {
    if (dialog.open) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === '/') {
      e.preventDefault();
      if (state.view === 'recommend') {
        document.getElementById('rec-quick-search-input').focus();
      } else {
        switchView('search');
        searchInput.focus();
      }
    } else if ((e.key === 'r' || e.key === 'R') && state.view === 'recommend' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      loadRecommendation();
    }
  });
}

async function bootstrap() {
  window.__handleAndroidBack = () => {
    const dialog = document.getElementById('reader-dialog');
    if (dialog && dialog.open) {
      dialog.close();
      return true;
    }
    if (state.view !== 'recommend') {
      switchView('recommend');
      return true;
    }
    return false;
  };

  loadPrefs();
  applyTheme();
  applyScriptButtons();
  applyReaderLayout();
  applyRecControls();
  syncFilterDrawerForViewport();
  saveBookmarks();
  initEvents();

  await Promise.all([loadStats(), loadRecommendation()]);
}

bootstrap().catch((err) => {
  console.error(err);
  const recArticle = document.getElementById('rec-article');
  if (recArticle) recArticle.innerHTML = '<p class="rec-loading">加载失败，请确认本地数据库已构建并启动服务。</p>';
  document.getElementById('result-stats').textContent = '加载失败，请确认本地数据库已构建并启动服务。';
});
