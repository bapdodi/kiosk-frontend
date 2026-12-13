import { toHangul, looksLikeMistypedHangul } from './hangulKeyboard.js';

const CHOSUNG_LIST = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const CHOSUNG_SET = new Set(CHOSUNG_LIST);

const EN_TO_KO_JAMO = {
  r: 'ㄱ', R: 'ㄲ', s: 'ㄴ', e: 'ㄷ', E: 'ㄸ', f: 'ㄹ', a: 'ㅁ', q: 'ㅂ', Q: 'ㅃ',
  t: 'ㅅ', T: 'ㅆ', d: 'ㅇ', w: 'ㅈ', W: 'ㅉ', c: 'ㅊ', z: 'ㅋ', x: 'ㅌ', v: 'ㅍ', g: 'ㅎ',
  k: 'ㅏ', o: 'ㅐ', O: 'ㅒ', i: 'ㅑ', j: 'ㅓ', p: 'ㅔ', P: 'ㅖ', u: 'ㅕ', h: 'ㅗ', y: 'ㅛ',
  n: 'ㅜ', b: 'ㅠ', m: 'ㅡ', l: 'ㅣ',
};

// 영문 알파벳의 한글 발음(예: PB → 피비, LED → 엘이디, PVC → 피브이씨)
const EN_LETTER_TO_KO_SOUND = {
  a: '에이', b: '비', c: '씨', d: '디', e: '이', f: '에프', g: '지',
  h: '에이치', i: '아이', j: '제이', k: '케이', l: '엘', m: '엠', n: '엔',
  o: '오', p: '피', q: '큐', r: '알', s: '에스', t: '티', u: '유',
  v: '브이', w: '더블유', x: '엑스', y: '와이', z: '지',
};

const EN_LETTER_ALT_SOUND = { v: '비', z: '제트' };

const expandEnglishToKoreanSound = (value, altMap = {}) => (value || '')
  .toLowerCase()
  .split('')
  .map((char) => altMap[char] ?? EN_LETTER_TO_KO_SOUND[char] ?? char)
  .join('');

export const normalizeSearchText = (value) => (value || '')
  .normalize('NFKC')
  .toLowerCase()
  .replace(/\s+/g, '');

