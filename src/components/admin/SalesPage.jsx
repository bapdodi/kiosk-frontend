import { useEffect, useRef, useState } from 'react';
import './ledger.css';
import { exportStatementXlsx, exportTableXlsx, printStatement, printTable } from '../../utils/statement';
import { lineBody, newLine, number, period, send, toLine } from '../../utils/sales';
import { buildDetailLedgerRows, detailRowsToExport } from '../../utils/salesDetail';
import Balances from './SalesLedger';
import Summary from './SalesSummary';
import SalesDetailSheet from './SalesDetailSheet';
import { AddedRows, ItemPicker, NewSale, ReceiptForm } from './SaleForms';

const total = row => Number(row.totalAmount) + Number(row.totalVat);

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

function Voucher({ row, customer, close, saved }) {
  const dialog = useRef(null);
  const { erpDate, voucherNo, vendorCode, vendorName } = row;
  const { data, error } = useHistory('/detail?' + new URLSearchParams({ kind: 3, date: erpDate, voucherNo, vendorCode }));
  const [draft, setDraft] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState([]); // 뺄 줄의 lineId
  const [added, setAdded] = useState([]);
  const [paying, setPaying] = useState(false);
  const search = useRef(null);
  useEffect(() => { dialog.current.showModal(); }, []);
  const lines = (data?.lines || []).map((line,i) => calculate(line,draft[i] || {}));
  const kept = lines.filter(l => !removed.includes(l.lineId));
  const withVat = (data?.lines || []).some(l => Number(l.vat)); // 서버도 같은 규칙으로 추가 줄의 부가세를 정한다
  const extra = added.map(l => newLine(l, withVat));
  const changes = kept.map(l => l.change).filter(Boolean);
  const dirty = changes.length + removed.length + added.length;
  const invalid = [...kept, ...extra].some(l => l.invalid);
  const amount = [...kept, ...extra].reduce((sum,l) => sum + l.gum,0);
  const vat = [...kept, ...extra].reduce((sum,l) => sum + l.vat,0);
  const payments = data?.payments || [];
  const paid = payments.reduce((sum,p) => sum + Number(p.amount),0);
  const linked = lines.some(l => l.amountLock === '연결 주문');
  const editable = data?.version && !data.readOnlyReason;

  function exit() {
    if (!busy && (!dirty || window.confirm('저장하지 않은 변경 내용을 버리고 닫을까요?'))) close();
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
    if (!window.confirm([changes.length && changes.length+'행 수정', added.length && added.length+'행 추가', removed.length && removed.length+'행 빼기'].filter(Boolean).join(', ')+'. 합계 '+number(total(data))+'원 → '+number(amount+vat)+'원\n수량 변경 시 현재고도 달라집니다. ERP에 저장할까요?')) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/erp-receiving/admin/sales/edit', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ date:erpDate, voucherNo, vendorCode, version:data.version, changes, deletes:removed, adds:lineBody(added) }),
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

  // 전표 취소·입금 삭제처럼 저장할 변경과 따로 바로 실행하는 작업
  async function act(question, path, body, done) {
    if (!window.confirm(question)) return;
    setBusy(true);
    setMessage('');
    try {
      await send('/api/erp-sales/admin/' + path, body);
      saved(done);
    } catch (e) { setMessage(e.message); } finally { setBusy(false); }
  }

  const statement = () => ({
    id: `${erpDate.replaceAll('.','')}-${voucherNo}`, customerName: vendorName || String(vendorCode),
    timestamp: '20' + erpDate.replaceAll('.','-') + 'T00:00:00', vatAmount: Number(data.totalVat),
    rows: data.lines.map(l => ({ name: l.itemName || String(l.itemCode), option: l.gyu, quantity: Number(l.ea), unitPrice: Number(l.price), amount: Number(l.gum) })),
  });

  function cell(line,i,col) {
    const field = fields[col];
    const locked = !editable || (col < 2 && line.amountLock) || removed.includes(line.lineId);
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

  return <dialog ref={dialog} className="ledger voucher" onCancel={e => { if (e.target === dialog.current) { e.preventDefault(); exit(); } }} aria-label="매출 전표 상세">
    <header><div><small>매출 전표 · 20{erpDate} · No. {voucherNo}</small><h2>{vendorName || vendorCode}</h2></div>
      <button disabled={busy} onClick={exit}>닫기 ×</button></header>
    {!data ? <p role="status">{error ? '전표를 불러오지 못했습니다. 닫고 다시 열어 주세요.' : '전표 조회 중…'}</p> :
      <>
        <small>{data.readOnlyReason || (editable ? 'Enter 다음 칸 · ↑ ↓ 행 이동 · 수량과 단가는 엑셀에서 여러 행 붙여넣기 가능' : '읽기 전용')}</small>
        <div className="ledger-scroll"><table className="erp-sheet sale-sheet freeze-2">
          <thead><tr>{['No.','품명','규격','단위','수량','단가','금액','부가세','합계','적요','메모'].map(label => <th key={label}>{label}</th>)}{editable && !linked && <th />}</tr></thead>
          <tbody>{lines.map((line, i) => <tr key={line.lineId} className={removed.includes(line.lineId) ? 'removed' : line.invalid ? 'invalid' : ''}>
            <td>{line.editNo ?? i+1}</td><td><b>{line.itemName || line.itemCode}</b>
              {line.amountLock && <small>{line.amountLock} · 수량 및 단가 고정</small>}</td>
            <td>{line.gyu}</td><td>{line.danwi}</td>{cell(line,i,0)}{cell(line,i,1)}
            <td>{number(line.gum)}</td><td>{number(line.vat)}</td><td><b>{number(line.gum+line.vat)}</b></td>
            {cell(line,i,2)}<td>{line.memo || '—'}</td>
            {editable && !linked && <td><button disabled={busy} onClick={() => setRemoved(removed.includes(line.lineId)
              ? removed.filter(id => id !== line.lineId) : [...removed, line.lineId])}>{removed.includes(line.lineId) ? '되살리기' : '빼기'}</button></td>}
          </tr>)}
          <AddedRows lines={added} setLines={setAdded} start={lines.length+1} withVat={withVat} busy={busy} spacer done={() => search.current?.focus()} /></tbody>
        </table></div>
        {editable && !linked && <ItemPicker inputRef={search} onPick={item => setAdded([...added, toLine(item, customer?.danga)])} />}
        <footer>{kept.length+added.length}행 · 공급가액 {number(amount)}원 · 부가세 {number(vat)}원
          <strong>합계 {number(amount+vat)}원</strong></footer>
        {payments.length > 0 && <div className="payments">{payments.map(p => <span key={p.lineId}>
          {p.kind === 11 ? '카드' : '입금'} <b>{number(p.amount)}원</b> {p.memo !== '카드' && p.memo}
          {editable && <button disabled={busy || dirty > 0} onClick={() => act(`${number(p.amount)}원 입금을 ERP에서 지울까요?`, 'receipts/delete',
            { date:erpDate, lineId:p.lineId, customer:vendorCode, amount:Number(p.amount) }, '입금을 지웠습니다.')}>지우기</button>}</span>)}
          <span>남은 금액 <b>{number(total(data)-paid)}원</b></span></div>}
        {(message || invalid) && <p role="alert">{message || '수량은 0이 아닌 정수, 단가는 0 이상의 정수로 입력하세요.'}</p>}
        <div className="sale-actions">
          <span>{dirty > 0 && dirty+'행 변경 · 기존 합계 '+number(total(data))+'원'}</span>
          <button disabled={busy || dirty > 0} onClick={() => printStatement(statement())}>거래명세서 인쇄</button>
          <button disabled={busy || dirty > 0} onClick={() => exportStatementXlsx(statement())}>명세서 엑셀</button>
          {editable && <>
            <button disabled={busy || dirty > 0} onClick={() => setPaying(true)}>입금 등록</button>
            {!linked && <button className="danger" disabled={busy || dirty > 0} onClick={() => act(
              `이 전표(${lines.length}행, ${number(total(data))}원)를 취소합니다.${payments.length ? `\n함께 적힌 입금 ${number(paid)}원도 지워집니다.` : ''}\nERP에서 삭제할까요?`,
              'vouchers/cancel', { date:erpDate, voucherNo, vendorCode, version:data.version, paid }, '매출 전표를 취소했습니다.')}>전표 취소</button>}
            {dirty > 0 && <><button disabled={busy} onClick={() => { setDraft({}); setRemoved([]); setAdded([]); setMessage(''); }}>되돌리기</button>
            <button className="primary" disabled={busy || invalid || !(kept.length+added.length)} onClick={save}>{busy ? '저장 중…' : 'ERP 저장'}</button></>}
          </>}
        </div>
      </>}
    {paying && <ReceiptForm customer={{ code:vendorCode, name:vendorName || String(vendorCode) }} voucherNo={voucherNo}
      date={'20'+erpDate.replaceAll('.','-')} amount={total(data)-paid} close={() => setPaying(false)} saved={saved} />}
  </dialog>;
}

const COLUMNS = [['거래처','vendorName'],['일자','erpDate'],['No.','voucherNo'],['대표 품목','firstItem'],['행 수','lineCount'],
  ['공급가액','totalAmount'],['부가세','totalVat'],['합계','total']];

const SEARCH_FIELDS = [
  { key: 'vendor', label: '상호', placeholder: '상호 검색' },
  { key: 'item', label: '품명', placeholder: '품명 검색' },
  { key: 'gyu', label: '규격', placeholder: '규격 검색' },
  { key: 'all', label: '전체', placeholder: '상호, 품명, 규격 검색' },
];

function useFetchJson(path) {
  const [state, setState] = useState({});
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    fetch(path, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) {
          const err = await response.json().catch(() => ({}));
          throw new Error(err.error || '조회하지 못했습니다.');
        }
        return response.json();
      })
      .then(data => setState({ path, data }))
      .catch(e => {
        if (!controller.signal.aborted) setState({ path, error: e.message || '조회하지 못했습니다.' });
      });
    return () => controller.abort();
  }, [path]);
  return path && state.path === path ? state : {};
}

