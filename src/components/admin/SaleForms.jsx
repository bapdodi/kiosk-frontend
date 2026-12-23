import { useEffect, useRef, useState } from 'react';
import { matchesSearchText } from '../../utils/search';
import { lineBody, newLine, number, period, send, toLine } from '../../utils/sales';

const METHODS = [['CARD', '카드'], ['CASH', '현금'], ['TRANSFER', '이체']];

/** 이름이나 코드로 판매 거래처를 고른다. */
export function CustomerPicker({ customers, value, onPick }) {
  const [query, setQuery] = useState('');
  const kw = query.trim();
  const found = kw ? customers.filter(c => matchesSearchText(c.name, kw) || String(c.code) === kw).slice(0, 30) : [];
  if (value) return <div className="picked"><b>{value.name}</b><small>코드 {value.code} · 미수 {number(value.balance)}원</small>
    <button type="button" onClick={() => onPick(null)}>바꾸기</button></div>;
  return <div className="picker">
    <input type="search" autoFocus aria-label="거래처 검색" placeholder="거래처 이름 또는 코드" value={query}
      onChange={e => setQuery(e.target.value)}
      onKeyDown={e => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        if (found.length) onPick(found[0]);
      }} />
    {kw && <ul>{found.map(c => <li key={c.code}><button type="button" onClick={() => onPick(c)}>{c.name} <small>{c.code}</small></button></li>)}
      {!found.length && <li><small>일치하는 거래처가 없습니다.</small></li>}</ul>}
  </div>;
}

/** 품목을 찾아 onPick 으로 넘긴다. Enter 는 맨 위 결과를 고른다. */
export function ItemPicker({ onPick, inputRef }) {
  const [query, setQuery] = useState('');
  const [state, setState] = useState({});
  const kw = query.trim();
  useEffect(() => {
    if (!kw) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch('/api/erp-receiving/admin/items?' + new URLSearchParams({ q: kw }), { signal: controller.signal })
        .then(r => { if (!r.ok) throw new Error(); return r.json(); })
        .then(items => setState({ kw, items }))
        .catch(() => { if (!controller.signal.aborted) setState({ kw, items: [], error: true }); });
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [kw]);
  const items = state.kw === kw ? state.items : null;
  const pick = item => { setQuery(''); onPick(item); };
  return <div className="picker">
    <input ref={inputRef} type="search" aria-label="품목 검색" placeholder="품명·규격으로 찾아 품목 추가" value={query}
      onChange={e => setQuery(e.target.value)}
      onKeyDown={e => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        if (items?.length) pick(items[0]);
      }} />
    {kw && <ul>{(items || []).map(i => <li key={i.CODE}><button type="button" onClick={() => pick(i)}>
      {String(i.ITEM).trim()} <span>{String(i.GYU ?? '').trim()}</span>
      <small>A {number(i.OUTA)} · B {number(i.OUTB)} · 재고 {number(i.JEGO)}</small></button></li>)}
      {!items && <li><small>찾는 중…</small></li>}
      {items && !items.length && <li><small>{state.error ? '품목을 불러오지 못했습니다.' : '일치하는 품목이 없습니다.'}</small></li>}</ul>}
  </div>;
}

/** 새로 넣는 품목 줄. 매출 전표 표(sale-sheet)의 열 순서를 따른다. */
export function AddedRows({ lines, setLines, start, withVat, busy, done, spacer }) {
  const change = (key, field, value) => setLines(lines.map(l => l.key === key ? { ...l, [field]: value } : l));
  return lines.map((raw, i) => {
    const line = newLine(raw, withVat);
    const input = (field, label) => <td className="modified"><input aria-label={`추가 ${i + 1}행 ${label}`} disabled={busy}
      inputMode={field === 'remark' ? 'text' : 'numeric'} maxLength={field === 'remark' ? 255 : 12} value={raw[field]}
      autoFocus={field === 'ea'} onFocus={e => e.target.select()}
      onChange={e => change(raw.key, field, field === 'remark' ? e.target.value : e.target.value.replaceAll(',', ''))}
      onKeyDown={e => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        if (field === 'ea') e.target.closest('td').nextSibling.querySelector('input').focus();
        else done?.();
      }} /></td>;
    return <tr key={raw.key} className={line.invalid ? 'invalid' : ''}>
      <td>{start + i}</td><td><b>{raw.itemName}</b><small>추가</small></td><td>{raw.gyu}</td><td>{raw.danwi}</td>
      {input('ea', '수량')}{input('price', '단가')}
      <td>{number(line.gum)}</td><td>{number(line.vat)}</td><td><b>{number(line.gum + line.vat)}</b></td>
      {input('remark', '적요')}{spacer && <td />}
      <td><button type="button" disabled={busy} onClick={() => setLines(lines.filter(l => l.key !== raw.key))}>빼기</button></td>
    </tr>;
  });
}

function useDialog() {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return ref;
}