export const stripHashtagPrefix = (tag) => String(tag || '').trim().replace(/^#+/, '');

// 배관·철물 현장에서 같은 상품을 여러 이름으로 부르는 공통 은어·표기 변형 사전.
// 각 그룹의 첫 번째 단어를 대표 토큰으로 치환해 복합어("에이콘엘보" ↔ "피비엘보")까지 맞춘다.
// 1글자 영문(m, f)이나 다른 단어에 자주 섞이는 1글자 한글(티 등)은 아래 경계 규칙으로 따로 처리한다.
const PRODUCT_SYNONYM_GROUPS = [
  ['피비', 'pb', '에이콘', '폴리부틸렌', 'polybutylene'],
  ['엑셀', 'xl', '가교폴리에틸렌'],
  ['스텐', 'sus', '스테인리스', '스텐레스', '스테인레스'],
  ['신주', '황동', '청동', '브라스'],
  ['백관', '백부속', '백강관', '아연도', '아연도강관'],
  ['흑관', '흑부속', '흑강관'],
  ['동관', '동파이프', '동부속', '구리관', '구리파이프'],
  ['pvc', '피브이씨', '경질염화비닐'],
  ['후렉시블', '플렉시블', '후렉시볼', '플렉시볼', '주름관', '자바라'],
  ['캡', '플러그', '메꾸라', '메꾸기', '엔드캡', '마개'],
  ['삼방', '티이', '3방'],
  ['레듀샤', '레듀사', '리듀서', '레듀서', '이경', '이경소켓'],
  ['플랜지', '후렌지', '프렌지', '후랜지'],
  ['니플', '닛블', '닛불', '니쁠', '닛플'],
  ['바킹', '패킹', '고무링', '오링', '가스켓', '개스킷'],
  ['아답타', '어댑터', '아답터', '어뎁터'],
  ['카플링', '커플링', '카프링', '커프링', '카플러', '커플러'],
  ['스리브', '슬리브', '스리부', '슬리부'],
  ['밴드', '벤드', '고정밴드'],
  ['뺀치', '펜치', '플라이어'],
  ['밸브', '발브'],
  ['분배기', '공바', '헤더', '헷다'],
  ['수전', '수도꼭지'],
  ['유니온'],
  ['새들', '세들'],
  ['체크밸브', '체크발브', '역류방지', '역지변'],
  ['전자변', '솔레노이드', '솔레노이드밸브', '전자밸브'],
  ['양변기', '좌변기'],
  ['실리콘', '코킹'],
  ['테프론', '씰테이프', '실테이프'],
  ['보온재', '보온통', '보온관', '아티론'],
  ['수나사', '겉나사', '숫나사', '숫놈', '수놈'],
  ['암나사', '속나사', '암놈'],
  ['라지에타', '라디에이터', '방열기'],
  ['와샤', '와셔', '평와셔'],
  ['볼트', '보루트'],
  ['너트', '낫트', '나트'],
  ['행가', '행거', '파이프행거'],
  ['스트레이너', '스트레나', '스트레이나', '여과기'],
];

const SYNONYM_REPLACEMENTS = (() => {
  const pairs = [];
  for (const group of PRODUCT_SYNONYM_GROUPS) {
    const canonical = normalizeSearchText(group[0]);
    for (let i = 1; i < group.length; i += 1) {
      const alias = normalizeSearchText(group[i]);
      if (alias && alias !== canonical) {
        pairs.push([alias, canonical]);
      }
    }
  }
  // 긴 별칭을 먼저 치환해야 부분 단어가 먼저 바뀌는 일을 막는다(예: '테프론테이프' → '테프론').
  return pairs.sort((a, b) => b[0].length - a[0].length);
})();

// 1글자 영문 나사 표기(M/F)나 부속 접미사("티")는 일반 글자에 섞일 때 오탐(100mm, 멀티 등)을 막기 위해
// 경계가 분명할 때만 의미 태그를 덧붙인다.
const extractBoundaryAliases = (rawValue) => {
  const text = String(rawValue || '').normalize('NFKC').toLowerCase();
  if (!text) return '';
  const aliases = [];

  if (/\(\s*m\s*\)|(?:^|[\s(])(m)(?=$|[\s)])|(?:아답타|밸브|엘보|소켓|티|니플)\s*m(?=$|[\s(\d])|\b숫\b|숫아답타|숯아답타|수아답타|수나사|겉나사|숫놈/.test(text)) {
    aliases.push('수나사');
  }
  if (/\(\s*f\s*\)|(?:^|[\s(])(f)(?=$|[\s)])|(?:아답타|밸브|엘보|소켓|티|니플)\s*f(?=$|[\s(\d])|\b암\b|암아답타|암나사|속나사|암놈/.test(text)) {
    aliases.push('암나사');
  }
  if (/(\(\s*양\s*\)|\b양\b|양나사|양수|양암)/.test(text)) {
    aliases.push('수나사', '암나사');
  }
  if (/(?:^|[\s(])티(?=$|[\s)\d])|(?:피비|gp|sp|백|흑|스텐|동|신주|수전|엘보|이경|레듀샤|레듀사)티(?=$|[\s)\d*])|삼방|3방/.test(text)) {
    aliases.push('삼방');
  }

  return aliases.join(' ');
};

export const canonicalizeSearchText = (value) => {
  const boundary = extractBoundaryAliases(value);
  let text = normalizeSearchText(`${value || ''} ${boundary}`);
  if (!text) return '';
  for (const [alias, canonical] of SYNONYM_REPLACEMENTS) {
    if (text.includes(alias)) {
      text = text.replaceAll(alias, canonical);
    }
  }
  return text;
};

export const getChosungChar = (char) => {
  if (!char) return '';
  const unicode = char.charCodeAt(0);

  if (unicode >= 0xAC00 && unicode <= 0xD7A3) {
    return CHOSUNG_LIST[Math.floor((unicode - 0xAC00) / 588)];
  }
  if (CHOSUNG_SET.has(char)) return char;
  if (/[a-z]/i.test(char)) return char.toUpperCase();
  return '기타';
};

const getChosungText = (value) => (value || '')
  .split('')
  .map((char) => {
    const chosung = getChosungChar(char);
    return chosung === '기타' ? char : chosung;
  })
  .join('');

const convertEnglishKeyboardToKorean = (value) => (value || '')
  .split('')
  .map((char) => EN_TO_KO_JAMO[char] || char)
  .join('');

const allowedTypoCount = (length) => {
  if (length < 3) return 0;
  if (length <= 5) return 1;
  if (length <= 9) return 2;
  return 3;
};

// 문장 일부와 검색어 사이의 최소 오타 개수를 한 번의 행렬 계산으로 구한다.
// 삽입·삭제·교체와 인접한 두 글자의 순서가 바뀐 오타까지 처리한다.
// 검색 한 글자마다 상품 수 × 표기 조합만큼 불리므로 행렬 전체 대신 세 줄만 돌려 쓰고,
// cutoff 를 넘은 게 확정되면(연속 두 줄이 모두 cutoff 초과) 바로 Infinity 로 끝낸다.
const closestSubstringDistance = (text, query, maxDistance, cutoff = Number.POSITIVE_INFINITY) => {
  if (!text || !query || maxDistance === 0) return Number.POSITIVE_INFINITY;

  const columns = text.length + 1;
  // 문장의 앞부분은 무료로 건너뛰어 모든 부분 문자열을 동시에 비교한다(0번 줄은 전부 0).
  let twoBack = new Array(columns).fill(0);
  let previous = new Array(columns).fill(0);
  let current = new Array(columns).fill(0);
  let previousRowMin = 0;

  for (let row = 1; row <= query.length; row += 1) {
    current[0] = row;
    let rowMin = row;
    const queryChar = query[row - 1];
    for (let column = 1; column < columns; column += 1) {
      const substitutionCost = queryChar === text[column - 1] ? 0 : 1;
      let value = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + substitutionCost,
      );

      if (
        row > 1 && column > 1 &&
        queryChar === text[column - 2] &&
        query[row - 2] === text[column - 1]
      ) {
        value = Math.min(value, twoBack[column - 2] + 1);
      }
      current[column] = value;
      if (value < rowMin) rowMin = value;
    }

    // 다음 줄의 값은 바로 위 두 줄의 최솟값보다 작아질 수 없다.
    if (rowMin > cutoff && previousRowMin > cutoff) return Number.POSITIVE_INFINITY;
    previousRowMin = rowMin;
    [twoBack, previous, current] = [previous, current, twoBack];
  }

  let best = Number.POSITIVE_INFINITY;
  for (let column = 1; column < columns; column += 1) {
    if (previous[column] < best) best = previous[column];
  }
  return best;
};

// 같은 상품명·검색어의 변형(초성, 영문 발음, 자판 변환)을 키 입력마다 다시 만들지 않도록 기억한다.
// 상품·거래처 이름은 유한하지만, 혹시 모를 무한 증가를 막으려고 상한을 넘으면 비운다.
const VARIANT_CACHE_LIMIT = 50000;
const haystackCache = new Map();
const needleCache = new Map();

const remember = (cache, key, build) => {
  let value = cache.get(key);
  if (value === undefined) {
    if (cache.size >= VARIANT_CACHE_LIMIT) cache.clear();
    value = build(key);
    cache.set(key, value);
  }
  return value;
};

const buildHaystacks = (name) => [...new Set([
  normalizeSearchText(name),
  normalizeSearchText(getChosungText(name)),
  normalizeSearchText(expandEnglishToKoreanSound(name)),
  normalizeSearchText(expandEnglishToKoreanSound(name, EN_LETTER_ALT_SOUND)),
])];

const buildNeedles = (query) => {
  const normalizedQuery = normalizeSearchText(query);
  const keyboardQuery = normalizeSearchText(convertEnglishKeyboardToKorean(query));
  // 자모만 바꾼 것(초성 검색용)과 글자로 합친 것("xodms" → "태은") 둘 다 찾는다.
  const composedQuery = normalizeSearchText(toHangul(query));
  const queryPhonetic = normalizeSearchText(expandEnglishToKoreanSound(query));
  return {
    needles: [...new Set([normalizedQuery, keyboardQuery, composedQuery, queryPhonetic])],
    normalizedQuery,
  };
};

const getSearchVariants = (name, query) => ({
  haystacks: remember(haystackCache, name || '', buildHaystacks),
  ...remember(needleCache, query || '', buildNeedles),
});

// 검색어를 공백 단위 단어로 나눈다. 공백만 있으면 빈 배열이다.
const tokenizeQuery = (query) => (query || '')
  .split(/\s+/)
  .map((token) => token.trim())
  .filter((token) => normalizeSearchText(token) !== '');

// 단어 하나에 대한 점수다. 0은 정확/부분 일치, 1~3은 오타 개수, Infinity는 불일치다.
const getTokenMatchScore = (name, query) => {
  const { haystacks, needles, normalizedQuery } = getSearchVariants(name, query);
  if (!normalizedQuery) return 0;

  if (haystacks.some((text) => needles.some((needle) => needle && text.includes(needle)))) {
    return 0;
  }

  const maxDistance = allowedTypoCount(normalizedQuery.length);
  let best = Number.POSITIVE_INFINITY;

  for (const text of haystacks) {
    for (const needle of needles) {
      if (!needle) continue;
      const needleMaxDistance = Math.min(maxDistance, allowedTypoCount(needle.length));
      best = Math.min(best, closestSubstringDistance(text, needle, needleMaxDistance, Math.min(best, maxDistance)));
    }
  }

  return best <= maxDistance ? best : Number.POSITIVE_INFINITY;
};

// 놓친 단어 하나가 오타 penalty(최대 3)보다 항상 크도록 잡은 가중치다.
const MISSING_TOKEN_PENALTY = 10;

// 여러 단어로 검색하면 단어가 떨어져 있어도(예: "스텐 20A" → "스텐 파이프 20A") 찾고,
// 일부 단어만 겹쳐도 결과에 남긴다. 다만 모두 맞은 상품보다 뒤로 정렬된다.
// 0은 모든 단어가 정확히 일치, 클수록 오타·미일치가 많고, Infinity는 겹치는 단어가 없는 경우다.
export const getSearchMatchScore = (name, query) => {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return 0;

  const scores = tokens.map((token) => getTokenMatchScore(name, token));
  const matched = scores.filter((score) => Number.isFinite(score));
  if (matched.length === 0) return Number.POSITIVE_INFINITY;

  // 한 글자 단어는 거의 모든 상품에 걸리므로, 그것만 겹쳤을 때는 결과에 넣지 않는다.
  const hasMeaningfulMatch = tokens.some(
    (token, index) => Number.isFinite(scores[index]) && normalizeSearchText(token).length >= 2,
  );
  if (matched.length < tokens.length && !hasMeaningfulMatch) return Number.POSITIVE_INFINITY;

  const typoPenalty = matched.reduce((sum, score) => sum + score, 0) / matched.length;
  return (tokens.length - matched.length) * MISSING_TOKEN_PENALTY + typoPenalty;
};

export const matchesSearchText = (name, query) => Number.isFinite(getSearchMatchScore(name, query));

export const stripCorporatePrefix = (name) => (name || '')
  .replace(/^\s*\((주|유|합|사|재)\)\s*/, '')
  .replace(/^\s*주식회사\s*/, '')
  .trim();

export const matchesChosungPrefix = (target, query) => {
  if (!target || !query) return false;
  const targetChars = target.replace(/[\s()[\]_.,\-~/]/g, '').split('');
  if (targetChars.length < query.length) return false;
  for (let i = 0; i < query.length; i += 1) {
    const qChar = query[i];
    const tChar = targetChars[i];
    if (CHOSUNG_SET.has(qChar)) {
      if (getChosungChar(tChar) !== qChar) return false;
    } else if (tChar.toLowerCase() !== qChar.toLowerCase()) {
      return false;
    }
  }
  return true;
};

/**
 * 상호명(거래처) 검색:
 * 초성 검색(예: "ㅅㅇ", "ㅅ ㅇ", "ㅅ", "td")인 경우 사용자의 요구에 맞춰
 * 반드시 상호의 앞에서부터 일치하는 것만 필터링한다. (예: "ㅅㅇ" -> 앞 두 글자 초성이 'ㅅ', 'ㅇ'인 상호)
 * 비초성 검색어(예: "에너지", "고산")는 접두사 일치 또는 기존 전체 검색(matchesSearchText)을 유지한다.
 */
export const matchesCustomerSearch = (customerName, query) => {
  const q = (query || '').trim();
  if (!q) return true;

  const cleanQ = q.replace(/\s+/g, '');
  if (!cleanQ) return true;

  const isDirectChosung = cleanQ.split('').every((ch) => CHOSUNG_SET.has(ch));
  const convertedEng = convertEnglishKeyboardToKorean(cleanQ);
  const isEngChosung = convertedEng.length > 0 && convertedEng.split('').every((ch) => CHOSUNG_SET.has(ch));

  const candidates = [customerName, stripCorporatePrefix(customerName)].filter(Boolean);

  // 1. 순수 초성 검색 (예: "ㅅㅇ", "ㅅ ㅇ", "ㅅ", "ㅅㅇㅅ")
  if (isDirectChosung) {
    return candidates.some((c) => matchesChosungPrefix(c, cleanQ));
  }

  // 2. 영문 자판으로 친 초성 (예: "td", "t d")
  if (isEngChosung && !/[가-힣]/.test(cleanQ)) {
    return candidates.some((c) => matchesChosungPrefix(c, convertedEng));
  }

  // 3. 초성이 섞인 검색 (예: "서ㅇ")
  if (cleanQ.split('').some((ch) => CHOSUNG_SET.has(ch))) {
    return candidates.some((c) => matchesChosungPrefix(c, cleanQ));
  }

  // 4. 일반 글자 접두사 일치 우선 확인 (예: "서윤", "고산", "119")
  if (candidates.some((c) => matchesChosungPrefix(c, cleanQ))) return true;

  // 영문 자판으로 친 한글 단어 접두사 일치 확인 (예: "xodms" -> "태은")
  if (looksLikeMistypedHangul(q)) {
    const converted = toHangul(q).replace(/\s+/g, '');
    if (candidates.some((c) => matchesChosungPrefix(c, converted))) return true;
  }

  // 5. 초성이 없는 일반 검색어는 기존 전체 검색(부분 일치 등) 적용 (예: "에너지", "플라자")
  return matchesSearchText(customerName, q);
};

// 일반 검색이 실패했을 때만 사용한다. 한글 자모도 비교해 짧은 오타를 찾는다.
export const getSimilarProducts = (products, query, limit = 6, { categoryNamesById = null } = {}) => {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return [];
  const similarity = (value) => {
    const name = normalizeSearchText(value);
    if (!name) return 0;
    return Math.max(...['NFC', 'NFD'].map((form) => {
      const needle = normalizedQuery.normalize(form);
      const text = name.normalize(form);
      const distance = closestSubstringDistance(text, needle, needle.length);
      return Math.max(0, 1 - distance / needle.length);
    }));
  };
  return products.map(product => {
    const catNames = categoryNamesById ? getProductCategoryNames(product, categoryNamesById) : [];
    const values = [
      product.name,
      ...(product.hashtags || []).map(stripHashtagPrefix),
      ...catNames,
    ];
    return {
      product,
      score: Math.max(...values.map(similarity)),
    };
  })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || String(a.product.id).localeCompare(String(b.product.id)))
    .slice(0, limit)
    .map(({ product }) => product);
};

