// One person's own phone: mic -> gate -> Gemini -> lines of what they said and its translation.
// The clip-on mics have their own version of this, for two people at once, in conversation.js.

import {
  HANDOFF_QUIET_DB,
  NEAREST_REPORT_MIN_DB,
  NEAREST_WAIT_CHUNKS,
  PASS_HANDOFF_MS,
  SWAP_SUSPECT_CHARACTERS,
} from './config.js';
import { LineBuilder } from './captions.js';
import { LiveSession } from './liveSession.js';
import { MicCapture } from './micCapture.js';
import { NearestPhone } from './nearestPhone.js';
import { randomCode } from './roomCode.js';
import { RoomGate } from './roomGate.js';
import { SilenceGate } from './silenceGate.js';

const NOTHING_IS_LOUD_ENOUGH = Infinity;
const MAX_REFUSED_PASSES = 3;

export class PhoneSpeaker {
  /**
   * @param {'en' | 'uk'} language they speak
   * @param {import('./passes.js').PassHolder} passes
   * @param {object} handlers
   * @param {(line: {id: string, lang: string, text: string, final: boolean}) => void}
   *   handlers.onLine words as heard, or translated: `lang` says which
   * @param {(level: {levelDb: number, thresholdDb: number, isSending: boolean}) => void}
   *   handlers.onLevel every 100 ms
   * @param {(aboveRoomDb: number) => void} handlers.onVoice for the other phones to compare
   * @param {() => void} handlers.onStatus
   * @param {() => void} handlers.onMicLost
   * @param {(reason: string) => void} handlers.onRefused Google keeps refusing
   */
  constructor(language, passes, handlers) {
    this.language = language;
    this.passes = passes;
    this.handlers = handlers;
    this.target = language === 'en' ? 'uk' : 'en';
    this.run = randomCode(3); // tells this visit's lines and usage from an earlier one
    this.usage = { input: 0, output: 0 };

    this.isAllowed = false; // the iPad is there, and has not paused
    this.isMuted = false;
    this.mustHold = true; // hold-to-talk, unless they choose hands-free
    this.isHolding = false;
    this.refusedPasses = 0;
    this.otherLanguageCharacters = 0; // heard in a row, in the language being translated to

    this.roomGate = new RoomGate();
    this.gate = new SilenceGate();
    this.nearest = new NearestPhone();
    this.waiting = []; // the newest chunks, until the other phones have reported
    this.isSending = false;
    this.mic = new MicCapture({
      onChunk: chunk => this.handleChunk(chunk),
      onLost: () => handlers.onMicLost(),
    }, false);
    this.heardLines = this.createLines('h', language);
    this.translatedLines = this.createLines('t', this.target);
    this.session = this.createSession();
  }

  /** The two streams are separate: Gemini does not say which words belong together. */
  createLines(stream, lang) {
    let count = 0;
    const publish = ({ text, final }) => {
      this.handlers.onLine({ id: `${this.run}${stream}${count}`, lang, text, final });
      if (final) count += 1;
    };
    return new LineBuilder({ publish }, stream, lang);
  }

  createSession() {
    return new LiveSession(this.target, {
      onText: words => this.translatedLines.addWords(words),
      onHeard: (languageCode, text) => this.handleHeard(languageCode, text),
      onTurnEnd: () => {
        this.heardLines.commit();
        this.translatedLines.commit();
      },
      onStateChange: () => this.handleSessionState(),
      onRefused: reason => this.handleRefused(reason),
      onUsage: ({ promptTokenCount = 0, responseTokenCount = 0 }) => {
        this.usage.input += promptTokenCount;
        this.usage.output += responseTokenCount;
      },
    }, () => this.passes.getUrl());
  }

  /** Someone else nearby, speaking the other language, is not this person's words. */
  handleHeard(languageCode, text) {
    const isOtherLanguage = languageCode.split('-')[0] === this.target;
    this.otherLanguageCharacters = isOtherLanguage ? this.otherLanguageCharacters + text.length : 0;
    if (!isOtherLanguage) this.heardLines.addWords(text);
    this.handlers.onStatus();
  }

