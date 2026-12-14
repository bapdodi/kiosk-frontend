import assert from 'node:assert/strict';
import test from 'node:test';
import { searchStock } from './stockSearch.js';

const items = [
  ['가스밸브','20A'], ['스텐엘보','25A'], ['국산 스텐엘보','20A'],
  ['스텐엘보 장형','20A'], ['스텐엘보','20A'], ['스텐엘보','120A'],
].map(([ITEM,GYU], CODE) => ({ITEM,GYU,CODE}));
const find = query => searchStock(items,query).map(row => row.CODE);

test('품명과 규격을 모두 확인하고 일치 상품을 먼저 표시한다', () => {
  assert.deepEqual(find('스텐엘보 20a'), [4,2,3]);
  assert.deepEqual(find('스텐엘보20A'), [4,2]);
  assert.deepEqual(find('스텐 엘보'), [1,4,5,3,2]);
  assert.deepEqual(find('20A 스텐엘보'), [4,2,3]);
  assert.deepEqual(find('20A'), [0,2,3,4]);
  assert.deepEqual(find('스텐엘보 30A'), []);
  assert.deepEqual(find('20'), [0,2,3,4]);
});
test('초성과 한영 전환 및 검색 초기화', () => {
  assert.deepEqual(find('ㅅㅌㅇㅂ 25A'), [1]);
  assert.deepEqual(find('tmxpsdpfqh 25A'), [1]);
  assert.deepEqual(find(''), [0,1,2,3,4,5]);
});
