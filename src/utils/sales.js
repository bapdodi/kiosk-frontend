// + 0: 합계가 -0 이면 "-0원"으로 보인다
export const number = value => (Math.round(Number(value ?? 0)) + 0).toLocaleString('ko-KR');
const iso = date => date.toISOString().slice(0, 10);

/** 한국 시각 기준 기간 단추. now 는 테스트용. */
export function period(label, now = new Date()) {
  const day = new Date(now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }));
  if (label === '어제') day.setUTCDate(day.getUTCDate() - 1);
  if (label === '지난달') day.setUTCDate(0);
  const to = iso(day);
  if (label === '이번 달' || label === '지난달') day.setUTCDate(1);
  if (label === '이번 주') day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  if (label === '올해') day.setUTCMonth(0, 1);
  return { from: iso(day), to };
}

/** 서버가 고치게 해 주는 기간(오늘 ±7일)인지. date 는 yy.MM.dd. 최종 판단은 서버가 한다. */
export const editable = date => Math.abs(new Date('20' + date.replaceAll('.', '-')) - new Date(period('오늘').to)) <= 7 * 86400000;

/** 1년 전 같은 날. 2월 29일은 28일로 본다. */
export const yearAgo = date => {
  const [y, rest] = [Number(date.slice(0, 4)) - 1, date.slice(4)];
  return y + (rest === '-02-29' ? '-02-28' : rest);
};

/** ERP 와 같은 부가세: 금액의 10%, 원 미만 버림(음수도 0 쪽으로). */
export const vatOf = (amount, on) => on ? Math.trunc(amount / 10) : 0;

/** 새로 넣는 줄의 금액. 수량은 0 이 아닌 정수(반품은 음수), 단가는 0 이상의 정수여야 한다. */
export function newLine(line, withVat) {
  const invalid = !/^-?\d+$/.test(line.ea) || !Number(line.ea) || Math.abs(line.ea) > 999999
    || !/^\d+$/.test(line.price) || Number(line.price) > 2147483647;
  const gum = invalid ? 0 : Number(line.ea) * Number(line.price);
  return { ...line, invalid, gum, vat: vatOf(gum, withVat) };
}

/** 거래처 단가 등급(DANGA 3 = B단가, 그 밖은 A단가). 비어 있으면 다음 단가로 넘어간다. */
export const tierPrice = (item, danga) => Number((danga === 3 && item.OUTB) || item.OUTA || item.OUTC || 0);

/** 품목 검색 결과를 전표 줄로 바꾼다. */
export const toLine = (item, danga) => ({
  key: crypto.randomUUID(), itemCode: Number(item.CODE), itemName: String(item.ITEM).trim(), gyu: String(item.GYU ?? '').trim(),
  danwi: item.DANWI, ea: '1', price: String(tierPrice(item, danga)), remark: '',
});

/** 전표 줄에서 서버로 보낼 값만. */
export const lineBody = lines => lines.map(l => ({ itemCode: l.itemCode, ea: Number(l.ea), price: Number(l.price), remark: l.remark }));

export async function send(path, body) {
  let response, result;
  try {
    response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    result = await response.json();
  } catch {
    throw new Error('저장 결과를 확인하지 못했습니다. 다시 조회해 저장됐는지 확인하세요.');
  }
  if (!response.ok) throw new Error(result.error || '저장하지 못했습니다.');
  return result;
}
