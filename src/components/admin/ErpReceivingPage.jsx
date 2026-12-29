import { searchStock } from '../../utils/stockSearch';
import StockSheet from './StockSheet';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { describeError, describeResponseError } from '../../utils/apiError';
import { matchesCustomerSearch, matchesSearchText } from '../../utils/search';
import AdminSearchClearButton from './AdminSearchClearButton';
import FaxPages from './FaxPages';

// 거래명세서 올리기: 서버(ErpStatementService)가 읽은 거래처·품목 줄로 격자를 채운다.
// 품목이 미정인 줄은 노란색이고, 사람이 고른 뒤 기존 미리보기 → 저장 흐름을 그대로 탄다.
// TODO: 올린 원본 PDF 도 팩스처럼 옆에 띄워 대조하게 하고, 명세서 합계와 다르면 빨간색으로 보여 준다.
const KIND_LABELS = { 1: '현금매출', 2: '현금매입', 3: '매출', 4: '매입', 10: '재고조정', 13: '발주', 14: '견적' };
const KIND_BADGE_STYLES = {
    1: { background: '#fee2e2', color: '#991b1b' },
    2: { background: '#dcfce7', color: '#166534' },
    3: { background: '#fee2e2', color: '#b91c1c' },
    4: { background: '#dcfce7', color: '#166534' },
    10: { background: '#fef3c7', color: '#92400e' },
    13: { background: '#dbeafe', color: '#1d4ed8' },
    14: { background: '#f1f5f9', color: '#475569' },
};
const RECENT_FILTERS = [
    { key: 'all', label: '전체' },
    { key: 'in', label: '매입' },
    { key: 'out', label: '매출' },
    { key: 'order', label: '발주' },
    { key: 'etc', label: '기타' },
];
const matchesRecentFilter = (kind, filter) => {
    const k = Number(kind);
    if (filter === 'in') return k === 2 || k === 4;
    if (filter === 'out') return k === 1 || k === 3;
    if (filter === 'order') return k === 13;
    if (filter === 'etc') return ![1, 2, 3, 4, 13].includes(k);
    return true;
};

const won = (n) => Number(n || 0).toLocaleString('ko-KR');

const todayInput = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const monthStartInput = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

// crypto.randomUUID 는 보안 컨텍스트(https 또는 localhost)에서만 존재한다.
// 내부망 IP(http://192.168.x.x:5173)로 열면 없어서 화면이 통째로 죽는다.
const newRequestId = () => {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    const rand = () => Math.random().toString(16).slice(2, 10);
    return `${Date.now().toString(16)}-${rand()}-${rand()}`;
};

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * 발주서 인쇄. 새 창에 A4용 표를 만들어 인쇄창을 띄운다(매입처에 팩스/전달하는 용도).
 * doc: { vendorName, date, voucherNo?, memo?, lines: [{ itemName, gyu, danwi, ea, price, remark }] }
 */
let orderCompany = {};   // 발주서 머리에 찍을 우리 회사 정보(ERP 설정에서 읽어 온다)

