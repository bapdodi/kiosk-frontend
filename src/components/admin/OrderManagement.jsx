import { useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';

import { recentOrdersFrom } from '../../hooks/useOrderNotifications';
import { printStatement, exportStatementXlsx } from '../../utils/statement';
import { matchesCustomerSearch } from '../../utils/search';
import AdminSearchClearButton from './AdminSearchClearButton';

// 브라우저 현지 시각 기준 YYYY-MM-DD. toISOString() 은 UTC 라서 한국에서는
// 오전 9시 전 주문이 전날로 잡혀 '오늘' 필터에서 빠진다.
const toLocalDateKey = (value) => {
    const d = new Date(value);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const OrderManagement = () => {
    // 주문 감시(SSE + 예비 폴링)와 알림음은 AdminLayout 에서 관리한다. 여기서는 상태만 읽는다.
    const { orders = [], setOrders, orderNotifications } = useOutletContext();
    const { isSoundEnabled = false, soundError = '', playOrderSound = () => {} } = orderNotifications || {};
    const [selectedOrder, setSelectedOrder] = useState(null);
    const [activeOrderTab, setActiveOrderTab] = useState('all'); // all, pending, completed, cancelled
    // null 이면 '오늘'을 따라간다. 화면을 켜 둔 채 자정이 지나도 새 날짜의 주문이 보이도록
    // 오늘 날짜를 마운트 때 한 번이 아니라 렌더마다 다시 계산한다.
    const [startDateInput, setStartDate] = useState(null);
    const [endDateInput, setEndDate] = useState(null);
    const today = toLocalDateKey(new Date());
    const startDate = startDateInput ?? today;
    const endDate = endDateInput ?? today;
    const [orderSearchQuery, setOrderSearchQuery] = useState('');
    const [rangeState, setRangeState] = useState(null);
    const recentFrom = recentOrdersFrom();
    const needsFullRange = !startDate || startDate < recentFrom;
    const rangeParams = new URLSearchParams();
    if (startDate) rangeParams.set('from', startDate);
    if (endDate) rangeParams.set('to', endDate);
    const rangeUrl = needsFullRange
        ? `/api/orders/admin${rangeParams.toString() ? `?${rangeParams}` : ''}`
        : null;

    useEffect(() => {
        if (!rangeUrl) return;
        const controller = new AbortController();
        fetch(rangeUrl, { signal: controller.signal })
            .then(res => {
                if (!res.ok) throw new Error();
                return res.json();
            })
            .then(data => {
                setRangeState({ url: rangeUrl, list: Array.isArray(data) ? data : [] });
            })
            .catch(() => {});
        return () => controller.abort();
    }, [rangeUrl]);

    const activeOrders = rangeUrl && rangeState?.url === rangeUrl ? rangeState.list : orders;
    const isRangeLoading = Boolean(rangeUrl && rangeState?.url !== rangeUrl);

    const deleteOrder = async (orderId) => {
        if (!window.confirm('주문 내역을 삭제하시겠습니까?')) return;
        try {
            const res = await fetch(`/api/orders/admin/${orderId}`, { method: 'DELETE' });
            if (res.ok) {
                setOrders(prev => prev.filter(o => o.id !== orderId));
                setRangeState(prev => prev ? { ...prev, list: prev.list.filter(o => o.id !== orderId) } : prev);
            }
        } catch {
            alert('오류 발생');
        }
    };

    const updateOrderStatus = async (orderId, status) => {
        try {
            const res = await fetch(`/api/orders/admin/${orderId}/status`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(status)
            });
            if (res.ok) {
                const updated = await res.json();
                setOrders(prev => prev.map(o => o.id === orderId ? updated : o));
                setRangeState(prev => prev ? { ...prev, list: prev.list.map(o => o.id === orderId ? updated : o) } : prev);
            }
        } catch {
            alert('오류 발생');
        }
    };

    const redeemStampReward = async (order) => {
        try {
            const res = await fetch(`/api/orders/admin/${order.id}/stamp-reward`, { method: 'PUT' });
            if (!res.ok) throw new Error('지급 상태를 저장하지 못했습니다.');
            const updated = await res.json();
            setOrders(prev => prev.map(o => o.id === updated.id ? updated : o));
            setRangeState(prev => prev ? { ...prev, list: prev.list.map(o => o.id === updated.id ? updated : o) } : prev);
            setSelectedOrder(prev => prev?.id === updated.id ? updated : prev);
        } catch {
            alert('장갑 지급 상태를 저장하지 못했습니다. 다시 시도해 주세요.');
        }
    };

    const handlePrintStatement = (order) => {
        if (!order) return;
        printStatement(order);
    };

    const handleExportStatementXlsx = (order) => {
        if (!order) return;
        exportStatementXlsx(order);
    };

    const formatTime = (isoString) => {
        if (!isoString) return '';
        const date = new Date(isoString);
        return date.toLocaleString('ko-KR', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        });
    };

    // 최신 주문이 맨 위에 오도록 시간 내림차순으로 정렬한다.
    const uniqueOrders = Array.from(new Map(activeOrders.map(order => [order.id, order])).values())
        .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));

    // 가장 마지막에 들어온 주문 한 건만 하이라이트한다 (필터와 무관하게 전체 기준).
    const latestOrderId = uniqueOrders.reduce(
        (latest, o) => (o.timestamp && (!latest || new Date(o.timestamp) > new Date(latest.timestamp)) ? o : latest),
        null
    )?.id;

    const dateAndSearchFilteredOrders = uniqueOrders.filter(order => {
        const matchName = matchesCustomerSearch(order.customerName || '', orderSearchQuery);
        let matchDate = true;

        if (order.timestamp) {
            const orderDate = toLocalDateKey(order.timestamp);
            if (startDate && orderDate < startDate) matchDate = false;
            if (endDate && orderDate > endDate) matchDate = false;
        }

        return matchName && matchDate;
    });

    const getOrderCount = (status) => {
        if (status === 'all') return dateAndSearchFilteredOrders.length;
        return dateAndSearchFilteredOrders.filter(order => order.status === status).length;
    };

    const filteredOrders = dateAndSearchFilteredOrders
        .filter(order => activeOrderTab === 'all' ? true : order.status === activeOrderTab);

    return (
        <div className="fade-in" style={{ paddingBottom: '40px' }}>
            {/* Order Detail Modal */}
            {selectedOrder && (
                <div className="modal-overlay" style={{ zIndex: 3000 }} onClick={() => setSelectedOrder(null)}>
                    <div className="modal-content" style={{ maxWidth: '600px', width: '95%', padding: '0', borderRadius: '16px' }} onClick={e => e.stopPropagation()}>
                        <div style={{ padding: '16px 20px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <h3 style={{ margin: 0, fontSize: '1.2rem' }}>주문 상세 정보</h3>
                            <button className="action-btn" onClick={() => setSelectedOrder(null)}>닫기 ×</button>
                        </div>
                        <div style={{ padding: '20px' }}>
                            <div style={{ marginBottom: '16px', padding: '14px', background: '#f8fafc', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
                                    <span style={{ color: '#64748b', fontWeight: 600 }}>주문자</span>
                                    <span style={{ color: '#1e293b', fontWeight: 800 }}>{selectedOrder.customerName}</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                    <span style={{ color: '#64748b', fontWeight: 600 }}>주문 시간</span>
                                    <span style={{ color: '#1e293b', fontWeight: 600 }}>{formatTime(selectedOrder.timestamp)}</span>
                                </div>
                            </div>

                            {selectedOrder.stampCount != null && (
                                <div className="admin-stamp-reward">
                                    <strong>주문 도장 {selectedOrder.stampCount} / 5</strong>
                                    {selectedOrder.stampRewardEarned && (
                                        selectedOrder.stampRewardRedeemed ? <span>장갑 지급 완료</span> : (
                                            <button disabled={selectedOrder.status === 'cancelled'} onClick={() => redeemStampReward(selectedOrder)}>
                                                장갑을 건넨 뒤 지급 완료 처리
                                            </button>
                                        )
                                    )}
                                </div>
                            )}

                            <h4 style={{ marginBottom: '15px', fontSize: '1.1rem', fontWeight: 700, color: '#334155', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                주문 상품 ({selectedOrder.items.length})
                            </h4>
                            <div style={{ maxHeight: '350px', overflowY: 'auto', paddingRight: '10px' }}>
                                {Object.values(
                                    selectedOrder.items.reduce((acc, item) => {
                                        const key = `${item.name}-${item.selectedOption || ''}`;
                                        // 실청구가(거래처 DANGA 반영) 우선, 없으면 소비자가(finalPrice)로 대체
                                        const unit = (item.chargedPrice ?? item.finalPrice) || 0;
                                        if (!acc[key]) {
                                            acc[key] = { ...item, displayQty: item.quantity || 1, displayPrice: unit * (item.quantity || 1) };
                                        } else {
                                            acc[key].displayQty += (item.quantity || 1);
                                            acc[key].displayPrice += (unit * (item.quantity || 1));
                                        }
                                        return acc;
                                    }, {})
                                ).map((item, idx) => (
                                    <div key={idx} style={{ padding: '10px 4px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                        <div>
                                            <div style={{ fontWeight: 700, fontSize: '1rem', color: '#1e293b' }}>
                                                {item.name} <span style={{ color: '#ef4444', marginLeft: '6px', fontSize: '0.9rem' }}>x {item.displayQty}개</span>
                                            </div>
                                            {item.selectedOption && (
                                                <div style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '4px', background: '#f1f5f9', padding: '2px 8px', borderRadius: '6px', display: 'inline-block' }}>
                                                    옵션: {item.selectedOption}
                                                </div>
                                            )}
                                        </div>
                                        <div style={{ fontWeight: 800, fontSize: '1.05rem', color: '#334155' }}>
                                            {item.displayPrice.toLocaleString()}원
                                        </div>
                                    </div>
                                ))}
                            </div>

                            <div style={{ marginTop: '16px', padding: '14px', background: '#163852', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'white' }}>
                                <span>총 결제 금액</span>
                                <strong style={{ fontSize: '1.4rem' }}>{selectedOrder.totalAmount.toLocaleString()}원</strong>
                            </div>
                        </div>
                        <div style={{ padding: '0 20px 20px', display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: '8px' }}>
                            <button
                                className="apply-btn"
                                onClick={() => handlePrintStatement(selectedOrder)}
                            >
                                거래명세서 인쇄
                            </button>
                            <button
                                className="action-btn"
                                onClick={() => handleExportStatementXlsx(selectedOrder)}
                            >
                                엑셀 다운로드
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <div className="admin-header-title">
                <h2 className="page-title">주문 내역 관리</h2>
                <div className="order-stats-row" style={{ display: 'flex', gap: '20px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <div className="admin-stat-card">
                        <span>주문 알림음 {isSoundEnabled ? '켜짐' : '꺼짐'}</span>
                        <button type="button" className={isSoundEnabled ? 'action-btn' : 'apply-btn'} onClick={playOrderSound}>
                            {isSoundEnabled ? '소리 테스트' : '알림음 켜기'}
                        </button>
                        {soundError && <span style={{ color: '#b91c1c', fontSize: '0.8rem' }}>{soundError}</span>}
                    </div>
                    <div className="admin-stat-card">
                        <span>검색 결과 합계</span>
                        <strong>{isRangeLoading ? '조회 중…' : `${filteredOrders.reduce((sum, o) => sum + (o.status !== 'cancelled' ? o.totalAmount : 0), 0).toLocaleString()}원`}</strong>
                    </div>
                </div>
            </div>

            <div className="page-tabs" role="group" aria-label="주문 상태">
                {[
                    { id: 'all', name: '전체' },
                    { id: 'pending', name: '대기 중' },
                    { id: 'completed', name: '완료' },
                    { id: 'cancelled', name: '취소' }
                ].map(tab => (
                    <button key={tab.id} aria-pressed={activeOrderTab === tab.id} onClick={() => setActiveOrderTab(tab.id)}>
                        {tab.name} ({getOrderCount(tab.id)})
                    </button>
                ))}
            </div>

            <div className="filter-bar order-filter-panel">
                <div className="order-date-filter">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <input
                            type="date"
                            className="admin-input-small"
                            aria-label="시작일"
                            value={startDate}
                            onChange={(e) => setStartDate(e.target.value)}
                            style={{ width: '150px', height: '40px', padding: '0 12px' }}
                        />
                        <span className="order-date-sep">~</span>
                        <input
                            type="date"
                            className="admin-input-small"
                            aria-label="종료일"
                            value={endDate}
                            onChange={(e) => setEndDate(e.target.value)}
                            style={{ width: '150px', height: '40px', padding: '0 12px' }}
                        />
                        {(startDate || endDate) && (
                            <button className="action-btn order-date-reset" onClick={() => { setStartDate(''); setEndDate(''); }}>
                                기간 초기화
                            </button>
                        )}
                    </div>
                </div>
                <div className="order-search-wrap" style={{ marginLeft: 'auto' }}>
                    <div className="search-container" style={{ margin: 0, width: '280px' }}>
                        <input
                            className="search-input"
                            placeholder="주문자 이름 검색"
                            value={orderSearchQuery}
                            onChange={(e) => setOrderSearchQuery(e.target.value)}
                        />
                        <span className="search-icon">🔍</span>
                        <AdminSearchClearButton value={orderSearchQuery} onClear={() => setOrderSearchQuery('')} />
                    </div>
                </div>
            </div>

            <div className="admin-table-container" style={{ background: 'transparent', boxShadow: 'none' }}>
                <table className="premium-table">
                    <thead>
                        <tr>
                            <th>주문 시간</th>
                            <th>주문자</th>
                            <th>주문 내역</th>
                            <th className="num">결제 금액</th>
                            <th style={{ textAlign: 'center' }}>상태 설정</th>
                            <th style={{ textAlign: 'right' }}>관리</th>
                        </tr>
                    </thead>
                    <tbody>
                        {filteredOrders.map(order => (
                            <tr key={order.id} className={order.id === latestOrderId ? 'order-row order-row-latest' : 'order-row'}>
                                <td data-label="주문 시간" style={{ color: '#64748b', fontWeight: 500 }}>
                                    <div style={{ fontSize: '0.9rem' }}>{formatTime(order.timestamp)}</div>
                                </td>
                                <td data-label="주문자">
                                    <div style={{ fontWeight: 700 }}>{order.customerName}</div>
                                    {order.stampRewardEarned && <div className="admin-stamp-badge">🎁 {order.stampRewardRedeemed ? '장갑 지급 완료' : '장갑 지급 대상'}</div>}
                                </td>
                                <td data-label="주문 내역">
                                    <div className="order-items-cell" style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                        <div>
                                            {order.items.length > 1 ? `${order.items[0].name} 외 ${order.items.length - 1}건` : order.items[0]?.name}
                                        </div>
                                        <button
                                            className="action-btn"
                                            onClick={() => setSelectedOrder(order)}
                                            style={{ minHeight: 0, padding: '4px 10px', fontSize: '0.8rem' }}
                                        >
                                            자세히
                                        </button>
                                    </div>
                                </td>
                                <td data-label="결제 금액" className="num">
                                    <div style={{ fontWeight: 700 }}>
                                        {order.totalAmount.toLocaleString()}원
                                    </div>
                                </td>
                                <td data-label="상태 설정" style={{ textAlign: 'center' }}>
                                    <div style={{ display: 'inline-flex', position: 'relative' }}>
                                        <select
                                            className={`status-badge status-${order.status}`}
                                            style={{
                                                appearance: 'none',
                                                cursor: 'pointer',
                                                padding: '7px 30px 7px 15px',
                                                outline: 'none',
                                                minWidth: '110px',
                                                backgroundImage: 'url("data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2212%22%20height%3D%2212%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22currentColor%22%20stroke-width%3D%223%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpolyline%20points%3D%226%209%2012%2015%2018%209%22%3E%3C%2Fpolyline%3E%3C%2Fsvg%3E")',
                                                backgroundRepeat: 'no-repeat',
                                                backgroundPosition: 'right 10px center'
                                            }}
                                            value={order.status}
                                            onChange={(e) => updateOrderStatus(order.id, e.target.value)}
                                        >
                                            <option value="pending">대기 중</option>
                                            <option value="completed">처리 완료</option>
                                            <option value="cancelled">주문 취소</option>
                                        </select>
                                    </div>
                                </td>
                                <td data-label="관리" className="order-actions" style={{ textAlign: 'right' }}>
                                    <button
                                        className="action-btn delete order-delete-btn"
                                        onClick={() => deleteOrder(order.id)}
                                    >
                                        삭제
                                    </button>
                                    <button
                                        className="action-btn"
                                        onClick={() => handleExportStatementXlsx(order)}
                                        title="거래명세서 엑셀 다운로드"
                                    >
                                        엑셀
                                    </button>
                                    <button
                                        className="action-btn order-statement-btn"
                                        onClick={() => handlePrintStatement(order)}
                                        title="거래명세서 인쇄"
                                    >
                                        명세서
                                    </button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {filteredOrders.length === 0 && (
                    <div style={{ padding: '60px 16px', textAlign: 'center' }}>
                        <h3 style={{ fontSize: '1.1rem', color: '#1e293b', marginBottom: '8px' }}>
                            {activeOrderTab === 'all'
                                ? '아직 주문 내역이 없습니다'
                                : '검색 결과가 없습니다'}
                        </h3>
                        <p style={{ color: '#64748b', fontWeight: 500 }}>
                            {orderSearchQuery || startDate || endDate
                                ? '검색 조건을 변경하거나 초기화해 보세요.'
                                : '새로운 주문이 들어오면 여기에 실시간으로 표시됩니다.'}
                        </p>
                        {(orderSearchQuery || startDate || endDate || activeOrderTab !== 'all') && (
                            <button
                                className="action-btn"
                                onClick={() => { setOrderSearchQuery(''); setStartDate(''); setEndDate(''); setActiveOrderTab('all'); }}
                                style={{ marginTop: '16px' }}
                            >
                                모든 필터 초기화
                            </button>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};

export default OrderManagement;
