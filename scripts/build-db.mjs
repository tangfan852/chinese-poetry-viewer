import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { toSimp, cleanAuthorName, segmentForFts } from './text-utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const RAW_DIR = path.join(ROOT_DIR, 'raw', 'chinese-poetry');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_PATH = path.join(DATA_DIR, 'poetry.db');
const TMP_DB_PATH = path.join(DATA_DIR, 'poetry.db.tmp');

if (!fs.existsSync(RAW_DIR)) {
  console.error(`Dataset directory not found: ${RAW_DIR}`);
  process.exit(1);
}

fs.mkdirSync(DATA_DIR, { recursive: true });
for (const p of [TMP_DB_PATH, `${TMP_DB_PATH}-wal`, `${TMP_DB_PATH}-shm`]) {
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

const SEP = '\u0000';

function readJson(relPath) {
  const full = path.join(RAW_DIR, relPath);
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

function listFilesSorted(relDir, pattern) {
  const fullDir = path.join(RAW_DIR, relDir);
  if (!fs.existsSync(fullDir)) return [];
  return fs
    .readdirSync(fullDir)
    .filter((f) => pattern.test(f))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map((f) => path.join(relDir, f));
}

function normalizeArray(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((v) => String(v ?? '').trim()).filter(Boolean);
  if (typeof val === 'string') return val.trim() ? [val.trim()] : [];
  return [];
}

function normalizeTagList(val) {
  return normalizeArray(val);
}

function makePreview(paragraphsSimp) {
  if (!paragraphsSimp || paragraphsSimp.length === 0) return '';
  const joined = paragraphsSimp.slice(0, 4).join(' ');
  return joined.length > 140 ? `${joined.slice(0, 140)}…` : joined;
}

function detectDynastyFromAuthorRaw(rawAuthor, fallback) {
  if (!rawAuthor) return fallback;
  const s = String(rawAuthor).trim();
  const m = s.match(/^[（(]([^）)]{1,12})[）)]/) || s.match(/^([^：:]{1,8})[：:]/);
  if (!m) return fallback;
  const d = toSimp(m[1].trim());
  if (d.includes('先秦')) return '先秦';
  if (d.includes('唐')) return '唐';
  if (d.includes('宋')) return '宋';
  if (d.includes('五代')) return '五代';
  if (d.includes('元')) return '元';
  if (d.includes('清')) return '清';
  if (d.includes('明')) return '明';
  if (d.includes('汉') || d.includes('魏') || d.includes('晋') || d.includes('南北朝')) return '先秦汉魏';
  return fallback;
}

console.log('Opening SQLite database:', TMP_DB_PATH);
const db = new DatabaseSync(TMP_DB_PATH);

db.exec(`
  PRAGMA journal_mode = MEMORY;
  PRAGMA synchronous = OFF;
  PRAGMA temp_store = MEMORY;
  PRAGMA cache_size = -200000;

  CREATE TABLE poems (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    collection TEXT NOT NULL,
    dynasty TEXT NOT NULL,
    title_s TEXT NOT NULL,
    author_s TEXT NOT NULL,
    rhythmic_s TEXT NOT NULL DEFAULT '',
    section_s TEXT NOT NULL DEFAULT '',
    paragraphs_s TEXT NOT NULL,
    notes_s TEXT NOT NULL DEFAULT '[]',
    prologue_s TEXT NOT NULL DEFAULT '',
    tags_s TEXT NOT NULL DEFAULT '[]',
    preview_s TEXT NOT NULL DEFAULT '',
    is_duplicate_edition INTEGER NOT NULL DEFAULT 0
  );

  CREATE VIRTUAL TABLE poems_fts USING fts5(
    title_seg,
    author_seg,
    rhythmic_seg,
    body_seg,
    content='',
    tokenize='unicode61'
  );

  CREATE TABLE authors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name_s TEXT NOT NULL,
    dynasty TEXT NOT NULL,
    bio_s TEXT NOT NULL DEFAULT '',
    poem_count INTEGER NOT NULL DEFAULT 0,
    UNIQUE(name_s, dynasty)
  );

  CREATE TABLE meta_stats (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

const insertPoemStmt = db.prepare(`
  INSERT INTO poems (
    collection, dynasty, title_s, author_s, rhythmic_s, section_s,
    paragraphs_s, notes_s, prologue_s, tags_s, preview_s, is_duplicate_edition
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const insertFtsStmt = db.prepare(`
  INSERT INTO poems_fts (rowid, title_seg, author_seg, rhythmic_seg, body_seg)
  VALUES (?, ?, ?, ?, ?)
`);

// --- 1. Pre-pass: Anthology Metadata Enrichment ---
console.log('Pre-loading anthology tags & prologues for enrichment...');
const enrichmentMap = new Map(); // key: `${author_s}\0${titleOrRhythmic_s}` -> { tags: Set, prologue: string }

function addEnrichment(authorRaw, titleOrRhythmicRaw, tagsArr, prologueRaw = '') {
  const authorS = cleanAuthorName(authorRaw);
  const keyTitleS = toSimp(String(titleOrRhythmicRaw || '').trim());
  if (!keyTitleS) return;
  const key = `${authorS}${SEP}${keyTitleS}`;
  let entry = enrichmentMap.get(key);
  if (!entry) {
    entry = { tags: new Set(), prologue: '' };
    enrichmentMap.set(key, entry);
  }
  for (const t of tagsArr) {
    if (t) entry.tags.add(toSimp(t));
  }
  if (prologueRaw && !entry.prologue) {
    entry.prologue = toSimp(String(prologueRaw).trim());
  }
}

for (const item of readJson('全唐诗/唐诗三百首.json')) {
  addEnrichment(item.author, item.title, ['唐诗三百首', ...normalizeTagList(item.tags)]);
}
for (const item of readJson('宋词/宋词三百首.json')) {
  addEnrichment(item.author, item.rhythmic || item.title, ['宋词三百首', ...normalizeTagList(item.tags)]);
}
for (const item of readJson('水墨唐诗/shuimotangshi.json')) {
  addEnrichment(item.author, item.title, ['水墨唐诗', ...normalizeTagList(item.tags)], item.prologue);
}

// --- 2. Batch Inserter ---
let totalInserted = 0;
let batchCount = 0;
const BATCH_SIZE = 10000;
const fallbackBios = new Map(); // key: `${name_s}\0${dynasty}` -> bio_s

db.exec('BEGIN');

function commitIfNeeded(force = false) {
  if (force || batchCount >= BATCH_SIZE) {
    db.exec('COMMIT');
    if (!force) db.exec('BEGIN');
    batchCount = 0;
  }
}

function insertPoem({
  collection,
  dynasty,
  title = '无题',
  author = '佚名',
  rhythmic = '',
  section = '',
  paragraphs = [],
  notes = [],
  prologue = '',
  tags = [],
  isDuplicate = 0,
  enrich = false,
}) {
  const paraList = normalizeArray(paragraphs);
  if (paraList.length === 0) return;

  const noteList = normalizeArray(notes);
  const tagList = normalizeTagList(tags);

  // Clean author first, then convert everything in one batched OpenCC call
  const cleanAuthor = cleanAuthorName(author);
  const rawPayload = [
    String(title || '无题').trim() || '无题',
    String(rhythmic || '').trim(),
    String(section || '').trim(),
    String(prologue || '').trim(),
    ...paraList,
    ...noteList,
    ...tagList,
  ].join(SEP);

  const simpParts = toSimp(rawPayload).split(SEP);
  let idx = 0;
  const titleS = simpParts[idx++] || '无题';
  const rhythmicS = simpParts[idx++] || '';
  const sectionS = simpParts[idx++] || '';
  let prologueS = simpParts[idx++] || '';

  const paraS = simpParts.slice(idx, idx + paraList.length);
  idx += paraList.length;
  const notesS = simpParts.slice(idx, idx + noteList.length);
  idx += noteList.length;
  const tagsSet = new Set(simpParts.slice(idx, idx + tagList.length).filter(Boolean));

  if (enrich) {
    const e1 = enrichmentMap.get(`${cleanAuthor}${SEP}${titleS}`);
    const e2 = rhythmicS ? enrichmentMap.get(`${cleanAuthor}${SEP}${rhythmicS}`) : null;
    for (const e of [e1, e2]) {
      if (!e) continue;
      for (const t of e.tags) tagsSet.add(t);
      if (!prologueS && e.prologue) prologueS = e.prologue;
    }
  }

  const finalTags = Array.from(tagsSet);
  const previewS = makePreview(paraS);
  const bodyJoined = paraS.join(' ');

  const info = insertPoemStmt.run(
    collection,
    dynasty,
    titleS,
    cleanAuthor,
    rhythmicS,
    sectionS,
    JSON.stringify(paraS),
    JSON.stringify(notesS),
    prologueS,
    JSON.stringify(finalTags),
    previewS,
    isDuplicate
  );

  const rowId = Number(info.lastInsertRowid);
  insertFtsStmt.run(
    rowId,
    segmentForFts(titleS),
    segmentForFts(cleanAuthor),
    segmentForFts(rhythmicS),
    segmentForFts(bodyJoined)
  );

  totalInserted += 1;
  batchCount += 1;
  commitIfNeeded(false);
}

const t0 = Date.now();
function logProgress(label) {
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[${sec}s] ${label} — total rows: ${totalInserted}`);
}

// --- 3. Load Primary Corpus (isDuplicate = 0) ---

// 3.1 全唐诗
for (const file of listFilesSorted('全唐诗', /^poet\.tang\.\d+\.json$/)) {
  const items = readJson(file);
  for (const item of items) {
    insertPoem({
      collection: '全唐诗',
      dynasty: '唐',
      title: item.title || '无题',
      author: item.author || '佚名',
      paragraphs: item.paragraphs,
      notes: item.notes,
      tags: item.tags,
      isDuplicate: 0,
      enrich: true,
    });
  }
}
for (const item of readJson('全唐诗/唐诗补录.json')) {
  insertPoem({
    collection: '全唐诗',
    dynasty: '唐',
    title: item.title || '无题',
    author: item.author || '佚名',
    paragraphs: item.paragraphs,
    notes: item.notes,
    tags: item.tags,
    isDuplicate: 0,
    enrich: true,
  });
}
logProgress('Loaded 全唐诗');

// 3.2 全宋诗
for (const file of listFilesSorted('全唐诗', /^poet\.song\.\d+\.json$/)) {
  const items = readJson(file);
  for (const item of items) {
    insertPoem({
      collection: '全宋诗',
      dynasty: '宋',
      title: item.title || '无题',
      author: item.author || '佚名',
      paragraphs: item.paragraphs,
      notes: item.notes,
      tags: item.tags,
      isDuplicate: 0,
      enrich: false,
    });
  }
}
logProgress('Loaded 全宋诗');

// 3.3 全宋词
for (const file of listFilesSorted('宋词', /^ci\.song\.(\d+|2019y)\.json$/)) {
  const items = readJson(file);
  for (const item of items) {
    const rhythmic = item.rhythmic || '';
    insertPoem({
      collection: '全宋词',
      dynasty: '宋',
      title: item.title || rhythmic || '无题',
      author: item.author || '佚名',
      rhythmic,
      paragraphs: item.paragraphs,
      notes: item.notes,
      tags: item.tags,
      isDuplicate: 0,
      enrich: true,
    });
  }
}
logProgress('Loaded 全宋词');

// 3.4 花间集
for (const file of listFilesSorted('五代诗词/huajianji', /^huajianji-.*\.json$/)) {
  const items = readJson(file);
  const isPreface = file.includes('preface');
  for (const item of items) {
    const rhythmic = item.rhythmic || '';
    const paras = normalizeArray(item.paragraphs);
    if (paras.length === 0 && normalizeArray(item.notes).length > 0 && isPreface) {
      // Preface file may store notes/commentary; keep paragraphs if present
      continue;
    }
    insertPoem({
      collection: '花间集',
      dynasty: '五代',
      title: item.title || rhythmic || (isPreface ? '花间集序' : '无题'),
      author: item.author || (isPreface ? '欧阳炯' : '佚名'),
      rhythmic,
      paragraphs: paras,
      notes: item.notes,
      isDuplicate: 0,
    });
  }
}

// 3.5 南唐二主词
for (const item of readJson('五代诗词/nantang/poetrys.json')) {
  const rhythmic = item.rhythmic || '';
  insertPoem({
    collection: '南唐二主词',
    dynasty: '五代',
    title: item.title || rhythmic || '无题',
    author: item.author || '佚名',
    rhythmic,
    paragraphs: item.paragraphs,
    notes: item.notes,
    isDuplicate: 0,
  });
}

// 3.6 元曲
for (const item of readJson('元曲/yuanqu.json')) {
  const rawTitle = String(item.title || '无题');
  let rhythmic = '';
  const sepIdx = Math.max(rawTitle.indexOf('・'), rawTitle.indexOf('·'));
  if (sepIdx !== -1) {
    const after = rawTitle.slice(sepIdx + 1).trim();
    const slashIdx = after.lastIndexOf('/');
    rhythmic = slashIdx !== -1 ? after.slice(slashIdx + 1).trim() : after;
  }
  insertPoem({
    collection: '元曲',
    dynasty: '元',
    title: rawTitle,
    author: item.author || '佚名',
    rhythmic,
    paragraphs: item.paragraphs,
    isDuplicate: 0,
  });
}

// 3.7 诗经
for (const item of readJson('诗经/shijing.json')) {
  insertPoem({
    collection: '诗经',
    dynasty: '先秦',
    title: item.title || '无题',
    author: '诗经',
    section: [item.chapter, item.section].filter(Boolean).join(' · '),
    paragraphs: item.content,
    isDuplicate: 0,
  });
}

// 3.8 楚辞
for (const item of readJson('楚辞/chuci.json')) {
  insertPoem({
    collection: '楚辞',
    dynasty: '先秦',
    title: item.title || '无题',
    author: item.author || '屈原',
    section: item.section || '',
    paragraphs: item.content,
    isDuplicate: 0,
  });
}

// 3.9 曹操诗集
for (const item of readJson('曹操诗集/caocao.json')) {
  insertPoem({
    collection: '曹操诗集',
    dynasty: '汉末三国',
    title: item.title || '无题',
    author: '曹操',
    paragraphs: item.paragraphs,
    isDuplicate: 0,
  });
}

// 3.10 纳兰性德
for (const item of readJson('纳兰性德/纳兰性德诗集.json')) {
  const title = String(item.title || '无题');
  const rhythmic = title.includes('·') ? title.split('·')[0].trim() : '';
  insertPoem({
    collection: '纳兰性德',
    dynasty: '清',
    title,
    author: item.author || '纳兰性德',
    rhythmic,
    paragraphs: item.para || item.paragraphs,
    isDuplicate: 0,
  });
}

// 3.11 论语
for (const item of readJson('论语/lunyu.json')) {
  insertPoem({
    collection: '论语',
    dynasty: '先秦',
    title: `论语 · ${item.chapter || '章句'}`,
    author: '孔子及弟子',
    section: item.chapter || '',
    paragraphs: item.paragraphs,
    isDuplicate: 0,
  });
}

// 3.12 四书五经 (大学, 中庸, 孟子)
{
  const daxue = readJson('四书五经/daxue.json');
  insertPoem({
    collection: '四书五经',
    dynasty: '先秦',
    title: daxue.chapter || '大学',
    author: '曾子',
    section: '礼记 · 大学',
    paragraphs: daxue.paragraphs,
    isDuplicate: 0,
  });

  const zhongyong = readJson('四书五经/zhongyong.json');
  insertPoem({
    collection: '四书五经',
    dynasty: '先秦',
    title: zhongyong.chapter || '中庸',
    author: '子思',
    section: '礼记 · 中庸',
    paragraphs: zhongyong.paragraphs,
    isDuplicate: 0,
  });

  for (const item of readJson('四书五经/mengzi.json')) {
    insertPoem({
      collection: '四书五经',
      dynasty: '先秦',
      title: `孟子 · ${item.chapter || ''}`,
      author: '孟子',
      section: item.chapter || '',
      paragraphs: item.paragraphs,
      isDuplicate: 0,
    });
  }
}

// 3.13 幽梦影
{
  const ymy = readJson('幽梦影/youmengying.json');
  ymy.forEach((item, i) => {
    insertPoem({
      collection: '幽梦影',
      dynasty: '清',
      title: `幽梦影 · 第${i + 1}则`,
      author: '张潮',
      paragraphs: item.content ? [item.content] : [],
      notes: item.comment || [],
      isDuplicate: 0,
    });
  });
}

// 3.14 蒙学经典
{
  const mengxueFiles = [
    '蒙学/sanzijing-new.json',
    '蒙学/baijiaxing.json',
    '蒙学/qianziwen.json',
    '蒙学/dizigui.json',
    '蒙学/qianjiashi.json',
    '蒙学/guwenguanzhi.json',
    '蒙学/shenglvqimeng.json',
    '蒙学/wenzimengqiu.json',
    '蒙学/youxueqionglin.json',
    '蒙学/zengguangxianwen.json',
    '蒙学/zhuzijiaxun.json',
  ];

  for (const file of mengxueFiles) {
    const root = readJson(file);
    const bookTitle = root.title || path.basename(file, '.json');
    const defaultAuthor = root.author || '佚名';
    const bookAbstract = normalizeArray(root.abstract).join('\n');

    if (Array.isArray(root.preface) && root.preface.length > 0) {
      insertPoem({
        collection: '蒙学经典',
        dynasty: '蒙学/古文',
        title: `${bookTitle} · 序`,
        author: defaultAuthor,
        section: bookTitle,
        paragraphs: root.preface,
        prologue: bookAbstract,
        tags: [bookTitle],
        isDuplicate: 0,
      });
    }

    if (Array.isArray(root.paragraphs) && root.paragraphs.length > 0) {
      insertPoem({
        collection: '蒙学经典',
        dynasty: '蒙学/古文',
        title: bookTitle,
        author: defaultAuthor,
        section: bookTitle,
        paragraphs: root.paragraphs,
        prologue: bookAbstract,
        tags: [bookTitle],
        isDuplicate: 0,
      });
    }

    function walkMengxue(nodes, parentLabels = []) {
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        const curLabel = node.type || node.title || node.chapter || '';
        const hasChildContent = Array.isArray(node.content) && node.content.length > 0;
        if (hasChildContent) {
          walkMengxue(node.content, curLabel ? [...parentLabels, curLabel] : parentLabels);
        }
        if (Array.isArray(node.paragraphs) && node.paragraphs.length > 0) {
          const isLeafTitle = Boolean(node.chapter && (node.author || node.source));
          const title = isLeafTitle
            ? [node.chapter, node.subchapter].filter(Boolean).join(' · ')
            : [bookTitle, ...parentLabels, node.chapter || node.title]
                .filter(Boolean)
                .filter((v, idx, arr) => idx === 0 || v !== arr[idx - 1])
                .join(' · ');
          const rawAuthor = node.author || defaultAuthor;
          const dynasty = detectDynastyFromAuthorRaw(rawAuthor, '蒙学/古文');
          const section = [bookTitle, ...parentLabels, node.source].filter(Boolean).join(' · ');
          insertPoem({
            collection: '蒙学经典',
            dynasty,
            title,
            author: rawAuthor,
            section,
            paragraphs: node.paragraphs,
            prologue: parentLabels.length === 0 ? bookAbstract : '',
            tags: [bookTitle],
            isDuplicate: 0,
          });
        }
      }
    }

    if (Array.isArray(root.content)) {
      walkMengxue(root.content, []);
    }
  }
}
logProgress('Loaded Classics & Mengxue');

// --- 4. Load Anthologies & Alternate Editions (isDuplicate = 1) ---

// 4.1 唐诗三百首
for (const item of readJson('全唐诗/唐诗三百首.json')) {
  insertPoem({
    collection: '唐诗三百首',
    dynasty: '唐',
    title: item.title || '无题',
    author: item.author || '佚名',
    paragraphs: item.paragraphs,
    tags: ['唐诗三百首', ...normalizeTagList(item.tags)],
    isDuplicate: 1,
  });
}

// 4.2 宋词三百首
for (const item of readJson('宋词/宋词三百首.json')) {
  const rhythmic = item.rhythmic || '';
  insertPoem({
    collection: '宋词三百首',
    dynasty: '宋',
    title: item.title || rhythmic || '无题',
    author: item.author || '佚名',
    rhythmic,
    paragraphs: item.paragraphs,
    tags: ['宋词三百首', ...normalizeTagList(item.tags)],
    isDuplicate: 1,
  });
}

// 4.3 水墨唐诗
for (const item of readJson('水墨唐诗/shuimotangshi.json')) {
  insertPoem({
    collection: '水墨唐诗',
    dynasty: '唐',
    title: item.title || '无题',
    author: item.author || '佚名',
    paragraphs: item.paragraphs,
    prologue: item.prologue || '',
    tags: ['水墨唐诗'],
    isDuplicate: 1,
  });
}

// 4.4 御定全唐诗
for (const file of listFilesSorted('御定全唐詩/json', /^\d+\.json$/)) {
  const items = readJson(file);
  for (const item of items) {
    if (item.author && item.biography) {
      const aName = cleanAuthorName(item.author);
      const key = `${aName}${SEP}唐`;
      const bio = toSimp(String(item.biography).trim());
      if (bio && (!fallbackBios.has(key) || bio.length > fallbackBios.get(key).length)) {
        fallbackBios.set(key, bio);
      }
    }
    insertPoem({
      collection: '御定全唐诗',
      dynasty: '唐',
      title: item.title || '无题',
      author: item.author || '佚名',
      section: item.volume ? toSimp(item.volume) : '',
      paragraphs: item.paragraphs,
      notes: item.notes,
      tags: ['御定全唐诗'],
      isDuplicate: 1,
    });
  }
}

commitIfNeeded(true);
logProgress('Loaded Anthologies & 御定全唐诗');

// --- 5. Populate Authors Table ---
console.log('Building authors table & biographies...');
const bioMap = new Map(); // key: `${name_s}\0${dynasty}` -> bio_s

function mergeBio(nameRaw, dynasty, bioRaw) {
  const nameS = cleanAuthorName(nameRaw);
  const bioS = toSimp(String(bioRaw || '').trim());
  if (!nameS || !bioS) return;
  const key = `${nameS}${SEP}${dynasty}`;
  const prev = bioMap.get(key) || '';
  if (bioS.length > prev.length) {
    bioMap.set(key, bioS);
  }
}

for (const item of readJson('全唐诗/authors.tang.json')) {
  mergeBio(item.name, '唐', item.desc);
}
for (const item of readJson('全唐诗/authors.song.json')) {
  mergeBio(item.name, '宋', item.desc);
}
for (const item of readJson('宋词/author.song.json')) {
  mergeBio(item.name, '宋', item.description || item.short_description);
}
for (const item of readJson('五代诗词/nantang/authors.json')) {
  mergeBio(item.name, '五代', item.desc);
}
for (const [key, bio] of fallbackBios.entries()) {
  if (!bioMap.has(key)) bioMap.set(key, bio);
}

const authorCounts = db
  .prepare(
    `SELECT author_s, dynasty, COUNT(*) AS cnt
     FROM poems
     WHERE is_duplicate_edition = 0
     GROUP BY author_s, dynasty`
  )
  .all();

const seenAuthorKeys = new Set();
const insertAuthorStmt = db.prepare(
  'INSERT INTO authors (name_s, dynasty, bio_s, poem_count) VALUES (?, ?, ?, ?)'
);

db.exec('BEGIN');
for (const row of authorCounts) {
  const key = `${row.author_s}${SEP}${row.dynasty}`;
  seenAuthorKeys.add(key);
  const bioS = bioMap.get(key) || '';
  insertAuthorStmt.run(row.author_s, row.dynasty, bioS, row.cnt);
}
for (const [key, bioS] of bioMap.entries()) {
  if (seenAuthorKeys.has(key)) continue;
  const [nameS, dynasty] = key.split(SEP);
  insertAuthorStmt.run(nameS, dynasty, bioS, 0);
}
db.exec('COMMIT');

// --- 6. Create Indexes ---
console.log('Creating relational indexes...');
db.exec(`
  CREATE INDEX idx_poems_dedup_id ON poems(is_duplicate_edition, id);
  CREATE INDEX idx_poems_collection ON poems(collection, id);
  CREATE INDEX idx_poems_dynasty ON poems(is_duplicate_edition, dynasty, id);
  CREATE INDEX idx_poems_author ON poems(author_s, is_duplicate_edition, id);
  CREATE INDEX idx_poems_rhythmic ON poems(rhythmic_s, is_duplicate_edition, id) WHERE rhythmic_s != '';
  CREATE INDEX idx_authors_count ON authors(poem_count DESC);
  CREATE INDEX idx_authors_name ON authors(name_s);
`);

// --- 7. Precompute Stats & Anthology Sampling IDs ---
console.log('Precomputing overview statistics...');
const totalAll = db.prepare('SELECT COUNT(*) AS c FROM poems').get().c;
const totalPrimary = db.prepare('SELECT COUNT(*) AS c FROM poems WHERE is_duplicate_edition = 0').get().c;
const totalAuthors = db.prepare('SELECT COUNT(*) AS c FROM authors WHERE poem_count > 0').get().c;
const maxPoemId = db.prepare('SELECT MAX(id) AS m FROM poems').get().m || 0;

const collectionCountsRaw = db
  .prepare('SELECT collection AS name, COUNT(*) AS count, MAX(is_duplicate_edition) AS isAnthology FROM poems GROUP BY collection')
  .all();
const collectionOrder = [
  '唐诗三百首',
  '宋词三百首',
  '水墨唐诗',
  '诗经',
  '楚辞',
  '花间集',
  '南唐二主词',
  '曹操诗集',
  '纳兰性德',
  '幽梦影',
  '全唐诗',
  '全宋诗',
  '全宋词',
  '元曲',
  '论语',
  '四书五经',
  '蒙学经典',
  '御定全唐诗',
];
const collectionMap = new Map(collectionCountsRaw.map((r) => [r.name, r]));
const collections = collectionOrder
  .filter((name) => collectionMap.has(name))
  .map((name) => {
    const r = collectionMap.get(name);
    return { name: r.name, count: r.count, isAnthology: Boolean(r.isAnthology) };
  });

const dynastyCountsRaw = db
  .prepare('SELECT dynasty AS name, COUNT(*) AS count FROM poems WHERE is_duplicate_edition = 0 GROUP BY dynasty')
  .all();
const dynastyOrder = ['先秦', '汉末三国', '先秦汉魏', '唐', '五代', '宋', '元', '明', '清', '蒙学/古文'];
const dynastyMap = new Map(dynastyCountsRaw.map((r) => [r.name, r.count]));
const dynasties = dynastyOrder
  .filter((name) => dynastyMap.has(name))
  .map((name) => ({ name, count: dynastyMap.get(name) }));

const topAuthors = db
  .prepare(
    `SELECT name_s AS name, dynasty, poem_count AS count, CASE WHEN bio_s != '' THEN 1 ELSE 0 END AS hasBio
     FROM authors
     WHERE poem_count > 0 AND name_s NOT IN ('佚名', '无名氏', '诗经', '孔子及弟子')
     ORDER BY poem_count DESC
     LIMIT 60`
  )
  .all();

const topRhythmics = db
  .prepare(
    `SELECT rhythmic_s AS name, COUNT(*) AS count
     FROM poems
     WHERE is_duplicate_edition = 0 AND rhythmic_s != ''
     GROUP BY rhythmic_s
     ORDER BY count DESC
     LIMIT 48`
  )
  .all();

const anthologyIds = db
  .prepare(
    `SELECT id FROM poems
     WHERE collection IN ('唐诗三百首', '宋词三百首', '水墨唐诗', '诗经', '楚辞', '花间集', '南唐二主词', '纳兰性德', '曹操诗集', '幽梦影')`
  )
  .all()
  .map((r) => r.id);

const overview = {
  totalAll,
  totalPrimary,
  totalAuthors,
  maxPoemId,
  collections,
  dynasties,
  topAuthors,
  topRhythmics,
  imageryChips: ['明月', '长安', '江南', '春风', '孤舟', '梅花', '浊酒', '相思', '青山', '斜阳', '秋风', '故乡'],
};

const insertMeta = db.prepare('INSERT INTO meta_stats (key, value) VALUES (?, ?)');
insertMeta.run('overview', JSON.stringify(overview));
insertMeta.run('anthology_ids', JSON.stringify(anthologyIds));

db.exec('PRAGMA journal_mode = DELETE; PRAGMA optimize;');
db.close();

if (fs.existsSync(DB_PATH)) fs.unlinkSync(DB_PATH);
for (const ext of ['-wal', '-shm']) {
  if (fs.existsSync(`${DB_PATH}${ext}`)) fs.unlinkSync(`${DB_PATH}${ext}`);
}
fs.renameSync(TMP_DB_PATH, DB_PATH);
for (const ext of ['-wal', '-shm']) {
  if (fs.existsSync(`${TMP_DB_PATH}${ext}`)) fs.renameSync(`${TMP_DB_PATH}${ext}`, `${DB_PATH}${ext}`);
}

const sizeMb = (fs.statSync(DB_PATH).size / (1024 * 1024)).toFixed(1);
console.log(`Build complete! ${DB_PATH} (${sizeMb} MB)`);
console.log(`Primary works: ${totalPrimary}, Total rows (with editions): ${totalAll}, Authors: ${totalAuthors}`);
