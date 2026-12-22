// Decides, for each 100 ms, whether each mic is hearing its own speaker or just bleed.
// Mirrored in bench/audio_utils.py (apply_bleed_guard).

import { GUARD_HOLD_CHUNKS, GUARD_MARGIN_DB } from './config.js';

export class BleedGuard {
  constructor() {
    this.holdRemaining = [0, 0];
  }

  /**
   * @param {[number, number]} levelsDb level of each channel over the same 100 ms
   * @returns {[boolean, boolean]} true where the channel should be sent as silence
   */
  check(levelsDb) {
    const isIgnored = [false, false];
    for (const channel of [0, 1]) {
      const other = 1 - channel;
      const isWellBelowOther = levelsDb[other] - levelsDb[channel] >= GUARD_MARGIN_DB;
      if (!isWellBelowOther) {
        this.holdRemaining[channel] = GUARD_HOLD_CHUNKS;
      } else if (this.holdRemaining[channel] > 0) {
        this.holdRemaining[channel] -= 1;
      } else {
        isIgnored[channel] = true;
      }
    }
    return isIgnored;
  }
}