  /** Perhaps they chose the wrong language, perhaps it is their neighbour. */
  get hearsOtherLanguage() {
    return this.otherLanguageCharacters >= SWAP_SUSPECT_CHARACTERS;
  }

  handleSessionState() {
    if (this.session.isReady) this.refusedPasses = 0;
    this.handlers.onStatus();
  }

  /** Most likely the pass ran out. Get another one before worrying anybody. */
  handleRefused(reason) {
    this.passes.discard();
    this.refusedPasses += 1;
    if (this.refusedPasses >= MAX_REFUSED_PASSES) {
      this.setAllowed(false);
      this.handlers.onRefused(reason);
      return;
    }
    if (this.isAllowed) this.session.start();
  }

  /** Must be called from a tap. */
  async start() {
    await this.mic.start();
    this.gate.reset();
    this.waiting = [];
  }

  /** Must be called from a tap. */
  async setReducesNoise(reducesNoise) {
    this.mic.reducesNoise = reducesNoise;
    this.roomGate.reset();
    await this.start();
  }

  /** Gemini is used only while the iPad allows it. The mic stays ready meanwhile. */
  setAllowed(isAllowed) {
    if (isAllowed === this.isAllowed) return;
    this.isAllowed = isAllowed;
    if (isAllowed) {
      this.session.start();
    } else {
      this.session.stop();
      this.heardLines.commit();
      this.translatedLines.commit();
    }
    this.handlers.onStatus();
  }

  /** A session ends when its pass runs out. Move to a new one in time. */
  checkSession() {
    if (!this.isAllowed) return;
    const msLeft = this.passes.sessionEndsAt - Date.now();
    if (this.session.isReady && msLeft < PASS_HANDOFF_MS) {
      this.session.prepareHandoff(`${Math.max(0, msLeft) / 1000}s`);
    }
  }

  getThreshold(levelDb) {
    const roomThreshold = this.roomGate.add(levelDb);
    if (this.isMuted) return NOTHING_IS_LOUD_ENOUGH;
    if (this.mustHold) return this.isHolding ? null : NOTHING_IS_LOUD_ENOUGH;
    return roomThreshold;
  }

  handleChunk({ pcm, levelsDb }) {
    const levelDb = levelsDb[0];
    const thresholdDb = this.getThreshold(levelDb);
    const aboveRoomDb = this.roomGate.getAboveRoom(levelDb);
    // Also while muted: the others should still know whose voice it is
    if (aboveRoomDb >= NEAREST_REPORT_MIN_DB) this.handlers.onVoice(aboveRoomDb);

    this.waiting.push({ pcm: pcm[0], levelDb, thresholdDb, aboveRoomDb });
    if (this.waiting.length > NEAREST_WAIT_CHUNKS) this.sendOldest();
    this.handlers.onLevel({ levelDb, thresholdDb, isSending: this.isSending });
  }

  sendOldest() {
    const ownDb = Math.max(...this.waiting.map(({ aboveRoomDb }) => aboveRoomDb));
    const { pcm, levelDb, thresholdDb } = this.waiting.shift();
    // Someone holding the button has said clearly that it is them
    const isSomeoneElse = !this.mustHold && this.nearest.isAnotherCloser(ownDb);
    if (isSomeoneElse) this.gate.close();
    this.gate.thresholdsDb = [isSomeoneElse ? NOTHING_IS_LOUD_ENOUGH : thresholdDb];

    const ready = this.gate.process({ pcm: [pcm], levelsDb: [levelDb] });
    if (!ready) return;
    const isSilent = ready.isClosed[0];
    const isQuiet = isSilent || ready.levelsDb[0] < HANDOFF_QUIET_DB;
    this.session.sendAudio(ready.pcm[0], isQuiet, isSilent);
    this.isSending = this.isAllowed && !isSilent;
  }

  /** @returns {Promise<boolean>} false if the mic needs a tap to start again */
  async returnFromAway(awayMs) {
    this.session.checkAfterAway(awayMs);
    if (await this.mic.recover()) return true;
    try {
      await this.start();
    } catch {
      return false;
    }
    return this.mic.isDeliveringAudio();
  }

  stop() {
    this.setAllowed(false);
    this.mic.stop();
  }
}