/** 새 매출 전표. 거래처의 단가 등급과 부가세 면제 여부를 기본값으로 쓴다. */
export function NewSale({ customers, close, saved }) {
  const dialog = useDialog();
  const search = useRef(null);
  const [requestId] = useState(() => crypto.randomUUID()); // 다시 눌러도 같은 전표가 두 번 들어가지 않는다
  const [customer, setCustomer] = useState(null);
  const [date, setDate] = useState(period('오늘').to);
  const [vat, setVat] = useState(true);
  const [payment, setPayment] = useState('CREDIT');
  const [lines, setLines] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const rows = lines.map(l => newLine(l, vat));
  const amount = rows.reduce((s, l) => s + l.gum, 0), tax = rows.reduce((s, l) => s + l.vat, 0);
  const exit = () => { if (!busy && (!lines.length || window.confirm('작성 중인 전표를 버리고 닫을까요?'))) close(); };

  async function save() {
    const pay = payment === 'CREDIT' ? '외상' : METHODS.find(([k]) => k === payment)[1] + ' 결제';
    if (!window.confirm(`${customer.name} · ${lines.length}행 · 합계 ${number(amount + tax)}원 · ${pay}\nERP에 매출 전표를 저장할까요?`)) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await send('/api/erp-sales/admin/vouchers', { requestId, date, customer: customer.code, vat, payment, lines: lineBody(lines) });
      saved(`${customer.name} 매출 전표 No.${result.voucherNo} 을 저장했습니다.`);
    } catch (e) { setMessage(e.message); setBusy(false); }
  }

  return <dialog ref={dialog} className="ledger voucher" aria-label="새 매출 전표" onCancel={e => { e.preventDefault(); exit(); }}>
    <header><h2>새 매출 전표</h2><button disabled={busy} onClick={exit}>닫기 ×</button></header>
    <div className="form-row">
      <CustomerPicker customers={customers} value={customer} onPick={c => { setCustomer(c); if (c) setVat(!c.vatFree); }} />
      <input type="date" aria-label="거래일" value={date} onChange={e => setDate(e.target.value)} />
      <label><input type="checkbox" checked={vat} onChange={e => setVat(e.target.checked)} /> 부가세</label>
      <select aria-label="결제" value={payment} onChange={e => setPayment(e.target.value)}>
        <option value="CREDIT">외상</option>{METHODS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </div>
    {customer && <ItemPicker inputRef={search} onPick={item => setLines([...lines, toLine(item, customer.danga)])} />}
    <div className="ledger-scroll"><table className="erp-sheet sale-sheet freeze-2">
      <thead><tr>{['No.', '품명', '규격', '단위', '수량', '단가', '금액', '부가세', '합계', '적요', ''].map((t, i) => <th key={i}>{t}</th>)}</tr></thead>
      <tbody><AddedRows lines={lines} setLines={setLines} start={1} withVat={vat} busy={busy} done={() => search.current?.focus()} />
        {!lines.length && <tr><td /><td colSpan={10}>{customer ? '품목을 찾아 넣으세요. 반품은 수량을 음수로 적습니다.' : '거래처를 먼저 고르세요.'}</td></tr>}</tbody>
    </table></div>
    <footer>{lines.length}행 · 공급가액 {number(amount)}원 · 부가세 {number(tax)}원 <strong>합계 {number(amount + tax)}원</strong></footer>
    {message && <p role="alert">{message}</p>}
    <div className="sale-actions"><span>오늘 기준 7일 이내 날짜만 저장됩니다.</span>
      <button className="primary" disabled={busy || !customer || !lines.length || rows.some(l => l.invalid)} onClick={save}>{busy ? '저장 중…' : 'ERP 저장'}</button></div>
  </dialog>;
}

/** 입금 등록. voucherNo 가 있으면 그 매출 전표에 붙인다. */
export function ReceiptForm({ customers, customer: fixed, voucherNo, date: fixedDate, amount: initial, close, saved }) {
  const dialog = useDialog();
  const [requestId] = useState(() => crypto.randomUUID());
  const [customer, setCustomer] = useState(fixed || null);
  const [date, setDate] = useState(fixedDate || period('오늘').to);
  const [method, setMethod] = useState('CARD');
  const [amount, setAmount] = useState(initial ? String(initial) : '');
  const [memo, setMemo] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const value = /^-?\d+$/.test(amount) ? Number(amount) : 0;

  async function save(e) {
    e.preventDefault();
    const label = METHODS.find(([k]) => k === method)[1];
    if (!window.confirm(`${customer.name} · ${label} ${number(value)}원을 ERP에 입금으로 등록할까요?`)) return;
    setBusy(true);
    setMessage('');
    try {
      await send('/api/erp-sales/admin/receipts', { requestId, date, customer: customer.code, voucherNo: voucherNo ?? null, method, amount: value, memo });
      saved(`${customer.name} ${label} ${number(value)}원을 등록했습니다.`);
    } catch (err) { setMessage(err.message); setBusy(false); }
  }

  return <dialog ref={dialog} className="ledger voucher small" aria-label="입금 등록" onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <header><h2>입금 등록{voucherNo != null && ` · 전표 No.${voucherNo}`}</h2><button disabled={busy} onClick={close}>닫기 ×</button></header>
    {fixed ? <div className="picked"><b>{fixed.name}</b>{fixed.balance != null && <small>미수 {number(fixed.balance)}원</small>}</div>
      : <CustomerPicker customers={customers} value={customer} onPick={setCustomer} />}
    <form className="receipt" onSubmit={save}>
      <label>날짜<input type="date" required disabled={voucherNo != null} value={date} onChange={e => setDate(e.target.value)} /></label>
      <label>방법<select value={method} onChange={e => setMethod(e.target.value)}>{METHODS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label>금액<input inputMode="numeric" required placeholder="환불은 -로 입력" value={amount && value ? number(value) : amount}
        onChange={e => setAmount(e.target.value.replaceAll(',', ''))} /></label>
      <label>메모<input maxLength={100} value={memo} onChange={e => setMemo(e.target.value)} /></label>
      {message && <p role="alert">{message}</p>}
      <button type="submit" disabled={busy || !customer || !value}>{busy ? '저장 중…' : 'ERP 저장'}</button>
    </form>
  </dialog>;
}
