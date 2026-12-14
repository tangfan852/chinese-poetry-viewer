import * as OpenCC from 'opencc-js';

const convertT2S = OpenCC.Converter({ from: 't', to: 'cn' });
const convertS2T = OpenCC.Converter({ from: 'cn', to: 't' });

export function toSimp(str) {
  if (!str) return '';
  return convertT2S(String(str));
}

export function toTrad(str) {
  if (!str) return '';
  return convertS2T(String(str));
}

/**
 * Clean and normalize author names to Simplified Chinese.
 * Strips dynasty prefixes like "（唐）孟浩然" and biographical tails like "王筠（1784-1854）...".
 */
export function cleanAuthorName(raw) {
  if (!raw) return '佚名';
  let s = String(raw).trim();
  if (!s) return '佚名';
  // Strip leading dynasty marker such as （唐） or (宋)
  s = s.replace(/^[（(][^）)]{1,12}[）)]\s*/, '');
  // Strip leading dynasty prefix with colon such as "宋代：" or "先秦："
  s = s.replace(/^[^：:]{1,8}[：:]\s*/, '');
  // Strip trailing parenthetical bio notes if present (e.g., 王筠（1784-1854）...)
  s = s.replace(/[（(][^）)]*\d{3,4}[^）)]*[）)].*$/, '').trim();
  // Remove trailing punctuation if any
  s = s.replace(/[，。、；：]+$/, '').trim();
  if (!s) return '佚名';
  return toSimp(s);
}

/**
 * Segment Simplified Chinese text so SQLite FTS5 unicode61 indexes every Han character individually.
 * Preserves ASCII/alphanumeric words as tokens and replaces punctuation with spaces.
 */
export function segmentForFts(simplifiedStr) {
  if (!simplifiedStr) return '';
  return String(simplifiedStr)
    .replace(/\p{Script=Han}/gu, ' $& ')
    .replace(/[^\p{Script=Han}\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SCOPE_PREFIX = {
  title: 'title_seg',
  author: 'author_seg',
  rhythmic: 'rhythmic_seg',
  body: 'body_seg',
};

/**
 * Build an FTS5 MATCH query from user input.
 * Supports multi-term AND queries, single-char matching, and Traditional/Simplified normalization.
 */
export function buildFtsQuery(rawQuery, scope = 'all') {
  const cleaned = toSimp(String(rawQuery || '').trim());
  if (!cleaned) {
    return { matchExpr: '', termsSimp: [], isSingleChar: false };
  }

  const rawTerms = cleaned
    .split(/[\s,，。；;、·/｜|]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 8);

  const prefix = SCOPE_PREFIX[scope] ? `${SCOPE_PREFIX[scope]}:` : '';
  const exprs = [];
  const termsSimp = [];
  let totalTokens = 0;

  for (const term of rawTerms) {
    const seg = segmentForFts(term);
    if (!seg) continue;
    const tokens = seg.split(' ').filter(Boolean);
    if (tokens.length === 0) continue;

    totalTokens += tokens.length;
    termsSimp.push(term.replace(/"/g, ''));

    const safeTokens = tokens.map((t) => t.replace(/"/g, ''));
    if (safeTokens.length === 1) {
      exprs.push(`${prefix}"${safeTokens[0]}"`);
    } else {
      exprs.push(`${prefix}"${safeTokens.join(' ')}"`);
    }
  }

  return {
    matchExpr: exprs.join(' AND '),
    termsSimp,
    isSingleChar: exprs.length === 1 && totalTokens === 1,
  };
}
