import { useEffect, useRef, useState } from 'react';
import './ledger.css';

const number = value => Number(value ?? 0).toLocaleString('ko-KR');
const total = row => Number(row.totalAmount) + Number(row.totalVat);
const iso = date => date.toISOString().slice(0, 10);

function period(label) {
  const day = new Date(new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }));
  if (label === '어제') day.setUTCDate(day.getUTCDate() - 1);
  const to = iso(day);
  if (label === '이번 달') day.setUTCDate(1);
  if (label === '이번 주') day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return { from: iso(day), to };
}

function useHistory(path) {
  const [state, setState] = useState({});
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/erp-receiving/admin/history' + path, { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error();
        return response.json();
      })
      .then(data => setState({ path, data }))
      .catch(() => {
        if (!controller.signal.aborted) setState({ path, error: true });
      });
    return () => controller.abort();
  }, [path]);
  return state.path === path ? state : {};
}

const fields = ['ea', 'price', 'remark'];
const labels = ['수량', '단가', '적요'];

function calculate(line, draft) {
  const ea = draft.ea ?? String(line.ea);
  const price = draft.price ?? String(line.price);
  const remark = draft.remark ?? line.remark;
  const numeric = ea !== String(line.ea) || price !== String(line.price);
  const invalid = numeric && (!/^-?\d+$/.test(ea) || !Number(ea) || Math.abs(ea) > 999999
    || !/^\d+$/.test(price) || Number(price) > 2147483647);
  const gum = numeric && !invalid ? Number(ea) * Number(price) : Number(line.gum);
  const vat = numeric && !invalid ? (Number(line.vat) ? Math.trunc(gum/10) : 0) : Number(line.vat);
  const change = numeric || remark !== line.remark
    ? { lineId: line.lineId, remark, ...(numeric && { ea: Number(ea), price: Number(price) }) } : null;
  return { ...line, ea, price, remark, gum, vat, invalid, change };
}