// 카테고리 ID 쌍(mainCategory/subCategory)을 사람이 읽는 이름 사전에 매핑한다.
export const buildCategoryNameMap = (mainCategories = [], subCategories = {}) => {
  const main = new Map();
  const sub = new Map();
  for (const cat of mainCategories || []) {
    if (cat?.id && cat?.name) main.set(String(cat.id), cat.name.trim());
  }
  if (subCategories && typeof subCategories === 'object') {
    for (const list of Object.values(subCategories)) {
      if (!Array.isArray(list)) continue;
      for (const s of list) {
        if (s?.id && s?.name) sub.set(String(s.id), s.name.trim());
      }
    }
  }
  return { main, sub };
};

export const getProductCategoryNames = (product, categoryNameMap) => {
  if (!product?.categories?.length || !categoryNameMap) return [];
  const names = new Set();
  for (const ref of product.categories) {
    const mainName = ref?.mainCategory ? categoryNameMap.main?.get(String(ref.mainCategory)) : null;
    const subName = ref?.subCategory ? categoryNameMap.sub?.get(String(ref.subCategory)) : null;
    if (mainName) names.add(mainName);
    if (subName) names.add(subName);
  }
  return [...names];
};

const canonicalCache = new Map();
const getCanonicalCached = (value) => remember(canonicalCache, value || '', canonicalizeSearchText);

