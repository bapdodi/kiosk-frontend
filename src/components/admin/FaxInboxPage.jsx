import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { describeResponseError } from '../../utils/apiError';

const API = '/api/faxes/admin';

function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDateTime(fax) {
    if (fax?.faxDate) return fax.faxDate;
    if (!fax?.receivedAt) return '';
    try {
        const d = new Date(fax.receivedAt);
        return `${d.toLocaleDateString('ko-KR')} ${d.toLocaleTimeString('ko-KR', {
            hour: '2-digit',
            minute: '2-digit',
        })}`;
    } catch {
        return String(fax.receivedAt);
    }
}

const MAX_READ_ATTEMPTS = 3; // 백엔드 FaxStatementService.MAX_ATTEMPTS 와 같다
const isUnread = (fax) => !fax.statementKind && fax.statementAttempts < MAX_READ_ATTEMPTS;

/** 팩스를 읽은 결과 표시. [문구, 글자색, 배경색] */
function statementBadge(fax) {
    if (fax.statementEnteredAt) return ['입고함', '#475569', '#e2e8f0'];
    if (fax.statementKind === 'statement') return ['거래명세표', '#065f46', '#d1fae5'];
    if (fax.statementKind === 'ledger') return ['월 내역서', '#92400e', '#fef3c7'];
    if (fax.statementKind) return ['기타', '#475569', '#f1f5f9'];
    return isUnread(fax) ? ['읽기 대기', '#1e40af', '#dbeafe'] : ['읽기 실패', '#b91c1c', '#fee2e2'];
}

