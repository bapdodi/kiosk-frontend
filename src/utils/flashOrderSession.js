import { pcm16Level, microphoneWarning, SpeechGate, encodePcm16WavBase64 } from './voiceInputStatus.js';
import { shouldSilenceVoiceTool } from './voiceNavigation.js';

/** Turn-based voice session powered by gemini-3.8-flash and browser Korean TTS. */
export class FlashOrderSession {
    constructor({ onState, onTranscript, onTool, onError, onTurnComplete, onFinish, onInputStatus }) {
        Object.assign(this, { onState, onTranscript, onTool, onError, onTurnComplete, onFinish, onInputStatus });
        this.closed = false;
        this.muted = false;
        this.speaking = false;
        this.logged = false;
        this.ignoreMicUntil = 0;
        this.contents = [];
        this.utteranceChunks = [];
        this.turnQueue = Promise.resolve();
        this.speechGate = new SpeechGate({ threshold: 0.004, hangoverMs: 900, preRollChunks: 3 });
        this.sessionLog = {
            customerName: '',
            status: 'connecting',
            transcript: [],
            tools: [],
            errorMessage: null,
            orderId: null,
        };
    }

    recordTranscript(role, text) {
        if (!text) return;
        const roleLabel = role === 'user' ? '손님' : 'AI';
        const last = this.sessionLog.transcript[this.sessionLog.transcript.length - 1];
        if (last && last.startsWith(`[${roleLabel}]`)) {
            this.sessionLog.transcript[this.sessionLog.transcript.length - 1] = `${last} ${text}`;
        } else {
            this.sessionLog.transcript.push(`[${roleLabel}] ${text}`);
        }
    }

    recordTool(name, args, result) {
        this.sessionLog.tools.push(`${name}(${JSON.stringify(args || {})}) → ${JSON.stringify(result || {})}`);
        if (result?.name) this.sessionLog.customerName = result.name;
        if (result?.customerName) this.sessionLog.customerName = result.customerName;
        if (result?.orderNumber) {
            this.sessionLog.orderId = Number(result.orderNumber) || null;
            this.sessionLog.status = 'ordered';
        }
    }

