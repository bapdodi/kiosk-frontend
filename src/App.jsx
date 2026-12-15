import { lazy, Suspense, useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import Cart from './components/Cart';
import { useVoiceOrder } from './hooks/useVoiceOrder';
import { voiceOptionSelections } from './utils/voiceOrder';
import { resolveVoiceDestination, resolveVoiceCategory, resolveVoiceImage } from './utils/voiceNavigation';
import CartBar from './components/CartBar';
import CategoryNav from './components/CategoryNav';
import LoginPage from './components/LoginPage';
import ProductDetailView from './components/ProductDetailView';
import OrderReview from './components/OrderReview';
import CustomerSelect from './components/CustomerSelect';
import OrderDone from './components/OrderDone';
import AttractScreen from './components/AttractScreen';
import IdleWarning from './components/IdleWarning';
import ProductCard from './components/ProductCard';
import {
  buildCategoryNameMap,
  getChosungChar,
  getProductCategoryNames,
  getProductSearchScore,
  getSimilarProducts,
  normalizeSearchText,
} from './utils/search';
import { describeError, fetchJson } from './utils/apiError';
import { useMobileBackClose } from './hooks/useMobileBackClose';
import { useIsMobile } from './hooks/useIsMobile';
import ProductPageMobile from './components/ProductPageMobile';
import { resolvePrice } from './utils/price';
import { createRequestId } from './utils/requestId';

// 관리자 화면(엑셀 라이브러리 포함)은 손님이 받을 이유가 없어 따로 받는다. AdminRoutes 주석 참고.
const AdminRoutes = lazy(() => import('./components/admin/AdminRoutes'));

// ... (KioskView & ProtectedRoute components)

function App() {
  // 손님 화면용 목록(단가 없음)과 관리자용 목록(단가 포함)은 서버에서 서로 다른 API 로 온다.
  // 한 벌로 쓰면 관리자 화면이 단가 없는 목록으로 상품을 저장해 가격을 0 으로 덮어쓴다.
  const [products, setProducts] = useState([]);
  const [adminProducts, setAdminProducts] = useState([]);
  const [adminProductsStatus, setAdminProductsStatus] = useState('idle');
  const adminProductsRequest = useRef(null);
  const [mainCategories, setMainCategories] = useState([]);
  const [subCategories, setSubCategories] = useState({});
  const [orders, setOrders] = useState([]);

  const [activeMainCat, setActiveMainCat] = useState(null);
  const [activeSubCat, setActiveSubCat] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [cart, setCart] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  const [isRefreshing, setIsRefreshing] = useState(false);

  const refreshCategories = useCallback(async () => {
    const catData = await fetchJson('/api/categories', '카테고리를 불러오는데 실패했습니다.');

    const mainArr = catData.filter(c => c.level === 'main');
    const subObj = {};
    catData.filter(c => c.level === 'sub').forEach(c => {
      if (!subObj[c.parentId]) subObj[c.parentId] = [];
      subObj[c.parentId].push(c);
    });

    setMainCategories(mainArr);
    setSubCategories(subObj);
    return catData;
  }, []);

  useEffect(() => {
    // react-snap(prerender) 환경에서는 API 없이 즉시 SEO용 빈 상태로 렌더링
    const isPrerender = navigator.userAgent === 'ReactSnap';

    const checkAuth = async () => {
      try {
        const res = await fetch('/api/auth/check');
        setIsAuthenticated(res.ok);
        return res.ok;
      } catch {
        console.error('Auth check failed');
        setIsAuthenticated(false);
        return false;
      }
    };

    const fetchInitialData = async () => {
      if (isPrerender) {
        // prerender 환경: API 호출 없이 바로 완료 처리
        setLoading(false);
        return;
      }

      const initialPath = window.location.pathname.replace(/\/+$/, '') || '/';
      if (initialPath === '/login') {
        setLoading(false);
        return;
      }

      try {
        const [isAuth] = await Promise.all([
          checkAuth(),
          refreshCategories()
        ]);

        // The kiosk and Naver screens need the public catalog. Admin product data
        // is loaded only when its management screen is opened.
        if (initialPath === '/' || initialPath.startsWith('/admin/naver')) {
          await fetchProducts(true);
        }

        if (isAuth) {
          if (initialPath.startsWith('/admin/products')) {
            void fetchAdminProducts();
          }
          await fetchOrders();
        }
      } catch (error) {
        console.error('Error fetching initial data:', error);
        setError(describeError(error, '초기 데이터를 불러오지 못했습니다.'));
      } finally {
        setLoading(false);
      }
    };

    fetchInitialData();
  }, [refreshCategories]);


  const fetchOrders = async () => {
    try {
      const orderRes = await fetch('/api/orders/admin');
      if (orderRes.ok) {
        const orderData = await orderRes.json();
        setOrders(Array.isArray(orderData) ? orderData : []);
      }
    } catch {
      console.warn('Could not fetch orders');
    }
  };

  // 상품은 1천 건 남짓이라 전체를 한 번에 받아 카테고리 필터와 검색을 모두 화면에서 처리한다.
  // 덕분에 검색은 항상 전체 상품이 대상이 되고, 서버 응답은 캐싱돼 있어 DB 를 다시 읽지 않는다.
  const fetchProducts = async (isInitial = false) => {
    try {
      if (!isInitial) setIsRefreshing(true);

      const data = await fetchJson('/api/products/all', '상품 데이터를 불러오는데 실패했습니다.');
      setProducts(Array.isArray(data) ? data : []);
    } catch (e) {
      console.error('Fetch products failed:', e);
      setError(describeError(e, '상품 데이터를 불러오는데 실패했습니다.'));
    } finally {
      setIsRefreshing(false);
    }
  };

  // 관리자 목록은 단가가 들어 있어 로그인한 관리자만 받을 수 있다.
  const fetchAdminProducts = async (force = false) => {
    if (!force && adminProductsStatus === 'success') return true;
    if (adminProductsRequest.current) return adminProductsRequest.current;

    setAdminProductsStatus('loading');
    try {
      setIsRefreshing(true);
      const request = (async () => {
        const res = await fetch('/api/products/admin/all');
        if (!res.ok) throw new Error('상품 데이터를 불러오는데 실패했습니다.');

        const data = await res.json();
        setAdminProducts(Array.isArray(data) ? data : []);
        setAdminProductsStatus('success');
        return true;
      })();
      adminProductsRequest.current = request;
      return await request;
    } catch (e) {
      console.error('Fetch admin products failed:', e);
      setAdminProductsStatus('error');
      return false;
    } finally {
      setIsRefreshing(false);
      adminProductsRequest.current = null;
    }
  };

  // 관리자 화면에서 상품을 고치면 손님 화면 목록도 곧 달라진다.
  // 관리자 목록만 갱신해 두면 키오스크가 옛 목록을 들고 있게 되므로 함께 다시 받는다.
  const updateAdminProducts = (next) => {
    setAdminProducts(next);
    fetchProducts();
  };

  if (loading) return <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh', fontSize: '2rem' }}>로딩 중...</div>;
  if (error) return <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', height: '100vh', padding: '20px', textAlign: 'center' }}>
    <h2 style={{ marginBottom: '10px', color: 'var(--admin-danger)' }}>오류 발생</h2>
    <p>{error}</p>
    <button onClick={() => window.location.reload()} style={{ marginTop: '20px', padding: '10px 20px', borderRadius: '10px', border: 'none', background: 'var(--accent-color)', color: 'white', fontWeight: 'bold' }}>다시 시도</button>
  </div>;

  window.isAuthenticated = isAuthenticated;

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={
          <KioskView
            products={products}
            mainCategories={mainCategories}
            subCategories={subCategories}
            cart={cart}
            setCart={setCart}
            orders={orders}
            setOrders={setOrders}
            activeMainCat={activeMainCat}
            setActiveMainCat={setActiveMainCat}
            activeSubCat={activeSubCat}
            setActiveSubCat={setActiveSubCat}
            searchQuery={searchQuery}
            setSearchQuery={setSearchQuery}
            isRefreshing={isRefreshing}
          />
        } />
        <Route path="/login" element={<LoginPage />} />

        {/* Admin Routes with Nested Routing */}
        <Route path="/admin/*" element={
          <ProtectedRoute isAuthenticated={isAuthenticated}>
            <Suspense fallback={<div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh', fontSize: '1.5rem' }}>관리자 화면을 불러오는 중...</div>}>
            <AdminRoutes
              products={adminProducts}
              adminProductsStatus={adminProductsStatus}
              fetchAdminProducts={fetchAdminProducts}
              setProducts={updateAdminProducts}
              mainCategories={mainCategories}
              setMainCategories={setMainCategories}
              subCategories={subCategories}
              setSubCategories={setSubCategories}
              refreshCategories={refreshCategories}
               orders={orders}
               setOrders={setOrders}
               isRefreshing={isRefreshing}
               onRefresh={() => { fetchAdminProducts(true); fetchProducts(); }}
               activeMainCat={activeMainCat}
               setActiveMainCat={setActiveMainCat}
               activeSubCat={activeSubCat}
               setActiveSubCat={setActiveSubCat}
               searchQuery={searchQuery}
               setSearchQuery={setSearchQuery}
            />
            </Suspense>
          </ProtectedRoute>
        } />
      </Routes>
    </BrowserRouter>
  );
}
//...
function KioskView({
  products,
  mainCategories,
  subCategories,
  cart,
  setCart,
  setOrders,
  activeMainCat,
  setActiveMainCat,
  activeSubCat,
  setActiveSubCat,
  searchQuery,
  setSearchQuery,
  isRefreshing
}) {
  const [selectingProduct, setSelectingProduct] = useState(null);
  const [optionQuantities, setOptionQuantities] = useState({});
  const [voiceSelection, setVoiceSelection] = useState(null);
  const [voiceImageRequest, setVoiceImageRequest] = useState(null);
  const [voiceSearchResults, setVoiceSearchResults] = useState(null);
  const selectionStateRef = useRef(null);
  const reportSelection = useCallback(selection => { selectionStateRef.current = selection; }, []);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isReviewOpen, setIsReviewOpen] = useState(false);
  const [orderModal, setOrderModal] = useState({ isOpen: false, name: '' });
  const [cartToast, setCartToast] = useState(null);
  const cartToastTimer = useRef(null);
  // 주문 전송에 성공한 직후의 내역. 완료 화면에서 주문번호와 무엇을 넣었는지 보여준다.
  // 장바구니는 비우지만 이 값은 남겨 두어야 "내가 넣은 게 맞나" 를 확인할 수 있다.
  const [completedOrder, setCompletedOrder] = useState(null);
  const [customers, setCustomers] = useState([]);
  // 키오스크는 첫 화면에서 구매자(상호)부터 고른다. 고른 상호는 주문 전송 때까지 들고 있는다.
  const [buyer, setBuyer] = useState(null);
  const [isBuyerPick, setIsBuyerPick] = useState(false);
  const lastScrollTop = useRef(0);
  const buyerRef = useRef(null);
  const completedOrderRef = useRef(null);
  const submittingOrderRef = useRef(null);
  const voiceCartRef = useRef(cart);
  useEffect(() => { voiceCartRef.current = cart; buyerRef.current = buyer; completedOrderRef.current = completedOrder; }, [cart, buyer, completedOrder]);

  const isMobile = useIsMobile();

  // 폰 뒤로가기: 화면을 덮는 것들을 연 순서대로 한 단계씩 닫는다.
  // 상품 페이지 → 장바구니 → 주문확인 → 상호 입력 순으로 쌓이고,
  // 뒤로가기를 누르면 가장 위에 있는 것부터 닫힌다. 사이트를 떠나지 않는다.
  useMobileBackClose([
    { open: selectingProduct != null, close: () => setSelectingProduct(null) },
    { open: isCartOpen, close: () => setIsCartOpen(false) },
    { open: isReviewOpen, close: () => setIsReviewOpen(false) },
    { open: orderModal.isOpen, close: () => setOrderModal(prev => ({ ...prev, isOpen: false })) },
    { open: completedOrder != null, close: () => setCompletedOrder(null) },
  ]);
  // 주문 중복 전송 방지용 키. 전송 성공 전까지 같은 키를 유지해
  // 재시도/더블클릭이 서버에서 같은 주문으로 합쳐지게 한다.
  const pendingOrderRequestId = useRef(null);
  const pendingOrderPayload = useRef(null);

  useEffect(() => () => {
    if (cartToastTimer.current) clearTimeout(cartToastTimer.current);
  }, []);

  const showCartToast = (productName, quantity) => {
    if (cartToastTimer.current) clearTimeout(cartToastTimer.current);
    setCartToast({ productName, quantity, key: Date.now() });
    cartToastTimer.current = setTimeout(() => setCartToast(null), 2200);
  };

  // 키오스크 장바구니 사이드바 폭 (드래그로 조절, localStorage에 저장해 새로고침 후에도 유지)
  const CART_WIDTH_STORAGE_KEY = 'kioskCartWidthPx';
  const [cartWidth, setCartWidth] = useState(() => {
    const saved = Number(localStorage.getItem(CART_WIDTH_STORAGE_KEY));
    return saved > 0 ? saved : null; // null이면 CSS 기본값(2/3 비율) 사용
  });
  const cartWidthRef = useRef(cartWidth);
  const kioskContainerRef = useRef(null);
  const isResizingCart = useRef(false);

  useEffect(() => {
    cartWidthRef.current = cartWidth;
  }, [cartWidth]);

  const handleCartResizeStart = (e) => {
    e.preventDefault();
    isResizingCart.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  useEffect(() => {
    const clampWidth = (raw) => {
      const rect = kioskContainerRef.current?.getBoundingClientRect();
      if (!rect) return raw;
      const min = 280;
      const max = rect.width - 320; // 상품 그리드가 최소한의 폭을 유지하도록
      return Math.min(Math.max(raw, min), Math.max(min, max));
    };

    const handleMove = (e) => {
      if (!isResizingCart.current || !kioskContainerRef.current) return;
      if (e.touches) e.preventDefault(); // 드래그 중 화면 스크롤 방지
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const rect = kioskContainerRef.current.getBoundingClientRect();
      setCartWidth(clampWidth(rect.right - clientX));
    };

    const handleUp = () => {
      if (!isResizingCart.current) return;
      isResizingCart.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (cartWidthRef.current != null) {
        localStorage.setItem(CART_WIDTH_STORAGE_KEY, String(cartWidthRef.current));
      }
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    window.addEventListener('touchmove', handleMove, { passive: false });
    window.addEventListener('touchend', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      window.removeEventListener('touchmove', handleMove);
      window.removeEventListener('touchend', handleUp);
    };
  }, []);

  // 초성 추출 유틸리티
  const getChosung = (str) => {
    if (!str) return '';
    return getChosungChar(str.trim().charAt(0));
  };

  const chosungTabs = ['ㄱ', 'ㄴ', 'ㄷ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅅ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ', 'A-Z'];
  const [selectedChosung, setSelectedChosung] = useState('ㄱ');

  useEffect(() => {
    fetch('/api/customers')
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data)) {
          setCustomers(data);
        } else {
          console.error('Expected array for customers, got:', data);
          setCustomers([]);
        }
      })
      .catch(err => {
        console.error('Failed to load customers:', err);
        setCustomers([]);
      });
  }, []);

  // 상세 화면에서 목록으로 돌아올 때 보던 위치를 되살리려고 스크롤 위치만 기억한다.
  // 상태로 두면 스크롤할 때마다 상품 카드 전체가 다시 그려진다.
  const handleScroll = (e) => {
    lastScrollTop.current = e.currentTarget.scrollTop;
  };
  // 목록이 다시 붙을 때(상세 → 목록)만 위치를 되살린다. 인라인 함수면 렌더마다 불려 관성 스크롤을 끊는다.
  const restoreListScroll = useCallback((el) => {
    if (el) el.scrollTop = lastScrollTop.current;
  }, []);

  const isSearching = normalizeSearchText(searchQuery) !== "";

  // 카테고리 트리에 실제로 존재하는 메인 카테고리 id. ERP 동기화나 카테고리 삭제로
  // 상품이 없어진 분류(erp-100-0-0 등)를 가리키는 경우가 있는데, 그런 상품은 어느 탭에도
  // 걸리지 않아 '전체'에서만 보인다. 목록 중간에 섞이면 분류된 상품을 밀어내므로 맨 뒤로 보낸다.
  const knownMainCatIds = useMemo(
    () => new Set(mainCategories.map(c => c.id)),
    [mainCategories]
  );

  const isUncategorized = useCallback((product) => {
    // 카테고리를 아직 못 받아온 첫 렌더에서는 전부 미분류로 취급하지 않는다.
    if (knownMainCatIds.size === 0) return false;
    return !(product.categories || []).some(c => knownMainCatIds.has(c.mainCategory));
  }, [knownMainCatIds]);

  const categoryNameMap = useMemo(
    () => buildCategoryNameMap(mainCategories, subCategories),
    [mainCategories, subCategories],
  );

  const filteredProducts = useMemo(() => {
    return products.map((product) => {
      const searchScore = isSearching
        ? getProductSearchScore(product, searchQuery, {
          categoryNames: getProductCategoryNames(product, categoryNameMap),
        })
        : 0;

      if (!Number.isFinite(searchScore)) return null;

      // If actively searching, ignore category filters for global search
      if (isSearching) return { product, searchScore };

      // 상품은 여러 카테고리에 속할 수 있으므로, 그 중 하나라도 현재 필터와 맞으면 노출한다.
      if (!activeMainCat) return { product, searchScore };
      const matchesCategory = (product.categories || []).some(c => {
        if (c.mainCategory !== activeMainCat) return false;
        if (!activeSubCat || activeSubCat === 'all') return true;
        return c.subCategory === activeSubCat;
      });
      return matchesCategory ? { product, searchScore } : null;
    }).filter(Boolean).sort((a, b) => {
      if (a.searchScore !== b.searchScore) return a.searchScore - b.searchScore;
      // 분류가 꼬인 상품은 검색 결과가 아닌 한 항상 맨 뒤.
      if (!isSearching) {
        const aOrphan = isUncategorized(a.product) ? 1 : 0;
        const bOrphan = isUncategorized(b.product) ? 1 : 0;
        if (aOrphan !== bOrphan) return aOrphan - bOrphan;
      }
      const aOrder = a.product.sortOrder || "";
      const bOrder = b.product.sortOrder || "";
      if (aOrder < bOrder) return -1;
      if (aOrder > bOrder) return 1;
      return a.product.id - b.product.id;
    }).map(({ product }) => product);
  }, [activeMainCat, activeSubCat, categoryNameMap, isSearching, isUncategorized, products, searchQuery]);

  const similarProducts = useMemo(
    () => isSearching && filteredProducts.length === 0
      ? getSimilarProducts(products, searchQuery, 6, { categoryNamesById: categoryNameMap })
      : [],
    [categoryNameMap, isSearching, filteredProducts.length, products, searchQuery],
  );

  const searchSessionIdRef = useRef(createRequestId());
  const lastLoggedSearchRef = useRef('');
  const aiSuggestCacheRef = useRef(new Map());
  const [aiSuggestedProducts, setAiSuggestedProducts] = useState([]);
  const [aiSuggestLoading, setAiSuggestLoading] = useState(false);

  // 검색 실패(0건)·유사추천 로그를 디바운스 후 수집해 관리자 개선 루프로 넘긴다.
  useEffect(() => {
    const trimmed = searchQuery.trim();
    const norm = normalizeSearchText(trimmed);
    if (!isSearching || voiceSearchResults || products.length === 0 || norm.length < 2) {
      if (!isSearching) lastLoggedSearchRef.current = '';
      return;
    }
    const timer = setTimeout(() => {
      if (lastLoggedSearchRef.current === norm) return;
      lastLoggedSearchRef.current = norm;
      fetch('/api/search/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: searchSessionIdRef.current,
          query: trimmed.slice(0, 150),
          resultCount: filteredProducts.length,
          fallbackUsed: filteredProducts.length === 0 && similarProducts.length > 0,
          source: isMobile ? 'mobile' : 'kiosk',
        }),
        keepalive: true,
      }).catch(() => {});
    }, 1100);
    return () => clearTimeout(timer);
  }, [filteredProducts.length, isMobile, isSearching, products.length, searchQuery, similarProducts.length, voiceSearchResults]);

  // 3단계: 일반 검색 결과가 0건일 때만 AI로 의미상 가까운 실제 상품을 보조 추천한다.
  useEffect(() => {
    const trimmed = searchQuery.trim();
    const norm = normalizeSearchText(trimmed);
    if (!isSearching || products.length === 0 || filteredProducts.length > 0 || voiceSearchResults || norm.length < 2) {
      setAiSuggestedProducts([]);
      setAiSuggestLoading(false);
      return;
    }
    const cached = aiSuggestCacheRef.current.get(norm);
    if (cached) {
      setAiSuggestedProducts(cached);
      setAiSuggestLoading(false);
      return;
    }
    const controller = new AbortController();
    setAiSuggestedProducts([]);
    const timer = setTimeout(async () => {
      setAiSuggestLoading(true);
      try {
        const res = await fetch('/api/search/ai-suggest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: trimmed.slice(0, 100) }),
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = await res.json();
        const byId = new Map(products.map(p => [p.id, p]));
        const suggested = (data?.productIds || []).map(id => byId.get(id)).filter(Boolean);
        aiSuggestCacheRef.current.set(norm, suggested);
        if (!controller.signal.aborted) setAiSuggestedProducts(suggested);
      } catch {
        /* ignore abort or offline */
      } finally {
        if (!controller.signal.aborted) setAiSuggestLoading(false);
      }
    }, 900);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [filteredProducts.length, isSearching, products, searchQuery, voiceSearchResults]);

  const fallbackProducts = useMemo(() => {
    if (!isSearching || filteredProducts.length > 0) return [];
    const seen = new Set();
    const combined = [];
    for (const p of [...aiSuggestedProducts, ...similarProducts]) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        combined.push(p);
      }
    }
    return combined;
  }, [aiSuggestedProducts, filteredProducts.length, isSearching, similarProducts]);

  const showingSimilar = fallbackProducts.length > 0;
  const displayedProducts = voiceSearchResults ?? (showingSimilar ? fallbackProducts : filteredProducts);

  // 검색은 항상 전체 범위이므로 한 글자라도 입력되면 '전체' 탭으로 옮겨 준다.
  // CategoryNav 의 음성인식 콜백이 첫 렌더 함수를 붙잡고 있으므로 참조를 고정한다.
  const handleSearchChange = useCallback((value) => {
    setVoiceSearchResults(null);
    setSearchQuery(value);
    if (normalizeSearchText(value) !== "") {
      setActiveMainCat(null);
      setActiveSubCat(null);
    }
  }, [setSearchQuery, setActiveMainCat, setActiveSubCat]);

  const handleMainCatChange = (id) => {
    setVoiceSearchResults(null);
    setSearchQuery(''); // 다른 카테고리를 고르면 검색어는 지운다
    setActiveMainCat(id);
    setActiveSubCat(null);
  };

  const handleSubCatChange = (id) => {
    setVoiceSearchResults(null);
    setSearchQuery('');
    setActiveSubCat(id);
  };

  // 상품 카드(memo)에 넘기므로 참조를 고정해야 장바구니가 바뀔 때 카드 1천 장이 다시 그려지지 않는다.
  const handleAddToCartClick = useCallback((product) => {
    setVoiceSelection(null);
    setSelectingProduct(product);
    setOptionQuantities({});
  }, []);

  // 장바구니의 항목을 누르면 해당 상품의 주문(옵션 선택) 화면을 다시 연다.
  const openProductFromCart = (item) => {
    const target = products.find(p => p.id === item.id) || item;
    setVoiceSelection(null);
    setIsCartOpen(false);
    setIsReviewOpen(false);
    setSelectingProduct(target);
    setOptionQuantities({});
  };

  // 추천 상품을 누르면 지금 모달을 그 상품으로 바꿔 연다. 모달을 닫았다가 목록에서 다시 찾는
  // 왕복이 없어야 추천이 실제로 눌린다.
  const openRecommendedProduct = (product) => {
    setVoiceSelection(null);
    setSelectingProduct(product);
    setOptionQuantities({});
  };

  const updateQty = (comboId, delta) => {
    setOptionQuantities(prev => ({
      ...prev,
      [comboId]: Math.max(0, (prev[comboId] || 0) + delta)
    }));
  };

  const confirmAddToCart = (product, combinations, quantities, stayOpen = false, notify = true) => {
    const addedQuantity = Object.values(quantities).reduce(
      (total, qty) => total + (Number(qty) > 0 ? Number(qty) : 0),
      0
    );

    const appendItems = (previousCart) => {
      const newCart = [...previousCart];
      Object.entries(quantities).forEach(([comboId, qty]) => {
        if (qty > 0) {
          const combo = combinations.find(c => String(c.id) === comboId);
          const selectedOption = combo ? (combo.displayName || combo.name) : null;

          const existingIndex = newCart.findIndex(i => i.id === product.id && i.selectedOption === selectedOption);
          if (existingIndex > -1) {
            newCart[existingIndex] = {
              ...newCart[existingIndex],
              quantity: (newCart[existingIndex].quantity || 1) + qty
            };
          } else {
            newCart.push({
              ...product,
              selectedOption,
              erpCode: combo ? (combo.erpCode || combo.id) : product.erpCode,
              price: resolvePrice(product, combo),
              quantity: qty,
              cartId: Date.now() + Math.random()
            });
          }
        }
      });
      return newCart;
    };
    const nextCart = appendItems(voiceCartRef.current);
    voiceCartRef.current = nextCart;
    setCart(nextCart);

    if (notify && addedQuantity > 0) showCartToast(product.name, addedQuantity);

    if (!stayOpen) setSelectingProduct(null);
    setOptionQuantities({});
  };

  const removeFromCart = (cartId) => {
    setCart(prev => prev.filter(item => item.cartId !== cartId));
  };

  const addVoiceCartItem = (product, combinations, quantities) => {
    const existing = voiceCartRef.current.find(i => i.id === product.id && i.selectedOption === combinations[0].displayName);
    if ((existing?.quantity || 0) + Object.values(quantities)[0] > 9999) {
      throw new Error('한 규격은 최대 9999개까지 담을 수 있습니다.');
    }
    confirmAddToCart(product, combinations, quantities, true, false);
    return voiceCartRef.current;
  };

  const setVoiceCartQuantity = (cartId, quantity) => {
    const next = quantity === 0 ? voiceCartRef.current.filter(i => i.cartId !== cartId)
      : voiceCartRef.current.map(i => i.cartId === cartId ? { ...i, quantity } : i);
    voiceCartRef.current = next;
    setCart(next);
  };

  // 장바구니 전체 비우기. 실수로 눌러 주문을 날리는 일이 없게 한 번 확인한다.
  const clearCart = () => {
    if (cart.length === 0) return;
    if (!window.confirm('장바구니를 모두 비울까요?')) return;
    setCart([]);
  };

  const updateCartQuantity = (cartId, delta) => {
    setCart(prev => prev.map(item =>
      item.cartId === cartId
        ? { ...item, quantity: Math.max(1, (item.quantity || 1) + delta) }
        : item
    ));
  };

  // 결제하기 → 먼저 사진이 포함된 확인 팝업을 띄우고, 거기서 확정해야 상호 선택으로 넘어간다.
  const handleCheckout = () => {
    if (cart.length === 0) return alert('장바구니가 비어있습니다.');
    setIsCartOpen(false);
    setIsReviewOpen(true);
  };

  const handleReviewConfirm = () => {
    if (cart.length === 0) return;
    // 구매자를 이미 골랐으면 장바구니 확인이 곧 주문 확인이다.
    if (buyer) return submitOrder(buyer);
    setIsReviewOpen(false);
    setOrderModal({ isOpen: true, name: '' });
  };

  // 상호를 확인한다. 이름만 오면 고객 목록에서 찾고, 목록에 없는 상호는 직접 입력이라 막는다.
  const resolveBuyer = (forcedName, forcedCode) => {
    const customerName = (typeof forcedName === 'string' ? forcedName : orderModal.name).trim();
    if (!customerName) return alert('상호를 입력하거나 선택해주세요.');

    // 고객 목록에서 입력된 이름과 공백을 제외하고 정확히 일치하는 고객을 찾음
    const matchedCustomer = customers.find(c => c.NAME?.trim() === customerName);

    if (!matchedCustomer && !forcedName) {
        return alert('목록에 있는 정확한 상호명을 입력하거나 선택해 주세요.');
    }

    return { customerName, erpCustomerCode: forcedCode || (matchedCustomer ? String(matchedCustomer.CODE) : "1") };
  };

  const submitOrder = (buyerInfo, { silent = false } = {}) => {
    if (submittingOrderRef.current) return submittingOrderRef.current;
    const items = voiceCartRef.current;
    const { customerName, erpCustomerCode } = buyerInfo;
    const send = async () => {
      if (!items.length) return { submitted: false, error: '장바구니가 비어 있습니다.' };
      const orderData = {
        customerName, erpCustomerCode,
        items: items.map(item => ({ name: item.name, erpCode: item.erpCode,
          quantity: item.quantity || 1, selectedOption: item.selectedOption })),
        status: 'pending',
      };
      try {
        const payload = JSON.stringify(orderData);
        if (pendingOrderPayload.current && pendingOrderPayload.current !== payload) {
          throw new Error('이전 주문의 접수 결과가 확인되지 않았습니다. 이전 내역으로 다시 확인하거나 직원에게 문의해 주세요.');
        }
        if (!pendingOrderRequestId.current) pendingOrderRequestId.current = createRequestId();
        pendingOrderPayload.current = payload;
        const response = await fetch('/api/orders', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': pendingOrderRequestId.current },
          body: payload,
        });
        if (!response.ok) throw new Error(await response.text() || '주문 처리 중 오류가 발생했습니다.');
        const savedOrder = await response.json();
        const completed = { order: savedOrder, customerName, items };
        completedOrderRef.current = completed;
        voiceCartRef.current = [];
        pendingOrderRequestId.current = null;
        pendingOrderPayload.current = null;
        setOrders(previous => [...previous, savedOrder]);
        setCompletedOrder(completed);
        setCart([]);
        setIsReviewOpen(false);
        setOrderModal({ isOpen: false, name: '' });
        const result = { submitted: true, orderNumber: String(savedOrder.id), customerName,
          totalQuantity: items.reduce((sum, i) => sum + (i.quantity || 1), 0) };
        if (!silent) voice.complete(result);
        return result;
      } catch (error) {
        const message = error.message || '서버 연결 오류가 발생했습니다.';
        if (!silent) alert(message);
        return { submitted: false, error: message };
      }
    };
    const pending = send();
    submittingOrderRef.current = pending;
    pending.finally(() => { submittingOrderRef.current = null; });
    return pending;
  };


  // 주문 마무리 단계(내역 확인 → 상호 선택 → 완료).
  // 세 단계 모두 같은 내용을 쓰고, 키오스크·PC 는 화면으로 폰은 팝업으로만 껍데기가 갈린다.
  const checkoutStage = completedOrder ? 'done'
    : orderModal.isOpen ? 'customer'
    : isReviewOpen ? 'review'
    : isBuyerPick ? 'buyer'
    : null;

  // 주문을 끝내고 "처음으로" 를 누르면 진짜 첫 화면이어야 한다.
  // 완료 화면만 닫으면 주문 직전에 보던 상품 상세가 그대로 남아 있어서
  // 다음 손님이 앞사람이 산 물건 페이지에서 시작하게 된다.
  const goHome = () => {
    voice.stop();
    setVoiceSearchResults(null);
    setVoiceSelection(null);
    completedOrderRef.current = null;
    setCompletedOrder(null);
    setSelectingProduct(null);
    setSearchQuery('');
    setActiveMainCat(null);
    setActiveSubCat(null);
  };

  const renderCheckout = (variant) => {
    if (checkoutStage === 'review') {
      return (
        <OrderReview
          variant={variant}
          voiceControl={voice}
          items={cart}
          onRemove={removeFromCart}
          onQuantityChange={updateCartQuantity}
          onClose={() => setIsReviewOpen(false)}
          onConfirm={handleReviewConfirm}
          onSelectProduct={openProductFromCart}
        />
      );
    }
    if (checkoutStage === 'buyer' || checkoutStage === 'customer') {
      // 첫 화면의 구매자 선택은 고르기만 하고, 주문은 장바구니 확인 뒤에 보낸다.
      const pickFirst = checkoutStage === 'buyer';
      return (
        <CustomerSelect
          variant={variant}
          voiceControl={voice}
          customers={customers}
          name={orderModal.name}
          onNameChange={(name) => setOrderModal(prev => ({ ...prev, name }))}
          chosungTabs={chosungTabs}
          selectedChosung={selectedChosung}
          onChosungChange={setSelectedChosung}
          getChosung={getChosung}
          pickFirst={pickFirst}
          onSubmit={(name, code) => {
            const info = resolveBuyer(name, code);
            if (!info) return;
            if (pickFirst) {
              buyerRef.current = info;
              setBuyer(info);
              setIsBuyerPick(false);
              setOrderModal({ isOpen: false, name: '' });
            } else {
              submitOrder(info);
            }
          }}
          onCancel={pickFirst
            ? () => { setIsBuyerPick(false); setIsIdle(true); }
            : () => setOrderModal(prev => ({ ...prev, isOpen: false }))}
        />
      );
    }
    if (checkoutStage === 'done') {
      return (
        <OrderDone
          variant={variant}
          order={completedOrder.order}
          customerName={completedOrder.customerName}
          items={completedOrder.items}
          pauseAutoHome={voice.state === 'listening' || voice.state === 'finishing'}
          onHome={isMobile ? goHome : resetForNextCustomer}
        />
      );
    }
    return null;
  };

  // 대기 화면. 폰 손님에게는 띄우지 않는다(키오스크·PC 전용).
  const [isIdle, setIsIdle] = useState(true);
  // 자리비움 안내를 띄우는 중인가. 이 동안은 터치가 들어와도 자동으로 연장되지 않고 "연장하기"만 이어 준다.
  const [isIdleWarning, setIsIdleWarning] = useState(false);

  // 한동안 아무 입력이 없으면 앞 손님이 담아 둔 것을 전부 지우고 처음으로 돌린다.
  const resetForNextCustomer = () => {
    goHome();
    setCart([]);
    setIsCartOpen(false);
    setIsReviewOpen(false);
    setOrderModal({ isOpen: false, name: '' });
    buyerRef.current = null;
    setBuyer(null);
    setIsBuyerPick(false);
    setOptionQuantities({});
    pendingOrderRequestId.current = null;
    pendingOrderPayload.current = null;
    setIsIdleWarning(false);
    setIsIdle(true);
  };
  const resetRef = useRef(resetForNextCustomer);
  useEffect(() => { resetRef.current = resetForNextCustomer; });

  const handleGoHome = () => {
    if (cart.length > 0) {
      if (!window.confirm('처음 화면으로 돌아가시겠습니까?\n장바구니에 담긴 상품이 모두 삭제됩니다.')) {
        return;
      }
    }
    if (isMobile) {
      goHome();
      setCart([]);
    } else {
      resetForNextCustomer();
    }
  };

  // 이만큼 안 만지면 안내(10초)를 띄우고, 연장하지 않으면 처음 화면으로 돌아간다. 합쳐서 2분.
  useEffect(() => {
    if (isMobile || isIdle || isIdleWarning) return;
    let timer;
    const restart = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setIsIdleWarning(true), 110 * 1000);
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll', 'kiosk-voice-activity'];
    events.forEach(e => window.addEventListener(e, restart, { capture: true, passive: true }));
    restart();
    return () => {
      clearTimeout(timer);
      events.forEach(e => window.removeEventListener(e, restart, { capture: true }));
    };
  }, [isMobile, isIdle, isIdleWarning]);

  const navigateVoiceScreen = (target, resetSearch = false) => {
    if (submittingOrderRef.current) throw new Error('주문을 접수 중입니다. 결과를 먼저 확인해 주세요.');
    let destination = resolveVoiceDestination({ welcomeOpen: !isMobile && isIdle, customerOpen: orderModal.isOpen, cartOpen: isCartOpen,
      reviewOpen: isReviewOpen, buyerOpen: isBuyerPick, productOpen: !!selectingProduct,
      query: searchQuery, mainCategory: activeMainCat }, target);
    if (completedOrderRef.current) {
      if (!['products', 'welcome'].includes(destination)) throw new Error('접수 완료 후에는 처음 화면이나 상품 목록으로 이동할 수 있습니다.');
      completedOrderRef.current = null;
      buyerRef.current = null;
      setCompletedOrder(null);
      setBuyer(null);
    }
    if (destination === 'review' && !voiceCartRef.current.length) throw new Error('장바구니가 비어 있습니다. 상품을 먼저 담아 주세요.');
    setOrderModal(previous => ({ ...previous, isOpen: false }));
    setIsBuyerPick(destination === 'buyer');
    setIsReviewOpen(destination === 'review');
    setIsCartOpen(destination === 'cart');
    if (!['cart', 'product'].includes(destination)) setSelectingProduct(null);
    setIsIdle(destination === 'welcome' && !isMobile);
    if (resetSearch || destination === 'welcome' || (target === 'back' && destination === 'products' && !selectingProduct && !checkoutStage && !isCartOpen)) {
      setVoiceSearchResults(null);
      setSearchQuery('');
      setActiveMainCat(null);
      setActiveSubCat(null);
    }
    if (destination === 'welcome' && isMobile) destination = 'products';
    return destination;
  };

  const voiceScrollTarget = (area) => {
    if (!['screen', 'products', 'options', 'cart'].includes(area)) throw new Error('이동할 영역을 다시 확인해 주세요.');
    const selectors = area === 'cart' ? '.cart-items, .cart-bar-items' : area === 'options' ? '.option-scroll-body, .mp-scroll'
      : area === 'products' ? '.kiosk-main' : isCartOpen ? '.cart-items'
        : checkoutStage === 'review' ? '.review-body' : ['buyer', 'customer'].includes(checkoutStage) ? '.customer-select-body'
          : selectingProduct ? '.option-scroll-body, .mp-scroll' : '.kiosk-main';
    return [...(kioskContainerRef.current?.querySelectorAll(selectors) || [])].find(element => element.getClientRects().length
      && element.scrollHeight > element.clientHeight && /auto|scroll/.test(getComputedStyle(element).overflowY))
      || document.scrollingElement;
  };

  const voice = useVoiceOrder({
    enabled: !isIdleWarning,
    products, categoryNameMap, cart, customers,
    ui: {
      navigate: navigateVoiceScreen,
      listProducts: () => displayedProducts,
      categories: () => mainCategories.map(main => ({ id: String(main.id), name: main.name,
        children: (subCategories[main.id] || []).map(sub => ({ id: String(sub.id), name: sub.name })) })),
      category: (mainId, subId) => {
        const selected = resolveVoiceCategory(mainCategories, subCategories, mainId, subId);
        navigateVoiceScreen('products');
        setVoiceSearchResults(null);
        setSearchQuery('');
        setActiveMainCat(selected.main);
        setActiveSubCat(selected.sub);
        return { screen: 'products', category: selected };
      },
      selection: (product, selected) => {
        navigateVoiceScreen('products');
        setSelectingProduct(product);
        setVoiceSelection({ ...selected, requestId: createRequestId() });
      },
      image: (action, index) => {
        if (!selectingProduct) throw new Error('먼저 상품 상세 화면을 열어 주세요.');
        const selected = selectionStateRef.current;
        const current = selected?.productId === String(selectingProduct.id) ? selected : null;
        const count = current?.imageCount ?? (selectingProduct.images || []).length;
        const imageIndex = resolveVoiceImage(action, index, (current?.imageIndex || 1) - 1, count);
        setVoiceImageRequest({ productId: String(selectingProduct.id), imageIndex, requestId: createRequestId() });
        return { imageIndex: imageIndex + 1, imageCount: count };
      },
      scroll: async (direction, area) => {
        if (!['up', 'down', 'top', 'bottom'].includes(direction)) throw new Error('위 또는 아래로 이동할 수 있습니다.');
        if (area === 'products' && !kioskContainerRef.current?.querySelector('.kiosk-main')) navigateVoiceScreen('products');
        if (area === 'cart' && isMobile && !isCartOpen) navigateVoiceScreen('cart');
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const element = voiceScrollTarget(area);
        const before = element.scrollTop;
        const maximum = Math.max(0, element.scrollHeight - element.clientHeight);
        const step = Math.max(100, element.clientHeight * 0.8);
        const top = direction === 'top' ? 0 : direction === 'bottom' ? maximum : Math.max(0, Math.min(maximum, before + (direction === 'up' ? -step : step)));
        element.scrollTo({ top, behavior: 'smooth' });
        return { moved: top !== before, atStart: top === 0, atEnd: top === maximum };
      },
      clear: (action) => {
        if (!['clear_cart', 'reset_order'].includes(action)) throw new Error('초기화할 내용을 다시 확인해 주세요.');
        if (submittingOrderRef.current || pendingOrderPayload.current) throw new Error('이전 주문의 접수 결과부터 확인해 주세요.');
        voiceCartRef.current = [];
        setCart([]);
        setVoiceSelection(null);
        setOptionQuantities({});
        if (action === 'reset_order') {
          buyerRef.current = null;
          setBuyer(null);
          setOrderModal({ isOpen: false, name: '' });
          navigateVoiceScreen('buyer', true);
        } else navigateVoiceScreen('cart');
      },
    },
    onStart: () => {
      setIsIdle(false);
      if (!buyerRef.current && !voiceCartRef.current.length) setIsBuyerPick(true);
    },
    onCustomerSearch: (query) => {
      setIsBuyerPick(true);
      setOrderModal({ isOpen: false, name: query });
      setSelectingProduct(null);
      setIsReviewOpen(false);
      setIsCartOpen(false);
    },
    onCustomer: (customer) => {
      const info = { customerName: customer.NAME.trim(), erpCustomerCode: String(customer.CODE) };
      buyerRef.current = info;
      setBuyer(info);
      setIsBuyerPick(false);
      setOrderModal({ isOpen: false, name: '' });
    },
    getCheckout: () => ({ buyer: buyerRef.current, cart: voiceCartRef.current,
      completedOrder: completedOrderRef.current ? { orderNumber: String(completedOrderRef.current.order.id),
        customerName: completedOrderRef.current.customerName } : null }),
    onSubmit: submitOrder,
    onAdd: addVoiceCartItem,
    onQuantity: setVoiceCartQuantity,
    onSearch: (query, found) => {
      handleSearchChange(query);
      setVoiceSearchResults(found);
      setIsBuyerPick(false);
      setOrderModal(prev => ({ ...prev, isOpen: false }));
      setSelectingProduct(null);
      setVoiceSelection(null);
      setIsCartOpen(false);
      setIsReviewOpen(false);
    },
    onProduct: (product) => {
      setIsBuyerPick(false);
      setSelectingProduct(product);
      setIsCartOpen(false);
      setIsReviewOpen(false);
    },
    onSelect: (product, option, quantity) => {
      setIsBuyerPick(false);
      voiceOptionSelections(product, option.optionId);
      setVoiceSelection({ productId: String(product.id), optionId: option.optionId, quantity, requestId: createRequestId() });
      setSelectingProduct(product);
      setIsCartOpen(false);
      setIsReviewOpen(false);
    },
    onReview: () => {
      if (!voiceCartRef.current.length) return;
      setSelectingProduct(null);
      setIsCartOpen(false);
      setIsReviewOpen(true);
    },
    getScreen: () => ({
      buyer: buyerRef.current,
      screen: (!isMobile && isIdle) ? 'welcome' : checkoutStage || (isCartOpen ? 'cart' : selectingProduct ? 'product' : 'products'),
      query: searchQuery,
      totalProducts: displayedProducts.length,
      activeCategory: { main: activeMainCat, sub: activeSubCat },
      products: displayedProducts.slice(0, 12).map((p, index) => ({ position: index + 1, productId: String(p.id), name: p.name })),
      selectedProduct: selectingProduct ? { productId: String(selectingProduct.id), name: selectingProduct.name,
        ...(selectionStateRef.current?.productId === String(selectingProduct.id) ? selectionStateRef.current : {}) } : null,
    }),
  });

  const showCheckout = !isMobile && checkoutStage != null;

  // 키오스크·PC 는 상세를 팝업이 아니라 화면 전환으로 연다.
  // 목록 자리를 상세가 차지하고, 오른쪽 장바구니 레일은 그대로 남는다.
  // (팝업이 뒤 화면을 덮던 시절에는 팝업 안에 장바구니를 하나 더 둬야 했다.)
  const showDetail = !isMobile && selectingProduct != null;
  const cartItemCount = cart.reduce((sum, item) => sum + (item.quantity || 1), 0);

  return (
    <div
      className={`kiosk-container${showCheckout ? ' is-checkout' : ''}`}
      ref={kioskContainerRef}
      style={cartWidth != null ? { '--kiosk-cart-width': `${cartWidth}px` } : undefined}
    >
      {!showDetail && !showCheckout && (
        <div className="nav-wrapper">
          <CategoryNav
            mainCategories={mainCategories}
            subCategories={subCategories}
            activeMainCat={activeMainCat}
            activeSubCat={activeSubCat}
            onMainCatChange={handleMainCatChange}
            onSubCatChange={handleSubCatChange}
            searchQuery={searchQuery}
            onSearchChange={handleSearchChange}
            onGoHome={handleGoHome}
            voiceControl={isMobile ? voice : null}
            cartCount={cartItemCount}
            onOpenCart={() => setIsCartOpen(true)}
          />
        </div>
      )}

      <div className="content-area">
        {showCheckout ? renderCheckout('screen') : showDetail ? (
          <ProductDetailView
            product={selectingProduct}
            voiceSelection={voiceSelection}
            voiceImageRequest={voiceImageRequest}
            onSelectionChange={reportSelection}
            cartItems={cart}
            products={products}
            onSelectProduct={openRecommendedProduct}
            quantities={optionQuantities}
            onUpdateQty={updateQty}
            onConfirm={confirmAddToCart}
            onCancel={() => setSelectingProduct(null)}
          />
        ) : (<>
        <div className="mobile-result-summary" aria-live="polite">
          <strong>{isSearching ? `‘${searchQuery.trim()}’ 검색` : '상품'}</strong>
          <span>{displayedProducts.length.toLocaleString('ko-KR')}개</span>
        </div>
        <main
          className="kiosk-main"
          onScroll={handleScroll}
          ref={restoreListScroll}
        >
          {showingSimilar && (
            <div role="status" style={{ gridColumn: '1/-1', padding: '16px 20px', background: '#fff3e8', borderRadius: '12px', color: '#663c15' }}>
              {aiSuggestedProducts.length > 0
                ? '검색 결과가 없어 AI 추천·유사 상품을 보여드립니다. 상품명과 규격을 확인해 주세요.'
                : '검색 결과가 없어 이름이 비슷한 상품을 보여드립니다. 상품명과 규격을 확인해 주세요.'}
            </div>
          )}
          {aiSuggestLoading && isSearching && filteredProducts.length === 0 && !showingSimilar && (
            <div role="status" style={{ textAlign: 'center', gridColumn: '1/-1', padding: '20px', color: '#667085' }}>
              비슷한 상품을 찾는 중…
            </div>
          )}
          {displayedProducts.map((product) => (
            <div key={product.id}>
              <ProductCard
                product={product}
                onOpenDetail={handleAddToCartClick}
              />
            </div>
          ))}
          {isRefreshing && (
            <div style={{ textAlign: 'center', gridColumn: '1/-1', padding: '20px', color: '#667085' }}>
              불러오는 중...
            </div>
          )}
          {displayedProducts.length === 0 && !isRefreshing && (
            <div className="empty-cart-message" style={{ textAlign: 'center', gridColumn: '1/-1', padding: '50px' }}>
              검색 결과가 없습니다.
            </div>
          )}
        </main>
        </>)}
      </div>

      {/* 큰 화면(키오스크·PC)용 오른쪽 장바구니 레일.
          주문 마무리 중에는 숨긴다: 레일의 "주문하기"를 "이대로 주문하기" 대신 누르는 손님이 많았다. */}
      {!showCheckout && <CartBar
        items={cart}
        onRemove={removeFromCart}
        onQuantityChange={updateCartQuantity}
        onCheckout={handleCheckout}
        onClear={clearCart}
        voiceControl={voice}
        onResizeStart={handleCartResizeStart}
        onSelectProduct={openProductFromCart}
      />}

      {/* Floating Cart Button (작은 화면 전용) */}
      <button type="button" className="floating-cart-btn" onClick={() => setIsCartOpen(true)} aria-label={`장바구니 열기, 총 ${cartItemCount}개`}>
        <span className="cart-icon">🛒</span>
        <span className="cart-label">장바구니</span>
        <span className="cart-count">{cartItemCount}</span>
      </button>

      {/* Cart Modal */}
      {isCartOpen && (
        <div className="modal-overlay" onClick={() => setIsCartOpen(false)}>
          <div className="cart-modal-content" onClick={(e) => e.stopPropagation()}>
            <Cart
              items={cart}
              voiceControl={voice}
              onRemove={removeFromCart}
              onQuantityChange={updateCartQuantity}
              onCheckout={handleCheckout}
              onClear={clearCart}
              onSelectProduct={openProductFromCart}
            />
            <button className="modal-close-btn" onClick={() => setIsCartOpen(false)}>×</button>
          </div>
        </div>
      )}



      {/* 폰은 기존대로 팝업으로 띄운다. 키오스크·PC 는 위 content-area 안에서 화면이 바뀐다. */}
      {isMobile && renderCheckout('modal')}

      {/* 폰과 키오스크는 화면을 아예 따로 쓴다. 규격·수량·가격 규칙만
          useProductSelection 으로 공유하므로 계산이 갈라질 일은 없다.
          키오스크·PC 의 상세는 위 content-area 안에서 목록을 대신한다. */}
      {isMobile && selectingProduct && (
        <ProductPageMobile
          product={selectingProduct}
          voiceSelection={voiceSelection}
          voiceImageRequest={voiceImageRequest}
          onSelectionChange={reportSelection}
          cartItems={cart}
          products={products}
          onSelectProduct={openRecommendedProduct}
          onConfirm={confirmAddToCart}
          onCancel={() => setSelectingProduct(null)}
          onOpenCart={() => {
            setSelectingProduct(null);
            setIsCartOpen(true);
          }}
        />
      )}

      {!isMobile && !isIdle && isIdleWarning && (
        <IdleWarning onExtend={() => setIsIdleWarning(false)} onTimeout={() => resetRef.current()} />
      )}

      {!isMobile && isIdle && <AttractScreen voiceControl={voice} onStart={() => { setIsIdle(false); setIsBuyerPick(true); }} />}

      {cartToast && (
        <div
          key={cartToast.key}
          className="cart-added-toast"
          role="status"
          aria-live="polite"
        >
          <span className="cart-added-toast-icon" aria-hidden="true">✓</span>
          <span className="cart-added-toast-copy">
            <strong>장바구니에 담았어요</strong>
            <span>{cartToast.productName} · {cartToast.quantity.toLocaleString('ko-KR')}개</span>
          </span>
        </div>
      )}
    </div>
  );
}
const ProtectedRoute = ({ children, isAuthenticated }) => {
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return children;
};



export default App;
