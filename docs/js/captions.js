// Turns streams of translated words into caption events, and hands them to the screens.
//
// Caption event: { speaker: 'me' | 'them', lang, text, final, seq }
// A non-final event replaces that speaker's line in progress; a final one commits it.

import { LINE_IDLE_MS } from './config.js';

// Gemini 4 never marked the end of a turn in the first real run, so punctuation and pauses
// are what finish a line in practice.

// Punctuation that ends a sentence, plus any closing quote
const SENTENCE_END = /[.!?…]["'»”’)]*\s*$/;

/**
 * PHASE 2 HOOK: the relay subscribes here and forwards each event to WS /ws/{code}/host.
 * Views (table mode now, iPad modes later) subscribe the same way.
 */
export class CaptionFeed {
  constructor() {
    this.listeners = new Set();
    this.seq = 0;
  }

  /** @returns {() => void} call to unsubscribe */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish({ speaker, lang, text, final }) {
    this.seq += 1;
    const event = { speaker, lang, text, final, seq: this.seq };
    for (const listener of this.listeners) listener(event);
  }
}

/** Builds one speaker's lines out of the word-by-word updates. */
export class LineBuilder {
  constructor(feed, speaker, lang) {
    this.feed = feed;
    this.speaker = speaker;
    this.lang = lang;
    this.text = '';
    this.idleTimer = null;
  }

  addWords(words) {
    this.text += words;
    clearTimeout(this.idleTimer);
    if (SENTENCE_END.test(this.text)) {
      this.commit();
      return;
    }
    this.publish(false);
    this.idleTimer = setTimeout(() => this.commit(), LINE_IDLE_MS);
  }

  /** Finish the line in progress, if there is one. */
  commit() {
    clearTimeout(this.idleTimer);
    this.publish(true);
    this.text = '';
  }

  publish(final) {
    const text = this.text.trim();
    if (text) this.feed.publish({ speaker: this.speaker, lang: this.lang, text, final });
  }
}
