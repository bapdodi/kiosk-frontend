import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildApprovalPayload,
    buildCancelPayload,
    normalizeInstallment,
    parseEasyCheckResponse,
    requestEasyCheckApproval,
    requestEasyCheckCancel,
} from './easycheck.js';

test('normalizeInstallment formats zero and positive months as two digits', () => {
    assert.equal(normalizeInstallment(0), '00');
    assert.equal(normalizeInstallment('0'), '00');
    assert.equal(normalizeInstallment('3'), '03');
    assert.equal(normalizeInstallment(12), '12');
    assert.equal(normalizeInstallment(99), '36');
});

test('buildApprovalPayload and buildCancelPayload compute VAT and tranCode', () => {
    const approval = buildApprovalPayload(
        { amount: 11000, installment: 3, orderId: 42 },
        { tid: '12345678' }
    );
    assert.deepEqual(approval, {
        type: 'APPROVAL',
        tranCode: 'D1',
        amount: 11000,
        vat: 1000,
        installment: '03',
        tid: '12345678',
        orderId: '42',
    });

    const cancel = buildCancelPayload(
        { amount: 11000, approvalNo: '12345678', approvalDate: '261220120000', tranSeq: 'SEQ1', orderId: 42 },
        { tid: '12345678' }
    );
    assert.equal(cancel.tranCode, 'D4');
    assert.equal(cancel.type, 'CANCEL');
    assert.equal(cancel.approvalNo, '12345678');
    assert.equal(cancel.tranSeq, 'SEQ1');
});

test('parseEasyCheckResponse normalizes KICC response and rejects error codes', () => {
    const ok = parseEasyCheckResponse(JSON.stringify({
        respCode: '0000',
        authNo: '87654321',
        tranDate: '261220153000',
        cardName: '신한카드',
        cardNo: '4518-****-****-1111',
        installment: '00',
        tid: 'TID001',
        orgTranSeq: 'TRAN99',
        amount: 55000,
    }));
    assert.equal(ok.approvalNo, '87654321');
    assert.equal(ok.issuerName, '신한카드');
    assert.equal(ok.maskedCardNo, '4518-****-****-1111');
    assert.equal(ok.tranSeq, 'TRAN99');
    assert.equal(ok.paidAmount, 55000);

    assert.throws(
        () => parseEasyCheckResponse({ respCode: '8001', respMsg: '한도초과' }),
        /\[8001\] 한도초과/
    );
});

test('mock mode approval and cancel succeed without a physical terminal', async () => {
    const approved = await requestEasyCheckApproval(
        { amount: 22000, installment: 0, orderId: 7 },
        { mode: 'mock', tid: 'T1' }
    );
    assert.equal(approved.paidAmount, 22000);
    assert.ok(approved.approvalNo.length >= 8);

    const cancelled = await requestEasyCheckCancel(
        { amount: 22000, approvalNo: approved.approvalNo, orderId: 7 },
        { mode: 'mock', tid: 'T1' }
    );
    assert.equal(cancelled.approvalNo, approved.approvalNo);
});
