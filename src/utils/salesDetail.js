// 경영박사식 품목별 거래처 원장·매출 전체보기 행 조립 및 내보내기 변환.

const zero = () => ({ qty: 0, receipt: 0, supply: 0, vat: 0, total: 0 });
const add = (acc, item) => {
  acc.qty += item.qty;
  acc.receipt += item.receipt;
  acc.supply += item.supply;
  acc.vat += item.vat;
  acc.total += item.total;
};

function toItemRow(r, mode) {
  const kind = Number(r.kind ?? 3);
  const gum = Number(r.gum || 0);
  const vat = Number(r.vat || 0);
  const ea = Number(r.ea || 0);
  const price = r.price == null ? null : Number(r.price);

  if (mode === 'ledger') {
    if (kind === 5 || kind === 11) {
      return {
        type: 'item',
        kind,
        isReceipt: true,
        date: r.date,
        voucherNo: r.voucherNo,
        itemName: kind === 11 ? '카드결제' : '입금',
        gyu: '',
        qty: 0,
        price: null,
        receipt: gum,
        supply: 0,
        vat: 0,
        total: 0,
        balance: Number(r.balance || 0),
        remark: r.remark || '',
      };
    }
    if (kind === 4) {
      return {
        type: 'item',
        kind,
        isReceipt: true,
        date: r.date,
        voucherNo: r.voucherNo,
        itemName: `[매입] ${r.itemName || ''}`.trim(),
        gyu: r.gyu || '',
        qty: ea,
        price,
        receipt: gum + vat,
        supply: 0,
        vat,
        total: 0,
        balance: Number(r.balance || 0),
        remark: r.remark || '',
      };
    }
    if (kind === 6) {
      return {
        type: 'item',
        kind,
        isReceipt: true,
        date: r.date,
        voucherNo: r.voucherNo,
        itemName: '지급',
        gyu: '',
        qty: 0,
        price: null,
        receipt: -gum,
        supply: 0,
        vat: 0,
        total: 0,
        balance: Number(r.balance || 0),
        remark: r.remark || '',
      };
    }
    return {
      type: 'item',
      kind,
      isReceipt: false,
      date: r.date,
      voucherNo: r.voucherNo,
      itemName: r.itemName || '',
      gyu: r.gyu || '',
      qty: ea,
      price,
      receipt: 0,
      supply: gum,
      vat,
      total: gum + vat,
      balance: Number(r.balance || 0),
      remark: r.remark || '',
    };
  }

  return {
    type: 'item',
    kind,
    isReceipt: false,
    date: r.date,
    voucherNo: r.voucherNo,
    vendorCode: r.vendorCode,
    vendorName: r.vendorName || '',
    itemName: r.itemName || '',
    gyu: r.gyu || '',
    qty: ea,
    price,
    receipt: 0,
    supply: gum,
    vat,
    total: gum + vat,
    remark: r.remark || '',
  };
}

/**
 * 경영박사 거래처 원장과 같은 규칙으로 건계/일계/월계/총계 행을 끼워 넣는다.
 * - 건계: 같은 전표가 2건 이상일 때만 표시
 * - 일계: 같은 날짜가 2건 이상일 때만 표시
 * - 월계: 월이 바뀌거나 마지막에 표시
 * - 총계: 전체 합계
 * - ledger 모드에서는 맨 앞 이월 잔액, 맨 뒤 현재 잔액 행을 포함한다.
 */