const FIELD_PENALTY_META = 0.2;
const FIELD_PENALTY_DESC = 0.6;
const SYNONYM_PENALTY = 0.3;

const getFieldTokenScore = (fieldText, token, fieldPenalty) => {
  if (!fieldText) return Number.POSITIVE_INFINITY;
  const direct = getTokenMatchScore(fieldText, token);
  let best = Number.isFinite(direct) ? direct + fieldPenalty : Number.POSITIVE_INFINITY;
  const synonymScore = fieldPenalty + SYNONYM_PENALTY;
  if (best <= synonymScore) return best;

  // 동의어·은어 매칭: 원어 직접 매칭이 없거나 더 비쌀 때만 표준 토큰 치환 비교
  const canonicalToken = getCanonicalCached(token);
  if (canonicalToken) {
    const canonicalField = getCanonicalCached(fieldText);
    if (canonicalField && canonicalField.includes(canonicalToken)) {
      best = Math.min(best, synonymScore);
    }
  }
  return best;
};

/**
 * 키오스크·음성 주문용 통합 상품 검색 점수.
 *
 * - 상품명(0) > 카테고리명·해시태그(# 제거)·단일규격(+0.2) > 상품설명(+0.6) 순으로 가중치를 둔다.
 * - 검색어의 여러 단어(예: "에이콘 엘보")가 서로 다른 필드(카테고리명 + 상품명)에 걸쳐 있어도
 *   모든 단어가 맞으면 누락 패널티 없이 상위 결과에 포함한다.
 */
