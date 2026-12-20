import { useState } from 'react';
import {
    loadEasyCheckSettings,
    saveEasyCheckSettings,
    testEasyCheckConnection,
    requestEasyCheckApproval,
    requestEasyCheckCancel,
} from '../../utils/easycheck';

const INSTALLMENT_OPTIONS = [
    { value: '00', label: '일시불' },
    { value: '02', label: '2개월' },
    { value: '03', label: '3개월' },
    { value: '04', label: '4개월' },
    { value: '05', label: '5개월' },
    { value: '06', label: '6개월' },
    { value: '12', label: '12개월' },
];

export const EasyCheckSettingsModal = ({ onClose, onSaved }) => {
    const [form, setForm] = useState(() => loadEasyCheckSettings());
    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState(null);

    const handleTest = async () => {
        setTesting(true);
        setTestResult(null);
        try {
            const res = await testEasyCheckConnection(form);
            setTestResult({ ok: true, message: res.message });
        } catch (err) {
            setTestResult({ ok: false, message: err.message });
        } finally {
            setTesting(false);
        }
    };

    const handleSave = () => {
        const saved = saveEasyCheckSettings(form);
        onSaved?.(saved);
        onClose();
    };

    return (
        <div className="modal-overlay" style={{ zIndex: 3100 }} onClick={onClose}>
            <div
                className="modal-content glass-panel"
                style={{ maxWidth: '520px', width: '95%', padding: '28px', borderRadius: '28px' }}
                onClick={(e) => e.stopPropagation()}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                    <h3 style={{ margin: 0, fontSize: '1.35rem', fontWeight: 900 }}>⚙️ 이지체크 결제기 설정</h3>
                    <button
                        type="button"
                        onClick={onClose}
                        style={{ background: '#f1f5f9', border: 'none', width: '36px', height: '36px', borderRadius: '50%', fontSize: '1.1rem', cursor: 'pointer' }}
                    >
                        ×
                    </button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <div>
                        <label style={{ display: 'block', fontWeight: 700, fontSize: '0.9rem', marginBottom: '6px', color: '#334155' }}>
                            통신 방식
                        </label>
                        <select
                            value={form.mode}
                            onChange={(e) => setForm({ ...form, mode: e.target.value })}
                            style={{ width: '100%', padding: '12px', borderRadius: '12px', border: '1px solid #cbd5e1', fontSize: '0.95rem' }}
                        >
                            <option value="websocket">WebSocket 데몬 (ws:// / wss://)</option>
                            <option value="http">HTTP 데몬 (http:// / https://)</option>
                            <option value="mock">테스트 모드 (단말기 없이 가상 승인)</option>
                        </select>
                    </div>

                    {form.mode !== 'mock' && (
                        <div>
                            <label style={{ display: 'block', fontWeight: 700, fontSize: '0.9rem', marginBottom: '6px', color: '#334155' }}>
                                로컬 데몬 주소 (이 윈도우 PC)
                            </label>
                            <input
                                type="text"
                                value={form.endpoint}
                                onChange={(e) => setForm({ ...form, endpoint: e.target.value })}
                                placeholder={form.mode === 'http' ? 'http://127.0.0.1:8088' : 'ws://127.0.0.1:8088'}
                                style={{ width: '100%', padding: '12px', borderRadius: '12px', border: '1px solid #cbd5e1', fontSize: '0.95rem', boxSizing: 'border-box' }}
                            />
                        </div>
                    )}

                    <div>
                        <label style={{ display: 'block', fontWeight: 700, fontSize: '0.9rem', marginBottom: '6px', color: '#334155' }}>
                            단말기 ID (TID, 선택)
                        </label>
                        <input
                            type="text"
                            value={form.tid}
                            onChange={(e) => setForm({ ...form, tid: e.target.value })}
                            placeholder="비워두면 데몬 기본 단말기 사용"
                            style={{ width: '100%', padding: '12px', borderRadius: '12px', border: '1px solid #cbd5e1', fontSize: '0.95rem', boxSizing: 'border-box' }}
                        />
                    </div>

                    <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', fontSize: '0.92rem', fontWeight: 600, color: '#1e293b' }}>
                        <input
                            type="checkbox"
                            checked={Boolean(form.autoCompleteOrder)}
                            onChange={(e) => setForm({ ...form, autoCompleteOrder: e.target.checked })}
                        />
                        카드 승인 시 주문 상태를 &apos;처리 완료&apos;로 자동 변경
                    </label>

                    {testResult && (
                        <div style={{
                            padding: '12px 14px',
                            borderRadius: '12px',
                            fontSize: '0.88rem',
                            fontWeight: 700,
                            background: testResult.ok ? '#ecfdf5' : '#fef2f2',
                            color: testResult.ok ? '#047857' : '#dc2626',
                        }}>
                            {testResult.message}
                        </div>
                    )}
                </div>

                <div style={{ display: 'flex', gap: '10px', marginTop: '24px' }}>
                    <button
                        type="button"
                        onClick={handleTest}
                        disabled={testing}
                        style={{ flex: 1, padding: '14px', borderRadius: '14px', border: '1px solid #cbd5e1', background: 'white', fontWeight: 700, cursor: 'pointer' }}
                    >
                        {testing ? '확인 중...' : '연결 테스트'}
                    </button>
                    <button
                        type="button"
                        onClick={handleSave}
                        className="apply-btn"
                        style={{ flex: 1, padding: '14px', borderRadius: '14px' }}
                    >
                        저장
                    </button>
                </div>
            </div>
        </div>
    );
};

export const EasyCheckPayModal = ({ order, settings, onClose, onPaid }) => {
    const [installment, setInstallment] = useState('00');
    const [phase, setPhase] = useState('ready'); // ready | waiting | saving | error
    const [errorMsg, setErrorMsg] = useState('');
    const [pendingApproval, setPendingApproval] = useState(null);

    const amount = Number(order?.totalAmount) || 0;

    const handlePay = async () => {
        setPhase('waiting');
        setErrorMsg('');
        setPendingApproval(null);

        let approved;
        try {
            approved = await requestEasyCheckApproval(
                { amount, installment, orderId: order.id },
                settings
            );
        } catch (err) {
            setPhase('error');
            setErrorMsg(err.message || '카드 승인에 실패했습니다.');
            return;
        }

        setPhase('saving');
        try {
            const res = await fetch(`/api/orders/admin/${order.id}/payment`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...approved,
                    completeOrder: Boolean(settings.autoCompleteOrder),
                }),
            });
            if (!res.ok) {
                const body = await res.text().catch(() => '');
                throw new Error(body || `서버 저장 실패 (${res.status})`);
            }
            const updated = await res.json();
            onPaid(updated);
            onClose();
        } catch (err) {
            setPendingApproval(approved);
            setPhase('error');
            setErrorMsg(`카드는 승인되었으나(승인번호 ${approved.approvalNo}) 서버 저장에 실패했습니다: ${err.message}`);
        }
    };

    const handleRollbackApproval = async () => {
        if (!pendingApproval) return;
        setPhase('waiting');
        setErrorMsg('');
        try {
            await requestEasyCheckCancel(
                {
                    amount: pendingApproval.paidAmount,
                    approvalNo: pendingApproval.approvalNo,
                    approvalDate: pendingApproval.approvalDate,
                    installment: pendingApproval.installment,
                    tranSeq: pendingApproval.tranSeq,
                    orderId: order.id,
                },
                settings
            );
            setPendingApproval(null);
            setPhase('ready');
            alert('단말기 승인이 취소되었습니다.');
        } catch (err) {
            setPhase('error');
            setErrorMsg(`망취소 실패 — 단말기에서 직접 취소해 주세요 (승인번호 ${pendingApproval.approvalNo}): ${err.message}`);
        }
    };

    const isBusy = phase === 'waiting' || phase === 'saving';

    return (
        <div className="modal-overlay" style={{ zIndex: 3100 }} onClick={isBusy ? undefined : onClose}>
            <div
                className="modal-content glass-panel"
                style={{ maxWidth: '480px', width: '95%', padding: '28px', borderRadius: '28px' }}
                onClick={(e) => e.stopPropagation()}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px' }}>
                    <h3 style={{ margin: 0, fontSize: '1.35rem', fontWeight: 900 }}>💳 이지체크 카드 결제</h3>
                    {!isBusy && (
                        <button
                            type="button"
                            onClick={onClose}
                            style={{ background: '#f1f5f9', border: 'none', width: '36px', height: '36px', borderRadius: '50%', fontSize: '1.1rem', cursor: 'pointer' }}
                        >
                            ×
                        </button>
                    )}
                </div>

                <div style={{ padding: '18px', borderRadius: '18px', background: '#f8fafc', marginBottom: '18px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', fontSize: '0.92rem', color: '#64748b' }}>
                        <span>주문자</span>
                        <strong style={{ color: '#1e293b' }}>{order.customerName}</strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: '0.92rem', color: '#64748b' }}>결제 금액</span>
                        <strong style={{ fontSize: '1.5rem', color: '#0f172a', fontWeight: 900 }}>₩{amount.toLocaleString()}</strong>
                    </div>
                    <div style={{ marginTop: '8px', fontSize: '0.78rem', color: '#64748b' }}>
                        연결 방식: {settings.mode === 'mock' ? '테스트(가상승인)' : `${settings.mode.toUpperCase()} (${settings.endpoint})`}
                    </div>
                </div>

                <div style={{ marginBottom: '18px' }}>
                    <label style={{ display: 'block', fontWeight: 700, fontSize: '0.9rem', marginBottom: '6px', color: '#334155' }}>
                        할부 개월
                    </label>
                    <select
                        value={installment}
                        disabled={isBusy}
                        onChange={(e) => setInstallment(e.target.value)}
                        style={{ width: '100%', padding: '12px', borderRadius: '12px', border: '1px solid #cbd5e1', fontSize: '0.95rem' }}
                    >
                        {INSTALLMENT_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                    </select>
                </div>

                {phase === 'waiting' && (
                    <div style={{ padding: '16px', borderRadius: '14px', background: '#eff6ff', color: '#1d4ed8', fontWeight: 700, textAlign: 'center', marginBottom: '16px' }}>
                        단말기에 카드를 꽂거나 터치해 주세요...
                    </div>
                )}
                {phase === 'saving' && (
                    <div style={{ padding: '16px', borderRadius: '14px', background: '#ecfdf5', color: '#047857', fontWeight: 700, textAlign: 'center', marginBottom: '16px' }}>
                        카드 승인 완료! 주문 내역에 저장 중...
                    </div>
                )}
                {phase === 'error' && errorMsg && (
                    <div style={{ padding: '14px', borderRadius: '14px', background: '#fef2f2', color: '#dc2626', fontWeight: 700, fontSize: '0.88rem', marginBottom: '16px', lineHeight: 1.45 }}>
                        {errorMsg}
                    </div>
                )}

                <div style={{ display: 'flex', gap: '10px' }}>
                    {pendingApproval ? (
                        <button
                            type="button"
                            onClick={handleRollbackApproval}
                            style={{ flex: 1, padding: '15px', borderRadius: '14px', border: 'none', background: '#dc2626', color: 'white', fontWeight: 800, cursor: 'pointer' }}
                        >
                            즉시 승인취소 (망취소)
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={handlePay}
                            disabled={isBusy || amount <= 0}
                            className="apply-btn"
                            style={{ flex: 1, padding: '15px', borderRadius: '14px', fontSize: '1rem' }}
                        >
                            {isBusy ? '진행 중...' : '💳 단말기로 결제 요청'}
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
};
