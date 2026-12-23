import test from 'node:test';
import assert from 'node:assert/strict';
import { newLine, period, tierPrice, vatOf, yearAgo, number } from './sales.js';

test('기간 단추는 한국 날짜와 월 경계를 지킨다', () => {
  const now = new Date('2026-12-31T16:00:00Z'); // 한국은 2027-01-01
  assert.deepEqual(period('오늘', now), { from: '2027-01-01', to: '2027-01-01' });
  assert.deepEqual(period('지난달', now), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(period('올해', now), { from: '2027-01-01', to: '2027-01-01' });
  assert.equal(yearAgo('2028-02-29'), '2027-02-28');
});

test('새 줄은 반품 음수와 원 미만 버림을 ERP 와 같게 계산한다', () => {
  assert.equal(vatOf(-2005, true), -200);
  assert.deepEqual([newLine({ ea: '-1', price: '2005' }, true).vat, newLine({ ea: '3', price: '150' }, false).vat], [-200, 0]);
  assert.equal(newLine({ ea: '0', price: '10' }, true).invalid, true);
  assert.equal(newLine({ ea: '1.5', price: '10' }, true).invalid, true);
});

test('B단가 거래처는 B단가, 비면 A단가', () => {
  assert.equal(tierPrice({ OUTA: 100, OUTB: 90 }, 3), 90);
  assert.equal(tierPrice({ OUTA: 100, OUTB: 0 }, 3), 100);
  assert.equal(tierPrice({ OUTA: 100, OUTB: 90 }, 2), 100);
});

test('금액은 반올림하고 -0 을 0 으로 적는다', () => {
  assert.deepEqual([-0, -0.3, 1234.6, -5000, null].map(number), ['0', '0', '1,235', '-5,000', '0']);
});