    flushLog() {
        if (this.logged) return;
        this.logged = true;
        try {
            const payload = {
                customerName: this.sessionLog.customerName || null,
                status: this.sessionLog.status,
                transcript: this.sessionLog.transcript.join('\n'),
                tools: this.sessionLog.tools.join('\n'),
                errorMessage: this.sessionLog.errorMessage,
                orderId: this.sessionLog.orderId,
            };
            fetch('/api/order-voice/log', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                keepalive: true,
            }).catch(() => {});
        } catch { /* ignore logging errors */ }
    }

    async start() {
        try {
            if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
                throw new Error('음성 주문은 HTTPS 또는 localhost에서 사용할 수 있습니다.');
            }
            this.onState('connecting');
            try {
                this.audio = new AudioContext({ sampleRate: 16000 });
            } catch {
                this.audio = new AudioContext();
            }
            await this.audio.resume();
            let preferred = '';
            try { preferred = localStorage.getItem('kioskVoiceInputDevice') || ''; } catch { /* storage unavailable */ }
            const stream = await navigator.mediaDevices.getUserMedia({ audio: {
                ...(preferred ? { deviceId: { ideal: preferred } } : {}),
                echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1,
            } });
            this.stream = stream;
            if (this.closed) return this.close();
            const res = await fetch('/api/order-voice/flash-session', {
                method: 'POST',
                signal: (this.abort = new AbortController()).signal,
            });
            const session = await res.json().catch(() => ({}));
            if (!res.ok) {
                if (res.status === 404) throw new Error('서버가 업데이트 중입니다. 잠시 후 다시 시도하거나 실시간 Live를 이용해 주세요.');
                throw new Error(session.error || 'AI 주문을 시작하지 못했습니다.');
            }
            this.sessionId = session.sessionId;
            if (this.closed) return;
            await this.audio.resume();
            await this.audio.audioWorklet.addModule('/voice-capture.worklet.js');
            if (this.closed) return;

            this.capture = new AudioWorkletNode(this.audio, 'voice-capture');
            this.capture.onprocessorerror = () => this.fail('마이크 음성 처리에 문제가 생겼습니다. 통화를 다시 시작해 주세요.');
            this.input = this.audio.createMediaStreamSource(stream);
            this.silence = this.audio.createGain();
            this.silence.gain.value = 0;
            this.input.connect(this.capture).connect(this.silence).connect(this.audio.destination);
            this.capture.port.onmessage = ({ data }) => {
                if (this.closed || this.muted || this.finishWhenTurnEnds) return;
                const now = performance.now();
                this.lastFrameAt = now;
                const rms = pcm16Level(data);
                if (rms > 0.002) this.lastSignalAt = now;
                if (!this.lastMeterAt || now - this.lastMeterAt >= 250) {
                    this.lastMeterAt = now;
                    this.onInputStatus?.({ level: this.speaking ? 0 : Math.min(1, Math.sqrt(rms) * 3), warning: this.inputWarning(now) });
                }
                if (this.speaking || now < this.ignoreMicUntil) return;
                const { chunks, endStream } = this.speechGate.push(data, rms, now);
                if (chunks.length) this.utteranceChunks.push(...chunks);
                if (endStream) this.flushUtterance();
            };
            this.deadline = setTimeout(() => this.fail('AI 대화 시간이 끝났습니다. 주문 내역을 확인하거나 다시 시작해 주세요.'),
                Math.max(1000, new Date(session.expiresAt).getTime() - Date.now()));
            this.startedAt = this.lastFrameAt = this.lastSignalAt = performance.now();
            await this.describeMicrophone();
            if (this.closed) return;
            this.healthCheck = setInterval(() => {
                if (!this.closed && !this.finishWhenTurnEnds) this.onInputStatus?.({ warning: this.inputWarning(performance.now()) });
            }, 1000);
            this.deviceChange = () => this.describeMicrophone();
            navigator.mediaDevices.addEventListener?.('devicechange', this.deviceChange);
            this.sessionLog.status = 'listening';
            this.onState('listening');
            this.enqueueTurn({
                text: 'AI 음성 주문을 시작합니다. get_screen으로 상호를 확인해 없으면 "상호 말씀해 주세요."라고만 묻고, 이미 상호가 있으면 아무 말도 하지 말고 기다리세요.',
            });
        } catch (error) {
            if (!this.closed) this.fail(error.name === 'NotAllowedError'
                ? '마이크 사용을 허용한 뒤 다시 시작해 주세요.'
                : error.name === 'NotFoundError' ? '사용 가능한 마이크가 없습니다. 마이크를 연결하고 다시 시작해 주세요.'
                : error.name === 'NotReadableError' ? '다른 프로그램이 마이크를 사용 중이거나 기기에서 입력을 차단했습니다. 마이크 설정을 확인해 주세요.'
                : (error.message || 'AI에 연결하지 못했습니다.'));
        }
    }

    inputWarning(now) {
        if (this.deviceWarning) return this.deviceWarning;
        const track = this.stream?.getAudioTracks()[0];
        return microphoneWarning({ now, startedAt: this.startedAt, lastFrameAt: this.lastFrameAt,
            lastSignalAt: this.lastSignalAt, muted: track?.muted, ended: !track || track.readyState === 'ended', audioState: this.audio?.state });
    }

    async describeMicrophone() {
        if (this.closed) return;
        let devices = [];
        try { devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput')
            .map(d => ({ deviceId: d.deviceId, label: d.label || '마이크' })); } catch { /* optional device labels */ }
        if (this.closed) return;
        const track = this.stream?.getAudioTracks()[0];
        this.onInputStatus?.({ devices, deviceId: track?.getSettings().deviceId || '', label: track?.label || '기본 마이크' });
    }

    async switchMicrophone(deviceId) {
        if (this.closed || this.finishWhenTurnEnds) return;
        const request = (this.inputRequest || 0) + 1;
        this.inputRequest = request;
        this.deviceWarning = '';
        this.onInputStatus?.({ changing: true, warning: '' });
        let next;
        try {
            await this.audio.resume();
            next = await navigator.mediaDevices.getUserMedia({ audio: {
                ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
                echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1,
            } });
            if (this.closed || request !== this.inputRequest) { next.getTracks().forEach(t => t.stop()); return; }
            const source = this.audio.createMediaStreamSource(next);
            source.connect(this.capture);
            this.input.disconnect();
            const previous = this.stream;
            this.stream = next;
            this.input = source;
            previous.getTracks().forEach(t => t.stop());
            this.startedAt = this.lastFrameAt = this.lastSignalAt = performance.now();
            try {
                if (deviceId) localStorage.setItem('kioskVoiceInputDevice', deviceId);
                else localStorage.removeItem('kioskVoiceInputDevice');
            } catch { /* storage unavailable */ }
            this.onInputStatus?.({ changing: false, level: 0, warning: '' });
            await this.describeMicrophone();
        } catch {
            next?.getTracks().forEach(t => t.stop());
            if (!this.closed && request === this.inputRequest) {
                this.deviceWarning = '선택한 마이크를 열지 못했습니다. 연결 상태와 Chrome 마이크 권한을 확인해 주세요.';
                this.onInputStatus?.({ changing: false, warning: this.deviceWarning });
            }
        }
    }

    finishUtterance() {
        if (this.closed || this.finishWhenTurnEnds) return;
        this.audio?.resume().catch(() => {});
        if (this.speaking) {
            window.speechSynthesis?.cancel();
            this.speaking = false;
            this.ignoreMicUntil = 0;
            return;
        }
        this.speechGate.close();
        this.flushUtterance();
    }

    flushUtterance() {
        if (this.closed || this.utteranceChunks.length < 2) {
            this.utteranceChunks = [];
            return;
        }
        const chunks = this.utteranceChunks;
        this.utteranceChunks = [];
        const audioBase64 = encodePcm16WavBase64(chunks, 16000);
        this.enqueueTurn({ audioBase64, audioMimeType: 'audio/wav' });
    }

    sendText(text) {
        if (!this.closed && text) this.enqueueTurn({ text });
    }

    setMuted(muted) {
        this.muted = muted;
        this.stream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
        if (muted && this.speechGate.close()) this.flushUtterance();
    }

    enqueueTurn(payload) {
        this.turnQueue = this.turnQueue
            .then(() => this.processTurn(payload))
            .catch(error => {
                if (!this.closed) this.fail(error?.message || 'AI 응답을 처리하지 못했습니다. 주문 화면을 확인해 주세요.');
            });
    }

    async postTurn(body) {
        const res = await fetch('/api/order-voice/turn', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: this.abort?.signal,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'AI 응답을 처리하지 못했습니다.');
        return data;
    }

    async processTurn(payload) {
        if (this.closed) return;
        let data = await this.postTurn({ sessionId: this.sessionId, contents: this.contents, ...payload });
        if (this.closed || data.ignored) return;

        if (data.transcript) {
            this.recordTranscript('user', data.transcript);
            this.onTranscript('user', data.transcript, true);
        }
        if (Array.isArray(data.contents)) this.contents = data.contents;

        for (let hop = 0; hop < 6 && data.functionCalls?.length; hop++) {
            const responseParts = [];
            for (const call of data.functionCalls) {
                if (this.closed) return;
                const args = call.args || {};
                let result;
                try {
                    result = await this.onTool(call.name, args);
                } catch (error) {
                    result = { error: error?.message || '도구 실행 오류' };
                }
                this.recordTool(call.name, args, result);
                if (result?.submitted === true || result?.endCall === true) {
                    this.beginCompletion();
                }
                const responseResult = shouldSilenceVoiceTool(call.name, args, result)
                    ? { ...result, instruction: '단순 조작이 끝났습니다. 손님이 질문을 함께 하지 않았으면 아무 말도 출력하지 말고 빈 응답으로 마치세요.' }
                    : result;
                responseParts.push({
                    functionResponse: {
                        name: call.name,
                        response: { result: responseResult },
                    },
                });
            }
            if (this.closed) return;
            this.contents = [...this.contents, { role: 'user', parts: responseParts }];
            data = await this.postTurn({ sessionId: this.sessionId, contents: this.contents });
            if (this.closed) return;
            if (Array.isArray(data.contents)) this.contents = data.contents;
        }

        const reply = (data.text || '').trim();
        if (reply) {
            this.recordTranscript('model', reply);
            this.onTranscript('model', reply, true);
            await this.speak(reply);
        }
        if (this.closed) return;
        this.onTurnComplete?.();
        if (this.finishWhenTurnEnds) this.finish();
    }

    speak(text) {
        if (this.closed || !text || typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
            return Promise.resolve();
        }
        return new Promise(resolve => {
            const synth = window.speechSynthesis;
            synth.cancel();
            const utterance = new SpeechSynthesisUtterance(text);
            utterance.lang = 'ko-KR';
            utterance.rate = 1.08;
            const voices = synth.getVoices?.() || [];
            const koreanVoice = voices.find(v => v.lang?.toLowerCase().startsWith('ko'));
            if (koreanVoice) utterance.voice = koreanVoice;

            let settled = false;
            const finishSpeak = () => {
                if (settled) return;
                settled = true;
                clearTimeout(fallbackTimer);
                this.speaking = false;
                this.ignoreMicUntil = performance.now() + 200;
                resolve();
            };
            const maxWaitMs = voices.length ? Math.min(15000, Math.max(2500, text.length * 160)) : 250;
            const fallbackTimer = setTimeout(finishSpeak, maxWaitMs);
            utterance.onend = finishSpeak;
            utterance.onerror = finishSpeak;
            this.speaking = true;
            this.speechGate.close();
            this.utteranceChunks = [];
            synth.speak(utterance);
        });
    }

    beginCompletion() {
        if (this.finishWhenTurnEnds) return;
        this.finishWhenTurnEnds = true;
        clearInterval(this.healthCheck);
        this.onInputStatus?.({ level: 0, warning: '' });
        this.stream?.getTracks().forEach(track => track.stop());
        this.capture?.disconnect();
        this.onState('finishing');
        this.finishTimeout = setTimeout(() => this.finish(), 20000);
    }

    completeOrder(result) {
        if (this.closed) return;
        this.sessionLog.status = 'ordered';
        if (result?.orderNumber) this.sessionLog.orderId = Number(result.orderNumber) || null;
        if (result?.customerName) this.sessionLog.customerName = result.customerName;
        this.beginCompletion();
        this.enqueueTurn({
            text: `실제 서버 접수가 완료되었습니다. 서버 결과: ${JSON.stringify(result)}. 군더더기 없이 "주문 완료했습니다."라고만 짧게 말하세요.`,
        });
    }

    finish() {
        if (this.closed) return;
        if (this.sessionLog.status !== 'ordered') this.sessionLog.status = 'completed';
        this.flushLog();
        this.close();
        this.onState('idle');
        this.onFinish?.();
    }

    fail(message) {
        if (this.closed) return;
        console.error('[AI통화:Flash오류]', message);
        this.sessionLog.errorMessage = message;
        this.sessionLog.status = 'error';
        this.flushLog();
        this.close();
        this.onError(message);
        this.onState('error');
    }

    close() {
        this.flushLog();
        this.closed = true;
        this.speaking = false;
        clearTimeout(this.deadline);
        clearTimeout(this.finishTimeout);
        clearInterval(this.healthCheck);
        if (this.deviceChange) navigator.mediaDevices?.removeEventListener?.('devicechange', this.deviceChange);
        this.abort?.abort();
        try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
        this.stream?.getAudioTracks().forEach(track => track.stop());
        this.stream?.getTracks().forEach(track => track.stop());
        this.capture?.disconnect();
        if (this.capture) this.capture.port.onmessage = null;
        this.input?.disconnect();
        this.silence?.disconnect();
        if (this.audio?.state !== 'closed') this.audio?.close().catch(() => {});
    }
}
