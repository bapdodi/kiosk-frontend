import { useState } from 'react';
import { useOutletContext } from 'react-router-dom';

import { printStatement, exportStatementXlsx } from '../../utils/statement';
import { matchesCustomerSearch } from '../../utils/search';
import { loadEasyCheckSettings, requestEasyCheckCancel } from '../../utils/easycheck';
import AdminSearchClearButton from './AdminSearchClearButton';
import { EasyCheckPayModal, EasyCheckSettingsModal } from './EasyCheckPaymentModal';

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
    const [easyCheckSettings, setEasyCheckSettings] = useState(() => loadEasyCheckSettings());
    const [showEasyCheckSettings, setShowEasyCheckSettings] = useState(false);
    const [paymentTargetOrder, setPaymentTargetOrder] = useState(null);
    const [cancellingPayment, setCancellingPayment] = useState(false);

    const deleteOrder = async (orderId) => {
        if (!window.confirm('주문 내역을 삭제하시겠습니까?')) return;
        try {
            const res = await fetch(`/api/orders/admin/${orderId}`, { method: 'DELETE' });
            if (res.ok) {
                setOrders(orders.filter(o => o.id !== orderId));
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
                setOrders(orders.map(o => o.id === orderId ? updated : o));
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

    const handleOrderPaid = (updated) => {
        setOrders(prev => prev.map(o => o.id === updated.id ? updated : o));
        setSelectedOrder(prev => prev?.id === updated.id ? updated : prev);
    };

    const handleCancelCardPayment = async (order) => {
        if (!order || order.paymentStatus !== 'PAID') return;
        const amt = order.paidAmount ?? order.totalAmount ?? 0;
        if (!window.confirm(`${order.customerName}님 카드 결제(₩${amt.toLocaleString()}, 승인번호 ${order.cardApprovalNo || '-'})를 취소하시겠습니까?`)) {
            return;
        }
        setCancellingPayment(true);
        try {
            const cancelRes = await requestEasyCheckCancel({
                amount: amt,
                approvalNo: order.cardApprovalNo,
                approvalDate: order.cardApprovalDate,
                installment: order.cardInstallment || '00',
                tranSeq: order.cardTranSeq,
                orderId: order.id,
            }, easyCheckSettings);
            const res = await fetch(`/api/orders/admin/${order.id}/payment/cancel`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    approvalNo: cancelRes.approvalNo,
                    approvalDate: cancelRes.approvalDate,
                    tranSeq: cancelRes.tranSeq,
                }),
            });
            if (!res.ok) throw new Error(`서버 반영 실패 (${res.status})`);
            const updated = await res.json();
            handleOrderPaid(updated);
            alert('카드 결제가 취소되었습니다.');
        } catch (err) {
            alert(`카드 결제 취소 실패: ${err.message}`);
        } finally {
            setCancellingPayment(false);
        }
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
    const uniqueOrders = Array.from(new Map(orders.map(order => [order.id, order])).values())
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
                    <div className="modal-content glass-panel" style={{ maxWidth: '600px', width: '95%', padding: '0', borderRadius: '32px', border: '1px solid rgba(255,255,255,0.4)' }} onClick={e => e.stopPropagation()}>
                        <div style={{ padding: '30px', borderBottom: '1px solid rgba(0,0,0,0.05)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <h3 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 800 }} className="gradient-text">주문 상세 정보</h3>
                            <button onClick={() => setSelectedOrder(null)} style={{ background: '#f1f5f9', border: 'none', width: '40px', height: '40px', borderRadius: '50%', fontSize: '1.2rem', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'all 0.2s' }}>×</button>
                        </div>
                        <div style={{ padding: '30px' }}>
                            <div style={{ marginBottom: '25px', padding: '20px', background: 'rgba(255,255,255,0.5)', borderRadius: '20px', border: '1px solid rgba(0,0,0,0.03)' }}>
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
                                🛍️ 주문 상품 ({selectedOrder.items.length})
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
                                    <div key={idx} style={{ padding: '15px', background: 'white', borderRadius: '16px', marginBottom: '10px', border: '1px solid #f1f5f9', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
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
                                            ₩{item.displayPrice.toLocaleString()}
                                        </div>
                                    </div>
                                ))}
                            </div>

                            <div style={{ marginTop: '25px', padding: '25px', background: 'linear-gradient(135deg, #1e293b 0%, #334155 100%)', borderRadius: '24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'white', boxShadow: '0 10px 20px rgba(0,0,0,0.1)' }}>
                                <span style={{ fontSize: '1.1rem', fontWeight: 600, opacity: 0.8 }}>총 결제 금액</span>
                                <span style={{ fontSize: '1.8rem', fontWeight: 900 }}>₩{selectedOrder.totalAmount.toLocaleString()}</span>
                            </div>

                            {selectedOrder.paymentStatus === 'PAID' && (
                                <div style={{ marginTop: '14px', padding: '16px 20px', borderRadius: '18px', background: '#ecfdf5', border: '1px solid #a7f3d0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                                    <div style={{ fontSize: '0.88rem', color: '#065f46', lineHeight: 1.5 }}>
                                        <strong>💳 카드 선결제 완료</strong> ({selectedOrder.cardIssuerName || '신용카드'} {selectedOrder.cardMaskedNo || ''})<br />
                                        승인번호: <b>{selectedOrder.cardApprovalNo}</b> · {selectedOrder.cardInstallment && selectedOrder.cardInstallment !== '00' ? `${Number(selectedOrder.cardInstallment)}개월` : '일시불'}
                                    </div>
                                    <button
                                        type="button"
                                        disabled={cancellingPayment}
                                        onClick={() => handleCancelCardPayment(selectedOrder)}
                                        style={{ border: 'none', borderRadius: '12px', padding: '10px 14px', background: '#fef2f2', color: '#dc2626', fontWeight: 800, cursor: 'pointer' }}
                                    >
                                        {cancellingPayment ? '취소 중...' : '카드 결제 취소'}
                                    </button>
                                </div>
                            )}
                            {selectedOrder.paymentStatus === 'CANCELLED' && (
                                <div style={{ marginTop: '14px', padding: '12px 18px', borderRadius: '14px', background: '#fef2f2', color: '#b91c1c', fontSize: '0.88rem', fontWeight: 700 }}>
                                    카드 결제가 취소된 주문입니다 (원승인번호: {selectedOrder.cardApprovalNo || '-'}).
                                </div>
                            )}
                        </div>
                        <div style={{ padding: '0 30px 30px 30px', display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                            {selectedOrder.paymentStatus !== 'PAID' && selectedOrder.status !== 'cancelled' && selectedOrder.totalAmount > 0 && (
                                <button
                                    type="button"
                                    onClick={() => setPaymentTargetOrder(selectedOrder)}
                                    style={{ flex: 1, minWidth: '140px', padding: '18px', borderRadius: '18px', border: 'none', background: '#2563eb', color: 'white', fontWeight: 800, fontSize: '1rem', cursor: 'pointer' }}
                                >
                                    💳 카드 결제
                                </button>
                            )}
                            <button
                                onClick={() => handlePrintStatement(selectedOrder)}
                                style={{ flex: 1, padding: '18px', borderRadius: '18px', border: 'none', background: '#1e293b', color: 'white', fontWeight: 800, fontSize: '1rem', cursor: 'pointer' }}
                            >
                                🖨️ 거래명세서 인쇄
                            </button>
                            <button
                                onClick={() => handleExportStatementXlsx(selectedOrder)}
                                style={{ flex: 1, padding: '18px', borderRadius: '18px', border: 'none', background: '#15803d', color: 'white', fontWeight: 800, fontSize: '1rem', cursor: 'pointer' }}
                            >
                                📊 엑셀 다운로드
                            </button>
                            <button className="apply-btn" style={{ flex: 1, padding: '18px', borderRadius: '18px', fontSize: '1.1rem' }} onClick={() => setSelectedOrder(null)}>확인 및 닫기</button>
                        </div>
                    </div>
                </div>
            )}

            <div className="admin-header-title" style={{ marginBottom: '40px' }}>
                <div>
                    <h2 style={{ fontSize: '2.2rem', fontWeight: 900, marginBottom: '8px' }}>
                        <span style={{ marginRight: '12px' }}>🧾</span>
                        <span className="gradient-text">실시간 주문 내역</span>
                    </h2>
                    <p style={{ color: '#64748b', fontSize: '1rem', fontWeight: 500 }}>실시간으로 들어오는 주문을 관리하고 처리 상태를 업데이트하세요.</p>
                </div>
                <div className="order-stats-row" style={{ display: 'flex', gap: '20px', alignItems: 'stretch', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <div className="admin-stat-card" style={{ padding: '15px 20px', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '8px', minWidth: '180px' }}>
                        <span style={{ fontSize: '0.85rem', color: '#64748b', fontWeight: 700 }}>
                            이지체크 ({easyCheckSettings.mode === 'mock' ? '테스트 모드' : easyCheckSettings.mode.toUpperCase()})
                        </span>
                        <button
                            type="button"
                            onClick={() => setShowEasyCheckSettings(true)}
                            style={{ border: 'none', borderRadius: '12px', padding: '10px 14px', background: '#eff6ff', color: '#1d4ed8', fontWeight: 800, cursor: 'pointer' }}
                        >
                            ⚙️ 결제기 설정
                        </button>
                    </div>
                    <div className="admin-stat-card" style={{ padding: '15px 20px', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '8px', minWidth: '190px' }}>
                        <span style={{ fontSize: '0.85rem', color: '#64748b', fontWeight: 700 }}>
                            주문 알림음 {isSoundEnabled ? '켜짐' : '꺼짐'}
                        </span>
                        <button
                            type="button"
                            onClick={playOrderSound}
                            style={{
                                border: 'none',
                                borderRadius: '12px',
                                padding: '10px 14px',
                                background: isSoundEnabled ? '#ecfdf5' : 'var(--admin-primary)',
                                color: isSoundEnabled ? '#047857' : 'white',
                                fontWeight: 800,
                                cursor: 'pointer'
                            }}
                        >
                            {isSoundEnabled ? '🔊 테스트' : '🔊 알림음 켜기'}
                        </button>
                        {soundError && (
                            <span style={{ color: '#ef4444', fontSize: '0.75rem', fontWeight: 700, lineHeight: 1.35 }}>
                                {soundError}
                            </span>
                        )}
                    </div>
                    <div className="admin-stat-card" style={{ padding: '15px 30px', display: 'flex', flexDirection: 'column', justifyContent: 'center', minWidth: '220px' }}>
                        <span style={{ fontSize: '0.85rem', color: '#64748b', fontWeight: 700, marginBottom: '5px' }}>검색 결과 합계 금액</span>
                        <span style={{ fontSize: '1.6rem', fontWeight: 900, color: 'var(--admin-primary)' }}>
                            ₩{filteredOrders.reduce((sum, o) => sum + (o.status !== 'cancelled' ? o.totalAmount : 0), 0).toLocaleString()}
                        </span>
                    </div>
                </div>
            </div>

            <div className="glass-panel order-filter-panel" style={{ borderRadius: '30px', padding: '25px', marginBottom: '30px', display: 'flex', flexDirection: 'column', gap: '25px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '20px' }}>
                    <div className="order-tab-group" style={{ display: 'flex', gap: '10px', background: '#f1f5f9', padding: '6px', borderRadius: '100px' }}>
                        {[
                            { id: 'all', name: '전체', icon: '📋' },
                            { id: 'pending', name: '대기 중', icon: '⏳' },
                            { id: 'completed', name: '완료', icon: '✅' },
                            { id: 'cancelled', name: '취소', icon: '❌' }
                        ].map(tab => (
                            <button
                                key={tab.id}
                                onClick={() => setActiveOrderTab(tab.id)}
                                style={{
                                    padding: '10px 22px',
                                    borderRadius: '100px',
                                    border: 'none',
                                    background: activeOrderTab === tab.id ? 'white' : 'transparent',
                                    color: activeOrderTab === tab.id ? '#1e293b' : '#64748b',
                                    fontWeight: 700,
                                    fontSize: '0.9rem',
                                    cursor: 'pointer',
                                    transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
                                    boxShadow: activeOrderTab === tab.id ? '0 4px 12px rgba(0,0,0,0.08)' : 'none',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '8px'
                                }}
                            >
                                <span>{tab.icon}</span>
                                {tab.name}
                                <span style={{
                                    fontSize: '0.75rem',
                                    background: activeOrderTab === tab.id ? '#f1f5f9' : 'rgba(0,0,0,0.05)',
                                    padding: '2px 8px',
                                    borderRadius: '8px',
                                    marginLeft: '4px',
                                    opacity: 0.8
                                }}>
                                    {getOrderCount(tab.id)}
                                </span>
                            </button>
                        ))}
                    </div>

                    <div className="order-search-wrap" style={{ display: 'flex', gap: '15px', alignItems: 'center' }}>
                        <div className="search-container" style={{ margin: 0, width: '280px' }}>
                            <input
                                className="search-input"
                                placeholder="주문자 이름 검색..."
                                value={orderSearchQuery}
                                onChange={(e) => setOrderSearchQuery(e.target.value)}
                                style={{ padding: '12px 52px 12px 45px', fontSize: '0.95rem', borderRadius: '15px', border: '1px solid #e2e8f0', background: 'white' }}
                            />
                            <span className="search-icon" style={{ left: '18px', fontSize: '1rem' }}>🔍</span>
                            <AdminSearchClearButton value={orderSearchQuery} onClear={() => setOrderSearchQuery('')} />
                        </div>
                    </div>
                </div>

                <div className="order-date-filter" style={{ display: 'flex', alignItems: 'center', gap: '15px', background: 'white', padding: '15px 25px', borderRadius: '20px', border: '1px solid #f1f5f9' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <span className="order-date-label" style={{ display: 'contents' }}>
                            <span style={{ fontSize: '1.2rem' }}>📅</span>
                            <span style={{ fontSize: '0.95rem', fontWeight: 800, color: '#475569', marginRight: '10px' }}>기간 필터</span>
                        </span>
                        <input
                            type="date"
                            className="admin-input-small"
                            value={startDate}
                            onChange={(e) => setStartDate(e.target.value)}
                            style={{ width: '150px', borderRadius: '12px', border: '1px solid #e2e8f0', padding: '8px 12px' }}
                        />
                        <span className="order-date-sep" style={{ color: '#cbd5e1', fontWeight: 800 }}>~</span>
                        <input
                            type="date"
                            className="admin-input-small"
                            value={endDate}
                            onChange={(e) => setEndDate(e.target.value)}
                            style={{ width: '150px', borderRadius: '12px', border: '1px solid #e2e8f0', padding: '8px 12px' }}
                        />
                        {(startDate || endDate) && (
                            <button
                                className="order-date-reset"
                                onClick={() => { setStartDate(''); setEndDate(''); }}
                                style={{ background: '#f1f5f9', border: 'none', borderRadius: '10px', padding: '8px 15px', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 700, color: '#ef4444' }}
                            >
                                초기화 🔄
                            </button>
                        )}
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
                            <th>결제 금액</th>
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
                                    <div style={{ fontWeight: 800, color: '#1e293b', fontSize: '1rem' }}>{order.customerName}</div>
                                    {order.stampRewardEarned && <div className="admin-stamp-badge">🎁 {order.stampRewardRedeemed ? '장갑 지급 완료' : '장갑 지급 대상'}</div>}
                                </td>
                                <td data-label="주문 내역">
                                    <div className="order-items-cell" style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                        <div style={{ fontSize: '0.95rem', color: '#475569', fontWeight: 600 }}>
                                            {order.items.length > 1 ? `${order.items[0].name} 외 ${order.items.length - 1}건` : order.items[0]?.name}
                                        </div>
                                        <button
                                            onClick={() => setSelectedOrder(order)}
                                            style={{ padding: '4px 10px', fontSize: '0.75rem', background: '#f1f5f9', color: '#475569', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: 700 }}
                                        >
                                            자세히 ➔
                                        </button>
                                    </div>
                                </td>
                                <td data-label="결제 금액">
                                    <div style={{ fontWeight: 900, fontSize: '1.1rem', color: '#1e293b' }}>
                                        ₩{order.totalAmount.toLocaleString()}
                                    </div>
                                    {order.paymentStatus === 'PAID' && (
                                        <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#047857', marginTop: '4px' }}>
                                            💳 카드승인 ({order.cardApprovalNo})
                                        </div>
                                    )}
                                    {order.paymentStatus === 'CANCELLED' && (
                                        <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#dc2626', marginTop: '4px' }}>
                                            결제취소됨
                                        </div>
                                    )}
                                </td>
                                <td data-label="상태 설정" style={{ textAlign: 'center' }}>
                                    <div style={{ display: 'inline-flex', position: 'relative' }}>
                                        <select
                                            className={`status-badge status-${order.status}`}
                                            style={{
                                                appearance: 'none',
                                                cursor: 'pointer',
                                                padding: '8px 30px 8px 15px',
                                                outline: 'none',
                                                minWidth: '110px',
                                                backgroundImage: 'url("data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2212%22%20height%3D%2212%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22currentColor%22%20stroke-width%3D%223%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpolyline%20points%3D%226%209%2012%2015%2018%209%22%3E%3C%2Fpolyline%3E%3C%2Fsvg%3E")',
                                                backgroundRepeat: 'no-repeat',
                                                backgroundPosition: 'right 10px center'
                                            }}
                                            value={order.status}
                                            onChange={(e) => updateOrderStatus(order.id, e.target.value)}
                                        >
                                            <option value="pending">⏳ 대기 중</option>
                                            <option value="completed">✅ 처리 완료</option>
                                            <option value="cancelled">❌ 주문 취소</option>
                                        </select>
                                    </div>
                                </td>
                                <td data-label="관리" className="order-actions" style={{ textAlign: 'right' }}>
                                    {order.paymentStatus !== 'PAID' && order.status !== 'cancelled' && order.totalAmount > 0 && (
                                        <button
                                            type="button"
                                            onClick={() => setPaymentTargetOrder(order)}
                                            style={{ border: 'none', background: '#dbeafe', color: '#1d4ed8', padding: '10px 16px', borderRadius: '12px', fontWeight: 800, cursor: 'pointer', marginRight: '8px' }}
                                        >
                                            💳 결제
                                        </button>
                                    )}
                                    <button
                                        className="action-btn delete order-delete-btn"
                                        onClick={() => deleteOrder(order.id)}
                                        style={{ border: 'none', background: '#fef2f2', color: '#ef4444', padding: '10px 18px', borderRadius: '12px', marginRight: '8px' }}
                                    >
                                        🗑️ 삭제
                                    </button>
                                    <button
                                        onClick={() => handleExportStatementXlsx(order)}
                                        title="거래명세서 엑셀 다운로드"
                                        style={{ border: 'none', background: '#ecfdf5', color: '#15803d', padding: '10px 18px', borderRadius: '12px', fontWeight: 700, cursor: 'pointer', marginRight: '8px' }}
                                    >
                                        📊 엑셀
                                    </button>
                                    <button
                                        className="order-statement-btn"
                                        onClick={() => handlePrintStatement(order)}
                                        title="거래명세서 인쇄"
                                        style={{ border: 'none', background: '#eef2ff', color: '#4338ca', padding: '10px 18px', borderRadius: '12px', fontWeight: 700, cursor: 'pointer' }}
                                    >
                                        🧾 명세서
                                    </button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {filteredOrders.length === 0 && (
                    <div className="glass-panel" style={{ padding: '100px', textAlign: 'center', marginTop: '20px', borderRadius: '32px' }}>
                        <div style={{ fontSize: '4rem', marginBottom: '20px' }}>📦</div>
                        <h3 style={{ fontSize: '1.4rem', fontWeight: 800, color: '#1e293b', marginBottom: '8px' }}>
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
                                onClick={() => { setOrderSearchQuery(''); setStartDate(''); setEndDate(''); setActiveOrderTab('all'); }}
                                style={{ marginTop: '25px', padding: '12px 25px', borderRadius: '15px', border: 'none', background: '#1e293b', color: 'white', fontWeight: 700, cursor: 'pointer' }}
                            >
                                모든 필터 초기화
                            </button>
                        )}
                    </div>
                )}
            </div>
            {showEasyCheckSettings && (
                <EasyCheckSettingsModal
                    onClose={() => setShowEasyCheckSettings(false)}
                    onSaved={(saved) => setEasyCheckSettings(saved)}
                />
            )}
            {paymentTargetOrder && (
                <EasyCheckPayModal
                    order={paymentTargetOrder}
                    settings={easyCheckSettings}
                    onClose={() => setPaymentTargetOrder(null)}
                    onPaid={handleOrderPaid}
                />
            )}
        </div>
    );
};

export default OrderManagement;
