import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { toSimp, toTrad, buildFtsQuery } from './scripts/text-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_DB_PATH = path.join(__dirname, 'data', 'poetry.db');
const APP_VERSION = '1.0.7';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const SHI_FEATURED_COLS = ['唐诗三百首', '水墨唐诗', '曹操诗集', '诗经'];
const CI_CORE_COLS = ['宋词三百首', '南唐二主词', '纳兰性德'];
const ANTHOLOGY_COLS = [
  '唐诗三百首', '宋词三百首', '水墨唐诗', '诗经', '楚辞',
  '花间集', '南唐二主词', '纳兰性德', '曹操诗集', '幽梦影',
];
const CI_SET = new Set(['宋词三百首', '全宋词', '南唐二主词', '花间集']);

function parseJsonArray(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(typeof data === 'string' ? data : JSON.stringify(data));
}

function escapeLikePattern(str) {
  return String(str || '').replace(/[\\%_]/g, '\\$&');
}

function dedupBioText(raw) {
  if (!raw) return '';
  const parts = String(raw)
    .split(/(?<=[。！？；）」』》])\s+|\s{2,}|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const p of parts) {
    const norm = p.replace(/[《》「」『』\s]/g, '');
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(p);
    }
  }
  return out.join('\n');
}

function formatPoemRow(row, script = 'simp') {
  const paragraphs = parseJsonArray(row.paragraphs_s);
  const notes = parseJsonArray(row.notes_s);
  const tags = parseJsonArray(row.tags_s);
  const isTrad = script === 'trad';
  const cvt = (s) => (isTrad && s ? toTrad(s) : s || '');

  return {
    id: row.id,
    collection: cvt(row.collection),
    collectionKey: row.collection,
    dynasty: cvt(row.dynasty),
    dynastyKey: row.dynasty,
    title: cvt(row.title_s),
    author: cvt(row.author_s),
    authorKey: row.author_s,
    rhythmic: cvt(row.rhythmic_s),
    rhythmicKey: row.rhythmic_s,
    section: cvt(row.section_s),
    paragraphs: isTrad ? paragraphs.map(toTrad) : paragraphs,
    notes: isTrad ? notes.map(toTrad) : notes,
    prologue: cvt(row.prologue_s),
    tags: isTrad ? tags.map(toTrad) : tags,
    preview: cvt(row.preview_s),
    isDuplicateEdition: Boolean(row.is_duplicate_edition),
  };
}

function formatOverview(overview, script = 'simp') {
  if (script !== 'trad') return overview;
  return {
    ...overview,
    collections: overview.collections.map((c) => ({ ...c, key: c.name, name: toTrad(c.name) })),
    dynasties: overview.dynasties.map((d) => ({ ...d, key: d.name, name: toTrad(d.name) })),
    topAuthors: overview.topAuthors.map((a) => ({
      ...a,
      key: a.name,
      name: toTrad(a.name),
      dynasty: toTrad(a.dynasty),
    })),
    topRhythmics: overview.topRhythmics.map((r) => ({ ...r, key: r.name, name: toTrad(r.name) })),
    imageryChips: overview.imageryChips.map(toTrad),
  };
}

