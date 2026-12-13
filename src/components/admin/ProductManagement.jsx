import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useOutletContext } from 'react-router-dom';
import { getImageUrl, uploadImage } from '../../utils/imageUtils';
import BulkImageMatchModal from './BulkImageMatchModal';
import AdminSearchClearButton from './AdminSearchClearButton';
import CategoryEditor from './CategoryEditor';
import { buildCategoryNameMap, getProductCategoryNames, getProductSearchScore } from '../../utils/search';
import { buildProductUpdate } from '../../utils/productUpdate';

// 목록은 window 가 아니라 AdminLayout 의 .admin-content 안에서 스크롤된다
const getScroller = () => document.querySelector('.admin-content') || window;

const ProductManagement = () => {
    const navigate = useNavigate();
    const {
        products, setProducts,
        mainCategories,
        subCategories, refreshCategories,
        isRefreshing, onRefresh,
        activeMainCat, setActiveMainCat,
        activeSubCat, setActiveSubCat,
        searchQuery, setSearchQuery
    } = useOutletContext();
    const [selectedProducts, setSelectedProducts] = useState([]);
    const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
    const [erpPreviews, setErpPreviews] = useState(null);
    const [selectedErpKeys, setSelectedErpKeys] = useState([]);
    const [isLoadingErpPreview, setIsLoadingErpPreview] = useState(false);
    const [isApplyingErpSync, setIsApplyingErpSync] = useState(false);
    const [trashProducts, setTrashProducts] = useState(null);
    const [trashOptions, setTrashOptions] = useState([]);
    const [isLoadingTrash, setIsLoadingTrash] = useState(false);
    const [editingCatId, setEditingCatId] = useState(null);
    const [tempCategories, setTempCategories] = useState([]);
    const [dragOverProductId, setDragOverProductId] = useState(null);
    // 진입 시 전체 행(최대 2000개)을 한 번에 렌더하면 렉이 심하므로 보이는 만큼만 점진 렌더
    const PAGE_SIZE = 80;
    const [visibleCount, setVisibleCount] = useState(() => {
        const saved = sessionStorage.getItem('adminVisibleCount');
        return saved ? parseInt(saved, 10) : PAGE_SIZE;
    });
    const visibleCountRef = useRef(visibleCount);
    const filteredLenRef = useRef(0);

    const FALLBACK_IMAGE = '/no-image.png';

    useEffect(() => {
        // Persist filter states
        sessionStorage.setItem('adminMainCat', activeMainCat || '');
        sessionStorage.setItem('adminSubCat', activeSubCat || '');
        sessionStorage.setItem('adminSearch', searchQuery || '');
    }, [activeMainCat, activeSubCat, searchQuery]);

    // Infinite Scroll logic
    const observer = useRef();
    const lastProductElementRef = useCallback(node => {
        if (isRefreshing) return;
        if (observer.current) observer.current.disconnect();
        observer.current = new IntersectionObserver(entries => {
            if (entries[0].isIntersecting && visibleCountRef.current < filteredLenRef.current) {
                // 상품은 전부 받아둔 상태라 화면에 그리는 개수만 점진적으로 늘린다.
                setVisibleCount(c => Math.min(c + PAGE_SIZE, filteredLenRef.current));
            }
        });
        if (node) observer.current.observe(node);
    }, [isRefreshing]);

    useEffect(() => {
        // Restore scroll position
        const savedScroll = sessionStorage.getItem('adminScrollPos');
        if (savedScroll && products.length > 0) {
            // Use a small timeout to ensure the list is rendered
            const timer = setTimeout(() => {
                getScroller().scrollTo(0, parseInt(savedScroll));
                sessionStorage.removeItem('adminScrollPos');
                sessionStorage.removeItem('adminVisibleCount');
            }, 100);
            return () => clearTimeout(timer);
        }
    }, [products.length]);

    const handleEditNavigate = (productId) => {
        sessionStorage.setItem('adminScrollPos', (getScroller().scrollTop ?? window.scrollY).toString());
        sessionStorage.setItem('adminVisibleCount', visibleCount.toString());
        navigate(`/admin/products/edit/${productId}`);
    };

    const startEditingCategory = (product) => {
        setEditingCatId(product.id);
        setTempCategories(product.categories || []);
    };

    const saveCategoryUpdate = async (product) => {
        try {
            const res = await fetch(`/api/products/admin/${product.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(buildProductUpdate(product, { categories: tempCategories }))
            });
            if (res.ok) {
                const updated = await res.json();
                setProducts(products.map(p => p.id === updated.id ? updated : p));
                setEditingCatId(null);
            } else {
                alert('저장에 실패했습니다.');
            }
        } catch {
            alert('오류가 발생했습니다.');
        }
    };

    const isErpProduct = (product) => Boolean(
        product?.erpCode || product?.combinations?.some(combination => combination.erpCode)
    );

    const deleteProduct = async (product) => {
        const erpWarning = isErpProduct(product)
            ? '\n\nERP 연동 상품이므로 외부 판매 채널은 판매 중지됩니다.'
            : '';
        if (!window.confirm(
            `“${product.name}” 상품을 휴지통으로 이동할까요?${erpWarning}\n휴지통에서 언제든 원래 상태로 복원할 수 있습니다.`
        )) return;
        try {
            const res = await fetch(`/api/products/admin/${product.id}`, { method: 'DELETE' });
            if (res.ok) {
                setProducts(products.filter(p => p.id !== product.id));
                setSelectedProducts(selectedProducts.filter(selId => selId !== product.id));
            }
        } catch {
            alert('삭제 중 오류가 발생했습니다.');
        }
    };

    // 서버 동기화 결과 요약. 건드리지 않은 품목은 관리자가 직접 정리해야 해서 이름까지 보여준다.
    const describeErpSyncResult = (r) => {
        const lines = [`ERP 동기화 완료: 새 상품 ${r.created}개, 갱신 ${r.updated}개`];
        if (r.trashedProducts || r.hiddenOptions) {
            lines.push(`ERP 에서 사라진 품목: 상품 ${r.trashedProducts}개 휴지통, 옵션 ${r.hiddenOptions}개 숨김`);
        }
        if (r.removalSkipped) lines.push(r.removalSkipped);
        const names = (list) => list.slice(0, 10).join(', ') + (list.length > 10 ? ` 외 ${list.length - 10}개` : '');
        if (r.ambiguous?.length) {
            lines.push(`같은 이름 상품이 여럿이라 건너뜀 ${r.ambiguous.length}개: ${names(r.ambiguous)}`);
        }
        if (r.duplicate?.length) {
            lines.push(`다른 ERP 품명과 같은 상품에 걸려 건너뜀 ${r.duplicate.length}개: ${names(r.duplicate)}`);
        }
        return lines.join('\n');
    };

    const syncWithErp = async () => {
        setIsLoadingErpPreview(true);
        try {
            const res = await fetch('/api/sync/admin/erp/preview');
            if (res.ok) {
                const preview = await res.json();
                if (preview.length === 0) return alert('ERP 와 다른 상품이 없습니다. 동기화할 내용이 없습니다.');
                setErpPreviews(preview);
                setSelectedErpKeys(preview.map(product => product.syncKey));
            } else {
                alert('ERP 상품을 불러오지 못했습니다: ' + (await res.text()));
            }
        } catch {
            alert('네트워크 오류');
        } finally {
            setIsLoadingErpPreview(false);
        }
    };

    const applySelectedErpSync = async () => {
        if (selectedErpKeys.length === 0) return alert('동기화할 상품을 하나 이상 선택해주세요.');
        if (!window.confirm(`선택한 ${selectedErpKeys.length}개 상품을 ERP 정보로 동기화할까요?`)) return;
        setIsApplyingErpSync(true);
        try {
            const res = await fetch('/api/sync/admin/erp/apply', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(selectedErpKeys)
            });
            if (!res.ok) return alert('동기화 실패: ' + (await res.text()));
            const result = await res.json();
            setErpPreviews(null);
            setSelectedErpKeys([]);
            await onRefresh();
            alert(describeErpSyncResult(result));
        } catch {
            alert('네트워크 오류');
        } finally {
            setIsApplyingErpSync(false);
        }
    };

    const toggleErpProduct = (syncKey) => setSelectedErpKeys(prev =>
        prev.includes(syncKey) ? prev.filter(key => key !== syncKey) : [...prev, syncKey]
    );

    const deleteSelectedProducts = async () => {
        if (selectedProducts.length === 0) return alert('삭제할 상품을 선택해주세요.');
        const selectedRows = products.filter(product => selectedProducts.includes(product.id));
        const erpCount = selectedRows.filter(isErpProduct).length;
        const erpWarning = erpCount > 0 ? `\nERP 연동 상품 ${erpCount}개는 외부 판매 채널도 판매 중지됩니다.` : '';
        if (!window.confirm(
            `선택한 ${selectedProducts.length}개 상품을 휴지통으로 이동할까요?${erpWarning}\n휴지통에서 언제든 복원할 수 있습니다.`
        )) return;

        try {
            const res = await fetch('/api/products/admin/bulk-delete', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(selectedProducts)
            });

            if (res.ok) {
                setProducts(products.filter(p => !selectedProducts.includes(p.id)));
                setSelectedProducts([]);
                alert('선택한 상품들을 휴지통으로 이동했습니다.');
            } else {
                alert('삭제 중 오류가 발생했습니다.');
            }
        } catch {
            alert('삭제 중 오류가 발생했습니다.');
        }
    };

    const openTrash = async () => {
        setIsLoadingTrash(true);
        try {
            // 상품 단위 삭제와 규격(조합) 단위 숨김은 저장 위치가 달라 따로 받아온다.
            const [productRes, optionRes] = await Promise.all([
                fetch('/api/products/admin/trash'),
                fetch('/api/products/admin/trash/options')
            ]);
            if (!productRes.ok) throw new Error(await productRes.text());
            if (!optionRes.ok) throw new Error(await optionRes.text());
            setTrashProducts(await productRes.json());
            setTrashOptions(await optionRes.json());
        } catch {
            alert('휴지통을 불러오지 못했습니다.');
        } finally {
            setIsLoadingTrash(false);
        }
    };

    const closeTrash = () => {
        setTrashProducts(null);
        setTrashOptions([]);
    };

    const restoreProduct = async (product) => {
        const res = await fetch(`/api/products/admin/${product.id}/restore`, { method: 'POST' });
        if (!res.ok) return alert('상품 복원에 실패했습니다.');
        setTrashProducts(current => current.filter(item => item.id !== product.id));
        await onRefresh();
    };

    const restoreOption = async (option) => {
        const res = await fetch(`/api/products/admin/trash/options/${option.id}/restore`, { method: 'POST' });
        if (!res.ok) return alert('규격 복원에 실패했습니다.');
        setTrashOptions(current => current.filter(item => item.id !== option.id));
        await onRefresh();
    };

    const refreshProducts = async () => {
        onRefresh();
    };

    const generateBetween = (p, n) => {
        const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
        let prev = p || "0";
        let next = n || "zzzzzzzz";

        if (prev >= next) {
            // Should not happen if logic is correct, but for safety:
            next = prev + "z";
        }

        let result = "";
        let i = 0;
        while (true) {
            let pChar = prev[i] || ALPHABET[0];
            let nChar = next[i] || ALPHABET[ALPHABET.length - 1];

            if (pChar === nChar) {
                result += pChar;
                i++;
                continue;
            }

            let pIdx = ALPHABET.indexOf(pChar);
            let nIdx = ALPHABET.indexOf(nChar);

            if (nIdx - pIdx > 1) {
                result += ALPHABET[pIdx + Math.floor((nIdx - pIdx) / 2)];
                break;
            } else {
                result += pChar;
                if (prev.length <= i + 1) {
                    result += ALPHABET[Math.floor(ALPHABET.length / 2)];
                    break;
                }
                i++;
            }
        }
        return result;
    };

    const compareByOrder = (a, b) => {
        const ao = a.sortOrder || "";
        const bo = b.sortOrder || "";
        if (ao < bo) return -1;
        if (ao > bo) return 1;
        return (a.id || 0) - (b.id || 0);
    };

    // Evenly-spaced, fixed-width numeric key for position `i` (lexicographically == numerically ordered).
    const rankForIndex = (i) => String((i + 1) * 1000).padStart(10, '0');

    const moveProduct = async (id, direction) => {
        const index = filteredProducts.findIndex(p => p.id === id);
        if (index < 0) return;
        const targetIndex = direction === 'up' ? index - 1 : index + 1;
        await reorderProduct(id, targetIndex);
    };

    // Move `movedId` so it ends up at `targetIndex` within the currently displayed list.
    const reorderProduct = async (movedId, targetIndex) => {
        const list = filteredProducts;
        const fromIndex = list.findIndex(p => p.id === movedId);
        if (fromIndex < 0) return;
        if (targetIndex < 0 || targetIndex >= list.length || targetIndex === fromIndex) return;

        const desired = [...list];
        const [moved] = desired.splice(fromIndex, 1);
        desired.splice(targetIndex, 0, moved);

        const before = desired[targetIndex - 1];
        const after = desired[targetIndex + 1];
        const beforeKey = before ? before.sortOrder : null;
        const afterKey = after ? after.sortOrder : null;

        // Fast path: the two new neighbours have distinct keys, so a single
        // fractional key between them is enough (one write).
        if ((beforeKey || '') !== (afterKey || '')) {
            const newKey = generateBetween(beforeKey, afterKey);
            if ((!beforeKey || newKey > beforeKey) && (!afterKey || newKey < afterKey)) {
                await persistOrders([{ id: movedId, sortOrder: newKey }]);
                return;
            }
        }

        // Robust path: neighbours share a key (e.g. the legacy default "80000000"),
        // which fractional indexing cannot split. Renumber the whole catalogue into
        // distinct, evenly-spaced keys with `moved` in its new spot, then persist the diff.
        const full = [...products].sort(compareByOrder).filter(p => p.id !== movedId);
        let insertAt = after ? full.findIndex(p => p.id === after.id) : full.length;
        if (insertAt < 0) insertAt = full.length;
        full.splice(insertAt, 0, moved);

        const updates = [];
        full.forEach((p, i) => {
            const key = rankForIndex(i);
            if (p.sortOrder !== key) updates.push({ id: p.id, sortOrder: key });
        });
        await persistOrders(updates);
    };

    // Apply optimistic UI update, then persist every changed order in ONE atomic request.
    // updateProductOrders() on the backend wraps the whole batch in a single transaction,
    // so the catalogue can never end up half-renumbered (the cause of the earlier scramble).
    const persistOrders = async (updates) => {
        if (!updates.length) return;
        const keyById = new Map(updates.map(u => [u.id, u.sortOrder]));

        // Optimistic UI update
        setProducts(prev => prev.map(p => keyById.has(p.id) ? { ...p, sortOrder: keyById.get(p.id) } : p));

        try {
            const res = await fetch('/api/products/admin/reorder', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updates.map(u => ({ id: u.id, sortOrder: u.sortOrder })))
            });
            if (!res.ok) {
                alert('순서 저장 실패');
                onRefresh(); // Rollback on failure
            }
        } catch {
            alert('오류 발생');
            onRefresh();
        }
    };

    // Native Drag and Drop logic
    const [draggedId, setDraggedId] = useState(null);

    const handleDragStart = (e, id) => {
        setDraggedId(id);
        e.dataTransfer.effectAllowed = "move";
        // Customize drag image if needed, or just let default happen
    };

    const handleDrop = async (e, targetId) => {
        e.preventDefault();
        if (draggedId === null || draggedId === targetId) return;

        const draggedIndex = filteredProducts.findIndex(p => p.id === draggedId);
        const targetIndex = filteredProducts.findIndex(p => p.id === targetId);

        if (draggedIndex === -1 || targetIndex === -1) return;

        // Drop the dragged row into the target row's slot (dragging down lands it
        // after the target, dragging up lands it before — both collapse to targetIndex
        // once the dragged item is removed from its original position).
        await reorderProduct(draggedId, targetIndex);
        setDraggedId(null);
    };

    const handleFileDrop = async (e, productId) => {
        e.preventDefault();
        setDragOverProductId(null);
        
        const files = Array.from(e.dataTransfer.files);
        if (files.length === 0) return;

        const product = products.find(p => p.id === productId);
        if (!product) return;

        try {
            const uploadedUrls = [];
            for (const file of files) {
                const data = await uploadImage(file);
                uploadedUrls.push(data.fileUrl);
            }

            const updatedProduct = buildProductUpdate(product, {
                images: [...(product.images || []), ...uploadedUrls]
            });

            const res = await fetch(`/api/products/admin/${productId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updatedProduct)
            });

            if (res.ok) {
                const updated = await res.json();
                setProducts(products.map(p => p.id === updated.id ? updated : p));
            } else {
                alert('이미지 저장에 실패했습니다.');
            }
        } catch (err) {
            console.error(err);
            alert('업로드 중 오류가 발생했습니다.');
        }
    };

    const categoryNameMap = useMemo(
        () => buildCategoryNameMap(mainCategories, subCategories),
        [mainCategories, subCategories]
    );

    const filteredProducts = useMemo(() => {
        const query = searchQuery.trim();
        return [...products]
            .map(p => {
                if (query) {
                    const score = getProductSearchScore(p, query, {
                        categoryNames: getProductCategoryNames(p, categoryNameMap),
                    });
                    return Number.isFinite(score) ? { p, score } : null;
                }
                if (!activeMainCat) return { p, score: 0 };
                // 상품은 여러 카테고리에 속할 수 있어 하나라도 맞으면 노출한다.
                const matchesCat = (p.categories || []).some(c => {
                    if (c.mainCategory !== activeMainCat) return false;
                    if (!activeSubCat || activeSubCat === 'all') return true;
                    return c.subCategory === activeSubCat;
                });
                return matchesCat ? { p, score: 0 } : null;
            })
            .filter(Boolean)
            .sort((a, b) => {
                if (a.score !== b.score) return a.score - b.score;
                const aOrder = a.p.sortOrder || "";
                const bOrder = b.p.sortOrder || "";
                if (aOrder < bOrder) return -1;
                if (aOrder > bOrder) return 1;
                return (a.p.id || 0) - (b.p.id || 0);
            })
            .map(({ p }) => p);
    }, [activeMainCat, activeSubCat, categoryNameMap, products, searchQuery]);

    const visibleProducts = filteredProducts.slice(0, visibleCount);
    visibleCountRef.current = visibleCount;
    filteredLenRef.current = filteredProducts.length;


    return (
        <div className="fade-in">
            <div className="admin-header-title">
                <h2 style={{ fontSize: '1.8rem', fontWeight: 800 }}>📦 상품 통합 관리</h2>
                <div style={{ display: 'flex', gap: '15px' }}>
                    <div className="search-container" style={{ margin: 0, flex: '0 0 300px' }}>
                        <input
                            className="search-input"
                            placeholder="초성 또는 상품명으로 검색해주셔요..."
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            style={{ padding: '10px 52px 10px 40px' }}
                        />
                        <span className="search-icon" style={{ left: '15px' }}>🔍</span>
                        <AdminSearchClearButton value={searchQuery} onClear={() => setSearchQuery('')} />
                    </div>
                    <div style={{ display: 'flex', gap: '10px' }}>
                        <button className="apply-btn" style={{ background: '#3b82f6' }} onClick={() => setIsBulkModalOpen(true)}>
                            📸 이미지 일괄 매칭
                        </button>
                        <button className="apply-btn" style={{ background: '#2563eb' }} onClick={syncWithErp} disabled={isLoadingErpPreview}>
                            {isLoadingErpPreview ? 'ERP 상품 불러오는 중…' : '🔄 ERP 상품 동기화'}
                        </button>
                        <button className="apply-btn" style={{ background: '#64748b' }} onClick={openTrash} disabled={isLoadingTrash}>
                            {isLoadingTrash ? '불러오는 중…' : '🗑️ 휴지통'}
                        </button>
                        {selectedProducts.length > 0 && (
                            <button className="apply-btn" style={{ background: '#ef4444' }} onClick={deleteSelectedProducts}>
                                🗑️ 선택 삭제 ({selectedProducts.length})
                            </button>
                        )}
                    </div>
                </div>
            </div>

            <div style={{ marginBottom: '25px' }}>
                <div style={{ display: 'flex', gap: '8px', marginBottom: '12px', overflowX: 'auto', paddingBottom: '5px' }}>
                    <button
                        className={`action-btn ${!activeMainCat ? 'active' : ''}`}
                        onClick={() => {
                            setActiveMainCat(null);
                            setActiveSubCat('all');
                        }}
                        style={{
                            borderRadius: '100px',
                            padding: '8px 18px',
                            background: !activeMainCat ? 'var(--admin-primary)' : '#f1f5f9',
                            color: !activeMainCat ? 'white' : '#64748b',
                            border: 'none',
                            fontWeight: 600,
                            fontSize: '0.9rem',
                            // 가로 스크롤 줄이라 줄어들지 않게 한다. 안 그러면 탭이 한 글자씩 세로로 접힌다.
                            flexShrink: 0,
                            whiteSpace: 'nowrap'
                        }}
                    >
                        전체 상품
                    </button>
                    {mainCategories.map(cat => (
                        <button
                            key={cat.id}
                            className={`action-btn ${activeMainCat === cat.id ? 'active' : ''}`}
                            onClick={() => {
                                setActiveMainCat(cat.id);
                                setActiveSubCat('all');
                            }}
                            style={{
                                borderRadius: '100px',
                                padding: '8px 18px',
                                background: activeMainCat === cat.id ? 'var(--admin-primary)' : '#f1f5f9',
                                color: activeMainCat === cat.id ? 'white' : '#64748b',
                                border: 'none',
                                fontWeight: 600,
                                fontSize: '0.9rem',
                                flexShrink: 0,
                                whiteSpace: 'nowrap'
                            }}
                        >
                            {cat.name}
                        </button>
                    ))}
                </div>

                {activeMainCat && subCategories[activeMainCat] && (
                    <div style={{ display: 'flex', gap: '6px', marginBottom: '10px', flexWrap: 'wrap' }}>
                        <button
                            className={`sub-cat-btn ${activeSubCat === 'all' ? 'active' : ''}`}
                            onClick={() => {
                                setActiveSubCat('all');
                            }}
                            style={{
                                padding: '5px 12px',
                                borderRadius: '8px',
                                fontSize: '0.8rem',
                                background: activeSubCat === 'all' ? '#1e293b' : 'white',
                                color: activeSubCat === 'all' ? 'white' : '#64748b',
                                border: '1px solid #e2e8f0',
                                cursor: 'pointer'
                            }}
                        >
                            전체 중분류
                        </button>
                        {subCategories[activeMainCat].map(sub => (
                            <button
                                key={sub.id}
                                className={`sub-cat-btn ${activeSubCat === sub.id ? 'active' : ''}`}
                                onClick={() => {
                                    setActiveSubCat(sub.id);
                                }}
                                style={{
                                    padding: '5px 12px',
                                    borderRadius: '8px',
                                    fontSize: '0.8rem',
                                    background: activeSubCat === sub.id ? '#1e293b' : 'white',
                                    color: activeSubCat === sub.id ? 'white' : '#64748b',
                                    border: '1px solid #e2e8f0',
                                    cursor: 'pointer'
                                }}
                            >
                                {sub.name}
                            </button>
                        ))}
                    </div>
                )}
            </div>

            <div className="admin-card">
                <table className="admin-table">
                    <thead>
                        <tr>
                            <th style={{ width: '40px', textAlign: 'center' }}>
                                <input
                                    type="checkbox"
                                    onChange={(e) => {
                                        if (e.target.checked) setSelectedProducts(filteredProducts.map(p => p.id));
                                        else setSelectedProducts([]);
                                    }}
                                    checked={filteredProducts.length > 0 && selectedProducts.length === filteredProducts.length}
                                    style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                                />
                            </th>
                            <th style={{ width: '80px' }}>이미지</th>
                            <th>상품 정보</th>
                            <th>카테고리</th>
                            <th>기본 판매가</th>
                            <th style={{ width: '80px', textAlign: 'center' }}>순서</th>
                            <th style={{ textAlign: 'right' }}>관리</th>
                        </tr>
                    </thead>
                    <tbody>
                        {visibleProducts.map((p, index) => (
                            <tr
                                key={p.id}
                                ref={index === visibleProducts.length - 1 ? lastProductElementRef : null}
                                draggable="true"
                                onDragStart={(e) => handleDragStart(e, p.id)}
                                onDragOver={(e) => {
                                    e.preventDefault();
                                    const isFile = e.dataTransfer.types && Array.from(e.dataTransfer.types).includes('Files');
                                    if (isFile) {
                                        e.dataTransfer.dropEffect = 'copy';
                                        setDragOverProductId(p.id);
                                    } else {
                                        e.dataTransfer.dropEffect = 'move';
                                    }
                                }}
                                onDragLeave={() => setDragOverProductId(null)}
                                onDrop={(e) => {
                                    e.preventDefault();
                                    setDragOverProductId(null);
                                    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                                        handleFileDrop(e, p.id);
                                    } else {
                                        handleDrop(e, p.id);
                                    }
                                }}
                                style={{
                                    cursor: 'grab',
                                    opacity: draggedId === p.id ? 0.4 : 1,
                                    background: dragOverProductId === p.id ? '#f0fdf4' : 'transparent',
                                    border: dragOverProductId === p.id ? '2px dashed #22c55e' : 'none',
                                    transition: 'all 0.2s ease'
                                }}
                            >
                                <td data-label="선택" style={{ textAlign: 'center' }}>
                                    <input
                                        type="checkbox"
                                        checked={selectedProducts.includes(p.id)}
                                        onChange={(e) => {
                                            if (e.target.checked) setSelectedProducts([...selectedProducts, p.id]);
                                            else setSelectedProducts(selectedProducts.filter(id => id !== p.id));
                                        }}
                                        style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                                    />
                                </td>
                                <td data-label="이미지">
                                    {p.images && p.images.length > 0 ? (
                                        <img
                                            src={getImageUrl(p.images[0])}
                                            className="product-thumb"
                                            alt={p.name}
                                            loading="lazy"
                                            decoding="async"
                                        />
                                    ) : (
                                        <div className="no-image-placeholder" style={{ width: '60px', height: '60px', fontSize: '0.6rem' }}>
                                            이미지 준비중
                                        </div>
                                    )}
                                </td>
                                <td data-label="상품 정보">
                                    <div style={{ fontWeight: 700, marginBottom: '6px' }}>
                                        {p.name}
                                        {p.erpCode && <span style={{ marginLeft: '8px', fontSize: '0.75rem', color: '#64748b', fontWeight: 400 }}>[{p.erpCode}]</span>}
                                    </div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }} title={(p.hashtags || []).join(', ')}>
                                        {p.hashtags?.slice(0, 4).map(tag => <span key={tag} className="tag-badge">{tag}</span>)}
                                        {p.hashtags && p.hashtags.length > 4 && (
                                            <span className="tag-badge" style={{ background: '#e2e8f0', color: '#334155' }}>
                                                +{p.hashtags.length - 4}
                                            </span>
                                        )}
                                    </div>
                                </td>
                                <td data-label="카테고리" style={{ minWidth: '260px' }}>
                                    {editingCatId === p.id ? (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                            <CategoryEditor
                                                compact
                                                value={tempCategories}
                                                onChange={setTempCategories}
                                                mainCategories={mainCategories}
                                                subCategories={subCategories}
                                                refreshCategories={refreshCategories}
                                            />
                                            <div style={{ display: 'flex', gap: '4px' }}>
                                                <button
                                                    onClick={() => saveCategoryUpdate(p)}
                                                    style={{ padding: '2px 8px', fontSize: '0.7rem', background: '#1e293b', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                                                >
                                                    저장
                                                </button>
                                                <button
                                                    onClick={() => setEditingCatId(null)}
                                                    style={{ padding: '2px 8px', fontSize: '0.7rem', background: '#f1f5f9', color: '#64748b', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                                                >
                                                    취소
                                                </button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="cat-display-cell" style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                                {(p.categories || []).map((c, ci) => (
                                                    <span key={ci} className="tag-badge" style={{ background: '#e0f2fe', color: '#0369a1', display: 'inline-flex', alignItems: 'center' }}>
                                                        {mainCategories.find(m => m.id === c.mainCategory)?.name || c.mainCategory}
                                                        {c.subCategory && (
                                                            <>
                                                                <span style={{ color: '#7dd3fc', margin: '0 4px' }}>›</span>
                                                                {subCategories[c.mainCategory]?.find(s => s.id === c.subCategory)?.name || c.subCategory}
                                                            </>
                                                        )}
                                                    </span>
                                                ))}
                                                {(p.categories || []).length === 0 && (
                                                    <span style={{ color: '#94a3b8', fontSize: '0.8rem' }}>미분류</span>
                                                )}
                                            </div>
                                            <button
                                                className="mini-edit-btn"
                                                onClick={() => startEditingCategory(p)}
                                                title="카테고리 수정"
                                            >
                                                ✏️
                                            </button>
                                        </div>
                                    )}
                                </td>
                                <td data-label="기본 판매가">
                                    <div style={{ fontWeight: 800, color: '#1e293b' }}>
                                        {p.priceC.toLocaleString()}원
                                    </div>
                                </td>
                                <td data-label="순서" style={{ textAlign: 'center' }}>
                                    <div style={{ display: 'flex', gap: '8px', justifyContent: 'center' }}>
                                        <button
                                            onClick={() => moveProduct(p.id, 'up')}
                                            style={{ padding: '6px 8px', background: '#f1f5f9', color: '#64748b', border: '1px solid #cbd5e1', borderRadius: '6px', cursor: 'pointer', fontSize: '0.8rem' }}
                                        >▲</button>
                                        <button
                                            onClick={() => moveProduct(p.id, 'down')}
                                            style={{ padding: '6px 8px', background: '#f1f5f9', color: '#64748b', border: '1px solid #cbd5e1', borderRadius: '6px', cursor: 'pointer', fontSize: '0.8rem' }}
                                        >▼</button>
                                    </div>
                                </td>
                                <td data-label="관리" style={{ textAlign: 'right' }}>
                                    <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                                        <button className="action-btn" style={{ whiteSpace: 'nowrap' }} onClick={() => handleEditNavigate(p.id)}>수정</button>
                                        <button className="action-btn" style={{ color: '#ef4444', whiteSpace: 'nowrap' }} onClick={() => deleteProduct(p)}>휴지통</button>
                                    </div>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {isRefreshing && (
                    <div style={{ textAlign: 'center', padding: '20px', color: '#64748b', fontSize: '0.9rem' }}>
                        데이터를 불러오는 중...
                    </div>
                )}
                {filteredProducts.length === 0 && !isRefreshing && (
                    <div style={{ textAlign: 'center', padding: '100px 0', color: '#94a3b8' }}>
                        검색 결과가 없습니다.
                    </div>
                )}
            </div>

            <BulkImageMatchModal
                isOpen={isBulkModalOpen}
                onClose={() => setIsBulkModalOpen(false)}
                products={products}
                onUpdateSuccess={refreshProducts}
            />

            {trashProducts && (
                <div className="modal-overlay" onClick={closeTrash}>
                    <div className="modal-content" onClick={event => event.stopPropagation()} style={{ maxWidth: '760px', width: '92%', maxHeight: '82vh', display: 'flex', flexDirection: 'column' }}>
                        <div style={{ padding: '20px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div>
                                <h3 style={{ margin: 0, fontSize: '1.2rem' }}>🗑️ 상품 휴지통</h3>
                                <p style={{ margin: '7px 0 0', color: '#64748b', fontSize: '0.9rem' }}>상품 ID, 사진, 카테고리와 옵션을 그대로 복원합니다. 자동으로 지워지지 않습니다.</p>
                            </div>
                            <button className="action-btn" onClick={closeTrash}>닫기</button>
                        </div>
                        <div style={{ overflowY: 'auto', padding: '8px 20px', flex: 1 }}>
                            {trashProducts.length === 0 && trashOptions.length === 0 ? (
                                <div style={{ padding: '60px 0', textAlign: 'center', color: '#94a3b8' }}>휴지통이 비어 있습니다.</div>
                            ) : trashProducts.map(product => (
                                <div key={product.id} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '13px 4px', borderBottom: '1px solid #f1f5f9' }}>
                                    {product.images?.[0] ? (
                                        <img src={getImageUrl(product.images[0])} alt="" className="product-thumb" style={{ width: '48px', height: '48px' }} />
                                    ) : (
                                        <div className="no-image-placeholder" style={{ width: '48px', height: '48px', fontSize: '0.55rem' }}>사진 없음</div>
                                    )}
                                    <div style={{ flex: 1 }}>
                                        <div style={{ fontWeight: 700 }}>{product.name} <span style={{ color: '#94a3b8', fontWeight: 400 }}>#{product.id}</span></div>
                                        <div style={{ color: '#64748b', fontSize: '0.8rem', marginTop: '4px' }}>
                                            {product.deletedAt ? new Date(product.deletedAt).toLocaleString() : ''} 이동
                                            {isErpProduct(product) ? ' · ERP 연동' : ''}
                                        </div>
                                    </div>
                                    <button className="action-btn" style={{ color: '#2563eb' }} onClick={() => restoreProduct(product)}>복원</button>
                                </div>
                            ))}

                            {trashOptions.length > 0 && (
                                <div style={{ marginTop: '18px' }}>
                                    <div style={{ padding: '10px 4px', borderTop: '2px solid #e2e8f0', fontWeight: 700 }}>
                                        📐 숨겨진 규격 <span style={{ color: '#94a3b8', fontWeight: 400, fontSize: '0.85rem' }}>({trashOptions.length}개)</span>
                                    </div>
                                    <p style={{ margin: '0 4px 8px', color: '#64748b', fontSize: '0.82rem' }}>
                                        상품은 그대로지만 규격만 숨겨진 항목입니다. 복원하면 키오스크에 다시 나타납니다.
                                    </p>
                                    {trashOptions.map(option => (
                                        <div key={option.id} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '11px 4px', borderBottom: '1px solid #f1f5f9' }}>
                                            <div style={{ flex: 1 }}>
                                                <div style={{ fontWeight: 700 }}>
                                                    {option.productName} <span style={{ color: '#64748b', fontWeight: 400 }}>· {option.optionName}</span>
                                                </div>
                                                <div style={{ color: '#64748b', fontSize: '0.8rem', marginTop: '4px' }}>
                                                    ERP {option.erpCode || '코드 없음'}
                                                    {option.priceC != null ? ` · ${option.priceC.toLocaleString()}원` : ''}
                                                </div>
                                            </div>
                                            <button className="action-btn" style={{ color: '#2563eb' }} onClick={() => restoreOption(option)}>복원</button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {erpPreviews && (
                <div className="modal-overlay" onClick={() => !isApplyingErpSync && setErpPreviews(null)}>
                    <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '720px', width: '92%', maxHeight: '82vh', display: 'flex', flexDirection: 'column' }}>
                        <div style={{ padding: '20px', borderBottom: '1px solid #e2e8f0' }}>
                            <h3 style={{ margin: 0, fontSize: '1.2rem' }}>ERP 동기화 상품 선택</h3>
                            <p style={{ margin: '7px 0 0', color: '#64748b', fontSize: '0.9rem' }}>
                                ERP 와 달라 동기화하면 바뀌는 상품만 보여줍니다. 반영할 상품만 체크하세요.
                            </p>
                        </div>
                        <div style={{ padding: '12px 20px', borderBottom: '1px solid #e2e8f0' }}>
                            <label style={{ display: 'inline-flex', gap: '8px', alignItems: 'center', fontWeight: 700, cursor: 'pointer' }}>
                                <input type="checkbox" checked={selectedErpKeys.length === erpPreviews.length}
                                    onChange={e => setSelectedErpKeys(e.target.checked ? erpPreviews.map(product => product.syncKey) : [])} />
                                전체 선택 ({selectedErpKeys.length}/{erpPreviews.length})
                            </label>
                        </div>
                        <div style={{ overflowY: 'auto', padding: '8px 20px', flex: 1 }}>
                            {erpPreviews.map(product => (
                                <label key={product.syncKey} style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '11px 4px', borderBottom: '1px solid #f1f5f9', cursor: 'pointer' }}>
                                    <input type="checkbox" style={{ marginTop: '4px' }} checked={selectedErpKeys.includes(product.syncKey)} onChange={() => toggleErpProduct(product.syncKey)} />
                                    <span style={{ flex: 1, minWidth: 0 }}>
                                        <span style={{ fontWeight: 700 }}>{product.name}</span>
                                        {product.existing && (
                                            <ul style={{ margin: '4px 0 0', paddingLeft: '18px', color: '#475569', fontSize: '0.85rem' }}>
                                                {product.changes?.map(change => <li key={change}>{change}</li>)}
                                            </ul>
                                        )}
                                    </span>
                                    <span style={{ color: product.existing ? '#2563eb' : '#16a34a', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                                        {product.existing ? '기존 상품 갱신' : '신규 상품 등록'}
                                    </span>
                                </label>
                            ))}
                        </div>
                        <div style={{ padding: '16px 20px', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                            <button className="action-btn" onClick={() => setErpPreviews(null)} disabled={isApplyingErpSync}>취소</button>
                            <button className="apply-btn" style={{ background: '#16a34a' }} onClick={applySelectedErpSync} disabled={isApplyingErpSync || selectedErpKeys.length === 0}>
                                {isApplyingErpSync ? '동기화 중…' : `선택 동기화 (${selectedErpKeys.length})`}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ProductManagement;
