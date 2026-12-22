// One Gemini Live Translate session that keeps itself connected.
//
// From the docs (live-translate and session-management, checked 2026-12-21):
// - sessions last up to 60 minutes; goAway arrives about 50 s before the cutoff
// - 120 s without audio closes the session with code 1008 and no warning
// - manual session resumption is not needed: open a new session instead
//
// Handoff: on goAway a new session opens while the old one keeps translating. The new one
// waits on standby, takes over at the next pause, and the old one finishes its last words.
//
// Silence costs as much as speech, so a silent mic first stops sending, then its session is
// closed ("asleep") until someone speaks into it again.

import {
  GEMINI_SAMPLE_RATE,
  HANDOFF_MAX_WAIT_MS,
  HANDOFF_QUIET_CHUNKS,
  HANDOFF_SAFETY_MS,
  MAX_BUFFERED_BYTES,
  MAX_QUEUED_CHUNKS,
  MODEL,
  PAUSE_AFTER_CHUNKS,
  REPLACE_SESSION_AFTER_AWAY_MS,
  RETRY_DELAYS_MS,
  SETUP_TIMEOUT_MS,
  SLEEP_AFTER_CHUNKS,
} from './config.js';
import { getConnectionUrl } from './credentials.js';
import { HandoffText } from './handoffText.js';

const NORMAL_CLOSE = 1000;
// Setup or key was rejected. Retrying the same thing cannot help.
const REFUSED_CODES = [1007, 1008];
// Account problems arrive as 1011, the same code as a passing server fault, so the reason
// text has to tell them apart. Seen 2026-12-21: "Your prepayment credits are depleted."
const ACCOUNT_PROBLEM = /credit|billing|quota/i;

function isRefusal({ code, reason }) {
  return REFUSED_CODES.includes(code) || ACCOUNT_PROBLEM.test(reason);
}

