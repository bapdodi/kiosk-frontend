const STORAGE_KEY = 'kiosk.easycheck.settings.v1';

export const DEFAULT_EASYCHECK_SETTINGS = {
    mode: 'websocket', // 'websocket' | 'http' | 'mock'
    endpoint: 'ws://127.0.0.1:8088',
    tid: '',
    timeoutMs: 60000,
    autoCompleteOrder: true,
};

export function loadEasyCheckSettings() {
    try {
        if (typeof localStorage === 'undefined') return { ...DEFAULT_EASYCHECK_SETTINGS };
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return { ...DEFAULT_EASYCHECK_SETTINGS };
        const parsed = JSON.parse(raw);
        return {
            ...DEFAULT_EASYCHECK_SETTINGS,
            ...parsed,
            timeoutMs: Number(parsed?.timeoutMs) > 0 ? Number(parsed.timeoutMs) : DEFAULT_EASYCHECK_SETTINGS.timeoutMs,
        };
    } catch {
        return { ...DEFAULT_EASYCHECK_SETTINGS };
    }
}

export function saveEasyCheckSettings(settings) {
    const merged = {
        ...DEFAULT_EASYCHECK_SETTINGS,
        ...settings,
        timeoutMs: Number(settings?.timeoutMs) > 0 ? Number(settings.timeoutMs) : DEFAULT_EASYCHECK_SETTINGS.timeoutMs,
    };
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
        }
    } catch {
        // Ignore storage quota / private mode errors
    }
    return merged;
}

export function normalizeInstallment(value) {
    const num = Number.parseInt(value ?? '0', 10);
    if (!Number.isFinite(num) || num <= 0) return '00';
    return String(Math.min(num, 36)).padStart(2, '0');
}

export function buildApprovalPayload({ amount, installment = '00', orderId }, settings = DEFAULT_EASYCHECK_SETTINGS) {
    const total = Math.round(Number(amount) || 0);
    return {
        type: 'APPROVAL',
        tranCode: 'D1',
        amount: total,
        vat: Math.round(total / 11),
        installment: normalizeInstallment(installment),
        tid: settings?.tid ? String(settings.tid).trim() : '',
        orderId: orderId != null ? String(orderId) : '',
    };
}

export function buildCancelPayload(
    { amount, approvalNo, approvalDate, installment = '00', tranSeq, orderId },
    settings = DEFAULT_EASYCHECK_SETTINGS
) {
    const total = Math.round(Number(amount) || 0);
    return {
        type: 'CANCEL',
        tranCode: 'D4',
        amount: total,
        vat: Math.round(total / 11),
        installment: normalizeInstallment(installment),
        approvalNo: approvalNo ? String(approvalNo).trim() : '',
        approvalDate: approvalDate ? String(approvalDate).trim() : '',
        tranSeq: tranSeq ? String(tranSeq).trim() : '',
        tid: settings?.tid ? String(settings.tid).trim() : '',
        orderId: orderId != null ? String(orderId) : '',
    };
}

/**
 * KICC 이지체크 웹 데몬(또는 브리지)의 다양한 응답 키를 공통 형식으로 정규화한다.
 */
export function parseEasyCheckResponse(raw, fallbackAmount = 0) {
    let data = raw;
    if (typeof raw === 'string') {
        try {
            data = JSON.parse(raw);
        } catch {
            throw new Error(`이지체크 응답을 해석할 수 없습니다: ${raw.slice(0, 120)}`);
        }
    }
    if (!data || typeof data !== 'object') {
        throw new Error('이지체크 응답이 비어 있습니다.');
    }

    const code = data.respCode ?? data.resCode ?? data.resultCode ?? data.code;
    const isCodeOk = code === '0000' || code === '00' || code === 0 || data.success === true;
    const approvalNo = String(data.approvalNo ?? data.authNo ?? data.approveNo ?? '').trim();

    if (!isCodeOk && !(code === undefined && approvalNo)) {
        const msg = data.respMsg ?? data.resMsg ?? data.resultMsg ?? data.message ?? data.error ?? '단말기 승인이 거절되었습니다.';
        throw new Error(code !== undefined ? `[${code}] ${msg}` : String(msg));
    }

    const paidAmount = Number(data.amount ?? data.totalAmount ?? fallbackAmount) || fallbackAmount;
    return {
        approvalNo,
        approvalDate: String(data.approvalDate ?? data.tranDate ?? data.authDate ?? '').trim() || formatCompactNow(),
        issuerName: String(data.issuerName ?? data.cardName ?? data.acqName ?? '').trim() || '신용카드',
        maskedCardNo: String(data.maskedCardNo ?? data.cardNo ?? '').trim(),
        installment: normalizeInstallment(data.installment ?? '00'),
        tid: String(data.tid ?? '').trim(),
        tranSeq: String(data.tranSeq ?? data.orgTranSeq ?? data.seqNo ?? '').trim(),
        paidAmount,
    };
}

