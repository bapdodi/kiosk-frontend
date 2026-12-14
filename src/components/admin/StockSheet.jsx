import { useRef, useState } from 'react';

const format = value => value == null ? '—' : value.toLocaleString('ko-KR');
const compare = new Intl.Collator('ko', { numeric: true });

export default function StockSheet({ items, supplier }) {
  const [sort, setSort] = useState(null);
  const [limit, setLimit] = useState(200);
  const [notice, setNotice] = useState('');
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
      <b>{supplier?.name || '전체 품목'} · {format(items.length)}종</b>
      <small role="status">{notice || '열 제목으로 정렬 · 드래그 후 Ctrl+C'}</small>
      <button disabled={!selection} onClick={() => copy(false)}>선택 복사</button>
      <button onClick={() => copy(true)}>전체 복사</button>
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
        <thead><tr><th>No.</th>{columns.map(([label,field]) => {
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
          <td>{r+1}</td>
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
              onMouseEnter={e => { if (dragging.current && e.buttons === 1) select(r,c,true); }}>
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
