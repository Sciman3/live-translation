// Keeps the last sentence or so of what Gemini heard one person say, in their own language,
// so that they can check it.

import { HEARD_MAX_CHARACTERS, LINE_IDLE_MS } from './config.js';

const KEPT_CHARACTERS = 500; // more than is ever shown
const ENDS_SENTENCE = /[.!?…]\s*$/;

/** The latest sentences that fit, or the end of the latest one if it is too long alone. */
export function takeLastWords(text, maxCharacters) {
  const sentences = text.trim().match(/[^.!?…]+[.!?…]*|[.!?…]+/g) ?? [];
  let shown = '';
  for (const sentence of sentences.reverse()) {
    const longer = `${sentence.trim()} ${shown}`.trim();
    if (longer.length > maxCharacters) break;
    shown = longer;
  }
  if (shown || sentences.length === 0) return shown;

  const ending = sentences[0].trim().slice(-maxCharacters);
  const firstSpace = ending.indexOf(' ');
  return `…${ending.slice(firstSpace + 1)}`; // do not start mid-word
}

export class HeardText {
  constructor() {
    this.text = '';
    this.lastAddedAt = 0;
  }

  /**
   * @param {string} words as they arrive, with their own leading spaces
   * @returns {string} what to show now
   */
  add(words) {
    // A new session, or a new turn, may start without a space
    const isNewTurn = Date.now() - this.lastAddedAt > LINE_IDLE_MS;
    const needsSpace = isNewTurn || ENDS_SENTENCE.test(this.text);
    this.lastAddedAt = Date.now();
    this.text = `${this.text}${needsSpace ? ' ' : ''}${words}`.slice(-KEPT_CHARACTERS);
    return takeLastWords(this.text, HEARD_MAX_CHARACTERS);
  }
}
