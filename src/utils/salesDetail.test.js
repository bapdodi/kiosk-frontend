import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDetailLedgerRows, detailRowsToExport } from './salesDetail.js';

test('단일 거래처 원장 전체보기는 건계·일계(2건 이상만), 월계, 총계, 잔액을 정확히 만든다', () => {
  const rows = [
    { date: '26.12.14', voucherNo: 53, kind: 3, itemName: '이태리볼밸브', gyu: '092(나비) 8A', ea: 2, price: 6900, gum: 13800, vat: 1380, balance: 79730, remark: '' },
    { date: '26.12.14', voucherNo: 53, kind: 3, itemName: '디소켓(DRF)', gyu: '100(보수)', ea: 2, price: 6500, gum: 13000, vat: 1300, balance: 94030, remark: '' },
    { date: '26.12.15', voucherNo: 52, kind: 3, itemName: '노허브카플링', gyu: '75A(8mm)', ea: 1, price: 2100, gum: 2100, vat: 210, balance: 96340, remark: '' },
    { date: '26.12.16', voucherNo: 60, kind: 11, itemName: '', gyu: '', ea: 0, price: 0, gum: 10000, vat: 0, balance: 86340, remark: '카드' },
  ];

  const display = buildDetailLedgerRows(rows, { mode: 'ledger', opening: 64550, closing: 86340 });

  assert.equal(display[0].type, 'opening');
  assert.equal(display[0].balance, 64550);

  // 26.12.14 (2건): 건계 + 일계 모두 생성
  assert.equal(display[3].type, 'voucher');
  assert.equal(display[3].label, '건계: No.53');
  assert.equal(display[3].qty, 4);
  assert.equal(display[3].vat, 2680);
  assert.equal(display[3].total, 29480);
  assert.equal(display[3].balance, 94030);
  assert.equal(display[4].type, 'day');
  assert.equal(display[4].label, '일계:26.12.14');

  // 26.12.15 (1건): 건계·일계 생성 안 함
  assert.equal(display[5].type, 'item');
  assert.equal(display[5].itemName, '노허브카플링');
  assert.equal(display[6].type, 'item');
  assert.equal(display[6].itemName, '카드결제');
  assert.equal(display[6].receipt, 10000);

  // 월계·총계·현재 잔액
  assert.equal(display[7].type, 'month');
  assert.equal(display[7].label, '월계:26.12');
  assert.equal(display[7].qty, 5);
  assert.equal(display[7].receipt, 10000);
  assert.equal(display[7].total, 31790);
  assert.equal(display[8].type, 'total');
  assert.equal(display[9].type, 'closing');
  assert.equal(display[9].balance, 86340);

  const exported = detailRowsToExport(display, 'ledger');
  assert.equal(exported.header.length, 10);
  assert.equal(exported.table.length, display.length);
  assert.equal(exported.table[9][8], 86340);
});

test('다중 거래처 매출 전체보기는 거래처명 포함 건계·일계·월계·총계를 만든다', () => {
  const rows = [
    { date: '26.12.01', voucherNo: 10, vendorCode: 1, vendorName: '가나설비', kind: 3, itemName: '엘보', gyu: '15A', ea: 2, price: 1000, gum: 2000, vat: 200, remark: '' },
    { date: '26.12.01', voucherNo: 10, vendorCode: 1, vendorName: '가나설비', kind: 3, itemName: '티', gyu: '15A', ea: 3, price: 1000, gum: 3000, vat: 300, remark: '' },
    { date: '26.12.02', voucherNo: 11, vendorCode: 2, vendorName: '다라설비', kind: 3, itemName: '소켓', gyu: '20A', ea: 1, price: 4000, gum: 4000, vat: 400, remark: '' },
  ];

  const display = buildDetailLedgerRows(rows, { mode: 'sales' });

  assert.equal(display[2].type, 'voucher');
  assert.equal(display[2].label, '건계: No.10 · 가나설비');
  assert.equal(display[2].supply, 5000);
  assert.equal(display[3].type, 'day');
  assert.equal(display[3].label, '일계:26.12.01');
  assert.equal(display[5].type, 'month');
  assert.equal(display[6].type, 'total');
  assert.equal(display[6].total, 9900);

  const exported = detailRowsToExport(display, 'sales');
  assert.equal(exported.header[1], '거래처');
  assert.equal(exported.table.length, display.length);
});
