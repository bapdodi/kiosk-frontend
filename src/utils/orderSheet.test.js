import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOrderSheetHtml, getPrintableOrderLines } from './orderSheet.js';

test('getPrintableOrderLines는 수량이 비어 있거나 품명만 입력한 줄을 포함하고 빈 줄은 뺀다', () => {
  const rows = [
    { itemCode: 101, itemName: '볼밸브', ea: '' },
    { itemCode: null, itemName: '  수동 품목  ', ea: '' },
    { itemCode: null, itemName: '   ', ea: '5' },
    null,
    { itemCode: 202, itemName: '엘보', ea: '3' },
  ];
  const result = getPrintableOrderLines(rows);
  assert.equal(result.length, 3);
  assert.deepEqual(result.map(r => r.itemName), ['볼밸브', '  수동 품목  ', '엘보']);
});

test('수량이 비어 있는 초안 줄은 수량·금액·부가세 칸을 비우고 이하여백을 표시한다', () => {
  const html = buildOrderSheetHtml({
    vendorName: '태은플라자',
    date: '26.12.26',
    lines: [{ itemName: '동관', gyu: '15A', danwi: '본', ea: '', price: 12000 }],
  });
  assert.match(html, /<title>발주서 - 태은플라자<\/title>/);
  assert.match(html, /<td>동관<\/td><td class="gyu">15A<\/td>/);
  assert.match(html, /<td class="c danwi">본<\/td><td class="r ea"><\/td>/);
  assert.match(html, /<td class="r price">12,000<\/td><td class="r gum"><\/td>/);
  assert.match(html, /<td class="r vat"><\/td>/);
  assert.match(html, /=====이하여백=====/);
});

test('품목과 거래처가 모두 비어 있으면 깨끗한 빈 발주서 30줄을 만든다', () => {
  const html = buildOrderSheetHtml({ vendorName: '', date: '26.12.26', lines: [] });
  assert.match(html, /<title>발주서<\/title>/);
  assert.match(html, /<div class="to"><span style="display:inline-block;width:45mm"><\/span>귀하<\/div>/);
  assert.doesNotMatch(html, /=====이하여백=====/);
  const tbody = html.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] || '';
  assert.equal((tbody.match(/<tr>/g) || []).length, 30);
});

test('수량이 있거나 저장된 금액이 있는 줄은 합계·전표번호·이하여백을 찍는다', () => {
  const html = buildOrderSheetHtml({
    vendorName: '원우배관',
    date: '26.12.26',
    voucherNo: 7,
    memo: '오전 배송',
    lines: [
      { itemName: '밸브', gyu: '20A', danwi: 'EA', ea: 2, price: 3500 },
      { itemName: '티', gyu: '20A', danwi: 'EA', ea: 1, price: 1000, gum: 1000, vat: 100 },
    ],
  }, { bizNo: '123-45-67890', name: '테스트상사' });
  assert.match(html, /No\. 261226-007-1\/1/);
  assert.match(html, /123-45-67890/);
  assert.match(html, /<span>합계금액<\/span><span>8,800 원<\/span>/);
  assert.match(html, /<td class="r ea">2<\/td>/);
  assert.match(html, /<td class="r gum">7,000<\/td>/);
  assert.match(html, /<td class="r vat">700<\/td>/);
  assert.match(html, /메모: 오전 배송/);
  assert.match(html, /=====이하여백=====/);
});
