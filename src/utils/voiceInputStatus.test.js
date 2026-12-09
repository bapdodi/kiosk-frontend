import test from 'node:test';
import assert from 'node:assert/strict';
import { pcm16Level, microphoneWarning, VoiceInputStatus, EMPTY_VOICE_INPUT, SpeechGate, encodePcm16WavBase64 } from './voiceInputStatus.js';

test('measures real signed little-endian PCM and silence without confusing transmitted frames with speech', () => {
    assert.equal(pcm16Level(new ArrayBuffer(3200)), 0);
    const data = new ArrayBuffer(8), view = new DataView(data);
    [16384, -16384, 16384, -16384].forEach((n, i) => view.setInt16(i * 2, n, true));
    assert.equal(pcm16Level(data), 0.5);
});

test('distinguishes absent microphone input, stalled capture, muted track, suspended audio and actual signal', () => {
    const healthy = { now: 12000, startedAt: 0, lastFrameAt: 11900, lastSignalAt: 11900, audioState: 'running', muted: false, ended: false };
    assert.equal(microphoneWarning(healthy), '');
    assert.match(microphoneWarning({ ...healthy, lastSignalAt: 0 }), /소리가 들어오지/);
    assert.match(microphoneWarning({ ...healthy, lastFrameAt: 0 }), /처리하지 못/);
    assert.match(microphoneWarning({ ...healthy, muted: true }), /일시 중지/);
    assert.match(microphoneWarning({ ...healthy, ended: true }), /연결이 끊/);
    assert.match(microphoneWarning({ ...healthy, audioState: 'suspended' }), /음성 처리가 멈/);
    assert.equal(microphoneWarning({ ...healthy, now: 100, lastSignalAt: 0 }), '');
});

test('input updates notify only subscribed call controls, preserve device info and clear on hangup', () => {
    const input = new VoiceInputStatus();let notifications = 0;
    const unsubscribe = input.subscribe(() => notifications++);
    input.update({ label: 'USB 마이크', deviceId: 'usb' });input.update({ level: 0.7 });
    assert.equal(input.getSnapshot().deviceId, 'usb');assert.equal(notifications, 2);
    input.reset();assert.equal(input.getSnapshot(), EMPTY_VOICE_INPUT);
    unsubscribe();input.update({ level: 0.1 });assert.equal(notifications, 3);
});

test('speech gate drops idle noise, preserves pre-roll and hangover, and ends stream after silence', () => {
    const gate = new SpeechGate({ threshold: 0.004, hangoverMs: 500, preRollChunks: 2 });
    assert.deepEqual(gate.push('q1', 0.001, 100), { chunks: [], endStream: false });
    assert.deepEqual(gate.push('q2', 0.001, 200), { chunks: [], endStream: false });
    assert.deepEqual(gate.push('q3', 0.001, 300), { chunks: [], endStream: false });
    assert.deepEqual(gate.push('s1', 0.02, 400), { chunks: ['q2', 'q3', 's1'], endStream: false });
    assert.deepEqual(gate.push('t1', 0.001, 700), { chunks: ['t1'], endStream: false });
    assert.deepEqual(gate.push('t2', 0.001, 1000), { chunks: [], endStream: true });
    assert.deepEqual(gate.push('q4', 0.001, 1100), { chunks: [], endStream: false });
    assert.equal(gate.close(), false);
});

test('encodes PCM16 chunks into a valid mono 16kHz RIFF/WAVE base64 payload', () => {
    const chunk = new ArrayBuffer(4);
    const view = new DataView(chunk);
    view.setInt16(0, 1000, true);
    view.setInt16(2, -1000, true);
    const decoded = Uint8Array.from(atob(encodePcm16WavBase64([chunk], 16000)), c => c.charCodeAt(0));
    const header = new DataView(decoded.buffer);
    assert.equal(String.fromCharCode(...decoded.slice(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...decoded.slice(8, 12)), 'WAVE');
    assert.equal(header.getUint32(24, true), 16000);
    assert.equal(header.getUint32(40, true), 4);
    assert.equal(header.getInt16(44, true), 1000);
    assert.equal(header.getInt16(46, true), -1000);
});
