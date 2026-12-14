import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { toSimp, toTrad, buildFtsQuery } from './scripts/text-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_DB_PATH = path.join(__dirname, 'data', 'poetry.db');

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
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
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
    paragraphs: isTrad ? paragraphs.map((p) => toTrad(p)) : paragraphs,
    notes: isTrad ? notes.map((n) => toTrad(n)) : notes,
    prologue: cvt(row.prologue_s),
    tags: isTrad ? tags.map((t) => toTrad(t)) : tags,
    preview: cvt(row.preview_s),
    isDuplicateEdition: Boolean(row.is_duplicate_edition),
  };
}

function formatOverview(overview, script = 'simp') {
  if (script !== 'trad') return overview;
  return {
    ...overview,
    collections: overview.collections.map((c) => ({
      ...c,
      key: c.name,
      name: toTrad(c.name),
    })),
    dynasties: overview.dynasties.map((d) => ({
      ...d,
      key: d.name,
      name: toTrad(d.name),
    })),
    topAuthors: overview.topAuthors.map((a) => ({
      ...a,
      key: a.name,
      name: toTrad(a.name),
      dynasty: toTrad(a.dynasty),
    })),
    topRhythmics: overview.topRhythmics.map((r) => ({
      ...r,
      key: r.name,
      name: toTrad(r.name),
    })),
    imageryChips: overview.imageryChips.map((chip) => toTrad(chip)),
  };
}

