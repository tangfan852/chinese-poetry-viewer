import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let convertT2S = null;
let convertS2T = null;

function getT2S() {
  if (!convertT2S) {
    const OpenCC = require('opencc-js');
    convertT2S = OpenCC.Converter({ from: 't', to: 'cn' });
  }
  return convertT2S;
}

function getS2T() {
  if (!convertS2T) {
    const OpenCC = require('opencc-js');
    convertS2T = OpenCC.Converter({ from: 'cn', to: 't' });
  }
  return convertS2T;
}

export function toSimp(str) {
  if (!str) return '';
  const s = String(str);
  // Pure ASCII needs no OpenCC dictionary initialization
  if (/^[\x00-\x7f]*$/.test(s)) return s;
  return getT2S()(s);
}

export function toTrad(str) {
  if (!str) return '';
  const s = String(str);
  if (/^[\x00-\x7f]*$/.test(s)) return s;
  return getS2T()(s);
}

export function cleanAuthorName(raw) {
  if (!raw) return '佚名';
  const s = String(raw)
    .trim()
    .replace(/^[（(][^）)]{1,12}[）)]\s*/, '')
    .replace(/^[^：:]{1,8}[：:]\s*/, '')
    .replace(/[（(][^）)]*\d{3,4}[^）)]*[）)].*$/, '')
    .replace(/[，。、；：]+$/, '')
    .trim();
  return s ? toSimp(s) : '佚名';
}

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

export function buildFtsQuery(rawQuery, scope = 'all') {
  const cleaned = toSimp(String(rawQuery || '').trim());
  if (!cleaned) return { matchExpr: '', termsSimp: [], isSingleChar: false };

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
    const tokens = segmentForFts(term)
      .split(' ')
      .map((t) => t.replace(/"/g, ''))
      .filter(Boolean);
    if (tokens.length === 0) continue;

    totalTokens += tokens.length;
    termsSimp.push(term.replace(/"/g, ''));
    exprs.push(`${prefix}"${tokens.join(' ')}"`);
  }

  return {
    matchExpr: exprs.join(' AND '),
    termsSimp,
    isSingleChar: exprs.length === 1 && totalTokens === 1,
  };
}