export function createPoetryServer(dbPath = DEFAULT_DB_PATH) {
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Database not found at ${dbPath}. Run "npm run build-db" first.`);
  }

  const db = new DatabaseSync(dbPath, { readOnly: true });
  const overviewRaw = db.prepare("SELECT value FROM meta_stats WHERE key = 'overview'").get();
  const overviewJsonSimp = overviewRaw ? overviewRaw.value : '{}';
  const overview = overviewRaw
    ? JSON.parse(overviewJsonSimp)
    : {
        totalAll: 0,
        totalPrimary: 0,
        totalAuthors: 0,
        maxPoemId: 0,
        collections: [],
        dynasties: [],
        topAuthors: [],
        topRhythmics: [],
        imageryChips: [],
      };

  const collectionCountMap = new Map(overview.collections.map((c) => [c.name, c.count]));
  const dynastyCountMap = new Map(overview.dynasties.map((d) => [d.name, d.count]));

  // Lazy prepared statements & O(log N) B-tree index min/max range cache (0 startup scans)
  let stmts = null;
  const rangeCache = new Map();
  const staticCache = new Map();

  function getStmts() {
    if (!stmts) {
      stmts = {
        byId: db.prepare('SELECT * FROM poems WHERE id = ?'),
        colBounds: db.prepare(
          'SELECT (SELECT MIN(id) FROM poems WHERE collection = ?) AS minId, (SELECT MAX(id) FROM poems WHERE collection = ?) AS maxId'
        ),
        colProbe: db.prepare('SELECT * FROM poems WHERE collection = ? AND id >= ? LIMIT 1'),
        dedupProbe: db.prepare('SELECT * FROM poems WHERE id >= ? AND is_duplicate_edition = 0 LIMIT 1'),
        dedupFirst: db.prepare('SELECT * FROM poems WHERE is_duplicate_edition = 0 LIMIT 1'),
        shuimoPrologue: db.prepare(
          "SELECT prologue_s FROM poems WHERE collection = '水墨唐诗' AND author_s = ? AND title_s = ? AND prologue_s != '' LIMIT 1"
        ),
        authorBios: db.prepare(
          'SELECT name_s, dynasty, bio_s, poem_count FROM authors WHERE name_s = ? ORDER BY poem_count DESC LIMIT 5'
        ),
        relatedPoems: db.prepare(
          'SELECT id, title_s, author_s, dynasty, collection, rhythmic_s, preview_s FROM poems WHERE author_s = ? AND is_duplicate_edition = 0 AND id != ? LIMIT 6'
        ),
      };
    }
    return stmts;
  }

  function getCollectionRange(col) {
    if (rangeCache.has(col)) return rangeCache.get(col);
    const r = getStmts().colBounds.get(col, col);
    const val = r && r.minId != null && r.maxId != null ? { minId: r.minId, maxId: r.maxId, span: r.maxId - r.minId + 1 } : null;
    rangeCache.set(col, val);
    return val;
  }

  function pickFromCollections(cols, excludeSet, maxLen = 2400, predicate = null) {
    const ranges = cols.map(getCollectionRange).filter((r) => r && r.span > 0);
    if (ranges.length === 0) return null;
    const totalSpan = ranges.reduce((acc, r) => acc + r.span, 0);
    const s = getStmts();

    for (let attempt = 0; attempt < 16; attempt++) {
      let ticket = Math.floor(Math.random() * totalSpan);
      let targetId = ranges[0].minId;
      for (const r of ranges) {
        if (ticket < r.span) {
          targetId = r.minId + ticket;
          break;
        }
        ticket -= r.span;
      }
      if (excludeSet && excludeSet.has(targetId) && attempt < 12) continue;
      const row = s.byId.get(targetId);
      if (!row) continue;
      if (predicate && !predicate(row) && attempt < 15) continue;
      if (!maxLen || row.paragraphs_s.length <= maxLen || attempt === 15) {
        return row;
      }
    }
    return null;
  }

  function pickFromLargeCollection(colName, excludeSet) {
    const range = getCollectionRange(colName);
    if (!range) return null;
    const s = getStmts();
    for (let attempt = 0; attempt < 5; attempt++) {
      const probe = range.minId + Math.floor(Math.random() * range.span);
      const row = s.colProbe.get(colName, probe);
      if (row && (!excludeSet.has(row.id) || attempt === 4)) return row;
    }
    return null;
  }

  function getAuthorBios(authorSimp, preferredDynasty, script) {
    if (!authorSimp || authorSimp === '佚名' || authorSimp === '无名氏') return [];
    const rows = getStmts().authorBios.all(authorSimp);
    rows.sort((a, b) => {
      if (a.dynasty === preferredDynasty && b.dynasty !== preferredDynasty) return -1;
      if (b.dynasty === preferredDynasty && a.dynasty !== preferredDynasty) return 1;
      return b.poem_count - a.poem_count;
    });
    const isTrad = script === 'trad';
    return rows.map((r) => {
      const cleanBio = dedupBioText(r.bio_s);
      return {
        name: isTrad ? toTrad(r.name_s) : r.name_s,
        nameKey: r.name_s,
        dynasty: isTrad ? toTrad(r.dynasty) : r.dynasty,
        bio: isTrad ? toTrad(cleanBio) : cleanBio,
        poemCount: r.poem_count,
      };
    });
  }

  function buildPoemDetailPayload(poemRow, script) {
    const s = getStmts();
    const poem = formatPoemRow(poemRow, script);
    if (!poem.prologue && poemRow.collection === '唐诗三百首') {
      const extra = s.shuimoPrologue.get(poemRow.author_s, poemRow.title_s);
      if (extra?.prologue_s) {
        poem.prologue = script === 'trad' ? toTrad(extra.prologue_s) : extra.prologue_s;
      }
    }
    const authorBios = getAuthorBios(poemRow.author_s, poemRow.dynasty, script);
    const relatedRows =
      poemRow.author_s && poemRow.author_s !== '佚名' && poemRow.author_s !== '无名氏'
        ? s.relatedPoems.all(poemRow.author_s, poemRow.id)
        : [];
    const isTrad = script === 'trad';
    return {
      poem,
      authorBio: authorBios.find((b) => b.bio) || authorBios[0] || null,
      relatedPoems: relatedRows.map((r) => ({
        id: r.id,
        title: isTrad ? toTrad(r.title_s) : r.title_s,
        author: isTrad ? toTrad(r.author_s) : r.author_s,
        dynasty: isTrad ? toTrad(r.dynasty) : r.dynasty,
        collection: isTrad ? toTrad(r.collection) : r.collection,
        rhythmic: isTrad ? toTrad(r.rhythmic_s) : r.rhythmic_s,
        preview: isTrad ? toTrad(r.preview_s) : r.preview_s,
      })),
    };
  }

  function buildRecommendation(genre = 'any', pool = 'featured', excludeSet = new Set(), script = 'simp') {
    const pickedGenre = genre === 'any' ? (Math.random() < 0.5 ? 'shi' : 'ci') : genre;
    let row = null;
    if (pool === 'all') {
      row =
        pickedGenre === 'shi'
          ? pickFromLargeCollection(Math.random() < 0.5 ? '全唐诗' : '全宋诗', excludeSet)
          : pickFromLargeCollection('全宋词', excludeSet);
    } else if (pickedGenre === 'shi') {
      row = pickFromCollections(SHI_FEATURED_COLS, excludeSet, 2400);
    } else {
      const useHuajian = Math.random() < 0.25;
      const isCiRow = (r) => Boolean(r.rhythmic_s) || r.collection !== '纳兰性德';
      row =
        pickFromCollections(useHuajian ? ['花间集'] : CI_CORE_COLS, excludeSet, 2400, isCiRow) ||
        pickFromCollections(['宋词三百首', '南唐二主词'], excludeSet, 2400);
    }
    if (!row) row = pickFromCollections(ANTHOLOGY_COLS, excludeSet, 0);
    if (!row) return null;

    const isCi = pickedGenre === 'ci' || Boolean(row.rhythmic_s) || CI_SET.has(row.collection);
    return {
      ...buildPoemDetailPayload(row, script),
      genre: isCi ? 'ci' : 'shi',
      genreLabel: script === 'trad' ? (isCi ? '詞' : '詩') : isCi ? '词' : '诗',
      pool,
    };
  }

  function serveIndexWithBoot(res) {
    let htmlTpl = staticCache.get('index.html');
    if (!htmlTpl) {
      htmlTpl = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
      staticCache.set('index.html', htmlTpl);
    }
    const rec = buildRecommendation('any', 'featured', new Set(), 'simp');
    const bootJson = JSON.stringify({ version: APP_VERSION, stats: overview, rec }).replace(/</g, '\\u003c');
    const hydrated = htmlTpl.replace('</head>', () => `<script>window.__BOOT__=${bootJson};</script></head>`);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(hydrated);
  }

  const server = http.createServer((req, res) => {
    const startNs = performance.now();
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(url.pathname);
      if (pathname.includes('\0')) {
        return sendJson(res, 400, { error: 'Invalid path' });
      }
      const script = url.searchParams.get('script') === 'trad' ? 'trad' : 'simp';
      if (pathname === '/' || pathname === '/index.html') {
        return serveIndexWithBoot(res);
      }

      if (pathname === '/api/stats') {
        return sendJson(res, 200, script === 'trad' ? formatOverview(overview, 'trad') : overviewJsonSimp);
      }

      if (pathname === '/api/recommend') {
        const g = url.searchParams.get('genre');
        const genre = g === 'shi' || g === 'ci' ? g : 'any';
        const pool = url.searchParams.get('pool') === 'all' ? 'all' : 'featured';
        const excludeSet = new Set(
          (url.searchParams.get('exclude') || '')
            .split(',')
            .map((s) => Number.parseInt(s.trim(), 10))
            .filter((n) => Number.isInteger(n) && n > 0)
            .slice(0, 40)
        );
        const payload = buildRecommendation(genre, pool, excludeSet, script);
        return payload ? sendJson(res, 200, payload) : sendJson(res, 404, { error: 'No recommendation available' });
      }

      if (pathname === '/api/search') {
        const q = (url.searchParams.get('q') || '').trim();
        const scope = url.searchParams.get('scope') || 'all';
        const collection = toSimp((url.searchParams.get('collection') || '').trim());
        const dynasty = toSimp((url.searchParams.get('dynasty') || '').trim());
        const author = toSimp((url.searchParams.get('author') || '').trim());
        const rhythmic = toSimp((url.searchParams.get('rhythmic') || '').trim());
        const includeEditions = url.searchParams.get('include_editions') === '1';
        const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const pageSize = Math.min(50, Math.max(1, Number.parseInt(url.searchParams.get('pageSize') || '20', 10) || 20));
        const offset = (page - 1) * pageSize;

        const dedupOnly = !collection && !includeEditions;
        const conditions = [];
        const params = [];
        if (dedupOnly) conditions.push('p.is_duplicate_edition = 0');
        if (collection) { conditions.push('p.collection = ?'); params.push(collection); }
        if (dynasty) { conditions.push('p.dynasty = ?'); params.push(dynasty); }
        if (author) { conditions.push('p.author_s = ?'); params.push(author); }
        if (rhythmic) { conditions.push('p.rhythmic_s = ?'); params.push(rhythmic); }

        let rows = [];
        let total = 0;
        let totalCapped = false;
        let highlightTerms = [];

        if (q) {
          const { matchExpr, termsSimp, isSingleChar } = buildFtsQuery(q, scope);
          if (!matchExpr) {
            return sendJson(res, 200, {
              items: [],
              total: 0,
              totalCapped: false,
              page,
              pageSize,
              highlightTerms: [],
              authorBio: null,
              elapsedMs: Number((performance.now() - startNs).toFixed(1)),
            });
          }
          highlightTerms = script === 'trad' ? termsSimp.map(toTrad) : termsSimp;
          const whereClause = ['poems_fts MATCH ?', ...conditions].join(' AND ');
          const ftsParams = [matchExpr, ...params];
          const orderClause = isSingleChar ? '' : 'ORDER BY bm25(poems_fts, 10.0, 8.0, 6.0, 1.0)';

          rows = db
            .prepare(`SELECT p.* FROM poems_fts JOIN poems p ON p.id = poems_fts.rowid WHERE ${whereClause} ${orderClause} LIMIT ? OFFSET ?`)
            .all(...ftsParams, pageSize, offset);

          const rawCount = db
            .prepare(`SELECT COUNT(*) AS c FROM (SELECT 1 FROM poems_fts JOIN poems p ON p.id = poems_fts.rowid WHERE ${whereClause} LIMIT 10001)`)
            .get(...ftsParams).c;
          total = Math.min(10000, rawCount);
          totalCapped = rawCount > 10000;
        } else {
          const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
          rows = db.prepare(`SELECT p.* FROM poems p ${whereSql} ORDER BY p.id ASC LIMIT ? OFFSET ?`).all(...params, pageSize, offset);

          if (!collection && !dynasty && !author && !rhythmic) {
            total = dedupOnly ? overview.totalPrimary : overview.totalAll;
          } else if (collection && !dynasty && !author && !rhythmic && collectionCountMap.has(collection)) {
            total = collectionCountMap.get(collection);
          } else if (!collection && dynasty && !author && !rhythmic && dedupOnly && dynastyCountMap.has(dynasty)) {
            total = dynastyCountMap.get(dynasty);
          } else {
            total = db.prepare(`SELECT COUNT(*) AS c FROM poems p ${whereSql}`).get(...params).c;
          }
        }

        const bios = author ? getAuthorBios(author, dynasty, script) : [];
        return sendJson(res, 200, {
          items: rows.map((r) => formatPoemRow(r, script)),
          total,
          totalCapped,
          page,
          pageSize,
          highlightTerms,
          authorBio: bios.find((b) => b.bio) || bios[0] || null,
          elapsedMs: Number((performance.now() - startNs).toFixed(1)),
        });
      }

      const poemMatch = pathname.match(/^\/api\/poems\/(\d+)$/);
      if (poemMatch) {
        const row = getStmts().byId.get(Number.parseInt(poemMatch[1], 10));
        return row ? sendJson(res, 200, buildPoemDetailPayload(row, script)) : sendJson(res, 404, { error: 'Poem not found' });
      }

      if (pathname === '/api/random') {
        const mode = url.searchParams.get('mode') || 'featured';
        const collection = toSimp((url.searchParams.get('collection') || '').trim());
        const dynasty = toSimp((url.searchParams.get('dynasty') || '').trim());
        const s = getStmts();
        let row = null;

        if (collection && !dynasty) {
          row = pickFromCollections([collection], null, 0);
        } else if (collection || dynasty) {
          const conds = [];
          const params = [];
          if (!collection) conds.push('is_duplicate_edition = 0');
          if (collection) { conds.push('collection = ?'); params.push(collection); }
          if (dynasty) { conds.push('dynasty = ?'); params.push(dynasty); }
          const whereSql = conds.join(' AND ');
          const cnt = db.prepare(`SELECT COUNT(*) AS c FROM poems WHERE ${whereSql}`).get(...params).c;
          if (cnt > 0) {
            const off = Math.floor(Math.random() * Math.min(cnt, 50000));
            row = db.prepare(`SELECT * FROM poems WHERE ${whereSql} LIMIT 1 OFFSET ?`).get(...params, off);
          }
        } else if (mode !== 'all') {
          row = pickFromCollections(ANTHOLOGY_COLS, null, 0);
        }

        if (!row && overview.maxPoemId > 0) {
          const probe = Math.floor(Math.random() * overview.maxPoemId) + 1;
          row = s.dedupProbe.get(probe) || s.dedupFirst.get();
        }
        return row ? sendJson(res, 200, buildPoemDetailPayload(row, script)) : sendJson(res, 404, { error: 'No poems available' });
      }

      if (pathname === '/api/authors') {
        const q = toSimp((url.searchParams.get('q') || '').trim());
        const dynasty = toSimp((url.searchParams.get('dynasty') || '').trim());
        const hasBioOnly = url.searchParams.get('has_bio') === '1';
        const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const pageSize = Math.min(60, Math.max(1, Number.parseInt(url.searchParams.get('pageSize') || '36', 10) || 36));
        const offset = (page - 1) * pageSize;

        const conds = ['poem_count > 0'];
        const params = [];
        if (q) { conds.push("name_s LIKE ? ESCAPE '\\'"); params.push(`%${escapeLikePattern(q)}%`); }
        if (dynasty) { conds.push('dynasty = ?'); params.push(dynasty); }
        if (hasBioOnly) conds.push("bio_s != ''");

        const whereSql = conds.join(' AND ');
        const rows = db
          .prepare(`SELECT name_s, dynasty, bio_s, poem_count FROM authors WHERE ${whereSql} ORDER BY poem_count DESC LIMIT ? OFFSET ?`)
          .all(...params, pageSize, offset);
        const total = db.prepare(`SELECT COUNT(*) AS c FROM authors WHERE ${whereSql}`).get(...params).c;
        const isTrad = script === 'trad';

        return sendJson(res, 200, {
          items: rows.map((r) => {
            const cleanBio = dedupBioText(r.bio_s);
            return {
              name: isTrad ? toTrad(r.name_s) : r.name_s,
              nameKey: r.name_s,
              dynasty: isTrad ? toTrad(r.dynasty) : r.dynasty,
              dynastyKey: r.dynasty,
              bio: isTrad ? toTrad(cleanBio) : cleanBio,
              poemCount: r.poem_count,
            };
          }),
          total,
          page,
          pageSize,
          elapsedMs: Number((performance.now() - startNs).toFixed(1)),
        });
      }

      const targetRel = pathname.replace(/^\/+/, '');
      const resolved = path.resolve(PUBLIC_DIR, targetRel);
      if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }

      let cachedBuf = staticCache.get(resolved);
      if (!cachedBuf && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        cachedBuf = fs.readFileSync(resolved);
        if (cachedBuf.length <= 512 * 1024) staticCache.set(resolved, cachedBuf);
      }
      if (cachedBuf) {
        const ext = path.extname(resolved).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        return res.end(cachedBuf);
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (err) {
      if (err instanceof URIError || err?.code === 'ERR_INVALID_URL') {
        return sendJson(res, 400, { error: 'Bad Request: malformed URL' });
      }
      console.error('Request error:', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal Server Error' });
    }
  });

  server.on('close', () => {
    try {
      db.close();
    } catch {
      // Ignore close errors
    }
  });

  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT) || 3456;
  const server = createPoetryServer(DEFAULT_DB_PATH);
  server.listen(port, '127.0.0.1', () => {
    console.log(`中华古典诗词全库已启动: http://127.0.0.1:${port}`);
  });
}
