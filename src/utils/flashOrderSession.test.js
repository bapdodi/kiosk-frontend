import test from 'node:test';
import assert from 'node:assert/strict';
import { FlashOrderSession } from './flashOrderSession.js';
import { VoiceCheckoutConfirmation } from './voiceCheckout.js';

test('FlashOrderSession skips ignored silence, suppresses silent UI tool speech, and enforces voice checkout confirmation', async () => {
    const originalWindow = globalThis.window;
    const originalFetch = globalThis.fetch;
    globalThis.window = {
        addEventListener() {},
        removeEventListener() {},
    };
    const turnCalls = [];
    const responses = [
        { transcript: '', ignored: true, text: '', functionCalls: [], contents: [] },
        {
            transcript: '배관 카테고리로 가줘',
            ignored: false,
            text: '',
            functionCalls: [{ id: 'c1', name: 'select_category', args: { mainCategoryId: '1' } }],
            contents: [{ role: 'user', parts: [{ text: '배관 카테고리로 가줘' }] }],
        },
        { transcript: '', ignored: false, text: '', functionCalls: [], contents: [{ role: 'model', parts: [] }] },
        {
            transcript: '네 주문해주세요',
            ignored: false,
            text: '',
            functionCalls: [{ id: 'c2', name: 'confirm_order', args: { reviewId: 'rev-1' } }],
            contents: [{ role: 'user', parts: [{ text: '네 주문해주세요' }] }],
        },
        { transcript: '', ignored: false, text: '주문 완료했습니다.', functionCalls: [], contents: [{ role: 'model', parts: [{ text: '주문 완료했습니다.' }] }] },
    ];
    globalThis.fetch = async (url, options) => {
        if (url === '/api/order-voice/turn') {
            turnCalls.push({ url, body: JSON.parse(options.body) });
            return { ok: true, json: async () => responses.shift() };
        }
        return { ok: true, json: async () => ({}) };
    };

    try {
        const confirmation = new VoiceCheckoutConfirmation();
        const buyer = { customerName: '동광설비', erpCustomerCode: '10' };
        const cart = [{ cartId: 1, erpCode: '101', name: '동 엘보', selectedOption: '15A', quantity: 2 }];
        const reviewId = confirmation.prepare(buyer, cart);
        confirmation.transcript('model', '주문 접수할까요?', true);
        confirmation.assistantFinished();
        assert.ok(reviewId);

        const spoken = [];
        let finished = false;
        const session = new FlashOrderSession({
            onState: () => {},
            onTranscript: (role, text, done) => {
                confirmation.transcript(role, text, done);
                if (role === 'model' && text) spoken.push(text);
            },
            onTool: async (name) => {
                if (name === 'select_category') return { screen: 'products', category: { main: 1, sub: null } };
                if (name === 'confirm_order') {
                    confirmation.confirm(reviewId, buyer, cart);
                    return { submitted: true, orderNumber: '42' };
                }
                return {};
            },
            onError: err => { throw new Error(err); },
            onTurnComplete: () => confirmation.assistantFinished(),
            onFinish: () => { finished = true; },
            onInputStatus: () => {},
        });
        session.sessionId = 'flash-test';

        await session.processTurn({ audioBase64: 'AAAA', audioMimeType: 'audio/wav' });
        assert.equal(spoken.length, 0);

        await session.processTurn({ audioBase64: 'BBBB', audioMimeType: 'audio/wav' });
        const silentToolResult = turnCalls[2].body.contents.at(-1).parts[0].functionResponse.response.result;
        assert.match(silentToolResult.instruction, /아무 말도 출력하지 말고/);
        assert.equal(spoken.length, 0);

        await session.processTurn({ audioBase64: 'CCCC', audioMimeType: 'audio/wav' });
        assert.deepEqual(spoken, ['주문 완료했습니다.']);
        assert.equal(finished, true);
    } finally {
        globalThis.window = originalWindow;
        globalThis.fetch = originalFetch;
    }
});
