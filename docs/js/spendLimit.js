// Counts estimated spending across conversations and says when the chosen limit is reached.
//
// Several short conversations at one event share a total: it starts again after a few hours
// without use. Only amounts and a time are stored, nothing about what was said.

import {
  SPEND_LIMIT_DEFAULT,
  SPEND_NEAR_SHARE,
  SPEND_RESET_AFTER_MS,
  STORAGE_KEYS,
} from './config.js';

function isAmount(value) {
  return Number.isFinite(value) && value >= 0;
}

function loadSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.spending)) ?? {};
    const isValid = [saved.limit, saved.spent, saved.ceiling, saved.lastUsedAt].every(isAmount);
    return isValid ? saved : {};
  } catch {
    return {}; // unreadable: start again from the default limit
  }
}

export class SpendLimit {
  constructor() {
    const saved = loadSaved();
    this.limit = saved.limit ?? SPEND_LIMIT_DEFAULT; // US$; 0 means no limit
    this.spent = saved.spent ?? 0;
    this.ceiling = saved.ceiling ?? this.limit; // where to stop: rises with each "Continue"
    this.lastUsedAt = saved.lastUsedAt ?? 0;
    this.meter = null;
    this.countedCost = 0;
    this.resetIfStale();
  }

  get isReached() {
    return this.limit > 0 && this.spent >= this.ceiling;
  }

  /** Close enough to warn about, but not there yet. */
  get isNear() {
    if (this.limit === 0 || this.isReached) return false;
    return this.ceiling - this.spent <= this.limit * SPEND_NEAR_SHARE;
  }

  /** Start a fresh total if the last use was long ago. */
  resetIfStale() {
    if (Date.now() - this.lastUsedAt < SPEND_RESET_AFTER_MS) return;
    this.spent = 0;
    this.ceiling = this.limit;
  }

  /** Count this meter from now on. What it already shows was counted before a reload. */
  follow(meter) {
    this.meter = meter;
    this.countedCost = meter.estimatedCost;
  }

  /** Add whatever the meter has gained since the last call. */
  update() {
    const cost = this.meter.estimatedCost;
    this.spent += cost - this.countedCost;
    this.countedCost = cost;
    this.lastUsedAt = Date.now();
  }

  /** @param {number} limit US$, or 0 for no limit */
  setLimit(limit) {
    this.limit = limit;
    this.ceiling = limit;
    this.save();
  }

  /** The user chose to carry on: allow the same amount again. */
  extend() {
    this.ceiling = this.spent + this.limit;
    this.save();
  }

  save() {
    const { limit, spent, ceiling, lastUsedAt } = this;
    localStorage.setItem(
      STORAGE_KEYS.spending,
      JSON.stringify({ limit, spent, ceiling, lastUsedAt }),
    );
  }
}
