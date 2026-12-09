export const EMPTY_VOICE_INPUT = Object.freeze({ level: 0, devices: [], deviceId: '', label: '', warning: '', heard: '', changing: false });

/** Audio meters update only the small call controls, not the entire product catalog. */
export class VoiceInputStatus {
    constructor() { this.value = EMPTY_VOICE_INPUT; this.listeners = new Set(); }
    getSnapshot = () => this.value;
    subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
    update = patch => {
        this.value = { ...this.value, ...patch };
        this.listeners.forEach(listener => listener());
    };
    reset = () => { this.value = EMPTY_VOICE_INPUT; this.listeners.forEach(listener => listener()); };
}

export function pcm16Level(buffer) {
    const samples = new DataView(buffer);
    if (!samples.byteLength) return 0;
    let sum = 0;
    const length = Math.floor(samples.byteLength / 2);
    for (let i = 0; i < length; i++) { const sample = samples.getInt16(i * 2, true) / 32768; sum += sample * sample; }
    return Math.sqrt(sum / length);
}

export function microphoneWarning({ now, startedAt, lastFrameAt, lastSignalAt, muted, ended, audioState }) {
    if (ended) return '마이크 연결이 끊겼습니다. 다른 마이크를 선택해 주세요.';
    if (muted) return '마이크 입력이 일시 중지됐습니다. 기기의 음소거 상태를 확인해 주세요.';
    if (audioState !== 'running') return '음성 처리가 멈췄습니다. 아래 입력 다시 연결을 눌러 주세요.';
    if (now - startedAt < 7000) return '';
    if (now - lastFrameAt > 3000) return '마이크 소리를 처리하지 못하고 있습니다. 입력 다시 연결을 눌러 주세요.';
    if (now - lastSignalAt > 7000) return '마이크에 소리가 들어오지 않습니다. 마이크를 바꾸거나 기기의 입력 음소거를 확인해 주세요.';
    return '';
}

/** Suppresses idle shop noise from streaming while keeping leading syllables and trailing silence intact. */
export class SpeechGate {
    constructor({ threshold = 0.004, hangoverMs = 1200, preRollChunks = 3 } = {}) {
        Object.assign(this, { threshold, hangoverMs, preRollChunks });
        this.open = false;
        this.lastSpeechAt = 0;
        this.preRoll = [];
    }

    push(chunk, rms, now) {
        if (rms >= this.threshold) {
            this.lastSpeechAt = now;
            if (!this.open) {
                this.open = true;
                const chunks = [...this.preRoll, chunk];
                this.preRoll = [];
                return { chunks, endStream: false };
            }
            return { chunks: [chunk], endStream: false };
        }
        if (this.open) {
            if (now - this.lastSpeechAt <= this.hangoverMs) {
                return { chunks: [chunk], endStream: false };
            }
            this.open = false;
            this.preRoll = this.preRollChunks > 0 ? [chunk] : [];
            return { chunks: [], endStream: true };
        }
        if (this.preRollChunks > 0) {
            this.preRoll.push(chunk);
            if (this.preRoll.length > this.preRollChunks) this.preRoll.shift();
        }
        return { chunks: [], endStream: false };
    }

    close() {
        const wasOpen = this.open;
        this.open = false;
        this.preRoll = [];
        return wasOpen;
    }
}

/** Wraps little-endian signed 16-bit mono PCM chunks in a RIFF/WAVE container and encodes as base64. */
export function encodePcm16WavBase64(chunks, sampleRate = 16000) {
    const pcmBytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const buffer = new ArrayBuffer(44 + pcmBytes);
    const view = new DataView(buffer);
    const writeAscii = (offset, text) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    writeAscii(0, 'RIFF');
    view.setUint32(4, 36 + pcmBytes, true);
    writeAscii(8, 'WAVE');
    writeAscii(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeAscii(36, 'data');
    view.setUint32(40, pcmBytes, true);
    const bytes = new Uint8Array(buffer);
    let offset = 44;
    for (const chunk of chunks) {
        bytes.set(new Uint8Array(chunk), offset);
        offset += chunk.byteLength;
    }
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
}