export function buildDetailLedgerRows(rows = [], { mode = 'ledger', opening = 0, closing } = {}) {
  const out = [];
  const isLedger = mode === 'ledger';
  const items = rows.map(r => toItemRow(r, mode));
  let lastBalance = Number(opening || 0);

  if (isLedger) {
    out.push({ type: 'opening', label: '이월 잔액', balance: lastBalance });
  }

  const grandSum = zero();
  let vSum = zero();
  let dSum = zero();
  let mSum = zero();
  let vCount = 0;
  let dCount = 0;

  const voucherKey = item => isLedger
    ? `${item.date}|${item.voucherNo}`
    : `${item.date}|${item.voucherNo}|${item.vendorCode}`;

  const flushVoucher = (item) => {
    if (vCount >= 2) {
      out.push({
        type: 'voucher',
        label: isLedger
          ? `건계: No.${item.voucherNo}`
          : `건계: No.${item.voucherNo}${item.vendorName ? ` · ${item.vendorName}` : ''}`,
        date: item.date,
        voucherNo: item.voucherNo,
        vendorCode: item.vendorCode,
        vendorName: item.vendorName,
        ...vSum,
        ...(isLedger && { balance: lastBalance }),
      });
    }
    vSum = zero();
    vCount = 0;
  };

  const flushDay = (item) => {
    if (dCount >= 2) {
      out.push({
        type: 'day',
        label: `일계:${item.date}`,
        ...dSum,
        ...(isLedger && { balance: lastBalance }),
      });
    }
    dSum = zero();
    dCount = 0;
  };

  const flushMonth = (item) => {
    out.push({
      type: 'month',
      label: `월계:${String(item.date || '').slice(0, 5)}`,
      ...mSum,
      ...(isLedger && { balance: lastBalance }),
    });
    mSum = zero();
  };

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const next = items[i + 1];
    out.push(item);
    add(vSum, item);
    add(dSum, item);
    add(mSum, item);
    add(grandSum, item);
    vCount += 1;
    dCount += 1;
    if (isLedger) lastBalance = item.balance;

    const vEnd = !next || voucherKey(next) !== voucherKey(item);
    const dEnd = !next || next.date !== item.date;
    const mEnd = !next || String(next.date || '').slice(0, 5) !== String(item.date || '').slice(0, 5);

    if (vEnd) flushVoucher(item);
    if (dEnd) flushDay(item);
    if (mEnd) flushMonth(item);
  }

  out.push({
    type: 'total',
    label: '총계',
    ...grandSum,
    ...(isLedger && { balance: closing ?? lastBalance }),
  });

  if (isLedger) {
    out.push({ type: 'closing', label: '현재 잔액', balance: closing ?? lastBalance });
  }

  return out;
}

const fmtDate = value => value ? `20${value}` : '';

export function detailRowsToExport(displayRows, mode = 'ledger') {
  if (mode === 'ledger') {
    const header = ['날짜', '품명', '규격', '수량', '단가', '입금액', '부가세', '합계금액', '잔액', '적요'];
    const table = displayRows.map(r => {
      if (r.type === 'opening' || r.type === 'closing') {
        return ['', r.label, '', '', '', '', '', '', Number(r.balance), ''];
      }
      if (r.type !== 'item') {
        return [r.label, '', '', Number(r.qty), '', Number(r.receipt), Number(r.vat), Number(r.total), Number(r.balance), ''];
      }
      return [
        fmtDate(r.date),
        r.itemName,
        r.gyu,
        r.isReceipt && r.qty === 0 ? '' : Number(r.qty),
        r.price == null ? '' : Number(r.price),
        Number(r.receipt),
        Number(r.vat),
        Number(r.total),
        Number(r.balance),
        r.remark,
      ];
    });
    return { header, table };
  }

  const header = ['날짜', '거래처', '품명', '규격', '수량', '단가', '공급가액', '부가세', '합계금액', '적요'];
  const table = displayRows.map(r => {
    if (r.type !== 'item') {
      return [r.label, '', '', '', Number(r.qty), '', Number(r.supply), Number(r.vat), Number(r.total), ''];
    }
    return [
      fmtDate(r.date),
      r.vendorName,
      r.itemName,
      r.gyu,
      Number(r.qty),
      r.price == null ? '' : Number(r.price),
      Number(r.supply),
      Number(r.vat),
      Number(r.total),
      r.remark,
    ];
  });
  return { header, table };
}
