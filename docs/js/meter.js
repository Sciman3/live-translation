// Session minutes and estimated cost.
//
// Gemini reports its own usage about once a second, as the tokens used since the last
// report. While a mic is paused it still returns silent audio but reports nothing, and a paid
// test on 2026-12-21 showed that only the reported usage is billed.

import { INPUT_PRICE_PER_MILLION, OUTPUT_PRICE_PER_MILLION } from './config.js';

/** For example "US$0.42". */
export function formatAmount(amount) {
  return `US$${amount.toFixed(2)}`;
}

export class Meter {
  constructor(saved = {}) {
    this.conversationSeconds = saved.conversationSeconds ?? 0;
    this.inputTokens = saved.inputTokens ?? 0; // both sessions added together
    this.outputTokens = saved.outputTokens ?? 0;
  }

  get estimatedCost() {
    const inputCost = this.inputTokens * INPUT_PRICE_PER_MILLION;
    const outputCost = this.outputTokens * OUTPUT_PRICE_PER_MILLION;
    return (inputCost + outputCost) / 1_000_000;
  }

  /** @param {{promptTokenCount?: number, responseTokenCount?: number}} usage from the API */
  addUsage({ promptTokenCount = 0, responseTokenCount = 0 }) {
    this.inputTokens += promptTokenCount;
    this.outputTokens += responseTokenCount;
  }

  /** For example "12:05". */
  formatTime() {
    const totalSeconds = Math.floor(this.conversationSeconds);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = String(totalSeconds % 60).padStart(2, '0');
    return `${minutes}:${seconds}`;
  }

  formatCost() {
    return formatAmount(this.estimatedCost);
  }

  toJSON() {
    const { conversationSeconds, inputTokens, outputTokens } = this;
    return { conversationSeconds, inputTokens, outputTokens };
  }
}
