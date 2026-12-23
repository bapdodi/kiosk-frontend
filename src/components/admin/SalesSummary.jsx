import { useEffect, useState } from 'react';
import { exportTableXlsx, printTable } from '../../utils/statement';
import { number, yearAgo } from '../../utils/sales';

const BY = { customer: '거래처별', item: '품목별', day: '일별', month: '월별' };
// 일·월 키(yy.MM.dd)는 해를 하나 올려 올해 키와 맞춘다.
const nextYear = (key, by) => by === 'day' || by === 'month' ? String(Number(key.slice(0, 2)) + 1).padStart(2, '0') + key.slice(2) : key;

async function load(from, to, by, signal) {
  const response = await fetch('/api/erp-sales/admin/summary?' + new URLSearchParams({ from, to, by }), { signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

/** 매출 집계와 작년 같은 기간 비교. */
export default function Summary({ query }) {
  const [by, setBy] = useState('customer');
  const [sort, setSort] = useState(null);
  const [limit, setLimit] = useState(200);
  const [state, setState] = useState({});
  const { from, to } = query;
  const key = [from, to, by].join();
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([load(from, to, by, controller.signal),
      load(yearAgo(from), yearAgo(to), by, controller.signal).catch(() => null)]) // 작년 장부가 없어도 올해 집계는 보여 준다
      .then(([rows, last]) => setState({ key: [from, to, by].join(), rows, last }))
      .catch(e => { if (!controller.signal.aborted) setState({ key: [from, to, by].join(), error: e.message || '집계를 불러오지 못했습니다.' }); });
    return () => controller.abort();
  }, [from, to, by]);
  const { rows, last, error } = state.key === key ? state : {};
  const before = new Map((last || []).map(r => [nextYear(String(r.key), by), Number(r.amount)]));
  const list = (rows || []).map(r => ({ ...r, last: before.get(String(r.key)) ?? 0, profit: Number(r.amount) - Number(r.cost) }));
  const time = by === 'day' || by === 'month';
  const active = sort || { field: time ? 'key' : 'amount', direction: time ? 1 : -1 };
  list.sort((a, b) => active.direction * (active.field === 'key' || active.field === 'name'
    ? String(a[active.field]).localeCompare(String(b[active.field]), 'ko', { numeric: true }) : a[active.field] - b[active.field]));
  const columns = [[BY[by].slice(0, -1), time ? 'key' : 'name'], ['전표 수', 'vouchers'], ...(by === 'item' ? [['수량', 'ea']] : []),
    ['공급가액', 'amount'], ['부가세', 'vat'], ...(last ? [['작년 같은 기간', 'last']] : []), ['추정 이익', 'profit']];
  const label = r => time ? '20' + r.key : r.name || String(r.key);
  const table = () => list.map(r => columns.map(([, f], i) => i ? Number(r[f]) : label(r)));
  const sum = f => list.reduce((s, r) => s + Number(r[f]), 0);
  const total = sum('amount'), lastTotal = (last || []).reduce((s, r) => s + Number(r.amount), 0);
  const title = `${BY[by]} 매출`;
  return <>
    <div className="form-row">
      <div className="tabs" role="group" aria-label="집계 기준">{Object.entries(BY).map(([k, v]) =>
        <button key={k} aria-pressed={by === k} onClick={() => { setBy(k); setSort(null); setLimit(200); }}>{v}</button>)}</div>
      <button disabled={!rows} onClick={() => printTable(title, `${from} ~ ${to} · 공급가액 ${number(total)}원`, columns.map(c => c[0]), table())}>인쇄</button>
      <button disabled={!rows} onClick={() => exportTableXlsx(`${title}_${from}_${to}`, columns.map(c => c[0]), table())}>엑셀</button>
    </div>
    {!rows ? <p role="status">{error || '집계 중…'}</p> : <>
      <div className="ledger-stats plain">
        {Object.entries({ '공급가액': number(total) + '원', '작년 같은 기간': last ? number(lastTotal) + '원' : '장부 없음',
          '작년 대비': lastTotal > 0 ? `${total >= lastTotal ? '+' : ''}${((total / lastTotal - 1) * 100).toFixed(1)}%` : '—',
          '추정 이익': number(sum('profit')) + '원' }).map(([k, v]) => <div key={k}>{k}<strong>{v}</strong></div>)}
      </div>
      <small>추정 이익은 판매 당시 원가가 아니라 지금 입고가로 계산한 값입니다. 입고가가 비어 있는 품목은 이익이 크게 나옵니다.</small>
      <div className="ledger-scroll"><table className="erp-sheet freeze-1 text-1">
        <thead><tr>{columns.map(([t, f]) => <th key={f} aria-sort={active.field === f ? active.direction > 0 ? 'ascending' : 'descending' : 'none'}>
          <button onClick={() => setSort({ field: f, direction: active.field === f ? -active.direction : f === 'name' || f === 'key' ? 1 : -1 })}>
            {t}{active.field === f ? active.direction > 0 ? ' ↑' : ' ↓' : ''}</button></th>)}</tr></thead>
        <tbody>{list.slice(0, limit).map(r => <tr key={r.key}>{columns.map(([, f], i) =>
          <td key={f}>{i ? number(r[f]) : <b>{label(r)}</b>}</td>)}</tr>)}</tbody>
      </table></div>
      {limit < list.length && <button onClick={() => setLimit(limit + 300)}>더 보기 ({number(limit)} / {number(list.length)})</button>}
    </>}
  </>;
}
