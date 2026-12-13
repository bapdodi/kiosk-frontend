import { useEffect, useMemo, useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { describeResponseError } from '../../utils/apiError';
import { buildCategoryNameMap, getProductCategoryNames, getProductSearchScore } from '../../utils/search';
import './SearchLogPage.css';

const API = '/api/search/admin';
const PAGE_SIZE = 50;
const DEFAULT_FILTERS = { days: '7', onlyMissed: true, unresolvedOnly: true, search: '' };
const SOURCE_LABEL = { kiosk: '키오스크', mobile: '모바일', voice: '음성' };
const showNumber = value => value == null ? '—' : value.toLocaleString('ko-KR');
const percent = (value, total) => total ? `${(value * 100 / total).toFixed(1)}%` : '—';
const formatTime = time => time ? new Date(time).toLocaleString('ko-KR') : '—';

function QuickAddTagDialog({ queryItem, products, categoryNameMap, onClose, onSaved }) {
    const dialogRef = useRef(null);
    const [prodSearch, setProdSearch] = useState('');
    const [selectedProductId, setSelectedProductId] = useState(null);
    const [tagInput, setTagInput] = useState(queryItem.sampleQuery || '');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        dialogRef.current?.showModal();
    }, []);

    const candidates = useMemo(() => {
        const q = prodSearch.trim();
        if (!q) return products.slice(0, 30);
        return products
            .map(p => ({
                p,
                score: getProductSearchScore(p, q, { categoryNames: getProductCategoryNames(p, categoryNameMap) }),
            }))
            .filter(item => Number.isFinite(item.score))
            .sort((a, b) => a.score - b.score)
            .slice(0, 30)
            .map(item => item.p);
    }, [categoryNameMap, prodSearch, products]);

    async function handleSave(e) {
        e.preventDefault();
        if (!selectedProductId || !tagInput.trim()) return;
        setSaving(true);
        setError('');
        try {
            const res = await fetch(`${API}/add-tag`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    productId: selectedProductId,
                    tag: tagInput.trim(),
                    resolveNormalizedQuery: queryItem.normalizedQuery,
                }),
            });
            if (!res.ok) throw new Error(await describeResponseError(res, '태그 저장에 실패했습니다.'));
            const updatedProduct = await res.json();
            onSaved(updatedProduct);
        } catch (err) {
            setError(err.message);
        } finally {
            setSaving(false);
        }
    }

    return (
        <dialog ref={dialogRef} className="voice-log-dialog" onClose={onClose} aria-labelledby="quick-tag-title">
            <header>
                <div>
                    <h3 id="quick-tag-title">실패 검색어 → 상품 태그 바로 추가</h3>
                    <span className="search-missed-sub">검색어: “{queryItem.sampleQuery}” ({showNumber(queryItem.count)}건)</span>
                </div>
                <form method="dialog"><button type="button" onClick={onClose}>닫기</button></form>
            </header>
            <form onSubmit={handleSave} style={{ marginTop: '14px', display: 'grid', gap: '12px' }}>
                <label>
                    추가할 태그
                    <input
                        className="search-enrich-input"
                        value={tagInput}
                        onChange={e => setTagInput(e.target.value)}
                        maxLength={40}
                        placeholder="#은어태그"
                        required
                    />
                </label>
                <label>
                    연결할 상품 찾기 (총 {products.length.toLocaleString('ko-KR')}개)
                    <input
                        type="search"
                        className="search-enrich-input"
                        value={prodSearch}
                        onChange={e => setProdSearch(e.target.value)}
                        placeholder="상품명, 초성, 카테고리로 검색"
                    />
                </label>
                <div className="search-modal-list" role="listbox" aria-label="대상 상품 선택">
                    {candidates.map(p => (
                        <button
                            key={p.id}
                            type="button"
                            className={`search-modal-option ${selectedProductId === p.id ? 'selected' : ''}`}
                            onClick={() => setSelectedProductId(p.id)}
                        >
                            <span>{p.name}</span>
                            <span className="search-missed-sub">{(p.hashtags || []).slice(0, 3).join(' ')}</span>
                        </button>
                    ))}
                    {candidates.length === 0 && <div style={{ padding: '12px', color: '#64748b' }}>일치하는 상품이 없습니다.</div>}
                </div>
                {error && <p role="alert" className="voice-log-problem">{error}</p>}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                    <button type="button" onClick={onClose}>취소</button>
                    <button type="submit" className="voice-log-primary" disabled={saving || !selectedProductId || !tagInput.trim()}>
                        {saving ? '저장 중…' : '태그 추가 + 해결 처리'}
                    </button>
                </div>
            </form>
        </dialog>
    );
}