function Results({ query, customers, saved }) {
  const { data, error } = useHistory('?' + new URLSearchParams({ ...query, kind: 3 }));
  const [selected, select] = useState(null);
  const [limit, setLimit] = useState(100);
  const [sort, setSort] = useState(null);
  const [returnsOnly, setReturnsOnly] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const rows = (data || []).filter(row => !returnsOnly || Number(row.returnsAmount) > 0).map(row => ({ ...row, total: total(row) }));
  if (sort) rows.sort((a,b) => sort.direction * (typeof a[sort.field] === 'number' ? a[sort.field]-b[sort.field]
    : String(a[sort.field]).localeCompare(String(b[sort.field]),'ko',{ numeric:true })));
  const uniqueVendors = new Map(rows.map(r => [r.vendorCode, r.vendorName]));
  const singleVendor = !returnsOnly
    && (!query.q?.trim() || query.searchBy === 'vendor' || query.searchBy === 'all')
    && uniqueVendors.size === 1
    ? [...uniqueVendors.keys()][0]
    : null;
  const detailMode = singleVendor != null ? 'ledger' : 'sales';
  const detailPath = expanded && data
    ? (singleVendor != null
      ? '/api/erp-sales/admin/ledger/detail?' + new URLSearchParams({ customer: singleVendor, from: query.from, to: query.to })
      : '/api/erp-sales/admin/lines?' + new URLSearchParams({ from: query.from, to: query.to, q: query.q || '', searchBy: query.searchBy || 'vendor' }))
    : null;
  const detailState = useFetchJson(detailPath);
  const activeField = SEARCH_FIELDS.find(f => f.key === query.searchBy)?.label || '상호';
  const searchSummary = query.q?.trim() ? ` · ${activeField}: ${query.q.trim()}` : '';
  if (!data) return <p role="status">{error ? '매출을 불러오지 못했습니다. 기간을 확인하고 다시 조회해 주세요.' : '매출 조회 중…'}</p>;
  const sum = field => rows.reduce((v, row) => v + Number(row[field] || 0), 0);
  const net = sum('totalAmount'), returns = sum('returnsAmount'), vat = sum('totalVat');
  const header = COLUMNS.map(([label]) => label);
  const table = () => rows.map(row => [row.vendorName || String(row.vendorCode), '20'+row.erpDate, String(row.voucherNo), row.firstItem || '',
    row.lineCount, Number(row.totalAmount), Number(row.totalVat), row.total]);
  const returnKeys = new Set(rows.map(r => `${r.erpDate}|${r.voucherNo}|${r.vendorCode}`));
  const rawDetailRows = detailState.data
    ? (detailMode === 'ledger'
      ? detailState.data.rows || []
      : (detailState.data.rows || []).filter(r => !returnsOnly || returnKeys.has(`${r.date}|${r.voucherNo}|${r.vendorCode}`)))
    : [];
  const displayRows = detailState.data
    ? buildDetailLedgerRows(rawDetailRows, {
      mode: detailMode,
      opening: detailState.data.opening,
      closing: detailState.data.closing,
    })
    : [];
  const openFromDetail = (item) => {
    const vc = detailMode === 'ledger' ? singleVendor : item.vendorCode;
    const vn = detailMode === 'ledger' ? uniqueVendors.get(singleVendor) : item.vendorName;
    select({ erpDate: item.date, voucherNo: item.voucherNo, vendorCode: vc, vendorName: vn });
  };
  const doPrint = () => {
    if (expanded && detailState.data) {
      const exp = detailRowsToExport(displayRows, detailMode);
      const title = detailMode === 'ledger' ? `${uniqueVendors.get(singleVendor) || singleVendor} 거래처 원장` : '매출 상세';
      printTable(title, `${query.from} ~ ${query.to}${searchSummary}`, exp.header, exp.table);
      return;
    }
    printTable('매출 전표', `${query.from} ~ ${query.to}${searchSummary} · ${rows.length}건`, header, table());
  };
  const doExcel = () => {
    if (expanded && detailState.data) {
      const exp = detailRowsToExport(displayRows, detailMode);
      const name = detailMode === 'ledger'
        ? `${uniqueVendors.get(singleVendor) || singleVendor}_원장_${query.from}_${query.to}`
        : `매출상세_${query.from}_${query.to}`;
      exportTableXlsx(name, exp.header, exp.table);
      return;
    }
    exportTableXlsx(`매출전표_${query.from}_${query.to}`, header, table());
  };
  return <>
    <div className="ledger-stats">
      {Object.entries({'총매출':net + returns,'반품':returns,'실매출':net,'부가세':vat,'합계 · 부가세 포함':net + vat}).map(([name,value]) =>
        <div key={name}>{name}<strong>{number(value)}원</strong></div>)}
    </div>
    <header><b>{expanded ? (detailMode === 'ledger' ? `${uniqueVendors.get(singleVendor) || singleVendor} 거래처 원장` : `매출 상세 (${number(rawDetailRows.length)}행)`) : `매출 전표 ${number(rows.length)}건`}</b>
      <div className="form-row"><small>{query.from} ~ {query.to}{searchSummary}</small>
        <label><input type="checkbox" checked={returnsOnly} onChange={e => setReturnsOnly(e.target.checked)} /> 반품 있는 전표만</label>
        <button type="button" className="detail-toggle" aria-pressed={expanded} onClick={() => setExpanded(v => !v)}>
          {expanded ? '전표별 보기' : '전체보기'}
        </button>
        <button disabled={expanded && !detailState.data} onClick={doPrint}>인쇄</button>
        <button disabled={expanded && !detailState.data} onClick={doExcel}>엑셀</button></div></header>
    {expanded ? (
      !detailState.data
        ? <p role="status">{detailState.error || '상세 내역 조회 중…'}</p>
        : <>
            {detailMode === 'sales' && detailState.data.truncated && (
              <p role="status" className="detail-notice">최근 5,000줄까지만 표시합니다. 기간이나 거래처를 좁혀 조회해 주세요.</p>
            )}
            <SalesDetailSheet displayRows={displayRows} mode={detailMode} onOpenVoucher={openFromDetail} />
          </>
    ) : !rows.length ? <p>조건에 맞는 매출 전표가 없습니다.</p> :
      <div className="ledger-scroll"><table className="erp-sheet freeze-1">
        <thead><tr>{COLUMNS.map(([label,field]) => {
          const direction = sort?.field === field ? sort.direction : 0;
          return <th key={field} aria-sort={direction ? direction > 0 ? 'ascending' : 'descending' : 'none'}>
            <button onClick={() => setSort(direction === -1 ? null : { field, direction:direction ? -1 : 1 })}>{label}{direction ? direction > 0 ? ' ↑' : ' ↓' : ''}</button></th>;
        })}</tr></thead>
        <tbody>{rows.slice(0,limit).map(row => <tr key={[row.erpDate,row.voucherNo,row.vendorCode].join('-')} onClick={() => select(row)}>
          <td><button onClick={() => select(row)}>{row.vendorName || row.vendorCode} ›</button></td>
          <td>20{row.erpDate}</td><td>{row.voucherNo}</td>
          <td>{row.firstItem || '—'}</td><td>{row.lineCount}</td>
          <td>{number(row.totalAmount)}</td><td>{number(row.totalVat)}</td><td><b>{number(row.total)}원</b></td>
        </tr>)}</tbody>
      </table></div>}
    {!expanded && limit < rows.length && <button onClick={() => setLimit(limit + 100)}>100건 더 보기</button>}
    {selected && <Voucher saved={saved} row={selected} customer={customers?.find(c => c.code === selected.vendorCode)} close={() => select(null)} />}
  </>;
}

