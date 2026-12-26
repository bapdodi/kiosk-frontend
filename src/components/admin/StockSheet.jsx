import { useRef, useState } from 'react';

const format = value => value == null ? '—' : value.toLocaleString('ko-KR');
const compare = new Intl.Collator('ko', { numeric: true });

export default function StockSheet({ items, supplier, title, onAssign, onOrder, onRecent }) {
  const [sort, setSort] = useState(null);
  const [limit, setLimit] = useState(200);
  const [notice, setNotice] = useState('');
  const [checked, setChecked] = useState(() => new Set()); // 발주·인쇄·구매처 지정용으로 체크한 품목코드
  const table = useRef(null);
  const [selection, setSelection] = useState(null);
  const dragging = useRef(false);
  const columns = [
    ['품명', 'ITEM'], ['규격', 'GYU'], ['현재고', 'JEGO'], ['단위', 'DANWI'],
    supplier ? ['최근 매입가', 'price'] : ['입고가', 'INPR'],
    ['출고 A가', 'OUTA'], ['출고 B가', 'OUTB'],
  ];
  const value = (item, field) => {
    if (field === 'price') return supplier.items.get(String(item.CODE)).price;
    return item[field];
  };
  const rows = sort ? [...items].sort((a,b) => {
    const x = value(a,sort.field), y = value(b,sort.field);
    return sort.direction * (typeof x === 'number' && typeof y === 'number' ? x-y : compare.compare(x,y));
  }) : items;
  const visible = rows.slice(0,limit);
  const { start, end } = selection || { start:[0,0], end:[0,0] };
  const top = Math.min(start[0],end[0]), bottom = Math.max(start[0],end[0]);
  const left = Math.min(start[1],end[1]), right = Math.max(start[1],end[1]);

  function select(r,c,extend) {
    setSelection({ start:extend && selection ? start : [r,c], end:[r,c] });
    setNotice('');
    table.current.tBodies[0].rows[r].cells[c+1].focus();
  }

  function move(e,r,c) {
    const offset = {ArrowUp:[-1,0],ArrowDown:[1,0],ArrowRight:[0,1],ArrowLeft:[0,-1]}[e.key];
    if (!offset) return;
    e.preventDefault();
    select(Math.max(0, Math.min(visible.length-1,r+offset[0])),
      Math.max(0,Math.min(columns.length-1,c+offset[1])),e.shiftKey);
  }

  function text(all) {
    const data = all ? rows : rows.slice(top,bottom+1);
    const cols = all ? columns : columns.slice(left,right+1);
    const result = data.map(item => cols.map(([,field]) => {
      const v = value(item,field);
      if (typeof v === 'number') return v;
      return String(v ?? '').replace(/[\t\r\n]/g,' ').replace(/^(\s*[=+@-])/,"'$1");
    }).join('\t'));
    if (all) result.unshift(cols.map(([label]) => label).join('\t'));
    return result.join('\n');
  }

  const toggle = code => setChecked(prev => {
    const next = new Set(prev);
    if (!next.delete(code)) next.add(code);
    return next;
  });

  // 새 창에 표만 그려 인쇄한다. 화면 레이아웃(고정 열·스크롤)에 영향받지 않는다.
  function print(onlyChecked) {
    const data = onlyChecked ? rows.filter(item => checked.has(item.CODE)) : rows;
    const w = window.open('', '_blank');
    if (!w) { setNotice('팝업이 차단됐습니다. 팝업을 허용해 주세요.'); return; }
    const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
    w.document.write(`<!doctype html><meta charset="utf-8"><title>${esc(title || supplier?.name || '전체 품목')} 재고</title>
<style>body{font:12px sans-serif}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:3px 6px}
th{background:#eee}thead{display:table-header-group}tr{break-inside:avoid}td.n{text-align:right}</style>
<h3>${esc(title || supplier?.name || '전체 품목')} · ${data.length}종 · ${new Date().toLocaleDateString('ko-KR')}</h3>
<table><thead><tr>${columns.map(([label]) => `<th>${label}</th>`).join('')}</tr></thead><tbody>${data.map(item =>
      '<tr>' + columns.map(([,field]) => {
        const v = value(item, field);
        return `<td${typeof v === 'number' ? ' class="n"' : ''}>${esc(format(v) === '—' ? '' : typeof v === 'number' ? format(v) : v)}</td>`;
      }).join('') + '</tr>').join('')}</tbody></table>`);
    w.document.close();
    w.focus();
    w.print();
  }

  async function copy(all) {
    try {
      await navigator.clipboard.writeText(text(all));
      setNotice(all ? rows.length+'행 복사됨' : '선택 영역 복사됨');
    } catch {
      setNotice('클립보드 사용이 차단됐습니다. 셀을 선택하고 Ctrl+C를 누르세요.');
    }
  }

  return <>
    <div className="sheet-tools">
      <b>{title || supplier?.name || '전체 품목'} · {format(items.length)}종</b>
      <small role="status">{notice || (onRecent ? '열 제목으로 정렬 · 드래그 후 Ctrl+C · 줄 더블클릭 시 최근 거래' : '열 제목으로 정렬 · 드래그 후 Ctrl+C')}</small>
      {onOrder && <button className="primary" disabled={!checked.size} onClick={() => onOrder(rows.filter(item => checked.has(item.CODE)))}>발주 ({checked.size})</button>}
      <button disabled={!selection} onClick={() => copy(false)}>선택 복사</button>
      <button onClick={() => copy(true)}>전체 복사</button>
      <button disabled={!checked.size} onClick={() => print(true)}>선택 인쇄 ({checked.size})</button>
      <button onClick={() => print(false)}>전체 인쇄</button>
      {onAssign && <button disabled={!checked.size} onClick={() => onAssign([...checked].map(Number))}>구매처 지정 ({checked.size})</button>}
    </div>
    <div className="ledger-scroll">
      <table ref={table} className="erp-sheet freeze-2 stock-sheet" aria-label="품목별 재고"
        onMouseLeave={() => { dragging.current = false; }}
        onMouseUp={() => { dragging.current = false; }}
        onCopy={e => {
          if (!selection) return;
          e.preventDefault();
          e.clipboardData.setData('text/plain',text(false));
          setNotice('선택 영역 복사됨');
        }}>
        <thead><tr><th><input type="checkbox" aria-label="전체 선택" title="전체 선택"
          checked={rows.length > 0 && checked.size === rows.length}
          onChange={e => setChecked(e.target.checked ? new Set(rows.map(item => item.CODE)) : new Set())} /></th>{columns.map(([label,field]) => {
          const direction = sort?.field === field ? sort.direction : 0;
          return <th key={field} aria-sort={direction ? direction > 0 ? 'ascending' : 'descending' : 'none'}>
            <button onClick={() => {
              setSort(direction === -1 ? null : { field, direction:direction ? -1 : 1 });
              setSelection(null);
              setNotice('');
            }}>{label}{direction ? direction > 0 ? ' ↑' : ' ↓' : ''}</button>
          </th>;
        })}</tr></thead>
        <tbody>{visible.map((item,r) => <tr key={item.CODE}>
          <td><input type="checkbox" aria-label={`${item.ITEM} 선택`} checked={checked.has(item.CODE)}
            onChange={() => toggle(item.CODE)} /> {r+1}</td>
          {columns.map(([,field],c) => {
            const v = value(item,field);
            return <td key={field} tabIndex={r === end[0] && c === end[1] ? 0 : -1}
              className={selection && r>=top && r<=bottom && c>=left && c<=right ? 'selected' : ''}
              data-field={field} data-low={field === 'JEGO' && v<=0}
              onKeyDown={e => move(e,r,c)}
              onMouseDown={e => {
                if (e.button !== 0) return;
                e.preventDefault();
                dragging.current = true;
                select(r,c,e.shiftKey);
              }}
              onMouseEnter={e => { if (dragging.current && e.buttons === 1) select(r,c,true); }}
              onDoubleClick={() => onRecent?.(item)}>
              {format(v)}
            </td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
    {rows.length > limit && <button className="action-btn" onClick={() => setLimit(limit+300)}>
      더 보기 ({format(limit)} / {format(rows.length)})
    </button>}
  </>;
}