function buildPrompt(filters, summary) {
    const period = filters.days === '0' ? '전체 기간' : `최근 ${filters.days}일`;
    const counts = summary.counts;
    const missed = summary.missedQueries.slice(0, 15).map(
        item => `- "${item.sampleQuery}" (총 ${item.count}건, 0건 ${item.zeroCount}건, 유사추천 ${item.fallbackCount}건${item.resolved ? ', 해결됨' : ''})`
    ).join('\n');
    return [
        '동광배관자재 키오스크 검색창 로그를 바탕으로 frontend/src/utils/search.js 공통 은어 사전 추가안과 상품 hashtags 보강안을 제안해 주세요.',
        `조회 범위: ${period}`,
        `총 검색 ${showNumber(counts.total)}건 · 0건 ${showNumber(counts.zeroResult)}건 (${percent(counts.zeroResult, counts.total)}) · 미해결 0건 ${showNumber(counts.unresolvedZero)}건`,
        `자주 실패한 검색어\n${missed || '기록된 실패 검색어가 없습니다.'}`,
    ].join('\n\n');
}

export default function SearchLogPage() {
    const { products, setProducts, adminProductsStatus, fetchAdminProducts, mainCategories, subCategories } = useOutletContext();
    const [tab, setTab] = useState('logs');
    const [filters, setFilters] = useState(DEFAULT_FILTERS);
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(0);
    const [refresh, setRefresh] = useState(0);
    const [result, setResult] = useState(null);
    const [copyStatus, setCopyStatus] = useState('');
    const [quickAddTarget, setQuickAddTarget] = useState(null);
    const promptRef = useRef(null);

    // 2단계 AI 태그 보강 상태
    const [enrichLimit, setEnrichLimit] = useState(20);
    const [onlyLowTag, setOnlyLowTag] = useState(true);
    const [enrichLoading, setEnrichLoading] = useState(false);
    const [enrichError, setEnrichError] = useState('');
    const [enrichItems, setEnrichItems] = useState([]);
    const [remainingLowTag, setRemainingLowTag] = useState(null);
    const [applyStatus, setApplyStatus] = useState('');
    const [applying, setApplying] = useState(false);

    useEffect(() => {
        if (adminProductsStatus === 'idle') fetchAdminProducts();
    }, [adminProductsStatus, fetchAdminProducts]);

    const categoryNameMap = useMemo(() => buildCategoryNameMap(mainCategories, subCategories), [mainCategories, subCategories]);
    const query = new URLSearchParams({
        days: filters.days,
        onlyMissed: String(filters.onlyMissed),
        unresolvedOnly: String(filters.unresolvedOnly),
        search: filters.search,
    }).toString();
    const request = `${API}/logs?${query}&page=${page}&size=${PAGE_SIZE}`;

    useEffect(() => {
        const controller = new AbortController();
        async function load() {
            try {
                const res = await fetch(request, { signal: controller.signal });
                if (!res.ok) throw new Error(await describeResponseError(res, '검색 로그를 불러오지 못했습니다.'));
                const data = await res.json();
                if (!controller.signal.aborted) setResult({ request, refresh, data });
            } catch (error) {
                if (!controller.signal.aborted) setResult({ request, refresh, error: error.message });
            }
        }
        load();
        return () => controller.abort();
    }, [request, refresh]);

    const current = result?.request === request && result?.refresh === refresh ? result : null;
    const data = current?.data;
    const total = data?.summary.counts.total ?? 0;

    function changeFilter(values) {
        setFilters(prev => ({ ...prev, ...values }));
        setPage(0);
        setCopyStatus('');
    }

    async function toggleResolve(normalizedQuery, resolved) {
        try {
            const res = await fetch(`${API}/resolve`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ normalizedQuery, resolved }),
            });
            if (!res.ok) throw new Error(await describeResponseError(res, '상태 변경에 실패했습니다.'));
            setRefresh(v => v + 1);
        } catch (err) {
            alert(err.message);
        }
    }

    async function copyPrompt() {
        const field = promptRef.current;
        try {
            await navigator.clipboard.writeText(field.value);
            setCopyStatus('복사했습니다. 관리자 AI 도우미에 붙여넣을 수 있습니다.');
        } catch {
            field.focus();
            field.select();
            setCopyStatus('선택된 내용을 복사해 주세요.');
        }
    }

    async function handleGenerateTags() {
        setEnrichLoading(true);
        setEnrichError('');
        setApplyStatus('');
        try {
            const res = await fetch(`${API}/ai-enrich-tags`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ onlyLowTag, limit: Number(enrichLimit) || 20 }),
            });
            if (!res.ok) throw new Error(await describeResponseError(res, 'AI 태그 추천을 생성하지 못했습니다.'));
            const payload = await res.json();
            setRemainingLowTag(payload.remainingLowTagCount ?? null);
            setEnrichItems((payload.suggestions || []).map(item => ({
                ...item,
                selected: (item.suggestedTags || []).length > 0,
                draftText: (item.suggestedTags || []).join(', '),
            })));
        } catch (err) {
            setEnrichError(err.message);
        } finally {
            setEnrichLoading(false);
        }
    }

    async function handleApplyTags() {
        const selected = enrichItems
            .filter(item => item.selected)
            .map(item => ({
                productId: item.productId,
                tags: item.draftText.split(',').map(t => t.trim()).filter(Boolean),
                replace: false,
            }))
            .filter(item => item.tags.length > 0);
        if (selected.length === 0) return;

        setApplying(true);
        setApplyStatus('');
        setEnrichError('');
        try {
            const res = await fetch(`${API}/apply-tags`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ items: selected }),
            });
            if (!res.ok) throw new Error(await describeResponseError(res, '태그 일괄 저장에 실패했습니다.'));
            const payload = await res.json();
            setApplyStatus(`${payload.updated}개 상품에 검색 태그를 반영했습니다.`);
            setEnrichItems(prev => prev.filter(item => !item.selected));
            await fetchAdminProducts(true);
        } catch (err) {
            setEnrichError(err.message);
        } finally {
            setApplying(false);
        }
    }

    return (
        <section className="voice-log-page" aria-labelledby="search-log-title">
            <header className="voice-log-header">
                <h2 id="search-log-title">🔍 검색 분석 · 은어 태그 관리</h2>
                <button type="button" onClick={() => setRefresh(v => v + 1)}>새로고침</button>
            </header>

            <div className="search-log-tabs" role="tablist">
                <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'logs'}
                    className={`search-log-tab ${tab === 'logs' ? 'active' : ''}`}
                    onClick={() => setTab('logs')}
                >
                    실패 검색어 · 개선 루프
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'enrich'}
                    className={`search-log-tab ${tab === 'enrich' ? 'active' : ''}`}
                    onClick={() => setTab('enrich')}
                >
                    AI 은어 태그 일괄 보강
                </button>
            </div>

            {tab === 'logs' && (
                <>
                    <form className="voice-log-filters" onSubmit={e => { e.preventDefault(); changeFilter({ search: search.trim() }); }}>
                        <label>기간
                            <select value={filters.days} onChange={e => changeFilter({ days: e.target.value })}>
                                <option value="7">최근 7일</option>
                                <option value="30">최근 30일</option>
                                <option value="0">전체 기간</option>
                            </select>
                        </label>
                        <label className="voice-log-search">검색어 필터
                            <input
                                type="search"
                                maxLength="150"
                                placeholder="검색어 또는 경로(kiosk/mobile)"
                                value={search}
                                onChange={e => {
                                    setSearch(e.target.value);
                                    if (!e.target.value) changeFilter({ search: '' });
                                }}
                            />
                        </label>
                        <button className="voice-log-primary">조회</button>
                        <label className="voice-log-review">
                            <input
                                type="checkbox"
                                checked={filters.onlyMissed}
                                onChange={e => changeFilter({ onlyMissed: e.target.checked })}
                            />
                            0건·유사추천만 보기
                        </label>
                        <label className="voice-log-review">
                            <input
                                type="checkbox"
                                checked={filters.unresolvedOnly}
                                onChange={e => changeFilter({ unresolvedOnly: e.target.checked })}
                            />
                            미해결만 보기
                        </label>
                    </form>

                    {!current && <p role="status">검색 로그를 불러오는 중입니다…</p>}
                    {current?.error && <p role="alert" className="voice-log-problem">{current.error}</p>}

                    {data && (
                        <>
                            <dl className="voice-log-metrics">
                                <div><dt>필터 내 검색 수</dt><dd>{showNumber(data.summary.counts.total)}</dd></div>
                                <div><dt>0건 검색</dt><dd>{showNumber(data.summary.counts.zeroResult)}</dd></div>
                                <div><dt>유사추천 전환</dt><dd>{showNumber(data.summary.counts.fallbackCount)}</dd></div>
                                <div><dt>미해결 0건</dt><dd>{showNumber(data.summary.counts.unresolvedZero)}</dd></div>
                            </dl>

                            <section className="voice-log-improve" style={{ marginBottom: '18px' }}>
                                <h3>자주 못 찾은 검색어 (은어·태그 보강 후보)</h3>
                                <p className="voice-log-note" style={{ marginTop: '6px' }}>
                                    손님이 실제로 입력했지만 0건 또는 유사추천으로 빠진 키워드입니다. 상품에 태그를 추가하면 자동으로 해결 처리됩니다.
                                </p>
                                {data.summary.missedQueries.length ? (
                                    <ul className="search-missed-list">
                                        {data.summary.missedQueries.map(item => (
                                            <li key={item.normalizedQuery} className="search-missed-item">
                                                <div className="search-missed-meta">
                                                    <strong>“{item.sampleQuery}”</strong>
                                                    <span className="voice-log-status">{showNumber(item.count)}회</span>
                                                    <span className="search-missed-sub">
                                                        0건 {showNumber(item.zeroCount)} · 유사추천 {showNumber(item.fallbackCount)} · 최근 {formatTime(item.lastSeenAt)}
                                                    </span>
                                                    {item.resolved && <span className="voice-log-status voice-log-status--ordered">해결됨</span>}
                                                </div>
                                                <div className="search-missed-actions">
                                                    <button
                                                        type="button"
                                                        className="voice-log-primary"
                                                        onClick={() => setQuickAddTarget(item)}
                                                        disabled={products.length === 0}
                                                    >
                                                        상품에 태그 추가
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => toggleResolve(item.normalizedQuery, !item.resolved)}
                                                    >
                                                        {item.resolved ? '미해결로 되돌리기' : '해결 완료'}
                                                    </button>
                                                </div>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p>조건에 맞는 실패 검색어가 없습니다.</p>
                                )}
                            </section>

                            <details className="voice-log-improve">
                                <summary>AI 도우미용 검색 개선 요청 복사</summary>
                                <textarea ref={promptRef} rows="6" readOnly value={buildPrompt(filters, data.summary)} />
                                <button type="button" onClick={copyPrompt}>개선 요청 복사</button>
                                <span role="status">{copyStatus}</span>
                            </details>

                            <section aria-label="최근 검색 로그">
                                <header className="voice-log-header">
                                    <h3>최근 검색 기록</h3>
                                    <div className="voice-log-exports">
                                        <a href={`${API}/export?${query}&format=json`}>JSON 내보내기</a>
                                        <a href={`${API}/export?${query}&format=csv`}>CSV 내보내기</a>
                                    </div>
                                </header>
                                <div className="voice-log-table" role="region" tabIndex={0}>
                                    <table>
                                        <thead>
                                            <tr>
                                                <th>일시</th>
                                                <th>검색어</th>
                                                <th>결과 수</th>
                                                <th>경로</th>
                                                <th>상태</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {data.logs.map(log => (
                                                <tr key={log.id}>
                                                    <td>{formatTime(log.createdAt)}</td>
                                                    <td>{log.query}</td>
                                                    <td>{showNumber(log.resultCount)}개 {log.fallbackUsed ? '(유사추천)' : ''}</td>
                                                    <td>{SOURCE_LABEL[log.source] ?? log.source}</td>
                                                    <td>
                                                        {log.resolved
                                                            ? <span className="voice-log-status voice-log-status--ordered">해결됨</span>
                                                            : log.resultCount === 0
                                                                ? <span className="voice-log-status voice-log-status--aborted">0건</span>
                                                                : <span className="voice-log-status">정상</span>}
                                                    </td>
                                                </tr>
                                            ))}
                                            {!data.logs.length && <tr><td colSpan="5">검색 로그가 없습니다.</td></tr>}
                                        </tbody>
                                    </table>
                                </div>
                                {total > data.size && (
                                    <nav className="voice-log-pagination">
                                        <button type="button" disabled={data.page === 0} onClick={() => setPage(data.page - 1)}>이전</button>
                                        <span>{data.page + 1} / {Math.ceil(total / data.size)}</span>
                                        <button type="button" disabled={(data.page + 1) * data.size >= total} onClick={() => setPage(data.page + 1)}>다음</button>
                                    </nav>
                                )}
                            </section>
                        </>
                    )}
                </>
            )}

            {tab === 'enrich' && (
                <div className="search-enrich-card">
                    <div>
                        <h3>AI 은어·약어 해시태그 일괄 보강</h3>
                        <p className="voice-log-note" style={{ marginTop: '6px' }}>
                            약어 품명(E 25, MV/S 등)이나 태그가 적은 상품들을 AI로 분석해 현장 은어·별칭 태그 초안을 생성합니다.
                            검수 후 저장하면 키오스크·음성 검색에 즉시 반영됩니다.
                            {remainingLowTag != null && ` (남은 태그 부족 상품: 약 ${showNumber(remainingLowTag)}개)`}
                        </p>
                    </div>
                    <div className="search-enrich-controls">
                        <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <input
                                type="checkbox"
                                checked={onlyLowTag}
                                onChange={e => setOnlyLowTag(e.target.checked)}
                            />
                            태그 3개 미만 상품만 우선 생성
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            배치 크기
                            <select value={enrichLimit} onChange={e => setEnrichLimit(Number(e.target.value))}>
                                <option value={10}>10개</option>
                                <option value={20}>20개</option>
                                <option value={30}>30개</option>
                            </select>
                        </label>
                        <button type="button" className="voice-log-primary" onClick={handleGenerateTags} disabled={enrichLoading}>
                            {enrichLoading ? 'AI가 태그를 생성하는 중…' : 'AI 태그 초안 생성'}
                        </button>
                        {enrichItems.length > 0 && (
                            <button type="button" className="voice-log-primary" onClick={handleApplyTags} disabled={applying}>
                                {applying ? '저장 중…' : `선택한 ${enrichItems.filter(i => i.selected).length}개 상품 일괄 저장`}
                            </button>
                        )}
                    </div>

                    {enrichError && <p role="alert" className="voice-log-problem">{enrichError}</p>}
                    {applyStatus && <p role="status" className="voice-log-status voice-log-status--ordered">{applyStatus}</p>}

                    {enrichItems.length > 0 && (
                        <div className="voice-log-table">
                            <table>
                                <thead>
                                    <tr>
                                        <th>선택</th>
                                        <th>상품명 · 카테고리</th>
                                        <th>기존 태그</th>
                                        <th>추천 태그 (쉼표로 수정 가능)</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {enrichItems.map((item, idx) => (
                                        <tr key={item.productId}>
                                            <td>
                                                <input
                                                    type="checkbox"
                                                    checked={item.selected}
                                                    onChange={e => setEnrichItems(prev => prev.map((row, i) => i === idx ? { ...row, selected: e.target.checked } : row))}
                                                />
                                            </td>
                                            <td style={{ whiteSpace: 'normal', minWidth: '210px' }}>
                                                <strong>{item.productName}</strong>
                                                <div className="search-missed-sub">{(item.categoryNames || []).join(' · ') || '미분류'}</div>
                                            </td>
                                            <td style={{ whiteSpace: 'normal', minWidth: '150px' }}>
                                                {(item.existingTags || []).length
                                                    ? item.existingTags.map(t => <span key={t} className="search-tag-pill">{t}</span>)
                                                    : <span className="search-missed-sub">없음</span>}
                                            </td>
                                            <td style={{ minWidth: '280px' }}>
                                                <input
                                                    className="search-enrich-input"
                                                    value={item.draftText}
                                                    onChange={e => setEnrichItems(prev => prev.map((row, i) => i === idx ? { ...row, draftText: e.target.value } : row))}
                                                />
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            )}

            {quickAddTarget && (
                <QuickAddTagDialog
                    queryItem={quickAddTarget}
                    products={products}
                    categoryNameMap={categoryNameMap}
                    onClose={() => setQuickAddTarget(null)}
                    onSaved={(updatedProduct) => {
                        setProducts(products.map(p => p.id === updatedProduct.id ? updatedProduct : p));
                        setQuickAddTarget(null);
                        setRefresh(v => v + 1);
                    }}
                />
            )}
        </section>
    );
}
