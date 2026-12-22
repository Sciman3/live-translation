// Keeps captions in order while one session hands over to the next.
//
// For a moment two sessions are talking: the old one is finishing its last words and the
// new one may already have its first. The new words wait here until the old ones are done.

import { HANDOFF_MAX_DRAIN_MS, HANDOFF_SILENT_DRAIN_MS } from './config.js';

export class HandoffText {
  /**
   * @param {object} handlers
   * @param {(words: string) => void} handlers.onText
   * @param {() => void} handlers.onTurnEnd
   */
  constructor(handlers) {
    this.handlers = handlers;
    this.isHolding = false;
    this.held = []; // words from the new session; null marks the end of a turn
    this.onDrained = null;
  }

  /** @param {() => void} onDrained called once the old session has said everything */
  begin(onDrained) {
    this.finish(); // two handoffs in a row: settle the first
    this.isHolding = true;
    this.onDrained = onDrained;
    this.maxTimer = setTimeout(() => this.finish(), HANDOFF_MAX_DRAIN_MS);
    this.waitForSilence();
  }

  /** The old session is done once it has added nothing for a while. */
  waitForSilence() {
    clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => this.finish(), HANDOFF_SILENT_DRAIN_MS);
  }

  /** @param {string | null} words null for the end of a turn */
  addFromOldSession(words) {
    if (!this.isHolding) return;
    this.deliver(words);
    this.waitForSilence();
  }

  /** @param {string | null} words null for the end of a turn */
  addFromCurrentSession(words) {
    if (this.isHolding) this.held.push(words);
    else this.deliver(words);
  }

  /** Close the old line, then show what the new session has said meanwhile. */
  finish() {
    if (!this.isHolding) return;
    this.isHolding = false;
    clearTimeout(this.maxTimer);
    clearTimeout(this.silenceTimer);
    this.onDrained();
    this.handlers.onTurnEnd();
    const heldWords = this.held;
    this.held = [];
    for (const words of heldWords) this.deliver(words);
  }

  deliver(words) {
    if (words === null) this.handlers.onTurnEnd();
    else this.handlers.onText(words);
  }
}