export const getProductSearchScore = (product, query, { categoryNames = [] } = {}) => {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return 0;

  const metaTexts = [
    ...categoryNames,
    ...(product?.hashtags || []).map(stripHashtagPrefix),
    product?.gyu || '',
  ].filter(Boolean);
  const description = product?.description || '';

  const scores = tokens.map((token) => {
    let best = getFieldTokenScore(product?.name || '', token, 0);
    for (const meta of metaTexts) {
      best = Math.min(best, getFieldTokenScore(meta, token, FIELD_PENALTY_META));
    }
    if (description) {
      best = Math.min(best, getFieldTokenScore(description, token, FIELD_PENALTY_DESC));
    }
    return best;
  });

  const matched = scores.filter((score) => Number.isFinite(score));
  if (matched.length === 0) return Number.POSITIVE_INFINITY;

  const hasMeaningfulMatch = tokens.some(
    (token, index) => Number.isFinite(scores[index]) && normalizeSearchText(token).length >= 2,
  );
  if (matched.length < tokens.length && !hasMeaningfulMatch) return Number.POSITIVE_INFINITY;

  const avgPenalty = matched.reduce((sum, score) => sum + score, 0) / matched.length;
  return (tokens.length - matched.length) * MISSING_TOKEN_PENALTY + avgPenalty;
};

export const matchesProductSearch = (product, query, options) => Number.isFinite(getProductSearchScore(product, query, options));
