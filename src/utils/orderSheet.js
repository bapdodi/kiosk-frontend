const won = (n) => Number(n || 0).toLocaleString('ko-KR');

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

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

/** 인쇄에 포함할 발주 줄. 수량이 비어 있거나 품명만 입력한 줄도 포함하고 완전히 빈 줄은 뺀다. */
export const getPrintableOrderLines = (rows) => (rows || []).filter(r => r && (r.itemCode || String(r.itemName || '').trim()));

/**
 * 발주서 인쇄 HTML 생성. 경영박사 발주서 양식을 따른다: 제목, 문서번호, 수신처 귀하, 발주자 정보 박스,
 * 합계금액, 30줄 표, "이하여백". 새 창을 열고 인쇄할 항목을 창 위쪽에서 고른 뒤 인쇄한다(고른 것은 다음에도 유지).
 * doc: { vendorName, date(yy.MM.dd), voucherNo?, memo?, lines: [{ itemName, gyu, danwi, ea, price, gum?, vat?, remark }] }
 * danwi 는 경영박사 양식의 "적요" 칸에 들어간다(발주 줄의 BIGO 가 단위다).
 */
export const buildOrderSheetHtml = (doc, company = {}) => {
    const co = company || {};
    const vendorName = String(doc.vendorName || '').trim();
    const lines = (doc.lines || []).map(l => {
        const hasQty = l.ea !== '' && l.ea != null && Number(l.ea) !== 0;
        const hasPrice = l.price !== '' && l.price != null;
        let gum = 0;
        let vat = 0;
        let showAmount = false;
        if (l.gum != null) {
            gum = Number(l.gum);
            vat = Number(l.vat ?? Math.floor(gum / 10));
            showAmount = true;
        } else if (hasQty) {
            gum = Math.round(Number(l.price || 0)) * Number(l.ea);
            vat = Math.floor(gum / 10);
            showAmount = true;
        }
        return { ...l, hasQty, hasPrice, gum, vat, showAmount };
    });
    const total = lines.reduce((sum, l) => sum + Number(l.gum || 0), 0);
    const totalVat = lines.reduce((sum, l) => sum + Number(l.vat || 0), 0);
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
                <td class="c danwi">${escapeHtml(l.danwi)}</td><td class="r ea">${l.hasQty ? won(l.ea) : ''}</td>
                <td class="r price">${l.hasPrice ? won(l.price) : ''}</td><td class="r gum">${l.showAmount ? won(l.gum) : ''}</td>
                <td class="r vat">${l.showAmount ? won(l.vat) : ''}</td><td class="c date">${shortDate}</td></tr>`);
        } else {
            body.push(`<tr><td class="no">&nbsp;</td><td class="c">${lines.length > 0 && i === lines.length ? '=====이하여백=====' : '&nbsp;'}</td>${
                ['gyu', 'danwi', 'ea', 'price', 'gum', 'vat', 'date'].map(k => `<td class="${k}"></td>`).join('')}</tr>`);
        }
    }
    return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${vendorName ? `발주서 - ${escapeHtml(vendorName)}` : '발주서'}</title>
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
    <div class="to">${vendorName ? `${escapeHtml(vendorName)} 귀하` : '<span style="display:inline-block;width:45mm"></span>귀하'}</div>
    <div>
      <div class="sumline sum"><span>합계금액</span><span>${won(total + totalVat)} 원</span></div>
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
};