function Voucher({ row, close, saved }) {
  const dialog = useRef(null);
  const { erpDate, voucherNo, vendorCode, vendorName } = row;
  const { data, error } = useHistory('/detail?' + new URLSearchParams({ kind: 3, date: erpDate, voucherNo, vendorCode }));
  const [draft, setDraft] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { dialog.current.showModal(); }, []);
  const lines = (data?.lines || []).map((line,i) => calculate(line,draft[i] || {}));
  const changes = lines.map(l => l.change).filter(Boolean);
  const invalid = lines.some(l => l.invalid);
  const amount = lines.reduce((sum,l) => sum + l.gum,0);
  const vat = lines.reduce((sum,l) => sum + l.vat,0);
  const editable = data?.version && !data.readOnlyReason;

  function exit() {
    if (!busy && (!changes.length || window.confirm('저장하지 않은 변경 내용을 버리고 닫을까요?'))) close();
  }

  function move(e, i, col) {
    if (e.nativeEvent.isComposing) return;
    const step = e.shiftKey ? -1 : 1;
    const vertical = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (e.key !== 'Enter' && !vertical) return;
    e.preventDefault();
    const cells = [...dialog.current.querySelectorAll('input:not([readonly])')];
    const next = vertical ? cells.find(c => c.dataset.cell === (i+vertical)+'-'+col)
      : cells[cells.indexOf(e.target)+step];
    next?.focus();
  }

  function paste(e, i, col) {
    const value = e.clipboardData.getData('text/plain').replace(/\r/g,'').replace(/\n$/,'');
    if (!/[\t\n]/.test(value)) return;
    e.preventDefault();
    const next = { ...draft };
    for (const [offset, text] of value.split('\n').entries()) {
      const index = i + offset;
      next[index] = { ...draft[index] };
      for (const [j, cell] of text.split('\t').entries()) {
        const field = fields[col+j];
        if (!lines[index] || !field || (field !== 'remark' && lines[index].amountLock)) {
          return setMessage('붙여넣을 범위에 잠긴 셀이 있거나 전표 범위를 벗어났습니다.');
        }
        next[index][field] = field === 'remark' ? cell : cell.trim().replaceAll(',','');
      }
      if (calculate(data.lines[index],next[index]).invalid || next[index].remark?.length > 255)
        return setMessage('붙여넣을 수량, 단가와 적요 길이를 확인하세요.');
    }
    setDraft(next);
    setMessage('');
  }

  async function save() {
    if (!window.confirm(changes.length+'행을 수정합니다. 합계 '+number(total(data))+'원 → '+number(amount+vat)+'원\n수량 변경 시 현재고도 달라집니다. ERP에 저장할까요?')) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/erp-receiving/admin/sales/edit', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ date:erpDate, voucherNo, vendorCode, version:data.version, changes }),
      });
      const result = await response.json();
      if (!response.ok || !result.version) {
        setMessage(response.status === 400 ? result.error : '저장 결과를 확인하지 못했습니다. 전표를 다시 조회하세요.');
        return;
      }
      saved();
    } catch {
      setMessage('연결이 끊겼습니다. 저장 여부를 다시 조회하세요.');
    } finally { setBusy(false); }
  }

  function cell(line,i,col) {
    const field = fields[col];
    const locked = !editable || (col < 2 && line.amountLock);
    const changed = String(data.lines[i][field]) !== line[field];
    return <td className={changed ? 'modified' : ''}>
      {locked ? (col === 2 ? line.remark : number(line[field])) :
        <input aria-label={i+1+'행 '+labels[col]} data-cell={i+'-'+col}
          inputMode={col === 2 ? 'text' : 'numeric'} maxLength={col === 2 ? 255 : 16}
          disabled={busy} value={line[field]} onFocus={e => e.target.select()}
          title={changed ? '수정 전 '+data.lines[i][field] : labels[col]}
          onPaste={e => paste(e,i,col)} onKeyDown={e => move(e,i,col)}
          onChange={e => {
            setMessage('');
            const value = col === 2 ? e.target.value : e.target.value.replaceAll(',','');
            setDraft({ ...draft, [i]:{...draft[i],[field]:value} });
          }} />}
    </td>;
  }

  return <dialog ref={dialog} className="ledger voucher" onCancel={e => { e.preventDefault(); exit(); }} aria-label="매출 전표 상세">
    <header><div><small>매출 전표 · 20{erpDate} · No. {voucherNo}</small><h2>{vendorName || vendorCode}</h2></div>
      <button disabled={busy} onClick={exit}>닫기 ×</button></header>
    {!data ? <p role="status">{error ? '전표를 불러오지 못했습니다. 닫고 다시 열어 주세요.' : '전표 조회 중…'}</p> :
      <>
        <small>{data.readOnlyReason || (editable ? 'Enter 다음 칸 · ↑ ↓ 행 이동 · 수량과 단가는 엑셀에서 여러 행 붙여넣기 가능' : '읽기 전용')}</small>
        <div className="ledger-scroll"><table className="erp-sheet sale-sheet freeze-2">
          <thead><tr>{['No.','품명','규격','단위','수량','단가','금액','부가세','합계','적요','메모'].map(label => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{lines.map((line, i) => <tr key={line.lineId} className={line.invalid ? 'invalid' : ''}>
            <td>{line.editNo ?? i+1}</td><td><b>{line.itemName || line.itemCode}</b>
              {line.amountLock && <small>{line.amountLock} · 수량 및 단가 고정</small>}</td>
            <td>{line.gyu}</td><td>{line.danwi}</td>{cell(line,i,0)}{cell(line,i,1)}
            <td>{number(line.gum)}</td><td>{number(line.vat)}</td><td><b>{number(line.gum+line.vat)}</b></td>
            {cell(line,i,2)}<td>{line.memo || '—'}</td>
          </tr>)}</tbody>
        </table></div>
        <footer>{lines.length}행 · 공급가액 {number(amount)}원 · 부가세 {number(vat)}원
          <strong>합계 {number(amount+vat)}원</strong></footer>
        {(message || invalid) && <p role="alert">{message || '수량은 0이 아닌 정수, 단가는 0 이상의 정수로 입력하세요.'}</p>}
        {editable && <div className="sale-actions">
          <span>{changes.length ? changes.length+'행 변경 · 기존 합계 '+number(total(data))+'원' : '변경 없음'}</span>
          <button disabled={!changes.length || busy} onClick={() => { setDraft({}); setMessage(''); }}>되돌리기</button>
          <button disabled={!changes.length || busy || invalid} onClick={save}>{busy ? '저장 중…' : 'ERP 저장'}</button>
        </div>}
      </>}
  </dialog>;
}
function Results({ query, saved }) {
  const { data, error } = useHistory('?' + new URLSearchParams({ ...query, kind: 3 }));
  const [selected, select] = useState(null);
  const [limit, setLimit] = useState(100);
  if (!data) return <p role="status">{error ? '매출을 불러오지 못했습니다. 기간을 확인하고 다시 조회해 주세요.' : '매출 조회 중…'}</p>;
  const sum = field => data.reduce((v, row) => v + Number(row[field] || 0), 0);
  const net = sum('totalAmount'), returns = sum('returnsAmount'), vat = sum('totalVat');
  return <>
    <div className="ledger-stats">
      {Object.entries({'총매출':net + returns,'반품':returns,'실매출':net,'부가세':vat,'합계 · 부가세 포함':net + vat}).map(([name,value]) =>
        <div key={name}>{name}<strong>{number(value)}원</strong></div>)}
    </div>
    <header><b>매출 전표 {number(data.length)}건</b><small>{query.from} ~ {query.to} {query.q}</small></header>
    {!data.length ? <p>조건에 맞는 매출 전표가 없습니다.</p> :
      <div className="ledger-scroll"><table className="erp-sheet freeze-1">
        <thead><tr>{['거래처','일자','No.','대표 품목','행 수','공급가액','부가세','합계'].map(t => <th key={t}>{t}</th>)}</tr></thead>
        <tbody>{data.slice(0,limit).map(row => <tr key={[row.erpDate,row.voucherNo,row.vendorCode].join('-')} onClick={() => select(row)}>
          <td><button onClick={() => select(row)}>{row.vendorName || row.vendorCode} ›</button></td>
          <td>20{row.erpDate}</td><td>{row.voucherNo}</td>
          <td>{row.firstItem || '—'}</td><td>{row.lineCount}</td>
          <td>{number(row.totalAmount)}</td><td>{number(row.totalVat)}</td><td><b>{number(total(row))}원</b></td>
        </tr>)}</tbody>
      </table></div>}
    {limit < data.length && <button onClick={() => setLimit(limit + 100)}>100건 더 보기</button>}
    {selected && <Voucher saved={saved} row={selected} close={() => select(null)} />}
  </>;
}

export default function SalesPage() {
  const [form, setForm] = useState(() => ({ ...period('오늘'), q: '' }));
  const [query, setQuery] = useState(form);
  const [revision, refresh] = useState(0);
  const [notice, setNotice] = useState('');
  function search(next) {
    setNotice('');
    setForm(next);
    setQuery(next);
    refresh(v => v + 1);
  }
  return <section className="ledger">
    <h2>매출 조회</h2>
    <form onSubmit={e => { e.preventDefault(); search(form); }}>
      <div>{['오늘','어제','이번 주','이번 달'].map(label =>
        <button type="button" key={label} onClick={() => search({...form,...period(label)})}>{label}</button>)}</div>
      <div>{['from','to'].map(key => <input key={key} type="date" required aria-label={key === 'from' ? '시작일' : '종료일'}
        min={key === 'to' ? form.from : '2000-01-01'} max="2099-12-31" value={form[key]} onChange={e => setForm({...form,[key]:e.target.value})} />)}</div>
      <input type="search" placeholder="거래처, 품명, 규격 검색" aria-label="전표 검색" value={form.q} onChange={e => setForm({...form,q:e.target.value})} />
      <button type="submit">조회</button>
    </form>
    {notice && <p role="status">{notice}</p>}
    <Results key={revision} query={query} saved={() => {
      setNotice('매출 전표를 저장했습니다.');
      refresh(v => v + 1);
    }} />
  </section>;
}
