import { getSearchMatchScore, normalizeSearchText } from './search.js';

// 규격 숫자는 오타 보정에서 제외한다. 20A 검색 시 120A나 25A가 섞이면 안 된다.
function contains(text, token) {
  let pos = text.indexOf(token);
  while (pos >= 0) {
    const before = text[pos - 1] ?? '';
    const after = text[pos + token.length] ?? '';
    if (!(/^\d/.test(token) && /\d/.test(before)) &&
        !(/\d$/.test(token) && /\d/.test(after))) return true;
    pos = text.indexOf(token, pos + 1);
  }
  return false;
}

export function searchStock(items, query) {
  const q = normalizeSearchText(query);
  if (!q) return items;
  const tokens = query.trim().split(/\s+/).map(normalizeSearchText);
  const matches = [];
  for (const item of items) {
    const name = normalizeSearchText(item.ITEM);
    const spec = normalizeSearchText(item.GYU);
    const full = name + spec;
    let rank;
    if (name === q || full === q || (name && spec && q === spec + name)) rank = 0;
    else if (spec === q) rank = 1;
    else if (contains(full, q)) rank = full.startsWith(q) ? 2 : 3;
    else if (tokens.every(token => contains(name, token) || contains(spec, token))) rank = 4;
    else continue;
    matches.push({ item, rank });
  }

  // 직접 일치가 없을 때만 초성, 한영 자판, 오타 후보를 보여 준다.
  if (!matches.length) {
    for (const item of items) {
      const text = [item.ITEM, item.GYU].join(' ');
      const scores = tokens.map(token => /\d/.test(token)
        ? (contains(normalizeSearchText(text), token) ? 0 : Infinity)
        : getSearchMatchScore(text, token));
      if (scores.every(Number.isFinite)) {
        matches.push({ item, rank: scores.reduce((sum, score) => sum + score, 0) });
      }
    }
  }
  return matches.sort((a,b) => a.rank - b.rank).map(match => match.item);
}