export function createPoetryServer(dbPath = DEFAULT_DB_PATH) {
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Database not found at ${dbPath}. Run "npm run build-db" first.`);
  }

  const db = new DatabaseSync(dbPath, { readOnly: true });
  const overviewRaw = db.prepare("SELECT value FROM meta_stats WHERE key = 'overview'").get();
  const anthologyRaw = db.prepare("SELECT value FROM meta_stats WHERE key = 'anthology_ids'").get();

  const overview = overviewRaw ? JSON.parse(overviewRaw.value) : {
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
  const anthologyIds = anthologyRaw ? JSON.parse(anthologyRaw.value) : [];

  const shiFeaturedIds = db
    .prepare(
      `SELECT id FROM poems
       WHERE collection IN ('唐诗三百首', '水墨唐诗', '曹操诗集', '诗经')
         AND LENGTH(paragraphs_s) <= 2400`
    )
    .all()
    .map((r) => r.id);

  const ciCoreIds = db
    .prepare(
      `SELECT id FROM poems
       WHERE collection IN ('宋词三百首', '南唐二主词', '纳兰性德')
         AND LENGTH(paragraphs_s) <= 2400`
    )
    .all()
    .map((r) => r.id);

  const ciHuajianIds = db
    .prepare(
      `SELECT id FROM poems
       WHERE collection = '花间集'
         AND LENGTH(paragraphs_s) <= 2400`
    )
    .all()
    .map((r) => r.id);

  const collectionRanges = new Map(
    db
      .prepare(
        `SELECT collection, MIN(id) AS minId, MAX(id) AS maxId
         FROM poems
         WHERE collection IN ('全唐诗', '全宋诗', '全宋词')
         GROUP BY collection`
      )
      .all()
      .map((r) => [r.collection, { minId: r.minId, maxId: r.maxId }])
  );

  const collectionCountMap = new Map(overview.collections.map((c) => [c.name, c.count]));
  const dynastyCountMap = new Map(overview.dynasties.map((d) => [d.name, d.count]));

  const getPoemByIdStmt = db.prepare('SELECT * FROM poems WHERE id = ?');
  const getShuimoPrologueStmt = db.prepare(
    `SELECT prologue_s FROM poems
     WHERE collection = '水墨唐诗' AND author_s = ? AND title_s = ? AND prologue_s != ''
     LIMIT 1`
  );
  const getRangeProbeStmt = db.prepare('SELECT * FROM poems WHERE collection = ? AND id >= ? LIMIT 1');
  const getAuthorBiosStmt = db.prepare(
    'SELECT name_s, dynasty, bio_s, poem_count FROM authors WHERE name_s = ? ORDER BY poem_count DESC LIMIT 5'
  );
  const getRelatedPoemsStmt = db.prepare(
    `SELECT id, title_s, author_s, dynasty, collection, rhythmic_s, preview_s
     FROM poems
     WHERE author_s = ? AND is_duplicate_edition = 0 AND id != ?
     LIMIT 6`
  );

  function getAuthorBios(authorSimp, preferredDynasty, script) {
    if (!authorSimp || authorSimp === '佚名' || authorSimp === '无名氏') return [];
    const rows = getAuthorBiosStmt.all(authorSimp);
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
    const poem = formatPoemRow(poemRow, script);
    if (!poem.prologue) {
      const extra = getShuimoPrologueStmt.get(poemRow.author_s, poemRow.title_s);
      if (extra?.prologue_s) {
        poem.prologue = script === 'trad' ? toTrad(extra.prologue_s) : extra.prologue_s;
      }
    }
    const authorBios = getAuthorBios(poemRow.author_s, poemRow.dynasty, script);
    const relatedRows =
      poemRow.author_s && poemRow.author_s !== '佚名' && poemRow.author_s !== '无名氏'
        ? getRelatedPoemsStmt.all(poemRow.author_s, poemRow.id)
        : [];
    const isTrad = script === 'trad';
    const relatedPoems = relatedRows.map((r) => ({
      id: r.id,
      title: isTrad ? toTrad(r.title_s) : r.title_s,
      author: isTrad ? toTrad(r.author_s) : r.author_s,
      dynasty: isTrad ? toTrad(r.dynasty) : r.dynasty,
      collection: isTrad ? toTrad(r.collection) : r.collection,
      rhythmic: isTrad ? toTrad(r.rhythmic_s) : r.rhythmic_s,
      preview: isTrad ? toTrad(r.preview_s) : r.preview_s,
    }));
    return {
      poem,
      authorBio: authorBios.find((b) => b.bio) || authorBios[0] || null,
      relatedPoems,
    };
  }

  const server = http.createServer((req, res) => {
    const startNs = performance.now();
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);
    const script = url.searchParams.get('script') === 'trad' ? 'trad' : 'simp';

    try {
      if (pathname === '/api/stats') {
        return sendJson(res, 200, formatOverview(overview, script));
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

        if (dedupOnly) {
          conditions.push('p.is_duplicate_edition = 0');
        }
        if (collection) {
          conditions.push('p.collection = ?');
          params.push(collection);
        }
        if (dynasty) {
          conditions.push('p.dynasty = ?');
          params.push(dynasty);
        }
        if (author) {
          conditions.push('p.author_s = ?');
          params.push(author);
        }
        if (rhythmic) {
          conditions.push('p.rhythmic_s = ?');
          params.push(rhythmic);
        }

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
          highlightTerms = script === 'trad' ? termsSimp.map((t) => toTrad(t)) : termsSimp;
          const whereClause = [`poems_fts MATCH ?`, ...conditions].join(' AND ');
          const ftsParams = [matchExpr, ...params];

          const orderClause = isSingleChar
            ? ''
            : 'ORDER BY bm25(poems_fts, 10.0, 8.0, 6.0, 1.0)';

          const sql = `
            SELECT p.*
            FROM poems_fts
            JOIN poems p ON p.id = poems_fts.rowid
            WHERE ${whereClause}
            ${orderClause}
            LIMIT ? OFFSET ?
          `;
          rows = db.prepare(sql).all(...ftsParams, pageSize, offset);

          const countSql = `
            SELECT COUNT(*) AS c FROM (
              SELECT 1
              FROM poems_fts
              JOIN poems p ON p.id = poems_fts.rowid
              WHERE ${whereClause}
              LIMIT 10001
            )
          `;
          const rawCount = db.prepare(countSql).get(...ftsParams).c;
          if (rawCount > 10000) {
            total = 10000;
            totalCapped = true;
          } else {
            total = rawCount;
          }
        } else {
          const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
          const sql = `SELECT p.* FROM poems p ${whereSql} ORDER BY p.id ASC LIMIT ? OFFSET ?`;
          rows = db.prepare(sql).all(...params, pageSize, offset);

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

        let authorBio = null;
        if (author) {
          const bios = getAuthorBios(author, dynasty, script);
          authorBio = bios.find((b) => b.bio) || bios[0] || null;
        }

        return sendJson(res, 200, {
          items: rows.map((r) => formatPoemRow(r, script)),
          total,
          totalCapped,
          page,
          pageSize,
          highlightTerms,
          authorBio,
          elapsedMs: Number((performance.now() - startNs).toFixed(1)),
        });
      }

      const poemMatch = pathname.match(/^\/api\/poems\/(\d+)$/);
      if (poemMatch) {
        const id = Number.parseInt(poemMatch[1], 10);
        const row = getPoemByIdStmt.get(id);
        if (!row) {
          return sendJson(res, 404, { error: 'Poem not found' });
        }
        return sendJson(res, 200, buildPoemDetailPayload(row, script));
      }

      if (pathname === '/api/recommend') {
        const genreParam = url.searchParams.get('genre') || 'any';
        const genre = genreParam === 'shi' || genreParam === 'ci' ? genreParam : 'any';
        const pool = url.searchParams.get('pool') === 'all' ? 'all' : 'featured';
        const excludeRaw = (url.searchParams.get('exclude') || '')
          .split(',')
          .map((s) => Number.parseInt(s.trim(), 10))
          .filter((n) => Number.isInteger(n) && n > 0)
          .slice(0, 40);
        const excludeSet = new Set(excludeRaw);

        const pickedGenre = genre === 'any' ? (Math.random() < 0.5 ? 'shi' : 'ci') : genre;

        function pickFromList(list) {
          if (!list || list.length === 0) return null;
          const filtered = excludeSet.size > 0 ? list.filter((id) => !excludeSet.has(id)) : list;
          const source = filtered.length > 0 ? filtered : list;
          return source[Math.floor(Math.random() * source.length)];
        }

        function pickFromCollectionRange(colName) {
          const range = collectionRanges.get(colName);
          if (!range) return null;
          const span = range.maxId - range.minId + 1;
          for (let attempt = 0; attempt < 5; attempt++) {
            const probe = range.minId + Math.floor(Math.random() * span);
            const candidate = getRangeProbeStmt.get(colName, probe);
            if (candidate && (!excludeSet.has(candidate.id) || attempt === 4)) {
              return candidate;
            }
          }
          return null;
        }

        let row = null;
        if (pool === 'all') {
          if (pickedGenre === 'shi') {
            row = pickFromCollectionRange(Math.random() < 0.5 ? '全唐诗' : '全宋诗');
          } else {
            row = pickFromCollectionRange('全宋词');
          }
        } else {
          if (pickedGenre === 'shi') {
            const id = pickFromList(shiFeaturedIds);
            if (id) row = getPoemByIdStmt.get(id);
          } else {
            const useHuajian = Math.random() < 0.25 && ciHuajianIds.length > 0;
            const id = pickFromList(useHuajian ? ciHuajianIds : ciCoreIds) || pickFromList(ciCoreIds);
            if (id) row = getPoemByIdStmt.get(id);
          }
        }

        if (!row && anthologyIds.length > 0) {
          const fallbackId = pickFromList(anthologyIds);
          if (fallbackId) row = getPoemByIdStmt.get(fallbackId);
        }

        if (!row) {
          return sendJson(res, 404, { error: 'No recommendation available' });
        }

        const isCi =
          pickedGenre === 'ci' ||
          Boolean(row.rhythmic_s) ||
          ['宋词三百首', '全宋词', '南唐二主词', '花间集'].includes(row.collection);
        const genreLabel = script === 'trad' ? (isCi ? '詞' : '詩') : isCi ? '词' : '诗';

        return sendJson(res, 200, {
          ...buildPoemDetailPayload(row, script),
          genre: isCi ? 'ci' : 'shi',
          genreLabel,
          pool,
        });
      }

      if (pathname === '/api/random') {
        const mode = url.searchParams.get('mode') || 'featured';
        const collection = toSimp((url.searchParams.get('collection') || '').trim());
        const dynasty = toSimp((url.searchParams.get('dynasty') || '').trim());
        let row = null;

        if (collection || dynasty) {
          const conds = [];
          const params = [];
          if (!collection) conds.push('is_duplicate_edition = 0');
          if (collection) {
            conds.push('collection = ?');
            params.push(collection);
          }
          if (dynasty) {
            conds.push('dynasty = ?');
            params.push(dynasty);
          }
          const whereSql = conds.join(' AND ');
          const cnt = db.prepare(`SELECT COUNT(*) AS c FROM poems WHERE ${whereSql}`).get(...params).c;
          if (cnt > 0) {
            const off = Math.floor(Math.random() * Math.min(cnt, 50000));
            row = db.prepare(`SELECT * FROM poems WHERE ${whereSql} LIMIT 1 OFFSET ?`).get(...params, off);
          }
        } else if (mode !== 'all' && anthologyIds.length > 0) {
          const randId = anthologyIds[Math.floor(Math.random() * anthologyIds.length)];
          row = getPoemByIdStmt.get(randId);
        }

        if (!row && overview.maxPoemId > 0) {
          const probe = Math.floor(Math.random() * overview.maxPoemId) + 1;
          row =
            db.prepare('SELECT * FROM poems WHERE id >= ? AND is_duplicate_edition = 0 LIMIT 1').get(probe) ||
            db.prepare('SELECT * FROM poems WHERE is_duplicate_edition = 0 LIMIT 1').get();
        }

        if (!row) {
          return sendJson(res, 404, { error: 'No poems available' });
        }
        return sendJson(res, 200, buildPoemDetailPayload(row, script));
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
        if (q) {
          conds.push('name_s LIKE ?');
          params.push(`%${q}%`);
        }
        if (dynasty) {
          conds.push('dynasty = ?');
          params.push(dynasty);
        }
        if (hasBioOnly) {
          conds.push("bio_s != ''");
        }

        const whereSql = conds.join(' AND ');
        const rows = db
          .prepare(
            `SELECT name_s, dynasty, bio_s, poem_count
             FROM authors
             WHERE ${whereSql}
             ORDER BY poem_count DESC
             LIMIT ? OFFSET ?`
          )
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

      // Static file serving from public/
      const targetRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolved = path.resolve(PUBLIC_DIR, targetRel);
      if (!resolved.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        const ext = path.extname(resolved).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': mime });
        fs.createReadStream(resolved).pipe(res);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (err) {
      console.error('Request error:', err);
      sendJson(res, 500, { error: 'Internal Server Error' });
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