function formatCompactNow() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${String(d.getFullYear()).slice(-2)}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function sendViaWebSocket(endpoint, payload, timeoutMs) {
    return new Promise((resolve, reject) => {
        if (typeof WebSocket === 'undefined') {
            reject(new Error('이 브라우저는 WebSocket을 지원하지 않습니다.'));
            return;
        }
        let settled = false;
        let ws;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try { ws?.close(); } catch { /* ignore */ }
            reject(new Error('단말기 응답 시간이 초과되었습니다. 단말기 상태를 확인해 주세요.'));
        }, timeoutMs);

        try {
            ws = new WebSocket(endpoint);
        } catch (err) {
            clearTimeout(timer);
            reject(new Error(`단말기 연결 실패 (${endpoint}): ${err.message}`));
            return;
        }

        ws.onopen = () => {
            try {
                ws.send(JSON.stringify(payload));
            } catch (err) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(new Error(`결제 요청 전송 실패: ${err.message}`));
            }
        };

        ws.onmessage = (event) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { ws.close(); } catch { /* ignore */ }
            resolve(event.data);
        };

        ws.onerror = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(new Error(`이지체크 데몬(${endpoint})에 연결할 수 없습니다. 윈도우 PC에서 데몬이 실행 중인지 확인해 주세요.`));
        };

        ws.onclose = (event) => {
            if (settled) {
                settled = true;
                clearTimeout(timer);
                reject(new Error(`단말기 연결이 종료되었습니다 (코드 ${event.code}).`));
            }
        };
    });
}

async function sendViaHttp(endpoint, payload, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal,
        });
        const text = await res.text();
        if (!res.ok) {
            throw new Error(`이지체크 데몬 오류 (${res.status}): ${text.slice(0, 120)}`);
        }
        return text;
    } catch (err) {
        if (err.name === 'AbortError') {
            throw new Error('단말기 응답 시간이 초과되었습니다.');
        }
        throw new Error(`이지체크 데몬(${endpoint}) 연결 실패: ${err.message}`);
    } finally {
        clearTimeout(timer);
    }
}

export async function testEasyCheckConnection(settings = loadEasyCheckSettings()) {
    if (settings.mode === 'mock') {
        return { ok: true, message: '테스트(가상승인) 모드입니다. 실제 단말기 없이 흐름을 검증할 수 있습니다.' };
    }
    if (settings.mode === 'websocket') {
        if (typeof WebSocket === 'undefined') {
            throw new Error('WebSocket을 지원하지 않는 환경입니다.');
        }
        await new Promise((resolve, reject) => {
            let done = false;
            const ws = new WebSocket(settings.endpoint);
            const timer = setTimeout(() => {
                if (done) return;
                done = true;
                try { ws.close(); } catch { /* ignore */ }
                reject(new Error(`연결 시간 초과: ${settings.endpoint}`));
            }, 4000);
            ws.onopen = () => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                try { ws.close(); } catch { /* ignore */ }
                resolve();
            };
            ws.onerror = () => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                reject(new Error(`연결 실패: ${settings.endpoint} 에서 이지체크 데몬이 응답하지 않습니다.`));
            };
        });
        return { ok: true, message: `연결 성공 (${settings.endpoint})` };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
        await fetch(settings.endpoint, { method: 'OPTIONS', signal: controller.signal });
        return { ok: true, message: `HTTP 엔드포인트 응답 확인 (${settings.endpoint})` };
    } catch (err) {
        throw new Error(`연결 실패 (${settings.endpoint}): ${err.message}`);
    } finally {
        clearTimeout(timer);
    }
}

export async function requestEasyCheckApproval({ amount, installment = '00', orderId }, settings = loadEasyCheckSettings()) {
    const payload = buildApprovalPayload({ amount, installment, orderId }, settings);
    if (payload.amount <= 0) {
        throw new Error('결제 금액이 0원 이하입니다.');
    }

    if (settings.mode === 'mock') {
        await new Promise((r) => setTimeout(r, 700));
        return parseEasyCheckResponse({
            respCode: '0000',
            approvalNo: String(Math.floor(10000000 + Math.random() * 89999999)),
            approvalDate: formatCompactNow(),
            issuerName: '테스트카드(가상)',
            maskedCardNo: '5409-26**-****-1234',
            installment: payload.installment,
            tid: payload.tid || 'TEST_TID_01',
            tranSeq: `MOCK-${Date.now()}`,
            amount: payload.amount,
        }, payload.amount);
    }

    const raw = settings.mode === 'http'
        ? await sendViaHttp(settings.endpoint, payload, settings.timeoutMs)
        : await sendViaWebSocket(settings.endpoint, payload, settings.timeoutMs);
    return parseEasyCheckResponse(raw, payload.amount);
}

export async function requestEasyCheckCancel(
    { amount, approvalNo, approvalDate, installment = '00', tranSeq, orderId },
    settings = loadEasyCheckSettings()
) {
    const payload = buildCancelPayload({ amount, approvalNo, approvalDate, installment, tranSeq, orderId }, settings);

    if (settings.mode === 'mock') {
        await new Promise((r) => setTimeout(r, 500));
        return parseEasyCheckResponse({
            respCode: '0000',
            approvalNo: payload.approvalNo || '00000000',
            approvalDate: formatCompactNow(),
            issuerName: '테스트카드(취소)',
            tranSeq: `CANCEL-${Date.now()}`,
            amount: payload.amount,
        }, payload.amount);
    }

    const raw = settings.mode === 'http'
        ? await sendViaHttp(settings.endpoint, payload, settings.timeoutMs)
        : await sendViaWebSocket(settings.endpoint, payload, settings.timeoutMs);
    return parseEasyCheckResponse(raw, payload.amount);
}