/** ERP 일자(yy.MM.dd)를 "2026.09.09(수)" 로. */
const longDate = (erpDate) => {
    const m = /^(\d{2})\.(\d{2})\.(\d{2})$/.exec(String(erpDate || ''));
    if (!m) return String(erpDate || '');
    const d = new Date(2000 + Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return `20${m[1]}.${m[2]}.${m[3]}(${'일월화수목금토'[d.getDay()]})`;
};

/** 발주서에서 빼고 인쇄할 수 있는 항목. 품명은 늘 찍는다. 단가·금액은 매입처에 보낼 때 보통 빼므로 처음엔 꺼 둔다. */
const ORDER_SHEET_PARTS = {
    no: 'No.', gyu: '규격', danwi: '적요(단위)', ea: '수량', price: '단가', gum: '금액', vat: '부가세', date: '날짜', sum: '합계금액',
};
const ORDER_SHEET_HIDDEN = ['price', 'gum', 'vat', 'sum'];

const ORDER_SHEET_ROWS = 30;   // 경영박사 발주서처럼 빈 줄까지 30줄을 고정으로 그린다

/**
 * 발주서 인쇄. 경영박사 발주서 양식을 따른다: 제목, 문서번호, 수신처 귀하, 발주자 정보 박스,
 * 합계금액, 30줄 표, "이하여백". 새 창을 열고 인쇄할 항목을 창 위쪽에서 고른 뒤 인쇄한다(고른 것은 다음에도 유지).
 * doc: { vendorName, date(yy.MM.dd), voucherNo?, memo?, lines: [{ itemName, gyu, danwi, ea, price, remark }] }
 * danwi 는 경영박사 양식의 "적요" 칸에 들어간다(발주 줄의 BIGO 가 단위다).
 */
const printOrderSheet = (doc) => {
    const co = orderCompany;
    const lines = doc.lines.map(l => {
        const gum = Math.round(Number(l.price || 0)) * Number(l.ea || 0);
        return { ...l, gum: l.gum ?? gum, vat: l.vat ?? Math.floor(gum / 10) };
    });
    const total = lines.reduce((sum, l) => sum + Number(l.gum || 0), 0);
    const dateText = longDate(doc.date);
    const shortDate = dateText.replace(/\(.\)$/, '');
    const compact = String(doc.date || '').replace(/\./g, '');
    const docNo = doc.voucherNo ? `${compact}-${String(doc.voucherNo).padStart(3, '0')}-1/1` : '';
    const rowCount = Math.max(ORDER_SHEET_ROWS, lines.length + 2);
    const body = [];
    for (let i = 0; i < rowCount; i++) {
        const l = lines[i];
        if (l) {
            body.push(`<tr><td class="c no">${i + 1}</td><td>${escapeHtml(l.itemName)}</td><td class="gyu">${escapeHtml(l.gyu)}</td>
                <td class="c danwi">${escapeHtml(l.danwi)}</td><td class="r ea">${won(l.ea)}</td>
                <td class="r price">${won(l.price)}</td><td class="r gum">${won(l.gum)}</td>
                <td class="r vat">${won(l.vat)}</td><td class="c date">${shortDate}</td></tr>`);
        } else {
            body.push(`<tr><td class="no">&nbsp;</td><td class="c">${i === lines.length ? '=====이하여백=====' : '&nbsp;'}</td>${
                ['gyu', 'danwi', 'ea', 'price', 'gum', 'vat', 'date'].map(k => `<td class="${k}"></td>`).join('')}</tr>`);
        }
    }
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>발주서 - ${escapeHtml(doc.vendorName)}</title>
<style>
  @page { size: A4; margin: 10mm 12mm; }
  body { font-family: 'Malgun Gothic', 'Noto Sans KR', sans-serif; color: #111; font-size: 10pt; margin: 0; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 6px 16px; align-items: center; padding: 10px 14px; background: #f1f5f9; border-bottom: 1px solid #cbd5e1; font-size: 11pt; }
  .toolbar button { margin-left: auto; padding: 6px 18px; font-size: 11pt; cursor: pointer; }
  h1 { text-align: center; letter-spacing: 14px; margin: 6px 0 2px; font-size: 22pt; }
  .docno { text-align: right; font-size: 9pt; margin-bottom: 4px; }
  .head { display: flex; justify-content: space-between; align-items: stretch; gap: 10px; margin-bottom: 6px; }
  .left { flex: 1; display: flex; flex-direction: column; justify-content: space-between; }
  .to { font-size: 14pt; font-weight: 700; border-bottom: 1px solid #333; padding-bottom: 2px; }
  .sumline { font-size: 12pt; border-bottom: 1px solid #333; padding: 4px 0; display: flex; justify-content: space-between; }
  .box { width: 96mm; }
  .box table td, .box table th { padding: 2px 5px; font-size: 9pt; }
  .box th { width: 18mm; background: #f3f3f3; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; }
  .main th, .main td { border: 1px solid #333; padding: 0 5px; height: 6.3mm; font-size: 9.5pt; }
  .box td, .box th { border: 1px solid #333; }
  .main th { background: #eee; }
  .c { text-align: center; } .r { text-align: right; }
  .memo { margin-top: 6px; font-size: 9.5pt; }
${Object.keys(ORDER_SHEET_PARTS).map(k => `  body.no-${k} .${k} { display: none; }`).join('\n')}
  @media print { .toolbar { display: none; } }
</style></head><body>
<div class="toolbar">
  <b>인쇄할 항목</b>
  ${Object.entries(ORDER_SHEET_PARTS).map(([k, label]) => `<label><input type="checkbox" value="${k}"> ${label}</label>`).join('')}
  <button type="button" onclick="window.print()">인쇄</button>
</div>
<h1>발 주 서</h1>
<div class="docno">${escapeHtml(dateText)} ${docNo ? `&nbsp; No. ${escapeHtml(docNo)}` : ''}</div>
<div class="head">
  <div class="left">
    <div class="to">${escapeHtml(doc.vendorName)} 귀하</div>
    <div>
      <div class="sumline sum"><span>합계금액</span><span>${won(total + lines.reduce((s, l) => s + Number(l.vat || 0), 0))} 원</span></div>
      <div style="margin-top:4px">아래와 같이 발주 합니다.</div>
    </div>
  </div>
  <div class="box"><table>
    <tr><th>사업자번호</th><td colspan="3" class="c" style="font-size:12pt;font-weight:700">${escapeHtml(co.bizNo)}</td></tr>
    <tr><th>상 호</th><td>${escapeHtml(co.name)}</td><th style="width:16mm">대표자</th><td>${escapeHtml(co.ceo)}</td></tr>
    <tr><th>주 소</th><td colspan="3">${escapeHtml(co.address)}</td></tr>
    <tr><th>업 태</th><td>${escapeHtml(co.bizType)}</td><th>종 목</th><td>${escapeHtml(co.bizItem)}</td></tr>
    <tr><th>전 화</th><td>${escapeHtml(co.tel)}</td><th>팩 스</th><td>${escapeHtml(co.fax)}</td></tr>
  </table></div>
</div>
<table class="main"><thead><tr>
  <th class="no" style="width:9mm">No.</th><th>품 명</th><th class="gyu" style="width:34mm">규 격</th><th class="danwi" style="width:14mm">적요</th>
  <th class="ea" style="width:14mm">수량</th><th class="price" style="width:18mm">단가</th><th class="gum" style="width:22mm">금액</th>
  <th class="vat" style="width:17mm">부가세</th><th class="date" style="width:22mm">날짜</th></tr></thead>
<tbody>${body.join('')}</tbody></table>
${doc.memo ? `<div class="memo">메모: ${escapeHtml(doc.memo)}</div>` : ''}
<script>
  let hidden = ${JSON.stringify(ORDER_SHEET_HIDDEN)};
  try { hidden = JSON.parse(localStorage.getItem('orderSheetHidden')) || hidden; } catch { /* 저장값이 없거나 막혀 있으면 기본값 */ }
  const boxes = [...document.querySelectorAll('.toolbar input')];
  const sync = () => boxes.forEach(b => document.body.classList.toggle('no-' + b.value, !b.checked));
  boxes.forEach(b => {
    b.checked = !hidden.includes(b.value);
    b.onchange = () => {
      sync();
      try { localStorage.setItem('orderSheetHidden', JSON.stringify(boxes.filter(x => !x.checked).map(x => x.value))); } catch { /* 이번 인쇄에는 그대로 적용된다 */ }
    };
  });
  sync();
</script>
</body></html>`;
    const w = window.open('', '_blank', 'width=900,height=1000');
    if (!w) { window.alert('팝업이 차단되어 인쇄창을 열 수 없습니다. 팝업을 허용해 주세요.'); return; }
    w.document.open(); w.document.write(html); w.document.close();
};

const readError = (res) => describeResponseError(res, '요청을 처리하지 못했습니다.');

/** 격자의 한 줄. itemCode 가 없으면 아직 품목이 안 정해진 빈 줄이다. */
const emptyRow = () => ({
    key: newRequestId(),
    itemCode: null,
    itemName: '',
    gyu: '',
    danwi: '',
    jego: null,
    ea: '',
    price: '',
    remark: '',
    lastVendorCode: null,
    lastVendorName: '',
    lastDate: '',
});

/** 격자에서 좌우/엔터로 옮겨 다니는 입력 칸 순서. */
const COLUMNS = ['itemName', 'ea', 'price', 'remark'];
/** 발주는 단위를 직접 고칠 수 있어 품명 다음에 단위 칸이 끼어든다. */
const ORDER_COLUMNS = ['itemName', 'danwi', 'ea', 'price', 'remark'];
const NO_SUPPLIER = '__none'; // 구매처 목록의 "구매처 없음" 가상 항목

/**
 * 재고 입고 관리 페이지.
 *
 * 경영박사(ERP 클라이언트)는 동시접속 2대 제한이 있어 세 번째 담당자가 띄울 수 없다.
 * 그래서 입고만 여기서 처리하고, 백엔드가 ERP 에 매입전표(IL<yy> KIND=4)를 직접 기록한다.
 *
 * 입력 방식은 경영박사의 전표 입력 화면을 그대로 따른다. 창고에서 쓰던 손버릇을 바꾸지
 * 않도록 마우스 없이 키보드만으로 끝까지 입력할 수 있어야 한다:
 *   품명 입력 → ↑↓ 로 품목 고르고 Enter → 수량 → 단가 → 적요 → Enter 면 다음 줄
 */
const ErpReceivingPage = ({ mode = 'receive' }) => {
    const location = useLocation();
    const navigate = useNavigate();
    // 같은 화면을 입고(KIND=4)와 발주(KIND=13)가 나눠 쓴다. 메뉴가 따로라 상태도 따로다.
    const isOrder = mode === 'order';
    const kind = isOrder ? 13 : 4;
    const noun = isOrder ? '발주' : '입고';
    const columns = isOrder ? ORDER_COLUMNS : COLUMNS;

    const [tab, setTab] = useState('entry');         // 'entry' | 'history' | 'stock'
    const [aiNotice, setAiNotice] = useState(null);  // AI 도우미가 전달한 초안 알림
    const [stockQuery, setStockQuery] = useState('');
    const [stockAll, setStockAll] = useState(null);      // null = 아직 불러오는 중
    const [stockBusy, setStockBusy] = useState(false);
    const [stockLowOnly, setStockLowOnly] = useState(false);
    const [supplierCode, setSupplierCode] = useState('');
    const [supplierQuery, setSupplierQuery] = useState('');
    const [purchases, setPurchases] = useState(null);
    const [supplierRev, setSupplierRev] = useState(0);    // 구매처 지정 후 목록을 다시 받게 하는 번호
    const [assign, setAssign] = useState(null);           // { codes, query } = 구매처 지정 창
    const suppliers = useMemo(() => {
        const codes = new Set(stockAll?.map(item => String(item.CODE)));
        const groups = new Map();
        for (const row of purchases || []) {
            if (!codes.has(String(row.itemCode))) continue;
            const code = String(row.vendorCode);
            if (!groups.has(code)) groups.set(code, { code, name: row.vendorName || code, items: new Map() });
            if (!groups.get(code).items.has(String(row.itemCode))) groups.get(code).items.set(String(row.itemCode), row);
        }
        return groups;
    }, [purchases, stockAll]);
    // 매입 전표도 지정도 없거나 구매처에서 뺀 품목은 어느 구매처에도 안 묶여서 따로 모아 보여 준다.
    const unassigned = useMemo(() => {
        const bound = new Set([...suppliers.values()].flatMap(v => [...v.items.keys()]));
        return (stockAll || []).filter(item => !bound.has(String(item.CODE)));
    }, [suppliers, stockAll]);

    const loadedSupplierRevRef = useRef(-1);

    useEffect(() => {
        if (tab !== 'stock' || loadedSupplierRevRef.current === supplierRev) return;
        const controller = new AbortController();
        fetch('/api/erp-receiving/admin/stock/suppliers', { signal: controller.signal })
            .then(res => {
                if (!res.ok) throw new Error();
                return res.json();
            })
            .then(data => {
                loadedSupplierRevRef.current = supplierRev;
                setPurchases(data);
            })
            .catch(() => { if (!controller.signal.aborted) setPurchases(false); });
        return () => controller.abort();
    }, [tab, supplierRev]);

    // 구매처를 누를 때마다 바로 넣거나 뺀다(여러 곳 가능). 수동 지정 행은 purchased 가 없는 행이다.
    const toggleSupplier = async (vendor, on) => {
        if (assign.busy) return;
        setAssign(a => ({ ...a, busy: true }));
        try {
            const res = await fetch('/api/erp-receiving/admin/stock/suppliers/assign', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ vendorCode: Number(vendor.CODE), itemCodes: assign.codes, assigned: on }),
            });
            if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '저장하지 못했습니다.');
            const picked = new Set(assign.codes.map(String));
            const isLinked = row => String(row.vendorCode) === String(vendor.CODE) && picked.has(String(row.itemCode));
            const isManual = row => row.purchased == null && isLinked(row);
            setPurchases(prev => {
                const rows = Array.isArray(prev) ? prev : [];
                if (!on) return rows.filter(row => !isLinked(row)); // 매입 이력으로 연결된 것도 서버가 뺀 기록을 남긴다
                const have = new Set(rows.filter(isManual).map(row => String(row.itemCode)));
                return [...rows, ...assign.codes.filter(c => !have.has(String(c)))
                    .map(c => ({ vendorCode: Number(vendor.CODE), vendorName: vendor.NAME, itemCode: c, price: null, purchased: null }))];
            });
            setAssign(a => ({ ...a, busy: false, changed: true }));
        } catch (err) {
            setAssign(a => ({ ...a, busy: false }));
            window.alert(err.message);
        }
    };
    // 닫을 때 목록(구매처 미지정 등)과 서버 값을 한 번 맞춘다. 체크 선택은 이때 초기화된다.
    const closeAssign = () => {
        if (assign?.changed) setSupplierRev(n => n + 1);
        setAssign(null);
    };

    const [reorder, setReorder] = useState(null);        // null = 아직 조회 전
    const [reorderBusy, setReorderBusy] = useState(false);
    const [picked, setPicked] = useState({});        // 발주 추천에서 체크한 품목코드
    const [status, setStatus] = useState(null);
    const [date, setDate] = useState(todayInput());
    const [memo, setMemo] = useState('');

    const [vendors, setVendors] = useState([]);
    const [vendorCode, setVendorCode] = useState(null);
    const [vendorText, setVendorText] = useState('');
    const [vendorOpen, setVendorOpen] = useState(false);
    const [vendorIndex, setVendorIndex] = useState(0);

    const [rows, setRows] = useState([emptyRow()]);
    const [searchRow, setSearchRow] = useState(null);  // 품목 후보를 띄울 줄 번호
    // 후보 목록은 "어느 검색어의 결과인지"를 함께 들고 다닌다. 그래야 타이핑 중 Enter 를 쳐도
    // 아직 안 바뀐 옛 결과에서 엉뚱한 품목이 선택되는 일이 없다.
    const [results, setResults] = useState({ keyword: '', items: [] });
    const [resultIndex, setResultIndex] = useState(0);

    const [preview, setPreview] = useState(null);
    const [history, setHistory] = useState([]);
    const [historyLoaded, setHistoryLoaded] = useState(false);
    const [historyFrom, setHistoryFrom] = useState(monthStartInput());
    const [historyTo, setHistoryTo] = useState(todayInput());
    const [historyQuery, setHistoryQuery] = useState('');
    const [historyDetail, setHistoryDetail] = useState(null);
    const [recent, setRecent] = useState(null);      // { code, name, gyu, loading, error, rows }
    const [recentFilter, setRecentFilter] = useState('all');
    const [busy, setBusy] = useState('');            // '' | 'searching' | 'previewing' | 'saving' | 'cancelling'
    const [error, setError] = useState('');
    const [saved, setSaved] = useState(null);
    const [statement, setStatement] = useState(null);  // { drafts, index, notice, faxId } 명세서에서 읽은 초안

    // 폼 1회당 하나. 더블클릭이나 네트워크 재시도가 전표를 두 번 만들지 못하게 하는 멱등키다.
    const requestIdRef = useRef(newRequestId());
    const statementInputRef = useRef(null);
    const searchSeqRef = useRef(0);
    const recentSeqRef = useRef(0);
    const cellRefs = useRef({});
    const resultRefs = useRef({});
    const resultListRef = useRef(null);
    const vendorRefs = useRef({});
    const vendorRef = useRef(null);

    const writeEnabled = status?.writeEnabled === true;

    /** 발주 추천 탭: 최근 매출로 하루 판매량을 구해 곧 떨어질 품목을 뽑는다(읽기 전용 계산). */
    const loadReorder = async (e) => {
        if (e) e.preventDefault();
        setReorderBusy(true);
        try {
            const res = await fetch('/api/erp-receiving/admin/reorder');
            if (!res.ok) { setError(await readError(res)); return; }
            const data = await res.json();
            setReorder(data);
            setPicked({});
        } catch (err) {
            setError(describeError(err, '발주 추천을 불러오지 못했습니다.'));
        } finally {
            setReorderBusy(false);
        }
    };

    /** 발주 추천에서 고른 품목을 발주 입력 격자로 옮긴다(매입처 한 곳씩). 수량·단가는 입력 화면에서 고친다. */
    const pickToEntry = (vendorKey, items) => {
        const first = items[0];
        setRows([...items.map(item => ({
            ...emptyRow(),
            itemCode: item.CODE, itemName: String(item.ITEM || '').trim(), gyu: String(item.GYU || '').trim(),
            danwi: String(item.DANWI || '').trim(), jego: Number(item.JEGO || 0),
            ea: String(item.suggestQty),
            price: item.lastPrice != null ? Math.round(Number(item.lastPrice)) : (item.INPR ? Math.round(Number(item.INPR)) : ''),
            lastVendorCode: item.lastVendorCode ?? null, lastVendorName: item.lastVendorName || '',
        })), emptyRow()]);
        if (vendorKey !== 'none') {
            setVendorCode(Number(first.lastVendorCode));
            setVendorText(first.lastVendorName || String(first.lastVendorCode));
        } else {
            setVendorCode(null); setVendorText('');
        }
        setPreview(null); setSaved(null); setError('');
        requestIdRef.current = newRequestId();
        setPicked(prev => {
            const next = { ...prev };
            items.forEach(item => { delete next[item.CODE]; });
            return next;
        });
        setTab('entry');
    };

    /** 재고 조회에서 체크한 품목을 발주 화면으로 넘긴다. 구매처는 왼쪽에서 고른 곳, 없으면 고른 품목이 모두 속한 곳이 하나일 때만 채운다. */
    const orderFromStock = (items, supplier) => {
        const shared = [...suppliers.values()].filter(v => items.every(item => v.items.has(String(item.CODE))));
        const vendor = supplier ?? (shared.length === 1 ? shared[0] : null);
        navigate('/admin/erp-order', { state: { aiDraft: {
            fromStock: true, vendorCode: vendor?.code, vendorName: vendor?.name,
            lines: items.map(item => ({
                itemCode: item.CODE, itemName: item.ITEM, gyu: item.GYU, danwi: item.DANWI, jego: item.JEGO,
                price: vendor?.items.get(String(item.CODE))?.price ?? (Number(item.INPR) || null),
            })),
        } } });
    };

    /** AI 도우미나 재고 조회가 전달한 입고/발주 초안을 격자에 자동 입력한다. */
    const applyAiDraftData = useCallback((draft) => {
        if (!draft) return;
        setPreview(null);
        setSaved(null);
        setError('');

        if (draft.date) {
            setDate(draft.date);
        }
        if (draft.vendorCode) {
            setVendorCode(Number(draft.vendorCode));
            setVendorText(draft.vendorName || String(draft.vendorCode));
        }
        if (draft.memo) {
            setMemo(draft.memo);
        }

        const lines = (draft.lines || []).map(l => ({
            ...emptyRow(),
            itemCode: l.itemCode ?? l.code ?? null,
            itemName: String(l.itemName || l.name || '').trim(),
            gyu: String(l.gyu || '').trim(),
            danwi: String(l.danwi || '').trim(),
            jego: l.jego != null ? Number(l.jego) : null,
            ea: String(l.ea ?? ''),
            price: l.price != null ? Math.round(Number(l.price)) : '',
            remark: l.remark || '',
        }));

        setRows(lines.length > 0 ? [...lines, emptyRow()] : [emptyRow()]);
        requestIdRef.current = newRequestId();
        setTab('entry');
        setAiNotice({
            vendorName: draft.vendorName || (draft.vendorCode ? `거래처 #${draft.vendorCode}` : ''),
            count: lines.length,
            fromStock: draft.fromStock,
        });
    }, []);

    // 가져온 줄이 그려진 뒤 첫 수량 칸에 커서를 둔다.
    useEffect(() => {
        if (aiNotice?.fromStock) cellRefs.current['0-ea']?.focus();
    }, [aiNotice]);

    useEffect(() => {
        if (location.state?.aiDraft) {
            applyAiDraftData(location.state.aiDraft);
            window.history.replaceState({}, document.title);
        }
    }, [location.state, applyAiDraftData]);

    useEffect(() => {
        const handler = (e) => {
            if (e.detail) {
                applyAiDraftData(e.detail);
            }
        };
        window.addEventListener('applyAiDraft', handler);
        return () => window.removeEventListener('applyAiDraft', handler);
    }, [applyAiDraftData]);

    /** 재고 조회 탭: ERP ITEM 전체를 한 번에 읽어 오고, 검색은 화면에서 거른다. */
    const loadStock = async () => {
        setStockBusy(true);
        try {
            const res = await fetch('/api/erp-receiving/admin/stock');
            if (!res.ok) { setError(await readError(res)); return; }
            setStockAll(await res.json());
        } catch (err) {
            setError(describeError(err, '재고 조회에 실패했습니다.'));
        } finally {
            setStockBusy(false);
        }
    };

    // 발주 추천·재고 조회·이전 기록은 해당 탭을 열 때만 지연 조회한다.
    useEffect(() => {
        if (tab === 'reorder' && reorder === null && !reorderBusy) loadReorder();
        if (tab === 'stock' && stockAll === null && !stockBusy) loadStock();
        if (tab === 'history' && !historyLoaded) loadHistory();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab]);

    const load = useCallback(async (url, setter, onFail) => {
        try {
            const res = await fetch(url);
            if (!res.ok) return setError(await readError(res));
            setter(await res.json());
        } catch (e) {
            setError(describeError(e, onFail));
        }
    }, []);

    const loadHistory = useCallback((from = historyFrom, to = historyTo, q = historyQuery) => {
        const query = new URLSearchParams({ from, to, kind });
        if (q.trim()) query.set('q', q.trim());
        setHistoryLoaded(true);
        load(`/api/erp-receiving/admin/history?${query}`, setHistory, `${noun} 이력을 불러오지 못했습니다.`);
    }, [historyFrom, historyTo, historyQuery, load, kind, noun]);

    useEffect(() => {
        load('/api/erp-receiving/admin/status', setStatus, '상태를 불러오지 못했습니다.');
        load('/api/erp-receiving/admin/vendors', setVendors, '매입처 목록을 불러오지 못했습니다.');
        if (isOrder) {
            fetch('/api/erp-receiving/admin/company').then(r => r.ok ? r.json() : {}).then(c => { orderCompany = c; }).catch(() => {});
        }
    }, [load, isOrder]);

    // 품목 검색. 입력 중인 줄의 품명만 대상으로 한다(디바운스 250ms).
    const keyword = searchRow != null ? (rows[searchRow]?.itemName || '').trim() : '';
    useEffect(() => {
        if (!keyword) { setResults({ keyword: '', items: [] }); return; }
        const seq = ++searchSeqRef.current;
        const timer = setTimeout(async () => {
            setBusy('searching');
            try {
                const res = await fetch(`/api/erp-receiving/admin/items?q=${encodeURIComponent(keyword)}`);
                // 먼저 보낸 요청이 늦게 도착해 최신 결과를 덮어쓰지 않도록 순번으로 막는다.
                if (seq !== searchSeqRef.current) return;
                if (!res.ok) { setError(await readError(res)); setResults({ keyword, items: [] }); }
                else { setResults({ keyword, items: await res.json() }); setResultIndex(0); }
            } catch (e) {
                if (seq === searchSeqRef.current) setError(describeError(e, '품목 검색에 실패했습니다.'));
            } finally {
                if (seq === searchSeqRef.current) setBusy('');
            }
        }, 250);
        return () => clearTimeout(timer);
    }, [keyword]);

    /** 지금 입력한 글자에 대한 결과가 준비됐는가. 아니면 Enter 로 아무것도 고르지 않는다. */
    const resultsReady = results.keyword === keyword && results.items.length > 0;

    // 후보 목록은 표의 스크롤 칸에 잘리지 않게 화면 기준(fixed)으로 띄우고, 아래가 좁으면 위로 편다.
    useLayoutEffect(() => {
        const place = () => {
            const list = resultListRef.current;
            const cell = cellRefs.current[`${searchRow}-itemName`];
            if (!list || !cell) return;
            const rect = cell.getBoundingClientRect();
            const below = window.innerHeight - rect.bottom - 8;
            const above = rect.top - 8 - (document.querySelector('.admin-mobile-bar')?.offsetHeight ?? 0);   // 폰은 상단 바가 고정돼 있다
            const up = below < 260 && above > below;
            Object.assign(list.style, {
                left: `${Math.max(8, Math.min(rect.left, window.innerWidth - list.offsetWidth - 8))}px`,
                top: up ? 'auto' : `${rect.bottom}px`,
                bottom: up ? `${window.innerHeight - rect.top}px` : 'auto',
                maxHeight: `${Math.min(520, up ? above : below)}px`,
            });
        };
        place();
        window.addEventListener('scroll', place, true);
        window.addEventListener('resize', place);
        return () => {
            window.removeEventListener('scroll', place, true);
            window.removeEventListener('resize', place);
        };
    }, [searchRow, results]);

    // 고정 헤더 아래의 실제 가시 영역을 기준으로 선택 줄을 따라간다.
    // scrollIntoView(nearest)는 sticky 헤더에 가린 첫 행도 "보인다"고 판단해 위쪽 한 줄을 잘랐다.
    useEffect(() => {
        const list = resultListRef.current;
        const row = resultRefs.current[resultIndex];
        if (!list || !row) return;

        const listRect = list.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        const headerHeight = list.querySelector('thead')?.getBoundingClientRect().height || 48;
        const visibleTop = listRect.top + headerHeight;

        if (rowRect.top < visibleTop) {
            list.scrollTop -= visibleTop - rowRect.top;
        } else if (rowRect.bottom > listRect.bottom) {
            list.scrollTop += rowRect.bottom - listRect.bottom;
        }
    }, [resultIndex, results]);

    useEffect(() => {
        vendorRefs.current[vendorIndex]?.scrollIntoView({ block: 'nearest' });
    }, [vendorIndex, vendorOpen]);

    // ── 격자 조작 ───────────────────────────────────────────────────────────

    const focusCell = (rowIdx, col) => {
        const el = cellRefs.current[`${rowIdx}-${col}`];
        if (el) { el.focus(); el.select?.(); }
    };

    /**
     * 줄 수정. 마지막 줄에 뭔가 들어가면 빈 줄을 하나 더 붙여 둔다
     * (경영박사처럼 줄이 끊기지 않게). effect 로 하면 매 입력마다 렌더가 두 번 돈다.
     */
    const patchRow = (idx, patch) => {
        setPreview(null);
        setRows(prev => {
            const next = prev.map((r, i) => (i === idx ? { ...r, ...patch } : r));
            const last = next[next.length - 1];
            if (last && (last.itemCode || last.itemName.trim())) next.push(emptyRow());
            return next;
        });
    };

    const chooseItem = (idx, item) => {
        // 명세서에서 읽은 줄이면 직전 단가가 아니라 명세서의 수량/단가를 쓴다.
        const ocr = rows[idx]?.ocr;
        const price = item.lastPrice != null ? Math.round(Number(item.lastPrice))
            : (item.INPR ? Math.round(Number(item.INPR)) : '');
        patchRow(idx, {
            itemCode: item.CODE,
            itemName: String(item.ITEM || '').trim(),
            gyu: String(item.GYU || '').trim(),
            danwi: String(item.DANWI || '').trim(),
            jego: Number(item.JEGO || 0),
            // 후보 버튼에 환산값(ocrEa/ocrPrice)이 있으면 그것을, 없으면 명세서에서 읽은 값을 쓴다.
            price: ocr ? (item.ocrPrice ?? ocr.price) : price,
            ea: ocr ? (item.ocrEa ?? ocr.ea) : '',
            lastVendorCode: item.lastVendorCode ?? null,
            lastVendorName: item.lastVendorName || '',
            lastDate: item.lastDate || '',
        });
        // 매입처가 비어 있으면 직전 매입처를 그대로 제안한다.
        if (vendorCode == null && item.lastVendorCode != null) {
            setVendorCode(Number(item.lastVendorCode));
            setVendorText(item.lastVendorName || String(item.lastVendorCode));
        }
        setSearchRow(null);
        setResults({ keyword: '', items: [] });
        setTimeout(() => focusCell(idx, 'ea'), 0);
    };

    const removeRow = (idx) => {
        setPreview(null);
        setRows(prev => (prev.length <= 1 ? [emptyRow()] : prev.filter((_, i) => i !== idx)));
    };

    // ── 거래명세서 올리기 ───────────────────────────────────────────────────

    /** 읽은 초안을 격자에 채운다. 품목이 미정인 줄은 노랗게 남고, 사람이 고르면 명세서의 수량/단가가 들어간다. */
    const applyDraft = (draft) => {
        setPreview(null); setSaved(null); setError('');
        const notes = [];
        if (draft.date) {
            const gap = Math.abs(new Date(draft.date) - new Date(todayInput())) / 86400000;
            if (status && gap > status.dateWindowDays) {
                notes.push(`명세서 일자(${draft.date})가 ${noun} 가능 기간(오늘 ±${status.dateWindowDays}일) 밖이라 일자는 그대로 두었습니다.`);
            } else {
                setDate(draft.date);
            }
        } else {
            notes.push('명세서 일자를 읽지 못했습니다. 일자를 확인하세요.');
        }
        setVendorCode(draft.vendorCode ?? null);
        setVendorText(draft.vendorName || '');
        if (draft.vendorCode == null) notes.push('거래처를 찾지 못했습니다. 상호를 직접 고르세요.');
        if (!draft.totalMatched) notes.push('읽은 줄의 합이 명세서에 찍힌 합계와 달라 빠진 줄이 있을 수 있습니다. 원본과 대조하세요.');
        const lines = draft.lines.map(l => {
            const picked = l.itemCode != null ? l.candidates.find(c => c.code === l.itemCode) : null;
            return {
                ...emptyRow(),
                itemCode: picked?.code ?? null,
                itemName: picked ? picked.name : l.name,
                gyu: picked?.gyu ?? '',
                danwi: picked?.danwi ?? '',
                jego: picked?.jego ?? null,
                ea: l.ea,
                price: l.price,
                // name/suggested 는 저장할 때 학습에 쓴다: 명세서에 적힌 원래 품명과 화면이 처음 제안한 품목.
                ocr: { name: l.name, suggested: l.itemCode ?? null, ea: l.ea, price: l.price, candidates: l.candidates },
            };
        });
        const converted = draft.lines.filter(l => l.converted).length;
        if (converted) notes.push(`${converted}줄은 지난 거래 단가에 맞춰 수량·단가를 환산했습니다(명세서의 숫자와 다를 수 있으니 확인하세요).`);
        const returns = lines.filter(r => Number(r.ea) < 0).length;
        if (returns) notes.push(`반품 ${returns}줄은 마이너스 수량으로 들어갑니다. 입고와 같은 전표에 함께 저장됩니다.`);
        const unmatched = lines.filter(r => !r.itemCode).length;
        if (unmatched) notes.push(`품목을 못 정한 줄 ${unmatched}건(노란색)은 품목을 골라야 저장됩니다.`);
        setRows([...lines, emptyRow()]);
        requestIdRef.current = newRequestId();
        return notes;
    };

    /** request 는 초안을 받아 오는 fetch. 파일 올리기와 팩스 수신함이 같은 격자를 채운다. */
    const loadStatement = async (request, faxId = null) => {
        setBusy('reading'); setError(''); setStatement(null);
        try {
            const res = await request();
            if (!res.ok) throw new Error(await readError(res));
            const data = await res.json();
            if (!data.drafts?.length || !data.drafts.some(d => d.lines.length)) {
                throw new Error('명세서에서 품목 줄을 찾지 못했습니다. 사진이 흐리거나 표가 잘렸는지 확인하세요.');
            }
            const drafts = data.drafts.filter(d => d.lines.length);
            setStatement({ drafts, index: 0, notice: applyDraft(drafts[0]), faxId });
        } catch (e) {
            setError(describeError(e, '명세서를 읽지 못했습니다.'));
        } finally {
            setBusy('');
            if (statementInputRef.current) statementInputRef.current.value = '';
        }
    };

    const uploadStatement = (files) => {
        if (!files?.length) return;
        const form = new FormData();
        // 여러 장을 한 요청으로 보내야 백엔드가 같은 거래처·같은 날짜 장을 한 전표로 묶는다.
        for (const file of files) form.append('file', file);
        loadStatement(() => fetch('/api/erp-receiving/admin/statement', { method: 'POST', body: form }));
    };

    // 팩스 수신함의 [입고로 넣기]. 입고 가능 기간(status)을 알아야 일자를 맞게 채우므로 그 뒤에 연다.
    const pendingFaxId = location.state?.faxId;
    useEffect(() => {
        if (!pendingFaxId || !status) return;
        navigate(location.pathname, { replace: true, state: null });  // 새로고침이 같은 팩스를 다시 채우지 않게
        setTab('entry');
        loadStatement(() => fetch(`/api/erp-receiving/admin/statement/fax/${pendingFaxId}`), pendingFaxId);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pendingFaxId, status]);

    const pickDraft = (index) => {
        setStatement(s => ({ ...s, index, notice: applyDraft(s.drafts[index]) }));
    };

    /** 격자 키보드 이동. Enter/→ 는 다음 칸, ↑↓ 는 위아래 줄, 마지막 칸 Enter 면 다음 줄 품명. */
    const onCellKeyDown = (e, rowIdx, col) => {
        const colIdx = columns.indexOf(col);

        // 품명 칸에서 후보 목록이 열려 있으면 ↑↓/Enter 는 목록 조작에 쓴다.
        if (col === 'itemName' && searchRow === rowIdx && resultsReady) {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                return setResultIndex(i => Math.min(i + 1, results.items.length - 1));
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                return setResultIndex(i => Math.max(i - 1, 0));
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                return chooseItem(rowIdx, results.items[resultIndex]);
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                return setResults({ keyword: '', items: [] });
            }
        }

        // 아직 품목이 안 정해진 줄에서는 Enter 로 다음 칸에 넘어가지 못하게 막는다.
        // (검색 중이거나 후보를 못 고른 상태에서 넘어가면 품명만 적힌 유령 줄이 생긴다.)
        if (col === 'itemName' && e.key === 'Enter' && !rows[rowIdx]?.itemCode) {
            e.preventDefault();
            return;
        }

        if (e.key === 'Enter') {
            e.preventDefault();
            if (colIdx < columns.length - 1) return focusCell(rowIdx, columns[colIdx + 1]);
            return focusCell(rowIdx + 1, 'itemName');   // 마지막 칸 → 다음 줄
        }
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            return focusCell(rowIdx + 1, col);
        }
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            return focusCell(rowIdx - 1, col);
        }
        // 숫자 칸에서는 좌우 화살표로 칸을 옮긴다(텍스트 칸은 커서 이동이 우선).
        if (col !== 'itemName' && col !== 'remark' && col !== 'danwi') {
            if (e.key === 'ArrowRight' && colIdx < columns.length - 1) {
                e.preventDefault();
                return focusCell(rowIdx, columns[colIdx + 1]);
            }
            if (e.key === 'ArrowLeft' && colIdx > 0) {
                e.preventDefault();
                return focusCell(rowIdx, columns[colIdx - 1]);
            }
        }
        if (e.key === 'Delete' && (e.ctrlKey || e.shiftKey)) {
            e.preventDefault();
            removeRow(rowIdx);
            return focusCell(Math.max(rowIdx - 1, 0), 'itemName');
        }
    };

    // ── 매입처(상호) 자동완성 ───────────────────────────────────────────────

    const vendorMatches = useMemo(() => {
        const q = vendorText.trim();
        if (!q) return vendors.slice(0, 20);
        return vendors.filter(v => matchesCustomerSearch(String(v.NAME || ''), q)
            || String(v.CODE).includes(q)).slice(0, 20);
    }, [vendors, vendorText]);

    /**
     * 명세서에서 거래처를 못 찾아 후보가 없던 줄들을, 사람이 거래처를 고른 뒤 그 거래처로 다시 맞춘다.
     * 후보가 없는 상태로 두면 거래처를 골라도 줄마다 품목을 처음부터 검색해야 한다.
     */
    const rematchRows = async (code) => {
        const targets = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.ocr && !r.itemCode && !r.ocr.candidates?.length);
        if (!targets.length) return;
        try {
            const result = await post('/api/erp-receiving/admin/statement/rematch', {
                vendorCode: code,
                lines: targets.map(({ r }) => ({
                    name: r.ocr.name, ea: Number(r.ocr.ea), price: Number(r.ocr.price), amount: Number(r.ocr.ea) * Number(r.ocr.price),
                })),
            });
            // 품목을 못 정한 줄 수가 달라졌으니 처음의 개수 안내는 지운다(노란 줄은 그대로 보인다).
            setStatement(st => (st ? { ...st, notice: st.notice.filter(n => !n.startsWith('품목을 못 정한 줄')) } : st));
            const byIndex = new Map(targets.map(({ i }, k) => [i, result[k]]));
            setRows(prev => prev.map((row, i) => {
                const m = byIndex.get(i);
                if (!m) return row;
                const picked = m.itemCode != null ? m.candidates.find(c => c.code === m.itemCode) : null;
                const ocr = { ...row.ocr, candidates: m.candidates };
                if (!picked) return { ...row, ocr };
                return { ...row, ocr, itemCode: picked.code, itemName: picked.name, gyu: picked.gyu ?? '', danwi: picked.danwi ?? '',
                    jego: picked.jego ?? null, ea: m.ea, price: m.price };
            }));
        } catch (e) {
            console.warn('거래처로 다시 맞추기 실패', e);
        }
    };

    const chooseVendor = (v) => {
        setVendorCode(Number(v.CODE));
        setVendorText(v.NAME);
        setVendorOpen(false);
        setPreview(null);
        rematchRows(Number(v.CODE));
        setStatement(st => (st ? { ...st, notice: st.notice.filter(n => !n.startsWith('거래처를 찾지 못했습니다')) } : st));
        // 명세서로 채운 격자는 첫 줄로 포커스를 옮기지 않는다(옮기면 품목 검색창이 열려 채워진 줄을 가린다).
        if (!rows.some(r => r.ocr)) setTimeout(() => focusCell(0, 'itemName'), 0);
    };

    const onVendorKeyDown = (e) => {
        if (!vendorOpen && (e.key === 'ArrowDown' || e.key === 'Enter')) {
            setVendorOpen(true);
            return;
        }
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            return setVendorIndex(i => Math.min(i + 1, vendorMatches.length - 1));
        }
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            return setVendorIndex(i => Math.max(i - 1, 0));
        }
        if (e.key === 'Enter') {
            e.preventDefault();
            if (vendorMatches[vendorIndex]) chooseVendor(vendorMatches[vendorIndex]);
            return;
        }
        if (e.key === 'Escape') setVendorOpen(false);
    };

    // ── 합계/전송 ───────────────────────────────────────────────────────────

    // 입고(매입)는 반품을 음수 수량으로 넣는다. 발주는 양수만.
    const filled = rows.filter(r => r.itemCode && (isOrder ? Number(r.ea) > 0 : (Number(r.ea) || 0) !== 0));
    // 재고 조회에서 가져온 줄은 수량이 비어 있다. 말없이 빠지면 주문이 누락되므로 화면과 저장 확인창에서 알린다.
    const noQty = isOrder ? rows.filter(r => r.itemCode && !(Number(r.ea) > 0)).length : 0;
    const total = useMemo(
        () => filled.reduce((sum, r) => sum + (Number(r.price) || 0) * (Number(r.ea) || 0), 0),
        [filled]
    );
    const totalQty = filled.reduce((sum, r) => sum + (Number(r.ea) || 0), 0);
    // 발주는 단가 없이도 낸다(경영박사 발주 줄에도 단가 0 이 많다). 입고는 단가가 필수다.
    const missingPrice = !isOrder && filled.some(r => r.price === '' || r.price == null);
    const canSubmit = filled.length > 0 && !missingPrice && vendorCode != null;

    const body = () => ({
        clientRequestId: requestIdRef.current,
        date,
        vendorCode,
        memo,
        lines: filled.map(r => ({
            itemCode: r.itemCode,
            ea: Number(r.ea) || 0,
            price: Number(r.price) || 0,
            remark: r.remark || '',
            ...(isOrder ? { unit: (r.danwi || '').trim() } : {}),
        })),
    });

    const post = async (url, payload) => {
        let res;
        try {
            res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
        } catch (e) {
            throw new Error(describeError(e, '요청을 보내지 못했습니다.'));
        }
        if (!res.ok) throw new Error(await readError(res));
        return res.json();
    };

    const runPreview = async () => {
        setBusy('previewing'); setError(''); setSaved(null);
        try {
            setPreview(await post(isOrder ? '/api/erp-receiving/admin/orders/preview' : '/api/erp-receiving/admin/preview', body()));
        } catch (e) {
            setError(e.message); setPreview(null);
        } finally {
            setBusy('');
        }
    };

    const save = async () => {
        if (!window.confirm(`품목 ${filled.length}건, 합계 ${won(total)}원을 ERP 에 ${noun} ${isOrder ? '전표로 기록' : '처리'}합니다.${noQty ? `\n수량이 비어 있는 ${noQty}줄은 빠집니다.` : ''} 진행할까요?`)) return;
        setBusy('saving'); setError('');
        try {
            const snapshot = { vendorName: vendorText, memo, lines: filled.map(r => ({ ...r })) };
            const result = await post(isOrder ? '/api/erp-receiving/admin/orders' : '/api/erp-receiving/admin/vouchers', body());
            setSaved({ ...result, print: snapshot });
            // 사람이 확인해 저장한 거래처/품명 짝을 배우게 한다. 저장이 끝난 뒤라 학습이 실패해도 전표에는 영향이 없다.
            const draft = statement?.drafts[statement.index];
            const pairs = filled.filter(r => r.ocr?.name)
                .map(r => ({ name: r.ocr.name, itemCode: r.itemCode, suggested: r.ocr.suggested }));
            if (!isOrder && !result.duplicate && pairs.length) {
                post('/api/erp-receiving/admin/statement/learn', { vendorCode, bizNo: draft?.bizNo || '', pairs })
                    .catch(e => console.warn('명세서 학습 실패', e));
            }
            if (statement?.faxId) {
                fetch(`/api/faxes/admin/${statement.faxId}/entered`, { method: 'POST' })
                    .catch(e => console.warn('팩스 입고 표시 실패', e));
            }
            setRows([emptyRow()]); setPreview(null); setMemo(''); setStatement(null);
            requestIdRef.current = newRequestId(); // 다음 전표는 새 멱등키로
            if (historyLoaded) loadHistory();
        } catch (e) {
            setError(e.message);
        } finally {
            setBusy('');
        }
    };

    const cancel = async (row) => {
        const expectedLines = Number(row.lineCount ?? row.lines?.length ?? 0);
        const expectedAmount = Number(row.totalAmount ?? 0);
        if (!window.confirm(`${row.erpDate} ${row.vendorName || ''} ${noun} 전표 ${row.voucherNo}번(${expectedLines}줄, ${won(expectedAmount)}원)을 ERP에서 삭제합니다. 진행할까요?`)) return;
        setBusy('cancelling'); setError('');
        try {
            await post('/api/erp-receiving/admin/history/delete', {
                date: row.erpDate,
                voucherNo: Number(row.voucherNo),
                vendorCode: Number(row.vendorCode),
                kind,
                expectedLines,
                expectedAmount,
            });
            if (historyDetail && historyDetail.erpDate === row.erpDate
                    && Number(historyDetail.voucherNo) === Number(row.voucherNo)
                    && Number(historyDetail.vendorCode) === Number(row.vendorCode)) {
                setHistoryDetail(null);
            }
            loadHistory();
        } catch (e) {
            setError(e.message);
        } finally {
            setBusy('');
        }
    };

    const closeRecent = useCallback(() => {
        recentSeqRef.current += 1;
        setRecent(null);
    }, []);

    useEffect(() => {
        if (!recent && !historyDetail) return;
        const onKeyDown = (e) => {
            if (e.key !== 'Escape') return;
            if (recent) closeRecent();
            else if (historyDetail) setHistoryDetail(null);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [recent, historyDetail, closeRecent]);

    const showRecent = async (code, name, gyu = '') => {
        const seq = ++recentSeqRef.current;
        setRecentFilter('all');
        setRecent({ code, name, gyu: String(gyu || '').trim(), loading: true, error: '', rows: [] });
        try {
            const res = await fetch(`/api/erp-receiving/admin/items/${code}/recent?limit=50`);
            if (!res.ok) {
                const msg = await readError(res);
                if (seq === recentSeqRef.current) {
                    setRecent(prev => prev ? { ...prev, loading: false, error: msg } : prev);
                }
                return;
            }
            const rows = await res.json();
            if (seq === recentSeqRef.current) {
                setRecent(prev => prev ? { ...prev, loading: false, rows } : prev);
            }
        } catch (e) {
            if (seq === recentSeqRef.current) {
                setRecent(prev => prev ? { ...prev, loading: false, error: describeError(e, '최근 거래를 불러오지 못했습니다.') } : prev);
            }
        }
    };

    const showHistoryDetail = async (row) => {
        setBusy('history-detail'); setError('');
        try {
            const query = new URLSearchParams({
                kind,
                date: row.erpDate,
                voucherNo: row.voucherNo,
                vendorCode: row.vendorCode,
            });
            const res = await fetch(`/api/erp-receiving/admin/history/detail?${query}`);
            if (!res.ok) return setError(await readError(res));
            setHistoryDetail(await res.json());
        } catch (e) {
            setError(describeError(e, '전표 상세를 불러오지 못했습니다.'));
        } finally {
            setBusy('');
        }
    };

    // ── 렌더 ────────────────────────────────────────────────────────────────

    const cellInput = {
        width: '100%', border: 'none', outline: 'none', background: 'transparent',
        padding: '10px 12px', fontSize: '1.02rem', fontFamily: 'inherit',
    };
    const gridCell = { borderRight: '1px solid #d5dfe8', borderBottom: '1px solid #d5dfe8', padding: 0 };
    const gridHead = {
        background: '#e7eef5', borderRight: '1px solid #d5dfe8', borderBottom: '1px solid #d5dfe8',
        padding: '11px 8px', fontSize: '0.9rem', fontWeight: 700, color: '#334155', textAlign: 'center',
        textTransform: 'none', letterSpacing: 0,
    };

    return (
        <div className="erp-workspace">
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '14px' }}>
                <h2 className="page-title">{isOrder ? '발주 관리' : '재고 입고 관리'}</h2>
                {status && (writeEnabled
                    ? <span style={{ background: '#dcfce7', color: '#166534', padding: '4px 10px', borderRadius: '999px', fontSize: '0.78rem', fontWeight: 700 }}>ERP 기록 가능</span>
                    : <span style={{ background: '#fef3c7', color: '#92400e', padding: '4px 10px', borderRadius: '999px', fontSize: '0.78rem', fontWeight: 700 }}>읽기 전용</span>
                )}
            </div>

            {/* ── 탭 ── */}
            <div className="page-tabs" role="group" aria-label={`${noun} 화면`}>
                {[
                    { key: 'entry', label: `${noun} 입력` },
                    { key: 'history', label: `이전 기록${history.length ? ` (${history.length})` : ''}` },
                    isOrder
                        ? { key: 'reorder', label: `발주 추천${reorder ? ` (${reorder.items.length})` : ''}` }
                        : { key: 'stock', label: '재고 조회' },
                ].map(t => (
                    <button
                        key={t.key}
                        aria-pressed={tab === t.key}
                        onClick={() => setTab(t.key)}
                    >
                        {t.label}
                    </button>
                ))}
            </div>

            {error && (
                <div style={{ background: '#fee2e2', color: '#b91c1c', padding: '12px 14px', borderRadius: '8px', marginBottom: '16px', fontSize: '0.9rem' }}>
                    {error}
                </div>
            )}

            {saved && tab === 'entry' && (
                <div style={{ background: '#dcfce7', color: '#166534', padding: '14px', borderRadius: '8px', marginBottom: '16px', fontSize: '0.9rem', lineHeight: 1.7 }}>
                    <strong>{noun} 완료</strong> — {saved.dDate} 전표 {saved.dNo}번, {saved.lineCount}줄 / {won(saved.totalAmount)}원
                    {saved.duplicate && ' (이미 저장돼 있던 전표입니다)'}
                    <br />{isOrder
                        ? '경영박사에서 발주 전표가 보이는지 확인해 주세요. 재고는 바뀌지 않고, 물건이 들어와 입고 처리할 때 반영됩니다.'
                        : '경영박사에서 해당 전표가 정상으로 보이는지 확인해 주세요.'}
                    {isOrder && saved.print && (
                        <button type="button" className="apply-btn" style={{ marginLeft: '12px' }}
                            onClick={() => printOrderSheet({
                                vendorName: saved.vendorName || saved.print.vendorName, date: saved.dDate,
                                voucherNo: saved.dNo, memo: saved.print.memo, lines: saved.print.lines,
                            })}>발주서 인쇄</button>
                    )}
                    {isOrder && !saved.duplicate && (
                        <button type="button" className="action-btn" style={{ marginLeft: '8px' }} disabled={!!busy}
                            onClick={async () => {
                                if (!window.confirm('방금 기록한 발주 전표를 ERP 에서 삭제합니다. 진행할까요?')) return;
                                setBusy('cancelling'); setError('');
                                try {
                                    await post(`/api/erp-receiving/admin/orders/${encodeURIComponent(saved.requestId)}/cancel`, {});
                                    setSaved(null); if (historyLoaded) loadHistory();
                                } catch (e) { setError(e.message); } finally { setBusy(''); }
                            }}>방금 발주 취소</button>
                    )}
                </div>
            )}

            {tab === 'entry' && (
                <>
                    {/* ── AI 도우미가 전달한 초안 알림 배너 ── */}
                    {aiNotice && (
                        <div style={{
                            background: '#eff6ff',
                            color: '#1e40af',
                            border: '1px solid #bfdbfe',
                            padding: '12px 16px',
                            borderRadius: '8px',
                            marginBottom: '14px',
                            fontSize: '0.88rem',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '12px',
                            boxShadow: '0 1px 3px rgba(37, 99, 235, 0.08)',
                        }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                {!aiNotice.fromStock && <span style={{ fontSize: '1.4rem' }}>🤖</span>}
                                <div>
                                    <strong style={{ fontSize: '0.92rem' }}>{aiNotice.fromStock ? '재고 조회에서 가져옴:' : 'AI 도우미 초안 자동 입력:'}</strong>{' '}
                                    {aiNotice.vendorName ? `[${aiNotice.vendorName}] ` : ''}
                                    <strong>{aiNotice.count}개</strong> 품목이 아래 격자에 자동으로 채워졌습니다.
                                    <div style={{ fontSize: '0.78rem', color: '#2563eb', marginTop: '2px' }}>
                                        {aiNotice.fromStock
                                            ? '수량을 넣고 ↓ 를 누르면 다음 줄 수량으로 넘어갑니다.'
                                            : <>수량이나 단가를 필요에 따라 수정한 뒤, 아래 <strong>[미리보기 및 저장]</strong> 버튼을 눌러 ERP 전표로 확정하세요.</>}
                                    </div>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setAiNotice(null)}
                                title="알림 닫기"
                                style={{
                                    border: 'none',
                                    background: 'none',
                                    color: '#64748b',
                                    cursor: 'pointer',
                                    fontSize: '1.2rem',
                                    padding: '2px 6px',
                                }}
                            >
                                ✕
                            </button>
                        </div>
                    )}
                    {/* ── 거래명세서 올리기: 읽은 내용으로 아래 격자를 채운다. 저장은 사람이 확인한 뒤 기존 흐름 ── */}
                    <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '12px' }}>
                        <input ref={statementInputRef} type="file" accept=".pdf,image/*" multiple style={{ display: 'none' }}
                            onChange={e => uploadStatement([...(e.target.files || [])])} />
                        <button className="action-btn" disabled={!!busy}
                            onClick={() => statementInputRef.current?.click()}>
                            {busy === 'reading' ? '명세서 읽는 중…(쪽당 수십 초)' : '거래명세서 올리기'}
                        </button>
                        {statement && statement.drafts.length > 1 && (
                            <select className="admin-input-small" style={{ width: 'auto' }} value={statement.index}
                                onChange={e => pickDraft(Number(e.target.value))}>
                                {statement.drafts.map((d, i) => (
                                    <option key={i} value={i}>
                                        {i + 1}/{statement.drafts.length} {d.vendorName || '거래처 미확인'} {d.date || ''} · {d.lines.length}줄
                                    </option>
                                ))}
                            </select>
                        )}
                        {statement && (
                            <span style={{ fontSize: '0.88rem', color: '#475569' }}>
                                읽은 합계 {won(statement.drafts[statement.index].sumAmount)}원 (부가세 별도)
                            </span>
                        )}
                    </div>
                    {statement?.notice?.length > 0 && (
                        <ul style={{ margin: '0 0 12px', padding: '8px 14px 8px 28px', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: '8px', fontSize: '0.9rem', color: '#92400e' }}>
                            {statement.notice.map(n => <li key={n}>{n}</li>)}
                        </ul>
                    )}

                    {statement?.faxId && (
                        <details open style={{ marginBottom: '14px' }}>
                            <summary style={{ cursor: 'pointer', fontWeight: 700, marginBottom: '6px' }}>받은 팩스 원본 (아래 줄과 대조하세요)</summary>
                            <div style={{ maxHeight: '46vh', overflow: 'auto', border: '1px solid #dce3eb', borderRadius: '8px' }}>
                                <FaxPages key={statement.faxId} faxId={statement.faxId} />
                            </div>
                        </details>
                    )}

                    {/* ── 전표 머리 ── */}
                    <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '14px' }}>
                        <div>
                            <label className="admin-label">{noun}일자</label>
                            <input type="date" className="admin-input-small" style={{ width: '170px' }} value={date}
                                onChange={e => { setDate(e.target.value); setPreview(null); }} />
                        </div>

                        <div style={{ position: 'relative', width: '260px' }}>
                            <label className="admin-label">상호(매입처) <span style={{ color: '#dc2626' }}>*</span></label>
                            <input
                                ref={vendorRef}
                                className="admin-input-small"
                                value={vendorText}
                                placeholder="상호를 입력하세요"
                                onChange={e => {
                                    setVendorText(e.target.value);
                                    setVendorCode(null);
                                    setVendorOpen(true);
                                    setVendorIndex(0);
                                    setPreview(null);
                                }}
                                onFocus={() => setVendorOpen(true)}
                                onBlur={() => setTimeout(() => setVendorOpen(false), 150)}
                                onKeyDown={onVendorKeyDown}
                                style={{ borderColor: vendorCode == null && vendorText ? '#dc2626' : undefined }}
                            />
                            {vendorOpen && vendorMatches.length > 0 && (
                                <ul style={{
                                    position: 'absolute', zIndex: 20, left: 0, right: 0, top: '100%', margin: 0,
                                    padding: '6px 0', listStyle: 'none', background: '#fff', border: '1px solid #94a3b8',
                                    borderRadius: '10px', boxShadow: '0 16px 32px -8px rgba(0,0,0,.28)',
                                    maxHeight: 'min(46vh, 430px)', overflowY: 'auto', minWidth: '320px',
                                }}>
                                    {vendorMatches.map((v, i) => (
                                        <li key={v.CODE}
                                            ref={el => { vendorRefs.current[i] = el; }}
                                            onMouseDown={() => chooseVendor(v)}
                                            onMouseEnter={() => setVendorIndex(i)}
                                            style={{
                                                padding: '11px 16px', cursor: 'pointer', fontSize: '1.05rem',
                                                fontWeight: i === vendorIndex ? 700 : 500,
                                                background: i === vendorIndex ? '#d6f4e9' : 'transparent',
                                                borderLeft: `4px solid ${i === vendorIndex ? '#087960' : 'transparent'}`,
                                            }}>
                                            {v.NAME} <span style={{ color: '#94a3b8', fontSize: '0.88rem' }}>{v.CODE}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>

                        <div style={{ flex: 1, minWidth: '200px' }}>
                            <label className="admin-label">전표 메모 (선택)</label>
                            <input className="admin-input-small" value={memo}
                                onChange={e => { setMemo(e.target.value); setPreview(null); }}
                                placeholder="줄마다 적요를 안 쓰면 이 메모가 들어갑니다" />
                        </div>
                    </div>

                    {/* ── 격자 ── */}
                    <div className="ledger-scroll entry-scroll">
                        <table className="erp-sheet entry-sheet freeze-2" style={{ tableLayout: 'fixed' }}>
                            <colgroup>
                                <col style={{ width: '42px' }} />
                                <col />
                                <col style={{ width: '150px' }} />
                                <col style={{ width: isOrder ? '84px' : '60px' }} />
                                <col style={{ width: '90px' }} />
                                <col style={{ width: '110px' }} />
                                <col style={{ width: '120px' }} />
                                <col style={{ width: '100px' }} />
                                <col style={{ width: '150px' }} />
                                <col style={{ width: '64px' }} />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th style={gridHead}>No</th>
                                    <th style={gridHead}>품명</th>
                                    <th style={gridHead}>규격</th>
                                    <th style={gridHead}>단위</th>
                                    <th style={gridHead}>수량</th>
                                    <th style={gridHead}>단가</th>
                                    <th style={gridHead}>금액</th>
                                    <th style={gridHead}>부가세</th>
                                    <th style={gridHead}>적요</th>
                                    <th style={gridHead}></th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((r, idx) => {
                                    const amount = (Number(r.price) || 0) * (Number(r.ea) || 0);
                                    // 새 글자의 결과가 오는 동안에도 앞 결과를 그대로 보여 줘 목록이 깜빡이지 않게 한다(Enter 는 resultsReady 일 때만).
                                    const showList = searchRow === idx && results.items.length > 0;
                                    // 입력 중인 줄은 OCR 후보 칩이 있어도 검색 상태를 보여준다.
                                    const searching = searchRow === idx && busy === 'searching';
                                    const noResult = searchRow === idx && !searching && results.keyword === r.itemName.trim() && !results.items.length;
                                    const hint = !r.itemCode && r.itemName.trim() && !showList && (searching || noResult || !r.ocr?.candidates?.length)
                                        ? (searching ? '검색 중…' : noResult ? '검색 결과 없음' : '품목 미선택') : '';
                                    return (
                                        <tr key={r.key} style={{ background: r.ocr && !r.itemCode ? '#fef9c3' : (idx % 2 ? '#f8fafc' : '#fff') }}>
                                            <td style={{ ...gridCell, textAlign: 'center', color: '#94a3b8', fontSize: '0.85rem' }}>
                                                {idx + 1}
                                            </td>

                                            {/* 품명 - 자동완성 */}
                                            <td style={gridCell}>
                                                <input
                                                    ref={el => { cellRefs.current[`${idx}-itemName`] = el; }}
                                                    style={{ ...cellInput, fontWeight: r.itemCode ? 600 : 400,
                                                        ...(hint ? { paddingRight: '100px' } : {}) }}
                                                    value={r.itemName}
                                                    placeholder={idx === 0 ? '품명을 입력하세요' : ''}
                                                    onChange={e => {
                                                        // 품명을 다시 치면 품목 선택이 풀린다. 이때 단가/수량까지 비워야
                                                        // "품명은 A 인데 단가는 B 품목 값" 같은 유령 줄이 남지 않는다.
                                                        patchRow(idx, {
                                                            itemName: e.target.value, itemCode: null,
                                                            gyu: '', danwi: '', jego: null,
                                                            ea: '', price: '',
                                                            lastVendorCode: null, lastVendorName: '', lastDate: '',
                                                        });
                                                        setSearchRow(idx);
                                                    }}
                                                    onFocus={() => { if (!r.itemCode) setSearchRow(idx); }}
                                                    onBlur={() => setTimeout(() => setSearchRow(s => (s === idx ? null : s)), 150)}
                                                    onKeyDown={e => onCellKeyDown(e, idx, 'itemName')}
                                                />
                                                {hint && (
                                                    <span style={{
                                                        position: 'absolute', right: '8px', top: r.ocr?.candidates?.length ? '20px' : '50%', transform: 'translateY(-50%)',
                                                        fontSize: '0.75rem', color: searching ? '#64748b' : '#dc2626',
                                                        pointerEvents: 'none',
                                                    }}>
                                                        {hint}
                                                    </span>
                                                )}
                                                {r.ocr && !r.itemCode && !showList && r.ocr.candidates.length > 0 && (
                                                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', padding: '0 6px 6px' }}>
                                                        {r.ocr.candidates.slice(0, 3).map(c => (
                                                            <button key={c.code} type="button"
                                                                onMouseDown={e => e.preventDefault()}
                                                                onClick={() => chooseItem(idx, { CODE: c.code, ITEM: c.name, GYU: c.gyu, DANWI: c.danwi, JEGO: c.jego, ocrEa: c.ea, ocrPrice: c.price })}
                                                                title={c.converted ? '이 품목으로 선택 (지난 거래 단가에 맞춰 수량·단가를 환산해 넣습니다)' : '이 품목으로 선택'}
                                                                style={{
                                                                    border: c.likely ? '2px solid #2563eb' : '1px solid #cbd5e1',
                                                                    background: c.likely ? '#eff6ff' : '#fff', fontWeight: c.likely ? 700 : 400,
                                                                    borderRadius: '6px', padding: '2px 8px', fontSize: '0.8rem', cursor: 'pointer', color: '#334155',
                                                                }}>
                                                                {c.likely && '추천 '}{c.name} {c.gyu}
                                                            </button>
                                                        ))}
                                                    </div>
                                                )}
                                                {showList && (
                                                    <div ref={resultListRef} onMouseDown={e => e.preventDefault()} style={{
                                                        position: 'fixed', zIndex: 30, width: 'min(1080px, 82vw)',
                                                        margin: 0, background: '#fff',
                                                        border: '1px solid #94a3b8', borderRadius: '10px',
                                                        boxShadow: '0 16px 32px -8px rgba(0,0,0,.28)', overflowY: 'auto',
                                                    }}>
                                                        <table className="erp-sheet item-options" style={{ tableLayout: 'fixed' }}>
                                                            <colgroup>
                                                                <col style={{ width: '72px' }} /><col /><col style={{ width: '180px' }} />
                                                                <col style={{ width: '90px' }} /><col style={{ width: '130px' }} />
                                                                <col style={{ width: '130px' }} /><col style={{ width: '130px' }} />
                                                            </colgroup>
                                                            <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}><tr>
                                                                {['코드', '품명', '규격', '재고', '입고가', '출고A가', '출고B가'].map(label => (
                                                                    <th key={label} style={{ padding: '11px 12px', background: '#e7eef5', color: '#354c63', fontSize: '0.9rem', textAlign: label === '품명' || label === '규격' ? 'left' : 'right', whiteSpace: 'nowrap' }}>{label}</th>
                                                                ))}
                                                            </tr></thead>
                                                            <tbody>{results.items.map((item, i) => (
                                                            <tr key={item.CODE}
                                                                ref={el => { resultRefs.current[i] = el; }}
                                                                onMouseDown={() => chooseItem(idx, item)}
                                                                onMouseEnter={() => setResultIndex(i)}
                                                                style={{
                                                                    cursor: 'pointer', fontSize: '1.05rem', lineHeight: 1.35,
                                                                    background: i === resultIndex ? '#d6f4e9' : (i % 2 ? '#f8fafc' : '#fff'),
                                                                    fontWeight: i === resultIndex ? 700 : 500,
                                                                    outline: i === resultIndex ? '2px solid #087960' : 'none', outlineOffset: '-2px',
                                                                }}>
                                                                <td style={{ padding: '12px', borderBottom: '1px solid #e2e8f0', textAlign: 'right', color: '#64748b' }}>{item.CODE}</td>
                                                                <td style={{ padding: '12px', borderBottom: '1px solid #e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#0f172a' }}>{String(item.ITEM || '').trim()}</td>
                                                                <td style={{ padding: '12px', borderBottom: '1px solid #e2e8f0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#475569' }}>{String(item.GYU || '').trim()}</td>
                                                                {[item.JEGO, item.INPR, item.OUTA, item.OUTB].map((value, cellIndex) => (
                                                                    <td key={cellIndex} style={{ padding: '12px', borderBottom: '1px solid #e2e8f0', textAlign: 'right' }}>{Number(value || 0).toLocaleString('ko-KR')}</td>
                                                                ))}
                                                            </tr>
                                                        ))}</tbody></table>
                                                    </div>
                                                )}
                                            </td>

                                            <td style={{ ...gridCell, padding: '8px 10px', color: '#64748b', fontSize: '0.88rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                {r.gyu}
                                            </td>
                                            {isOrder ? (
                                                <td style={gridCell}>
                                                    <input
                                                        ref={el => { cellRefs.current[`${idx}-danwi`] = el; }}
                                                        disabled={!r.itemCode}
                                                        maxLength={20}
                                                        placeholder="단위"
                                                        style={{ ...cellInput, textAlign: 'center', padding: '10px 4px' }}
                                                        value={r.danwi}
                                                        onChange={e => patchRow(idx, { danwi: e.target.value })}
                                                        onKeyDown={e => onCellKeyDown(e, idx, 'danwi')}
                                                    />
                                                </td>
                                            ) : (
                                                <td style={{ ...gridCell, padding: '8px', textAlign: 'center', color: '#64748b', fontSize: '0.88rem' }}>
                                                    {r.danwi}
                                                </td>
                                            )}

                                            <td style={gridCell}>
                                                <input
                                                    ref={el => { cellRefs.current[`${idx}-ea`] = el; }}
                                                    type="number" min={isOrder ? 1 : undefined}
                                                    disabled={!r.itemCode}
                                                    style={{ ...cellInput, textAlign: 'right' }}
                                                    value={r.ea}
                                                    onChange={e => patchRow(idx, { ea: e.target.value })}
                                                    onKeyDown={e => onCellKeyDown(e, idx, 'ea')}
                                                />
                                            </td>
                                            <td style={gridCell}>
                                                <input
                                                    ref={el => { cellRefs.current[`${idx}-price`] = el; }}
                                                    // 쉼표를 보여 주려고 숫자 입력창이 아니라 글자 입력창을 쓴다. 저장하는 값은 숫자만 남긴 문자열이다.
                                                    type="text" inputMode="numeric"
                                                    disabled={!r.itemCode}
                                                    style={{
                                                        ...cellInput, textAlign: 'right',
                                                        color: r.itemCode && r.price === '' ? '#dc2626' : undefined,
                                                    }}
                                                    value={r.price === '' || r.price == null ? '' : won(r.price)}
                                                    onChange={e => patchRow(idx, { price: e.target.value.replace(/\D/g, '') })}
                                                    onKeyDown={e => onCellKeyDown(e, idx, 'price')}
                                                />
                                            </td>

                                            <td style={{ ...gridCell, padding: '8px 10px', textAlign: 'right', fontWeight: 600 }}>
                                                {amount ? won(amount) : ''}
                                            </td>
                                            <td style={{ ...gridCell, padding: '8px 10px', textAlign: 'right', color: '#64748b' }}>
                                                {amount ? won(Math.floor(amount / 10)) : ''}
                                            </td>

                                            <td style={gridCell}>
                                                <input
                                                    ref={el => { cellRefs.current[`${idx}-remark`] = el; }}
                                                    style={cellInput}
                                                    value={r.remark}
                                                    onChange={e => patchRow(idx, { remark: e.target.value })}
                                                    onKeyDown={e => onCellKeyDown(e, idx, 'remark')}
                                                />
                                            </td>

                                            <td style={{ ...gridCell, textAlign: 'center', borderRight: 'none' }}>
                                                {r.itemCode && (
                                                    <button
                                                        onClick={() => showRecent(r.itemCode, r.itemName, r.gyu)}
                                                        title="이 품목의 최근 거래"
                                                        style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#94a3b8', fontSize: '0.95rem' }}>
                                                        ⓘ
                                                    </button>
                                                )}
                                                <button
                                                    onClick={() => removeRow(idx)}
                                                    title="이 줄 삭제"
                                                    style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#dc2626', fontSize: '0.95rem' }}>
                                                    ✕
                                                </button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                        <button className="action-btn" onClick={() => setRows(prev => [...prev, emptyRow()])}>+ 줄 추가</button>
                        <button className="action-btn"
                            disabled={rows.length <= 1 || !!rows[rows.length - 1].itemCode || !!rows[rows.length - 1].itemName.trim()}
                            onClick={() => setRows(prev => prev.slice(0, -1))}>
                            − 빈 줄 빼기
                        </button>
                    </div>

                    {/* ── 합계 + 실행 ── */}
                    <div style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap',
                        gap: '12px', marginTop: '14px', padding: '14px 18px', background: '#f8fafc',
                        border: '1px solid #e2e8f0', borderRadius: '10px',
                    }}>
                        <div style={{ display: 'flex', gap: '24px', alignItems: 'baseline', flexWrap: 'wrap' }}>
                            <span style={{ color: '#64748b', fontSize: '0.88rem' }}>
                                총수량 <strong style={{ color: '#0f172a' }}>{won(totalQty)}</strong>
                            </span>
                            <span style={{ color: '#64748b', fontSize: '0.88rem' }}>
                                합계 <strong style={{ fontSize: '1.3rem', color: '#0f172a', marginLeft: '4px' }}>{won(total)}</strong>원
                            </span>
                            <span style={{ color: '#94a3b8', fontSize: '0.82rem' }}>
                                부가세 별도 {won(Math.floor(total / 10))}원
                            </span>
                        </div>
                        <div style={{ display: 'flex', gap: '8px' }}>
                            {isOrder ? (
                                <button className="action-btn" disabled={!canSubmit}
                                    title={canSubmit ? '' : '매입처와 품목을 먼저 입력하세요'}
                                    onClick={() => printOrderSheet({
                                        vendorName: vendorText, date: date.slice(2).replace(/-/g, '.'), memo, lines: filled,
                                    })}>
                                    인쇄
                                </button>
                            ) : (
                                <button className="action-btn" onClick={runPreview} disabled={!!busy || !canSubmit}>
                                    {busy === 'previewing' ? '확인 중…' : '미리보기'}
                                </button>
                            )}
                            <button className="apply-btn" onClick={save}
                                disabled={!!busy || (isOrder ? !canSubmit : !preview) || !writeEnabled}
                                title={writeEnabled ? '' : '읽기 전용 모드입니다'}>
                                {busy === 'saving' ? '저장 중…' : isOrder ? 'ERP 에 발주 기록' : 'ERP 에 저장'}
                            </button>
                        </div>
                    </div>

                    <p style={{ color: '#94a3b8', fontSize: '0.82rem', margin: '10px 0 0', lineHeight: 1.8 }}>
                        키보드만으로 입력할 수 있습니다 —
                        품명에 글자를 치면 후보가 뜨고 <strong>↑↓</strong> 로 고른 뒤 <strong>Enter</strong>,
                        이어서 <strong>수량 → 단가 → 적요</strong> 순으로 <strong>Enter</strong> 를 누르면 다음 줄로 넘어갑니다.
                        줄 삭제는 줄 끝의 <strong>✕</strong> 또는 <strong>Ctrl+Delete</strong> 입니다.
                        {vendorCode == null && <><br /><span style={{ color: '#dc2626' }}>상호(매입처)를 먼저 선택해야 저장할 수 있습니다.</span></>}
                        {noQty > 0 && <><br /><span style={{ color: '#dc2626' }}>수량이 비어 있는 {noQty}줄은 발주와 인쇄에서 빠집니다.</span></>}
                        {missingPrice && <><br /><span style={{ color: '#dc2626' }}>단가가 비어 있는 줄이 있습니다.</span></>}
                        {!isOrder && !preview && canSubmit && <><br />저장하기 전에 <strong>미리보기</strong>로 ERP 에 들어갈 내용을 먼저 확인해 주세요.</>}
                        {isOrder && canSubmit && <><br /><strong>인쇄</strong>는 ERP 에 저장하지 않고 발주서만 뽑습니다. 저장한 뒤에는 「발주서 인쇄」로 전표번호가 찍힌 발주서를 다시 뽑을 수 있습니다.</>}
                    </p>

                    {/* ── 미리보기 ── */}
                    {preview && (
                        <section className="admin-section" style={{ marginTop: '18px', borderColor: '#bfdbfe' }}>
                            <div className="admin-section-header" style={{ background: '#eff6ff', color: '#1d4ed8' }}>
                                ERP 에 이렇게 기록됩니다
                            </div>
                            <div className="admin-section-body">
                                <p style={{ color: '#64748b', fontSize: '0.85rem', margin: '0 0 12px', lineHeight: 1.7 }}>
                                    {preview.dDate} · 전표번호 {preview.dNo} · {isOrder ? '발주' : '매입'} · 매입처 {preview.vendorName || '-'}
                                    {isOrder
                                        ? <><br />발주는 재고를 바꾸지 않습니다 — 물건이 들어와 입고 처리할 때 반영됩니다.</>
                                        : preview.stockMode === 'NONE' && <><br />현재고(JEGO)는 건드리지 않습니다 — 경영박사가 자기 규칙대로 반영합니다.</>}
                                </p>
                                <div className="ledger-scroll"><table className="erp-sheet freeze-2">
                                    <thead>
                                        <tr>
                                            <th style={{ width: '50px' }}>줄</th><th>품목</th>
                                            <th style={{ textAlign: 'right' }}>수량</th><th style={{ textAlign: 'right' }}>단가</th>
                                            <th style={{ textAlign: 'right' }}>공급가</th><th style={{ textAlign: 'right' }}>부가세</th>
                                            <th>적요</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {preview.lines.map(l => (
                                            <tr key={l.editNo}>
                                                <td data-label="줄">{l.editNo}</td>
                                                <td data-label="품목">{l.itemName} <span style={{ color: '#64748b' }}>{l.gyu}</span></td>
                                                <td data-label="수량" style={{ textAlign: 'right' }}>{won(l.ea)}</td>
                                                <td data-label="단가" style={{ textAlign: 'right' }}>{won(l.price)}</td>
                                                <td data-label="공급가" style={{ textAlign: 'right' }}>{won(l.gum)}</td>
                                                <td data-label="부가세" style={{ textAlign: 'right' }}>{won(l.vat)}</td>
                                                <td data-label="적요" style={{ color: '#64748b', fontSize: '0.85rem' }}>{l.remark}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table></div>
                                <div style={{ textAlign: 'right', marginTop: '12px' }}>
                                    합계 <strong style={{ fontSize: '1.1rem' }}>{won(preview.totalAmount)}</strong>원 · 부가세 {won(preview.totalVat)}원
                                    {isOrder && (
                                        <button type="button" className="action-btn" style={{ marginLeft: '12px' }}
                                            onClick={() => printOrderSheet({
                                                vendorName: preview.vendorName || preview.vendorCode, date: preview.dDate, memo, lines: preview.lines,
                                            })}>발주서 미리 인쇄</button>
                                    )}
                                </div>
                            </div>
                        </section>
                    )}
                </>
            )}

            {/* ── 재고 조회 탭 ── */}
            {tab === 'stock' && (() => {
                const q = stockQuery.trim();
                const supplier = suppliers.get(supplierCode);
                const choices = [...suppliers.values()].filter(v => !supplierQuery.trim() ||
                    matchesSearchText(v.name, supplierQuery.trim()) || v.code.includes(supplierQuery.trim()));
                const filtered = searchStock((stockAll || []).filter(item =>
                    (!supplierCode || (supplierCode === NO_SUPPLIER ? unassigned.includes(item) : supplier?.items.has(String(item.CODE)))) &&
                    (!stockLowOnly || Number(item.JEGO) <= 0)), q);

                return (
                    <section className="admin-section">
                        <div className="admin-section-header">ERP 현재고 조회</div>
                        <div className="admin-section-body stock-view">
                            <div className="supplier-picker">
                                <input type="search" aria-label="구매처 검색" placeholder="구매처 이름 또는 코드 검색"
                                    value={supplierQuery} onChange={e => setSupplierQuery(e.target.value)} />
                                <div className="ledger-scroll">
                                    <table className="erp-sheet" aria-label="구매처 목록">
                                        <thead><tr><th>구매처</th><th>품목 수</th></tr></thead>
                                        <tbody>
                                            {[{ code: '', name: '전체 품목', items: { size: stockAll?.length ?? 0 } },
                                                ...(purchases && !supplierQuery.trim() ? [{ code: NO_SUPPLIER, name: '구매처 없음', items: { size: unassigned.length } }] : []),
                                                ...choices].map(v =>
                                                <tr key={v.code} className={supplierCode === v.code ? 'active' : ''}
                                                    onClick={() => { setSupplierCode(v.code); if (!v.code) setSupplierQuery(''); }}>
                                                    <td><button aria-pressed={supplierCode === v.code}>{v.name}</button></td>
                                                    <td>{won(v.items.size)}</td>
                                                </tr>)}
                                        </tbody>
                                    </table>
                                </div>
                                <small role="status">{purchases === false ? '구매처를 불러오지 못했습니다. 새로고침해 주세요.' :
                                    purchases === null ? '구매처 조회 중…' : !choices.length ? '일치하는 구매처가 없습니다.' :
                                    '매입 이력이 있는 구매처입니다. 현재고는 매장 전체 수량입니다.'}</small>

                            </div>
                            <div className="stock-results">
                            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '16px' }}>
                                <div style={{ position: 'relative', flex: '1 1 240px', minWidth: 0 }}>
                                    <input className="admin-input-small" style={{ width: '100%', boxSizing: 'border-box', paddingRight: '50px' }} value={stockQuery}
                                        onChange={e => { setStockQuery(e.target.value); }}
                                        placeholder="품명 또는 규격 검색" autoFocus />
                                    <AdminSearchClearButton value={stockQuery} onClear={() => { setStockQuery(''); }} />
                                </div>
                                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.9rem' }}>
                                    <input type="checkbox" checked={stockLowOnly}
                                        onChange={e => { setStockLowOnly(e.target.checked); }} />
                                    재고 0 이하만
                                </label>
                                <button type="button" className="action-btn" disabled={stockBusy} onClick={loadStock}>
                                    {stockBusy ? '불러오는 중…' : '새로고침'}
                                </button>
                                {stockAll && (
                                    <span style={{ color: '#64748b', fontSize: '0.88rem' }}>
                                        전체 {stockAll.length.toLocaleString()}개 중 {filtered.length.toLocaleString()}개
                                    </span>
                                )}
                            </div>
                            {stockAll === null ? (
                                <p style={{ color: '#94a3b8', margin: 0, textAlign: 'center', padding: '24px 0' }}>
                                    {stockBusy ? '전체 품목을 불러오는 중입니다…' : '품목을 불러오지 못했습니다. 새로고침을 눌러 주세요.'}
                                </p>
                            ) : filtered.length === 0 ? (
                                <p style={{ color: '#94a3b8', margin: 0, textAlign: 'center', padding: '24px 0' }}>
                                    조건에 맞는 품목이 없습니다.
                                </p>
                            ) : (
                                <StockSheet key={JSON.stringify([supplierCode,q,stockLowOnly,supplierRev])} items={filtered} supplier={supplier}
                                    title={supplierCode === NO_SUPPLIER ? '구매처 없음' : undefined}
                                    onAssign={codes => setAssign({ codes, query: '' })}
                                    onOrder={items => orderFromStock(items, supplier)}
                                    onRecent={item => item?.CODE != null && showRecent(item.CODE, item.ITEM || '(품명 없음)', item.GYU)} />
                            )}
                            </div>
                        </div>
                        {assign && (() => {
                            const kw = assign.query.trim();
                            const linked = new Map(); // 구매처 코드 → 선택한 품목 중 연결된 것(매입 이력 + 수동 지정)
                            const manual = new Set(); // 그중 수동 지정이 있는 구매처(매입 이력만 있는 곳과 표시를 구분)
                            const picked = new Set(assign.codes.map(String));
                            for (const row of Array.isArray(purchases) ? purchases : []) {
                                if (!picked.has(String(row.itemCode))) continue;
                                const code = String(row.vendorCode);
                                if (!linked.has(code)) linked.set(code, { CODE: row.vendorCode, NAME: row.vendorName || code, items: new Set() });
                                linked.get(code).items.add(String(row.itemCode));
                                if (row.purchased == null) manual.add(code);
                            }
                            const total = assign.codes.length;
                            const count = v => linked.get(String(v.CODE))?.items.size || 0;
                            // 매입 이력은 있지만 매입처 목록(DANGA=1)에 없는 거래처도 보여 준다.
                            const known = new Set(vendors.map(v => String(v.CODE)));
                            const list = [...vendors, ...[...linked.values()].filter(v => !known.has(String(v.CODE)))].filter(v => !kw || matchesSearchText(v.NAME, kw) || String(v.CODE).includes(kw))
                                .sort((a, b) => (count(b) > 0) - (count(a) > 0)); // 지정된 구매처를 맨 위로(안정 정렬이라 나머지는 이름순 유지)
                            return <div role="dialog" aria-modal="true" aria-label="구매처 지정" className="assign-backdrop"
                                style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                onClick={closeAssign}>
                                <div style={{ background: '#fff', borderRadius: 12, padding: 20, width: 'min(420px, 92vw)', maxHeight: '80vh', display: 'flex', flexDirection: 'column', gap: 10 }}
                                    onClick={e => e.stopPropagation()}>
                                    <b>{total}개 품목의 구매처 지정</b>
                                    <small style={{ color: '#64748b' }}>구매처를 누르면 지정, 다시 누르면 해제됩니다. 여러 곳을 지정할 수 있습니다.</small>
                                    <input className="admin-input-small" autoFocus placeholder="구매처 이름 또는 코드 검색" value={assign.query}
                                        onChange={e => setAssign({ ...assign, query: e.target.value })} />
                                    <div style={{ overflowY: 'auto', flex: 1, border: '1px solid #e2e8f0', borderRadius: 8 }}>
                                        {list.length === 0 && <p style={{ margin: 12, color: '#94a3b8' }}>일치하는 구매처가 없습니다.</p>}
                                        {list.map(v => {
                                            const n = count(v);
                                            const auto = n > 0 && !manual.has(String(v.CODE)); // 매입 전표로만 연결됨
                                            return <button key={v.CODE} type="button" aria-pressed={n === total} disabled={assign.busy}
                                                onClick={() => toggleSupplier(v, n < total)}
                                                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', textAlign: 'left', padding: '10px 12px', border: 'none',
                                                    borderBottom: '1px solid #f1f5f9', cursor: 'pointer', color: '#0f172a', fontWeight: n ? 700 : 400,
                                                    background: n === total ? '#dcfce7' : n ? '#fef9c3' : 'none' }}>
                                                <span>{v.NAME} <small style={{ color: '#94a3b8', fontWeight: 400 }}>{v.CODE}</small></span>
                                                {n > 0 && <small style={{ color: n === total ? '#166534' : '#92400e' }}>{n === total ? (auto ? '✓ 매입 이력' : '✓ 지정됨') : `일부 ${n}/${total}`}</small>}
                                            </button>;
                                        })}
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                        <button type="button" className="action-btn" onClick={closeAssign}>완료</button>
                                    </div>
                                </div>
                            </div>;
                        })()}
                    </section>
                );
            })()}

            {/* ── 발주 추천 탭 ── */}
            {tab === 'reorder' && (
                <section className="admin-section">
                    <div className="admin-section-header">주문해야 할 물품</div>
                    <div className="admin-section-body">
                        <div style={{
                            display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap',
                            padding: '12px 14px', marginBottom: '16px', background: '#f8fafc',
                            border: '1px solid #e2e8f0', borderRadius: '10px', fontSize: '0.88rem', color: '#475569',
                        }}>
                            <span style={{ flex: 1, minWidth: '260px', lineHeight: 1.6 }}>
                                품목마다 최근 판매 추세와 변동, 발주부터 입고까지 실제로 걸린 기간, 이미 넣어 둔 발주를 함께 계산해
                                <strong> 지금 주문해야 하는 품목과 수량</strong>을 자동으로 뽑았습니다.
                            </span>
                            {reorder && <span>{reorder.from} ~ {reorder.to} 거래 기준 · {reorder.items.length}개 품목</span>}
                            <button type="button" className="action-btn" disabled={reorderBusy} onClick={() => loadReorder()}>
                                {reorderBusy ? '분석 중…' : '다시 분석'}
                            </button>
                        </div>
                        {reorder === null ? (
                            <p style={{ color: '#94a3b8', margin: 0, textAlign: 'center', padding: '24px 0' }}>
                                {reorderBusy ? '판매·입고 이력을 분석하는 중입니다…' : '분석 결과가 없습니다.'}
                            </p>
                        ) : reorder.items.length === 0 ? (
                            <p style={{ color: '#94a3b8', margin: 0, textAlign: 'center', padding: '24px 0' }}>
                                지금 주문이 필요한 품목이 없습니다.
                            </p>
                        ) : (
                            <>
                                {(() => {
                                    // 체크한 품목을 마지막 매입처별로 묶어, 매입처마다 발주 입력으로 보낸다.
                                    const groups = new Map();
                                    reorder.items.filter(item => picked[item.CODE]).forEach(item => {
                                        const key = item.lastVendorCode != null ? String(item.lastVendorCode) : 'none';
                                        if (!groups.has(key)) groups.set(key, { name: item.lastVendorName || '매입처 미정', items: [] });
                                        groups.get(key).items.push(item);
                                    });
                                    return (
                                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '14px' }}>
                                            <button type="button" className="action-btn" onClick={() => setPicked(
                                                Object.keys(picked).length === reorder.items.length ? {}
                                                    : Object.fromEntries(reorder.items.map(item => [item.CODE, true])))}>
                                                전체 선택/해제
                                            </button>
                                            {groups.size === 0
                                                ? <span style={{ color: '#64748b', fontSize: '0.9rem' }}>발주할 품목을 체크하면 매입처별로 발주 입력에 담을 수 있습니다.</span>
                                                : [...groups.entries()].map(([key, g]) => (
                                                    <button key={key} type="button" className="apply-btn"
                                                        onClick={() => pickToEntry(key, g.items)}>
                                                        {g.name} {g.items.length}건 → 발주 입력
                                                    </button>
                                                ))}
                                        </div>
                                    );
                                })()}
                                <div style={{ overflowX: 'auto' }}>
                                    <div className="ledger-scroll"><table className="erp-sheet freeze-3">
                                        <thead>
                                            <tr>
                                                <th></th><th>상태</th><th>품명</th><th>규격</th>
                                                <th style={{ textAlign: 'right' }}>현재고</th>
                                                <th style={{ textAlign: 'right' }}>하루 평균</th>
                                                <th style={{ textAlign: 'right' }}>남은 일수</th>
                                                <th style={{ textAlign: 'right' }}>입고 기간</th>
                                                <th style={{ textAlign: 'right' }}>입고 예정</th>
                                                <th style={{ textAlign: 'right' }}>추천 수량</th>
                                                <th>최근 매입처</th>
                                                <th style={{ textAlign: 'right' }}>최근 단가</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {reorder.items.map(item => (
                                                <tr key={item.CODE}>
                                                    <td data-label="작업"><input type="checkbox" checked={!!picked[item.CODE]}
                                                        onChange={e => setPicked(prev => ({ ...prev, [item.CODE]: e.target.checked }))} /></td>
                                                    <td data-label="상태">
                                                        <span style={{
                                                            fontSize: '0.78rem', fontWeight: 700, padding: '3px 9px', borderRadius: '999px', whiteSpace: 'nowrap',
                                                            background: ['#fee2e2', '#ffedd5', '#e0f2fe'][item.urgency],
                                                            color: ['#b91c1c', '#c2410c', '#0369a1'][item.urgency],
                                                        }}>{['품절', '긴급', '권장'][item.urgency]}</span>
                                                    </td>
                                                    <td data-label="품명" style={{ fontWeight: 700 }}>{item.ITEM}</td>
                                                    <td data-label="규격">{item.GYU}</td>
                                                    <td data-label="현재고" style={{ textAlign: 'right', fontWeight: 700, color: Number(item.JEGO) <= 0 ? '#dc2626' : undefined }}
                                                        title={item.negativeStock ? 'ERP 재고가 음수입니다. 경영박사에서 확인해 주세요.' : ''}>
                                                        {Number(item.JEGO).toLocaleString()}{item.negativeStock ? ' ⚠' : ''}
                                                    </td>
                                                    <td data-label="하루 평균" style={{ textAlign: 'right' }}>{item.dailyAvg}</td>
                                                    <td data-label="남은 일수" style={{ textAlign: 'right' }}>{item.daysLeft <= 0 ? '품절' : `${item.daysLeft}일`}</td>
                                                    <td data-label="입고 기간" style={{ textAlign: 'right' }}>{item.leadDays}일</td>
                                                    <td data-label="입고 예정" style={{ textAlign: 'right' }}>{item.incoming > 0 ? Number(item.incoming).toLocaleString() : ''}</td>
                                                    <td data-label="추천 수량" style={{ textAlign: 'right', fontWeight: 700, color: 'var(--admin-primary)' }}>
                                                        {Number(item.suggestQty).toLocaleString()}
                                                    </td>
                                                    <td data-label="최근 매입처">{item.lastVendorName}</td>
                                                    <td data-label="최근 단가" style={{ textAlign: 'right' }}>
                                                        {item.lastPrice != null ? Number(item.lastPrice).toLocaleString() : ''}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table></div>
                                </div>
                            </>
                        )}
                    </div>
                </section>
            )}

            {/* ── 이전 기록 탭 ── */}
            {tab === 'history' && (
                <section className="admin-section">
                    <div className="admin-section-header">{noun} 전표 찾기</div>
                    <div className="admin-section-body">
                        <form onSubmit={e => { e.preventDefault(); loadHistory(); }} style={{
                            display: 'flex', alignItems: 'flex-end', gap: '10px', flexWrap: 'wrap',
                            padding: '14px', marginBottom: '16px', background: '#f8fafc',
                            border: '1px solid #e2e8f0', borderRadius: '10px',
                        }}>
                            <div>
                                <label className="admin-label">시작일</label>
                                <input type="date" className="admin-input-small" value={historyFrom}
                                    onChange={e => setHistoryFrom(e.target.value)} />
                            </div>
                            <span style={{ paddingBottom: '10px', color: '#64748b' }}>~</span>
                            <div>
                                <label className="admin-label">종료일</label>
                                <input type="date" className="admin-input-small" value={historyTo}
                                    onChange={e => setHistoryTo(e.target.value)} />
                            </div>
                            <div style={{ minWidth: '260px', flex: '1 1 260px' }}>
                                <label className="admin-label">매입처 또는 품목</label>
                                <div style={{ position: 'relative' }}>
                                    <input className="admin-input-small" style={{ width: '100%', boxSizing: 'border-box', paddingRight: '50px' }} value={historyQuery}
                                        onChange={e => setHistoryQuery(e.target.value)}
                                        placeholder="상호, 품명, 규격을 입력하세요" />
                                    <AdminSearchClearButton value={historyQuery} onClear={() => setHistoryQuery('')} />
                                </div>
                            </div>
                            <button type="submit" className="apply-btn">검색</button>
                            <button type="button" className="action-btn" onClick={() => {
                                const today = todayInput(); setHistoryFrom(today); setHistoryTo(today);
                                loadHistory(today, today, historyQuery);
                            }}>오늘</button>
                            <button type="button" className="action-btn" onClick={() => {
                                const from = monthStartInput(); const to = todayInput();
                                setHistoryFrom(from); setHistoryTo(to); loadHistory(from, to, historyQuery);
                            }}>이번 달</button>
                            <span style={{ marginLeft: 'auto', color: '#64748b', fontSize: '0.88rem' }}>
                                {history.length}건 · 행을 누르면 상세 내용을 볼 수 있습니다
                            </span>
                        </form>
                        {history.length === 0 ? (
                            <p style={{ color: '#94a3b8', margin: 0, textAlign: 'center', padding: '24px 0' }}>
                                선택한 기간에 {noun} 기록이 없습니다.
                            </p>
                        ) : (() => {
                            const hasCancelable = history.some(row => row.cancellable);
                            return (
                                <div className="ledger-scroll"><table className="erp-sheet freeze-3">
                                    <thead>
                                        <tr>
                                            <th>일자</th><th>전표</th><th>매입처</th><th>품목</th>
                                            <th style={{ textAlign: 'right' }}>금액</th>
                                            {hasCancelable && <th style={{ width: '80px' }}></th>}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {history.map(row => (
                                            <tr key={`${row.erpDate}-${row.voucherNo}-${row.vendorCode}`}
                                                onClick={() => showHistoryDetail(row)}
                                                style={{ cursor: 'pointer' }} title="눌러서 전표 상세 보기">
                                                <td data-label="일자">{row.erpDate}</td>
                                                <td data-label="전표" style={{ fontFamily: 'monospace', color: '#64748b' }}>No. {row.voucherNo}</td>
                                                <td data-label="매입처">{row.vendorName || '-'}</td>
                                                <td data-label="품목">
                                                    <div style={{ fontSize: '0.88rem' }}>
                                                        {row.firstItem || '-'}
                                                        {Number(row.lineCount) > 1 && (
                                                            <span style={{ color: '#94a3b8', fontSize: '0.82rem' }}>
                                                                {' '}외 {Number(row.lineCount) - 1}건
                                                            </span>
                                                        )}
                                                    </div>
                                                </td>
                                                <td data-label="금액" style={{ textAlign: 'right' }}>{won(row.totalAmount)}</td>
                                                {hasCancelable && (
                                                    <td data-label="작업" style={{ textAlign: 'right' }}>
                                                        {row.cancellable && (
                                                            <button className="action-btn delete" onClick={e => { e.stopPropagation(); cancel(row); }} disabled={!!busy || !writeEnabled}>
                                                                삭제
                                                            </button>
                                                        )}
                                                    </td>
                                                )}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table></div>
                            );
                        })()}
                    </div>
                </section>
            )}

            {/* 입고 전표 상세 모달 */}
            {historyDetail && (
                <div onClick={() => setHistoryDetail(null)}
                    style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3000, padding: '20px' }}>
                    <div onClick={e => e.stopPropagation()}
                        style={{ background: '#fff', borderRadius: '14px', width: 'min(1100px, 96vw)', maxHeight: '88vh', overflowY: 'auto', boxShadow: '0 24px 60px rgba(15,23,42,.3)' }}>
                        <div style={{ position: 'sticky', top: 0, zIndex: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '18px 22px', background: '#334155', color: '#fff' }}>
                            <div>
                                <strong style={{ fontSize: '1.18rem' }}>{historyDetail.erpDate} {noun} 전표</strong>
                                <span style={{ marginLeft: '12px', color: '#cbd5e1' }}>No. {historyDetail.voucherNo}</span>
                            </div>
                            <div style={{ display: 'flex', gap: '8px' }}>
                                {isOrder && (
                                    <button className="action-btn" onClick={() => printOrderSheet({
                                        vendorName: historyDetail.vendorName || historyDetail.vendorCode, date: historyDetail.erpDate,
                                        voucherNo: historyDetail.voucherNo, lines: historyDetail.lines,
                                    })}>발주서 인쇄</button>
                                )}
                                {historyDetail.cancellable && (
                                    <button className="action-btn delete" disabled={!!busy || !writeEnabled}
                                        onClick={() => cancel(historyDetail)}>전표 삭제</button>
                                )}
                                <button className="action-btn" onClick={() => setHistoryDetail(null)}>닫기</button>
                            </div>
                        </div>
                        <div style={{ padding: '20px 22px' }}>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '10px', marginBottom: '18px' }}>
                                {[
                                    ['매입처', historyDetail.vendorName || '-'],
                                    ['구분', isOrder ? '발주' : '매입(입고)'],
                                    ['전표번호', historyDetail.voucherNo],
                                ].map(([label, value]) => (
                                    <div key={label} style={{ padding: '12px 14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                                        <div style={{ color: '#64748b', fontSize: '0.8rem', marginBottom: '4px' }}>{label}</div>
                                        <strong>{value || '-'}</strong>
                                    </div>
                                ))}
                            </div>
                            <div style={{ overflowX: 'auto', border: '1px solid #cbd5e1', borderRadius: '8px' }}>
                                <div className="ledger-scroll"><table className="erp-sheet freeze-2" style={{ minWidth: '900px' }}>
                                    <thead><tr>
                                        <th style={{ width: '55px' }}>No</th><th>품명</th><th>규격</th><th>단위</th>
                                        <th style={{ textAlign: 'right' }}>수량</th><th style={{ textAlign: 'right' }}>단가</th>
                                        <th style={{ textAlign: 'right' }}>공급가</th><th style={{ textAlign: 'right' }}>부가세</th><th>적요</th>
                                    </tr></thead>
                                    <tbody>{(historyDetail.lines || []).map((line, i) => (
                                        <tr key={`${line.editNo}-${line.itemCode}`}
                                            onDoubleClick={() => {
                                                if (!line.itemCode) return;
                                                window.getSelection()?.removeAllRanges();
                                                showRecent(line.itemCode, line.itemName, line.gyu);
                                            }}
                                            style={line.itemCode ? { cursor: 'pointer' } : undefined}
                                            title={line.itemCode ? '더블클릭해서 최근 거래 기록 보기' : undefined}>
                                            <td data-label="No">{line.editNo || i + 1}</td>
                                            <td data-label="품명">{line.itemName}</td>
                                            <td data-label="규격">{line.gyu}</td><td data-label="단위">{line.danwi}</td>
                                            <td data-label="수량" style={{ textAlign: 'right' }}>{won(line.ea)}</td>
                                            <td data-label="단가" style={{ textAlign: 'right' }}>{won(line.price)}</td>
                                            <td data-label="공급가" style={{ textAlign: 'right' }}>{won(line.gum)}</td>
                                            <td data-label="부가세" style={{ textAlign: 'right' }}>{won(line.vat)}</td>
                                            <td data-label="적요" style={{ color: '#64748b' }}>{line.remark}</td>
                                        </tr>
                                    ))}</tbody>
                                </table></div>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '16px', alignItems: 'center' }}>
                                <span style={{ color: '#64748b' }}>품목 {historyDetail.lines?.length || 0}건 · 품목 줄을 더블클릭하면 최근 거래 기록을 볼 수 있습니다</span>
                                <strong style={{ fontSize: '1.12rem' }}>
                                    공급가 {won(historyDetail.totalAmount)}원 · 부가세 {won(historyDetail.totalVat)}원 · 합계 {won(Number(historyDetail.totalAmount || 0) + Number(historyDetail.totalVat || 0))}원
                                </strong>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* 품목 최근 거래 모달 */}
            {recent && (() => {
                const allRows = recent.rows || [];
                const visibleRows = allRows.filter(r => matchesRecentFilter(r.KIND, recentFilter));
                const hasBigo = visibleRows.some(r => String(r.BIGO || '').trim());
                return (
                    <div onClick={closeRecent}
                        style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.52)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3100, padding: '20px' }}>
                        <div onClick={e => e.stopPropagation()}
                            style={{ background: '#fff', borderRadius: '14px', width: 'min(820px, 95vw)', maxHeight: '84vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 24px 60px rgba(15,23,42,.3)' }}>
                            <div style={{ padding: '18px 22px 14px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                                    <div style={{ minWidth: 0 }}>
                                        <h3 style={{ margin: 0, fontSize: '1.08rem', wordBreak: 'break-word' }}>
                                            {recent.name}{recent.gyu ? ` · ${recent.gyu}` : ''} 최근 거래
                                        </h3>
                                        {!recent.loading && !recent.error && (
                                            <div style={{ marginTop: '4px', fontSize: '0.84rem', color: '#64748b' }}>
                                                {recentFilter === 'all' ? `최근 ${allRows.length}건` : `${visibleRows.length}건 / 전체 ${allRows.length}건`}
                                            </div>
                                        )}
                                    </div>
                                    <button className="action-btn" onClick={closeRecent}>닫기</button>
                                </div>
                                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '12px' }}>
                                    {RECENT_FILTERS.map(f => {
                                        const active = recentFilter === f.key;
                                        return (
                                            <button
                                                key={f.key}
                                                type="button"
                                                aria-pressed={active}
                                                onClick={() => setRecentFilter(f.key)}
                                                style={{
                                                    border: active ? '1px solid #087960' : '1px solid #cbd5e1',
                                                    background: active ? '#087960' : '#fff',
                                                    color: active ? '#fff' : '#334155',
                                                    borderRadius: '999px',
                                                    padding: '4px 12px',
                                                    fontSize: '0.82rem',
                                                    fontWeight: 600,
                                                    cursor: 'pointer',
                                                }}>
                                                {f.label}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                            <div style={{ padding: '16px 22px 20px', overflow: 'hidden', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                                {recent.loading ? (
                                    <p style={{ color: '#64748b', margin: '24px 0', textAlign: 'center' }}>최근 거래 기록을 불러오는 중…</p>
                                ) : recent.error ? (
                                    <p role="alert" style={{ color: '#b91c1c', margin: '24px 0', textAlign: 'center' }}>{recent.error}</p>
                                ) : visibleRows.length === 0 ? (
                                    <p style={{ color: '#94a3b8', margin: '24px 0', textAlign: 'center' }}>표시할 거래 기록이 없습니다.</p>
                                ) : (
                                    <div className="ledger-scroll" style={{ maxHeight: '60vh' }}><table className="erp-sheet freeze-3">
                                        <thead>
                                            <tr>
                                                <th>일자</th><th>구분</th><th>거래처</th>
                                                <th style={{ textAlign: 'right' }}>수량</th><th style={{ textAlign: 'right' }}>단가</th>
                                                <th style={{ textAlign: 'right' }}>금액</th>{hasBigo && <th>적요</th>}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {visibleRows.map((r, i) => {
                                                const kindNum = Number(r.KIND);
                                                const badge = KIND_BADGE_STYLES[kindNum] || { background: '#f1f5f9', color: '#475569' };
                                                return (
                                                    <tr key={`${r.dDATE}-${r.dNO}-${r.EDITNO}-${i}`}>
                                                        <td data-label="일자">{r.dDATE}</td>
                                                        <td data-label="구분">
                                                            <span style={{
                                                                display: 'inline-block', padding: '2px 8px', borderRadius: '999px',
                                                                fontSize: '0.78rem', fontWeight: 700, ...badge,
                                                            }}>
                                                                {KIND_LABELS[kindNum] || r.KIND}
                                                            </span>
                                                        </td>
                                                        <td data-label="거래처">{r.custName || '-'}</td>
                                                        <td data-label="수량" style={{ textAlign: 'right' }}>{Number(r.EA || 0).toLocaleString('ko-KR')}</td>
                                                        <td data-label="단가" style={{ textAlign: 'right' }}>{won(Math.round(r.PRICE || 0))}</td>
                                                        <td data-label="금액" style={{ textAlign: 'right' }}>{won(Math.round(r.GUM || 0))}</td>
                                                        {hasBigo && <td data-label="적요" style={{ color: '#64748b' }}>{r.BIGO || ''}</td>}
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table></div>
                                )}
                            </div>
                        </div>
                    </div>
                );
            })()}
        </div>
    );
};

export default ErpReceivingPage;
