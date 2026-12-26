import { useEffect, useRef, useState } from 'react';
import { matchesSearchText } from '../../utils/search';
import { exportTableXlsx, printTable } from '../../utils/statement';
import { editable, number, period, send } from '../../utils/sales';
import { buildDetailLedgerRows, detailRowsToExport } from '../../utils/salesDetail';
import SalesDetailSheet from './SalesDetailSheet';
import { ReceiptForm } from './SaleForms';

const KINDS = { 3: '매출', 5: '입금', 11: '카드', 4: '매입', 6: '지급' };
const date = value => value ? '20' + value : '—';

/** 거래처 원장: 기간 전 잔액에서 시작해 전표마다 잔액을 이어 간다. */
function Ledger({ customer, close, changed }) {
  const dialog = useRef(null);
  const [form, setForm] = useState(() => period('이번 달'));
  const [revision, refresh] = useState(0);
  const [state, setState] = useState({});
  const [receipt, setReceipt] = useState(false);
  const [message, setMessage] = useState('');
  const [expanded, setExpanded] = useState(false);
  const path = (expanded ? '/api/erp-sales/admin/ledger/detail?' : '/api/erp-sales/admin/ledger?')
    + new URLSearchParams({ customer: customer.code, ...form });
  const key = path + revision;
  useEffect(() => { dialog.current.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch(path, { signal: controller.signal })
      .then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.error); return d; })
      .then(data => setState({ key, data }))
      .catch(e => { if (!controller.signal.aborted) setState({ key, error: e.message || '원장을 불러오지 못했습니다.' }); });
    return () => controller.abort();
  }, [path, key]);
  const { data, error } = state.key === key ? state : {};
  const header = ['일자', 'No.', '구분', '내용', '매출', '입금', '잔액'];
  // 매입·지급은 서로 상계하는 거래라 부호대로 매출/입금 칸에 나눠 적는다.
  const cells = r => [date(r.date), String(r.voucherNo), KINDS[r.kind],
    [r.firstItem && r.firstItem + (r.lineCount > 1 ? ` 외 ${r.lineCount - 1}` : ''), r.memo].filter(Boolean).join(' · '),
    [5, 11, 4].includes(r.kind) ? '' : r.change, [5, 11, 4].includes(r.kind) ? -r.change : '', r.balance];
  const table = () => [['', '', '', '이전 잔액', '', '', data.opening], ...data.rows.map(cells)];
  const title = `${customer.name} 거래처 원장`;

  async function remove(row) {
    if (!window.confirm(`${date(row.date)} ${KINDS[row.kind]} ${number(-row.change)}원을 ERP에서 지울까요?`)) return;
    try {
      await send('/api/erp-sales/admin/receipts/delete', { date: row.date, lineId: row.lineId, customer: customer.code, amount: -row.change });
      setMessage('입금을 지웠습니다.');
      changed();
    } catch (e) { setMessage(e.message); }
    refresh(v => v + 1);
  }

  const displayRows = data && expanded
    ? buildDetailLedgerRows(data.rows || [], { mode: 'ledger', opening: data.opening, closing: data.closing })
    : [];
  const doPrint = () => {
    if (expanded) {
      const exp = detailRowsToExport(displayRows, 'ledger');
      printTable(title, `${form.from} ~ ${form.to} · 잔액 ${number(data.closing)}원`, exp.header, exp.table);
      return;
    }
    printTable(title, `${form.from} ~ ${form.to} · 잔액 ${number(data.closing)}원`, header, table());
  };
  const doExcel = () => {
    if (expanded) {
      const exp = detailRowsToExport(displayRows, 'ledger');
      exportTableXlsx(`${title}_${form.from}_${form.to}`, exp.header, exp.table);
      return;
    }
    exportTableXlsx(`${title}_${form.from}_${form.to}`, header, table());
  };

  return <dialog ref={dialog} className="ledger voucher" aria-label={title} onCancel={e => { if (e.target === dialog.current) { e.preventDefault(); close(); } }}>
    <header><div><small>거래처 원장 · 코드 {customer.code}{customer.tel && ` · ${customer.tel}`}</small><h2>{customer.name}</h2></div>
      <button onClick={close}>닫기 ×</button></header>
    <div className="form-row">
      {['이번 달', '지난달', '올해'].map(l => <button key={l} onClick={() => setForm(period(l))}>{l}</button>)}
      {['from', 'to'].map(k => <input key={k} type="date" aria-label={k === 'from' ? '시작일' : '종료일'} value={form[k]}
        onChange={e => e.target.value && setForm({ ...form, [k]: e.target.value })} />)}
      <button type="button" className="detail-toggle" aria-pressed={expanded} onClick={() => setExpanded(v => !v)}>
        {expanded ? '전표별 보기' : '전체보기'}
      </button>
      <button onClick={() => setReceipt(true)}>입금 등록</button>
      <button disabled={!data} onClick={doPrint}>인쇄</button>
      <button disabled={!data} onClick={doExcel}>엑셀</button>
    </div>
    {message && <p role="status">{message}</p>}
    {!data ? <p role="status">{error || '원장 조회 중…'}</p> : <>
      {expanded ? (
        <SalesDetailSheet displayRows={displayRows} mode="ledger" />
      ) : (
        <div className="ledger-scroll"><table className="erp-sheet text-4">
          <thead><tr>{[...header, ''].map((t, i) => <th key={i}>{t}</th>)}</tr></thead>
          <tbody><tr><td /><td /><td /><td>이전 잔액</td><td /><td /><td><b>{number(data.opening)}</b></td><td /></tr>
            {data.rows.map(r => <tr key={[r.date, r.voucherNo, r.kind].join('-')}>
              {cells(r).map((v, i) => <td key={i}>{i === 6 ? <b>{number(v)}</b> : typeof v === 'number' ? number(v) : v}</td>)}
              <td>{[5, 11].includes(r.kind) && r.lineCount === 1 && editable(r.date) && <button onClick={() => remove(r)}>지우기</button>}</td>
            </tr>)}</tbody>
        </table></div>
      )}
      <footer>{data.rows.length}건 <strong>잔액 {number(data.closing)}원</strong></footer>
    </>}
    {receipt && <ReceiptForm customer={{ ...customer, balance: data && form.to >= period('오늘').to ? data.closing : customer.balance }}
      close={() => setReceipt(false)}
      saved={text => { setReceipt(false); setMessage(text); refresh(v => v + 1); changed(); }} />}
  </dialog>;
}