const TABS = { vouchers: '매출 전표', balances: '거래처·미수금', summary: '집계' };

export default function SalesPage() {
  const [tab, setTab] = useState('vouchers');
  const [form, setForm] = useState(() => ({ ...period('오늘'), searchBy: 'vendor', q: '' }));
  const [query, setQuery] = useState(form);
  const [revision, refresh] = useState(0);
  const [notice, setNotice] = useState('');
  const [open, setOpen] = useState(null); // 'sale' | 'receipt'
  const [customers, setCustomers] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/erp-sales/admin/balances', { signal: controller.signal })
      .then(r => { if (!r.ok) throw new Error(); return r.json(); })
      .then(list => { setCustomers(list); setFailed(false); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [revision]);
  const changed = () => refresh(v => v + 1);
  function search(next) {
    setNotice('');
    setForm(next);
    setQuery(next);
    changed();
  }
  const saved = text => { setOpen(null); setNotice(text || '매출 전표를 저장했습니다.'); changed(); };
  return <section className="ledger">
    <header><h2 className="page-title">매출 조회</h2><div className="form-row">
      <button disabled={!customers} onClick={() => setOpen('receipt')}>입금 등록</button>
      <button className="primary" disabled={!customers} onClick={() => setOpen('sale')}>+ 새 매출 전표</button></div></header>
    <div className="page-tabs" role="group" aria-label="매출 화면">{Object.entries(TABS).map(([key,label]) =>
      <button key={key} aria-pressed={tab === key} onClick={() => { setTab(key); setNotice(''); }}>{label}</button>)}</div>
    {tab !== 'balances' && <form onSubmit={e => { e.preventDefault(); search(form); }}>
      <div>{['오늘','어제','이번 주','이번 달','지난달','올해'].map(label =>
        <button type="button" key={label} onClick={() => search({...form,...period(label)})}>{label}</button>)}</div>
      <div>{['from','to'].map(key => <input key={key} type="date" required aria-label={key === 'from' ? '시작일' : '종료일'}
        min={key === 'to' ? form.from : '2000-01-01'} max="2099-12-31" value={form[key]} onChange={e => setForm({...form,[key]:e.target.value})} />)}</div>
      {tab === 'vouchers' && <>
        <select
          aria-label="검색 기준"
          value={form.searchBy}
          onChange={e => setForm({ ...form, searchBy: e.target.value })}
        >
          {SEARCH_FIELDS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
        </select>
        <input
          type="search"
          placeholder={SEARCH_FIELDS.find(f => f.key === form.searchBy)?.placeholder || '검색'}
          aria-label="전표 검색"
          value={form.q}
          onChange={e => setForm({ ...form, q: e.target.value })}
        />
      </>}
      <button type="submit">조회</button>
    </form>}
    {notice && <p role="status">{notice}</p>}
    {tab === 'vouchers' && <Results key={revision} query={query} customers={customers} saved={saved} />}
    {tab === 'balances' && <Balances customers={customers} error={failed} changed={changed} />}
    {tab === 'summary' && <Summary key={revision} query={query} />}
    {open === 'sale' && <NewSale customers={customers} close={() => setOpen(null)} saved={saved} />}
    {open === 'receipt' && <ReceiptForm customers={customers} close={() => setOpen(null)} saved={saved} />}
  </section>;
}
