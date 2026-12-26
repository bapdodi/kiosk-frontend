import { number } from '../../utils/sales';

const date = value => value ? '20' + value : '';

/** 경영박사 거래처 원장·매출 전체보기 표. 건계/일계/월계/총계/잔액 행을 단계별 음영으로 구분한다. */
export default function SalesDetailSheet({ displayRows, mode = 'ledger', onOpenVoucher }) {
  const isLedger = mode === 'ledger';
  const header = isLedger
    ? ['날짜', '품명', '규격', '수량', '단가', '입금액', '부가세', '합계금액', '잔액', '적요']
    : ['날짜', '거래처', '품명', '규격', '수량', '단가', '공급가액', '부가세', '합계금액', '적요'];

  const openIfPossible = (row) => {
    if (!onOpenVoucher) return;
    if (row.type === 'voucher' || (row.type === 'item' && row.kind === 3)) {
      onOpenVoucher(row);
    }
  };

  return (
    <div className="ledger-scroll">
      <table className={`erp-sheet detail-sheet${isLedger ? ' is-ledger' : ' is-sales'}`}>
        <thead>
          <tr>{header.map(label => <th key={label}>{label}</th>)}</tr>
        </thead>
        <tbody>
          {displayRows.map((row, idx) => {
            if (row.type === 'opening' || row.type === 'closing') {
              return (
                <tr key={`${row.type}-${idx}`} className={`sub-${row.type}`}>
                  <td colSpan={8}>{row.label}</td>
                  <td><b>{number(row.balance)}</b></td>
                  <td />
                </tr>
              );
            }
            if (row.type !== 'item') {
              const clickable = Boolean(onOpenVoucher && row.type === 'voucher');
              return (
                <tr
                  key={`${row.type}-${row.label}-${idx}`}
                  className={`sub-${row.type}${clickable ? ' is-clickable' : ''}`}
                  onClick={clickable ? () => openIfPossible(row) : undefined}
                  title={clickable ? '눌러서 전표 상세 보기' : undefined}
                >
                  <td colSpan={isLedger ? 3 : 4}>{row.label}</td>
                  <td>{number(row.qty)}</td>
                  <td />
                  <td>{number(isLedger ? row.receipt : row.supply)}</td>
                  <td>{number(row.vat)}</td>
                  <td>{number(row.total)}</td>
                  {isLedger && <td>{number(row.balance)}</td>}
                  <td />
                </tr>
              );
            }
            const clickable = Boolean(onOpenVoucher && row.kind === 3);
            return (
              <tr
                key={`item-${row.date}-${row.voucherNo}-${idx}`}
                className={`${row.isReceipt ? 'kind-receipt' : ''}${clickable ? ' is-clickable' : ''}`.trim()}
                onClick={clickable ? () => openIfPossible(row) : undefined}
                title={clickable ? '눌러서 전표 상세 보기' : undefined}
              >
                <td>{date(row.date)}</td>
                {!isLedger && <td>{row.vendorName}</td>}
                <td>{row.itemName}</td>
                <td>{row.gyu}</td>
                <td>{row.isReceipt && row.qty === 0 ? '' : number(row.qty)}</td>
                <td>{row.price == null ? '' : number(row.price)}</td>
                <td>{isLedger ? (row.receipt ? number(row.receipt) : '') : number(row.supply)}</td>
                <td>{row.isReceipt && !row.vat ? '' : number(row.vat)}</td>
                <td>{row.isReceipt && !row.total ? '' : number(row.total)}</td>
                {isLedger && <td><b>{number(row.balance)}</b></td>}
                <td>{row.remark}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