export function buildSetup(target) {
  return {
    setup: {
      model: `models/${MODEL}`,
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      generationConfig: {
        responseModalities: ['AUDIO'],
        translationConfig: { targetLanguageCode: target, echoTargetLanguage: false },
      },
    },
  };
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export class LiveSession {
  /**
   * @param {string} target translation language
   * @param {object} handlers
   * @param {(text: string) => void} handlers.onText newly translated words, in order
   * @param {(languageCode: string, text: string) => void} handlers.onHeard original words
   * @param {() => void} handlers.onTurnEnd the API marked the current speech as finished
   * @param {() => void} handlers.onStateChange `isReady` changed
   * @param {(reason: string) => void} handlers.onRefused Gemini rejected the key or setup
   * @param {(usage: object) => void} handlers.onUsage tokens used since the last report
   * @param {(target: string) => Promise<string>} getUrl address for one new session
   */
  constructor(target, handlers, getUrl = getConnectionUrl) {
    this.target = target;
    this.getUrl = getUrl;
    this.handlers = handlers;
    this.socket = null; // the session in use
    this.pendingSocket = null; // a new session that is not ready yet
    this.standbySocket = null; // a new session that is ready and waiting for a pause
    this.oldSocket = null; // finishing its last words after a handoff
    this.handoffDeadline = 0; // switch by this time, pause or not; 0 means at once
    this.quietChunks = 0;
    this.silentChunks = 0;
    this.isAsleep = false; // closed on purpose, because nobody is speaking
    this.isWaking = false; // reopening after that, with no trouble so far
    this.text = new HandoffText(handlers);
    this.queue = [];
    this.failedAttempts = 0;
    this.retryTimer = null;
    this.isStopped = true;
  }

  get isReady() {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  /** Nothing to worry the user about: connected, or deliberately not. */
  get isHealthy() {
    return this.isReady || this.isAsleep || this.isWaking;
  }

  start() {
    this.isStopped = false;
    this.isAsleep = false;
    this.isWaking = false;
    this.silentChunks = 0;
    this.failedAttempts = 0;
    this.handoffDeadline = 0;
    this.connect();
  }

  stop() {
    this.isStopped = true;
    this.closeAll();
  }

  /** Stop paying for a mic nobody is using. sendAudio() wakes it again. */
  sleep() {
    this.isAsleep = true;
    this.closeAll();
  }

  wake() {
    this.isAsleep = false;
    this.isWaking = true;
    this.failedAttempts = 0;
    this.handoffDeadline = 0;
    this.connect();
  }

  closeAll() {
    clearTimeout(this.retryTimer);
    this.queue = [];
    const sockets = [this.socket, this.pendingSocket, this.standbySocket];
    this.socket = null;
    this.pendingSocket = null;
    this.standbySocket = null;
    for (const socket of sockets) socket?.close(NORMAL_CLOSE);
    this.text.finish(); // also closes an old session that was still finishing
  }

  /** On returning to the page: replace the session if it died or probably did. */
  checkAfterAway(awayMs) {
    if (this.isStopped || this.isAsleep) return;
    if (!this.isReady || awayMs > REPLACE_SESSION_AFTER_AWAY_MS) {
      this.failedAttempts = 0;
      this.handoffDeadline = 0; // the current session may be dead: do not wait for a pause
      this.connect();
    }
  }

  /**
   * Open a new session. Any current one keeps working until the new one is ready, so a
   * planned replacement loses no speech.
   */
  async connect() {
    clearTimeout(this.retryTimer);
    if (this.pendingSocket || this.standbySocket || this.isStopped) return;

    // Hold the slot while the URL is fetched, so two calls cannot both open a session
    const placeholder = { close() {} };
    this.pendingSocket = placeholder;
    let url;
    try {
      url = await this.getUrl(this.target);
    } catch {
      if (this.pendingSocket === placeholder) {
        this.pendingSocket = null;
        this.scheduleRetry();
      }
      return;
    }
    if (this.pendingSocket !== placeholder) return; // stopped meanwhile

    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer'; // the API sends JSON in binary frames
    this.pendingSocket = socket;
    const setupTimer = setTimeout(() => this.abandon(socket), SETUP_TIMEOUT_MS);
    socket.onopen = () => socket.send(JSON.stringify(buildSetup(this.target)));
    socket.onmessage = event => this.handleMessage(socket, event.data, setupTimer);
    socket.onclose = event => {
      clearTimeout(setupTimer);
      this.handleClose(socket, event);
    };
  }

  handleMessage(socket, data, setupTimer) {
    const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
    const message = JSON.parse(text);

    if (message.setupComplete) {
      clearTimeout(setupTimer);
      this.handleReady(socket);
      return;
    }
    if (message.goAway && socket === this.socket) this.prepareHandoff(message.goAway.timeLeft);

    if (message.usageMetadata) this.handlers.onUsage(message.usageMetadata);

    // Translated speech also arrives here. The app is text only, so it is ignored.
    const content = message.serverContent;
    if (!content) return;
    const heard = content.inputTranscription;
    if (heard?.text && heard.languageCode) this.handlers.onHeard(heard.languageCode, heard.text);
    if (content.outputTranscription?.text) this.addText(socket, content.outputTranscription.text);
    if (content.turnComplete || content.generationComplete) this.addText(socket, null);
  }

  /** @param {string | null} words null for the end of a turn */
  addText(socket, words) {
    if (socket === this.oldSocket) this.text.addFromOldSession(words);
    else this.text.addFromCurrentSession(words);
  }

  /** @param {string} timeLeft from goAway, for example "50s" */
  prepareHandoff(timeLeft) {
    const cutoffMs = Number.parseFloat(timeLeft) * 1000;
    // An unreadable or very short warning gives 0: switch as soon as possible
    const safeWaitMs = Number.isFinite(cutoffMs) ? Math.max(0, cutoffMs - HANDOFF_SAFETY_MS) : 0;
    this.handoffDeadline = Date.now() + Math.min(safeWaitMs, HANDOFF_MAX_WAIT_MS);
    this.connect();
  }

  get isHandoffDue() {
    const isPause = this.quietChunks >= HANDOFF_QUIET_CHUNKS;
    return isPause || Date.now() >= this.handoffDeadline;
  }

  /** A new session has been accepted: use it now, or keep it ready for the next pause. */
  handleReady(socket) {
    if (this.pendingSocket !== socket) return;
    this.pendingSocket = null;
    this.standbySocket = socket;
    this.isWaking = false;
    this.failedAttempts = 0;
    if (!this.isReady || this.isHandoffDue) this.takeOver();
  }

  /** Switch to the standby session and let the old one finish its last words. */
  takeOver() {
    const oldSocket = this.socket;
    this.socket = this.standbySocket;
    this.standbySocket = null;
    if (oldSocket?.readyState === WebSocket.OPEN) {
      // This also settles any earlier handoff, so it must come before oldSocket is set
      this.text.begin(() => {
        this.oldSocket = null;
        oldSocket.close(NORMAL_CLOSE);
      });
      this.oldSocket = oldSocket;
      oldSocket.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    }
    for (const pcm of this.queue) this.transmit(pcm);
    this.queue = [];
    this.handlers.onStateChange();
  }

  handleClose(socket, event) {
    const wasPending = socket === this.pendingSocket;
    const wasStandby = socket === this.standbySocket;
    const wasActive = socket === this.socket;
    if (socket === this.oldSocket) this.text.finish(); // no more words will come
    if (!wasPending && !wasStandby && !wasActive) return;

    if (wasPending) this.pendingSocket = null;
    if (wasStandby) this.standbySocket = null;
    if (wasActive) this.socket = null;
    this.isWaking = false; // it did not simply reopen: let the user know
    // The cutoff came early, but a replacement is already waiting
    if (wasActive && this.standbySocket) {
      this.takeOver();
      return;
    }
    this.handlers.onStateChange();
    if (this.isStopped) return;

    // Refused before setup finished: a bad key, no quota, or a wrong model. During a handoff
    // the old session still works, so keep trying until it is gone.
    if (wasPending && !this.isReady && isRefusal(event)) {
      this.handlers.onRefused(event.reason || `Connection refused (code ${event.code})`);
      return;
    }
    this.scheduleRetry();
  }

  /** Give up on a socket that is stuck, without waiting for it to admit it. */
  abandon(socket) {
    socket.onclose = null;
    socket.onmessage = null;
    socket.close();
    this.handleClose(socket, { code: 1006, reason: '' });
  }

  scheduleRetry() {
    // While hidden the page cannot send audio; checkAfterAway() reconnects on return
    if (this.isStopped || document.hidden) return;
    const delayIndex = Math.min(this.failedAttempts, RETRY_DELAYS_MS.length - 1);
    this.failedAttempts += 1;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), RETRY_DELAYS_MS[delayIndex]);
  }

  /**
   * @param {ArrayBuffer} pcm 100 ms of 16 kHz 16-bit mono
   * @param {boolean} isQuiet a pause in speech, good enough for a handoff
   * @param {boolean} isSilent the audio was replaced with silence, so it need not be sent
   */
  sendAudio(pcm, isQuiet, isSilent = false) {
    if (this.isStopped) return;
    this.silentChunks = isSilent ? this.silentChunks + 1 : 0;
    if (this.isAsleep) {
      if (isSilent) return;
      this.wake();
    }
    this.quietChunks = isQuiet ? this.quietChunks + 1 : 0;
    if (this.standbySocket && this.isHandoffDue) this.takeOver();
    if (this.isReady && this.socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.abandon(this.socket);
    }
    if (this.silentChunks > PAUSE_AFTER_CHUNKS) {
      this.saveOnSilence();
      return;
    }
    if (this.isReady) {
      this.transmit(pcm);
      return;
    }
    // Keep the last few seconds so speech during a reconnect is still translated
    this.queue.push(pcm);
    if (this.queue.length > MAX_QUEUED_CHUNKS) this.queue.shift();
  }

  saveOnSilence() {
    // While reconnecting, keep trying: sleeping would hide a connection problem
    if (!this.isReady) return;
    if (this.silentChunks === PAUSE_AFTER_CHUNKS + 1) {
      this.socket.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    }
    if (this.silentChunks >= SLEEP_AFTER_CHUNKS) this.sleep();
  }

  transmit(pcm) {
    const audio = { data: toBase64(pcm), mimeType: `audio/pcm;rate=${GEMINI_SAMPLE_RATE}` };
    this.socket.send(JSON.stringify({ realtimeInput: { audio } }));
  }
}