/** 거래처별 미수 잔액. */
export default function Balances({ customers, error, changed }) {
  const [query, setQuery] = useState('');
  const [owing, setOwing] = useState(true);
  const [selected, select] = useState(null);
  if (!customers) return <p role="status">{error ? '미수금을 불러오지 못했습니다. 새로고침해 주세요.' : '미수금 조회 중…'}</p>;
  const rows = customers.filter(c => (!owing || c.balance > 0) && (!query.trim() || matchesSearchText(c.name, query.trim()) || String(c.code) === query.trim()));
  const due = customers.filter(c => c.balance > 0), sum = (list, f) => list.reduce((s, c) => s + Number(c[f]), 0);
  const header = ['거래처', '코드', '전화', '이번 달 매출', '이번 달 입금', '미수 잔액', '마지막 매출', '마지막 입금'];
  const table = rows.map(c => [c.name, String(c.code), c.tel, Number(c.monthSales), Number(c.monthReceipts), Number(c.balance), date(c.lastSale), date(c.lastReceipt)]);
  return <>
    <div className="ledger-stats plain">
      {Object.entries({ '이번 달 매출': sum(customers, 'monthSales'), '이번 달 입금': sum(customers, 'monthReceipts'),
        '미리 받은 돈': -sum(customers.filter(c => c.balance < 0), 'balance'), [`미수금 · ${due.length}곳`]: sum(due, 'balance') }).map(([k, v]) =>
        <div key={k}>{k}<strong>{number(v)}원</strong></div>)}
    </div>
    <div className="form-row">
      <input type="search" aria-label="거래처 검색" placeholder="거래처 이름 또는 코드" value={query} onChange={e => setQuery(e.target.value)} />
      <label><input type="checkbox" checked={owing} onChange={e => setOwing(e.target.checked)} /> 미수 있는 곳만</label>
      <button onClick={() => printTable('거래처별 미수금', `${period('오늘').to} · ${rows.length}곳`, header, table)}>인쇄</button>
      <button onClick={() => exportTableXlsx(`미수금_${period('오늘').to}`, header, table)}>엑셀</button>
    </div>
    <div className="ledger-scroll"><table className="erp-sheet freeze-1 text-3">
      <thead><tr>{header.map(t => <th key={t}>{t}</th>)}</tr></thead>
      <tbody>{rows.map(c => <tr key={c.code}>
        <td><button onClick={() => select(c)}>{c.name || c.code} ›</button></td><td>{c.code}</td><td>{c.tel}</td>
        <td>{number(c.monthSales)}</td><td>{number(c.monthReceipts)}</td>
        <td><b>{number(c.balance)}</b></td><td>{date(c.lastSale)}</td><td>{date(c.lastReceipt)}</td>
      </tr>)}</tbody>
    </table></div>
    {!rows.length && <p>조건에 맞는 거래처가 없습니다.</p>}
    {selected && <Ledger customer={selected} changed={changed} close={() => select(null)} />}
  </>;
}
