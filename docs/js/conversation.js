// Runs one conversation: mic -> bleed guard -> silence gate -> two Gemini sessions -> captions.
// Knows nothing about the page's layout; app.js reacts to its status.

import { BleedGuard } from './bleedGuard.js';
import { CaptionFeed, LineBuilder } from './captions.js';
import { CHANNELS, CHUNK_SECONDS, HANDOFF_QUIET_DB } from './config.js';
import { HeardText } from './heardText.js';
import { LiveSession } from './liveSession.js';
import { Meter } from './meter.js';
import { MicCapture } from './micCapture.js';
import { SilenceGate } from './silenceGate.js';
import { SwapDetector } from './swapDetector.js';

// Identical channels this many chunks in a row (2 s) means the receiver is in Mono mode
const MONO_CHUNKS = 20;
const AUDIBLE_DB = -60;

export class Conversation {
  /**
   * @param {object} handlers
   * @param {(problem: {kind: 'mic' | 'refused' | 'limit', detail: string}) => void} handlers.onPaused
   * @param {() => void} handlers.onStatus connection state or mic warnings changed
   * @param {(speaker: string, text: string) => void} handlers.onHeard last words, untranslated
   * @param {(levelsDb: number[]) => void} handlers.onMicCheck left and right mic levels
   * @param {(levelsDb: number[], isIgnored: boolean[]) => void} handlers.onLevels
   */
  constructor(handlers) {
    this.handlers = handlers;
    this.feed = new CaptionFeed();
    this.meter = new Meter();
    this.guard = new BleedGuard();
    this.gate = new SilenceGate();
    this.areMicsSwapped = false; // true: the right mic is the English one
    this.swapDetector = new SwapDetector();
    this.isRunning = false;
    this.isCheckingMics = false; // mic on, but nothing is sent to Gemini
    this.isMono = false;
    this.identicalChunks = 0;
    this.hasUsedReceiver = false;
    this.returnCount = 0; // tells an outdated return from the background to give up
    this.isRestoringMic = false;
    this.mic = new MicCapture({
      onChunk: chunk => this.handleChunk(chunk),
      onLost: () => this.handleMicLost(),
    });
    this.clearHeard();
    this.lines = CHANNELS.map(({ speaker, target }) => new LineBuilder(this.feed, speaker, target));
    this.sessions = CHANNELS.map(({ target }, index) => this.createSession(target, index));
  }

  createSession(target, index) {
    return new LiveSession(target, {
      onText: words => this.lines[index].addWords(words),
      onHeard: (languageCode, text) => this.handleHeard(index, languageCode, text),
      onTurnEnd: () => this.lines[index].commit(),
      onStateChange: () => this.handlers.onStatus(),
      onRefused: reason => this.pause('refused', reason),
      onUsage: usage => this.meter.addUsage(usage),
    });
  }

  handleHeard(index, languageCode, text) {
    const didLookSwapped = this.swapDetector.looksSwapped;
    this.swapDetector.hear(index, languageCode, text);
    this.handlers.onHeard(CHANNELS[index].speaker, this.heard[index].add(text));
    if (this.swapDetector.looksSwapped !== didLookSwapped) this.handlers.onStatus();
  }

  clearHeard() {
    this.heard = CHANNELS.map(() => new HeardText());
    for (const { speaker } of CHANNELS) this.handlers.onHeard(speaker, '');
  }

  /** @param {boolean} areSwapped send each mic to the other translator from now on */
  setMicsSwapped(areSwapped) {
    this.areMicsSwapped = areSwapped;
    this.guard = new BleedGuard();
    this.gate.reset();
    this.swapDetector.reset();
    this.clearHeard(); // it was the other person's
    this.handlers.onStatus();
  }

  get isConnected() {
    return this.sessions.every(session => session.isHealthy);
  }

  get isUsingReceiver() {
    return this.mic.isReceiver;
  }

  /** Turn the mic on to see who wears which. No session opens. Must be called from a tap. */
  async startMicCheck() {
    await this.startMic();
    this.identicalChunks = 0;
    this.isMono = false;
    this.isCheckingMics = true;
  }

  /** Start, or start again after a pause. Must be called from a tap. */
  async start() {
    // After the mic check the mic is already on, unless iOS took it away meanwhile
    if (!this.isCheckingMics || !this.mic.isLive) await this.startMic();
    this.isCheckingMics = false;
    this.gate.reset();
    this.swapDetector.reset();
    this.identicalChunks = 0;
    this.isMono = false;
    this.isRunning = true;
    // Sessions open only once the mic is allowed: idle ones are closed after 120 s
    for (const session of this.sessions) session.start();
    this.handlers.onStatus();
  }