export default function FaxInboxPage() {
    const navigate = useNavigate();
    const [faxes, setFaxes] = useState([]);
    const [selectedId, setSelectedId] = useState(null);
    const [query, setQuery] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [deletingId, setDeletingId] = useState(null);

    const fetchFaxes = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await fetch(API);
            if (!res.ok) throw new Error(await describeResponseError(res, '팩스 목록을 불러오지 못했습니다.'));
            const data = await res.json();
            const list = Array.isArray(data) ? data : [];
            setFaxes(list);
            setSelectedId((prev) => {
                if (prev != null && list.some((item) => item.id === prev)) return prev;
                return list[0]?.id ?? null;
            });
        } catch (err) {
            setError(err.message || '팩스 목록을 불러오지 못했습니다.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchFaxes();
    }, [fetchFaxes]);

    // 서버가 뒤에서 읽는 동안에만 목록을 다시 받아 표시를 갱신한다.
    const hasUnread = faxes.some(isUnread);
    useEffect(() => {
        if (!hasUnread) return undefined;
        const timer = window.setInterval(fetchFaxes, 15000);
        return () => window.clearInterval(timer);
    }, [hasUnread, fetchFaxes]);

    const openReceiving = (fax) => {
        if (fax.statementEnteredAt && !window.confirm('이미 입고 전표를 저장한 팩스입니다. 다시 넣으면 재고가 두 번 잡힙니다. 계속할까요?')) return;
        navigate('/admin/erp-receiving', { state: { faxId: fax.id } });
    };

    const handleReread = async (fax) => {
        setError('');
        try {
            const res = await fetch(`${API}/${fax.id}/reread`, { method: 'POST' });
            if (!res.ok) throw new Error(await describeResponseError(res, '다시 읽기를 요청하지 못했습니다.'));
            await fetchFaxes();
        } catch (err) {
            setError(err.message || '다시 읽기를 요청하지 못했습니다.');
        }
    };

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return faxes;
        return faxes.filter((f) =>
            [f.filename, f.fromNumber, f.contactName, f.faxDate]
                .filter(Boolean)
                .some((v) => String(v).toLowerCase().includes(q)),
        );
    }, [faxes, query]);

    const selected = useMemo(
        () => filtered.find((f) => f.id === selectedId) ?? filtered[0] ?? null,
        [filtered, selectedId],
    );

    const handleDelete = async (fax) => {
        if (!fax || deletingId != null) return;
        if (!window.confirm(`팩스 '${fax.filename}' 을(를) 삭제하시겠습니까?`)) return;
        setDeletingId(fax.id);
        setError('');
        try {
            const res = await fetch(`${API}/${fax.id}`, { method: 'DELETE' });
            if (!res.ok) throw new Error(await describeResponseError(res, '팩스를 삭제하지 못했습니다.'));
            setFaxes((prev) => {
                const next = prev.filter((item) => item.id !== fax.id);
                if (selectedId === fax.id) {
                    setSelectedId(next[0]?.id ?? null);
                }
                return next;
            });
        } catch (err) {
            setError(err.message || '팩스를 삭제하지 못했습니다.');
        } finally {
            setDeletingId(null);
        }
    };

    const fileUrl = selected ? `${API}/${selected.id}/file` : '';
    const isImage = selected?.contentType?.startsWith('image/');

    return (
        <div className="ledger">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
                <div>
                    <h2 className="page-title" style={{ margin: 0 }}>팩스 수신함</h2>
                    <p style={{ margin: '6px 0 0', color: '#64748b', fontSize: '0.9rem' }}>
                        모바일팩스(0504-298-2195)로 수신되어 구글 드라이브·서버에 저장된 팩스 문서입니다.
                    </p>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <input
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="발신번호·파일명·날짜 검색"
                        aria-label="팩스 검색"
                        style={{ minWidth: '220px' }}
                    />
                    <button type="button" onClick={fetchFaxes} disabled={loading}>
                        {loading ? '불러오는 중…' : '새로고침'}
                    </button>
                </div>
            </div>

            {error && (
                <div role="alert" style={{ padding: '12px 16px', background: '#fef2f2', color: '#b91c1c', borderRadius: '10px', marginBottom: '16px', border: '1px solid #fecaca' }}>
                    {error}
                </div>
            )}

            <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
                gap: '16px',
                alignItems: 'start',
            }}>
                <div style={{
                    background: 'white',
                    border: '1px solid #dce3eb',
                    borderRadius: '14px',
                    overflow: 'hidden',
                }}>
                    <div style={{
                        padding: '12px 16px',
                        borderBottom: '1px solid #e7edf3',
                        fontWeight: 700,
                        display: 'flex',
                        justifyContent: 'space-between',
                        color: '#334155',
                    }}>
                        <span>수신 목록</span>
                        <span style={{ color: '#64748b', fontSize: '0.85rem' }}>{filtered.length}건</span>
                    </div>
                    <div style={{ maxHeight: '68vh', overflowY: 'auto' }}>
                        {filtered.length === 0 ? (
                            <div style={{ padding: '40px 16px', textAlign: 'center', color: '#64748b' }}>
                                {loading ? '팩스 목록을 불러오는 중입니다…' : '수신된 팩스가 없습니다.'}
                            </div>
                        ) : (
                            filtered.map((fax) => {
                                const isActive = selected?.id === fax.id;
                                const [badge, badgeColor, badgeBackground] = statementBadge(fax);
                                return (
                                    <button
                                        key={fax.id}
                                        type="button"
                                        onClick={() => setSelectedId(fax.id)}
                                        style={{
                                            width: '100%',
                                            textAlign: 'left',
                                            padding: '13px 16px',
                                            border: 'none',
                                            borderBottom: '1px solid #f1f5f9',
                                            borderRadius: 0,
                                            background: isActive ? '#effaf6' : 'white',
                                            borderLeft: isActive ? '4px solid #087960' : '4px solid transparent',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: '4px',
                                            cursor: 'pointer',
                                        }}
                                    >
                                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center' }}>
                                            <span style={{ fontWeight: 700, color: '#0f172a' }}>
                                                {fax.contactName || fax.fromNumber || '발신번호 미확인'}
                                            </span>
                                            <span style={{ fontSize: '0.8rem', color: '#64748b', whiteSpace: 'nowrap' }}>
                                                {fax.pages ? `${fax.pages}매 · ` : ''}{formatBytes(fax.sizeBytes)}
                                            </span>
                                        </div>
                                        <div style={{ fontSize: '0.85rem', color: '#475569', display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                                            {formatDateTime(fax)}
                                            <span style={{ padding: '1px 8px', borderRadius: '999px', fontWeight: 700, fontSize: '0.78rem', color: badgeColor, background: badgeBackground }}>
                                                {badge}
                                            </span>
                                        </div>
                                        <div style={{ fontSize: '0.8rem', color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                            {fax.filename}
                                        </div>
                                    </button>
                                );
                            })
                        )}
                    </div>
                </div>

                <div style={{
                    background: 'white',
                    border: '1px solid #dce3eb',
                    borderRadius: '14px',
                    overflow: 'hidden',
                    minHeight: '520px',
                    display: 'flex',
                    flexDirection: 'column',
                }}>
                    {!selected ? (
                        <div style={{ flex: 1, display: 'grid', placeItems: 'center', color: '#64748b', padding: '40px' }}>
                            왼쪽 목록에서 팩스 문서를 선택해 주세요.
                        </div>
                    ) : (
                        <>
                            <div style={{
                                padding: '12px 16px',
                                borderBottom: '1px solid #e7edf3',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                flexWrap: 'wrap',
                                gap: '10px',
                            }}>
                                <div>
                                    <div style={{ fontWeight: 700, color: '#0f172a' }}>{selected.filename}</div>
                                    <div style={{ fontSize: '0.82rem', color: '#64748b', marginTop: '2px' }}>
                                        발신: {selected.contactName || selected.fromNumber || '미확인'} · {formatDateTime(selected)}
                                        {selected.gdrivePath ? ` · ${selected.gdrivePath}` : ''}
                                    </div>
                                </div>
                                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                    {selected.statementKind === 'statement' && (
                                        <button type="button" onClick={() => openReceiving(selected)}
                                            style={{ background: '#087960', borderColor: '#087960', color: 'white' }}>
                                            입고로 넣기
                                        </button>
                                    )}
                                    {!isUnread(selected) && (
                                        <button type="button" onClick={() => handleReread(selected)}>다시 읽기</button>
                                    )}
                                    <a
                                        href={fileUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            padding: '0 12px',
                                            minHeight: '38px',
                                            borderRadius: '8px',
                                            border: '1px solid #ccd6e1',
                                            color: '#334962',
                                            textDecoration: 'none',
                                            fontWeight: 650,
                                            fontSize: '0.88rem',
                                        }}
                                    >
                                        새 창 열기
                                    </a>
                                    <a
                                        href={`${fileUrl}?download=true`}
                                        download={selected.filename}
                                        style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            padding: '0 12px',
                                            minHeight: '38px',
                                            borderRadius: '8px',
                                            background: '#087960',
                                            color: 'white',
                                            textDecoration: 'none',
                                            fontWeight: 650,
                                            fontSize: '0.88rem',
                                        }}
                                    >
                                        다운로드
                                    </a>
                                    <button
                                        type="button"
                                        onClick={() => handleDelete(selected)}
                                        disabled={deletingId === selected.id}
                                        style={{ color: '#b91c1c', borderColor: '#fecaca' }}
                                    >
                                        {deletingId === selected.id ? '삭제 중…' : '삭제'}
                                    </button>
                                </div>
                            </div>
                            <div style={{ flex: 1, minHeight: '64vh', background: '#f8fafc', display: 'flex' }}>
                                {isImage ? (
                                    <img
                                        src={fileUrl}
                                        alt={selected.filename}
                                        style={{ maxWidth: '100%', maxHeight: '72vh', margin: 'auto', objectFit: 'contain' }}
                                    />
                                ) : (
                                    <iframe
                                        key={selected.id}
                                        src={fileUrl}
                                        title={selected.filename}
                                        style={{ width: '100%', height: '68vh', border: 'none' }}
                                    />
                                )}
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