  async startMic() {
    await this.mic.start();
    // Mid-conversation, falling back to the phone's own mic would mix both voices
    if (this.hasUsedReceiver && !this.mic.isReceiver) {
      this.mic.stop();
      throw new Error('The DJI receiver is not connected.');
    }
    this.hasUsedReceiver = this.mic.isReceiver;
  }

  handleMicLost() {
    // iOS can end the mic while the page is in the background. returnFromAway() asks for it
    // again, so only a loss in front of the user, such as unplugging, needs the button.
    if (document.hidden || this.isRestoringMic) return;
    this.pause('mic', 'The microphone was disconnected.');
  }

  handleChunk({ pcm, levelsDb, isIdentical }) {
    if (!this.isRunning && !this.isCheckingMics) return;
    this.checkForMono(levelsDb, isIdentical);
    if (this.isCheckingMics) {
      this.handlers.onMicCheck(levelsDb);
      return;
    }
    // From here on, channel 0 is English and channel 1 Ukrainian
    if (this.areMicsSwapped) {
      pcm = [pcm[1], pcm[0]];
      levelsDb = [levelsDb[1], levelsDb[0]];
    }

    // Bleed first, so that the other person's voice cannot open the gate.
    // Both send silence at first, to keep the timing right; LiveSession drops long silence.
    const isBleed = this.guard.check(levelsDb);
    const guarded = {
      pcm: pcm.map((samples, i) => (isBleed[i] ? new ArrayBuffer(samples.byteLength) : samples)),
      levelsDb: levelsDb.map((level, i) => (isBleed[i] ? -Infinity : level)),
    };
    const ready = this.gate.process(guarded);
    if (ready) this.sendChunk(ready);

    this.meter.conversationSeconds += CHUNK_SECONDS;
    const isIgnored = isBleed.map((bleed, i) => bleed || Boolean(ready?.isClosed[i]));
    this.handlers.onLevels(levelsDb, isIgnored);
  }

  sendChunk({ pcm, levelsDb, isClosed }) {
    this.sessions.forEach((session, index) => {
      const isSilent = isClosed[index] || levelsDb[index] === -Infinity; // gate, or bleed
      const isQuiet = isSilent || levelsDb[index] < HANDOFF_QUIET_DB;
      session.sendAudio(pcm[index], isQuiet, isSilent);
    });
  }

  checkForMono(levelsDb, isIdentical) {
    if (Math.max(...levelsDb) < AUDIBLE_DB) return; // silence always looks identical
    this.identicalChunks = isIdentical ? this.identicalChunks + 1 : 0;
    const isMono = this.identicalChunks >= MONO_CHUNKS;
    if (isMono !== this.isMono) {
      this.isMono = isMono;
      this.handlers.onStatus();
    }
  }

  /** Back from another app: restart only what died. */
  async returnFromAway(awayMs) {
    if (!this.isRunning) return;
    this.returnCount += 1;
    const thisReturn = this.returnCount;
    for (const session of this.sessions) session.checkAfterAway(awayMs);

    this.isRestoringMic = true;
    const isMicBack = await this.restoreMic();
    // Left again, came back again, or ended while waiting: this attempt no longer counts
    if (thisReturn !== this.returnCount || !this.isRunning) return;
    this.isRestoringMic = false;
    if (isMicBack || document.hidden) {
      this.handlers.onStatus();
      return;
    }
    this.pause('mic', 'The microphone did not come back.');
  }

  /** Wake the existing mic, or request it again if iOS took it away. */
  async restoreMic() {
    if (await this.mic.recover()) return true;
    if (!this.isRunning || document.hidden) return false;
    try {
      await this.startMic();
    } catch {
      return false; // refused, unplugged, or needs a tap: the Resume button covers these
    }
    return this.mic.isDeliveringAudio();
  }

  /** Stop everything billable and wait for the Resume button. */
  pause(kind, detail) {
    if (!this.isRunning) return;
    this.stop();
    this.handlers.onPaused({ kind, detail });
  }

  stop() {
    this.isRunning = false;
    this.isCheckingMics = false;
    this.isRestoringMic = false;
    this.mic.stop();
    for (const session of this.sessions) session.stop();
    for (const line of this.lines) line.commit();
  }
}
