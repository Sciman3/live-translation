// The mic step: finds the holder's mic by listening for the louder one.
// It only reads levels on the phone. No audio is sent anywhere.

import { GUARD_MARGIN_DB, MIC_FOUND_CHUNKS, MIC_FOUND_DB } from './config.js';
import { getHolder, getOther, text } from './texts.js';

const byId = id => document.getElementById(id);
// Bar range, from background noise to loud speech
const BAR_FLOOR_DB = -60;
const BAR_CEILING_DB = -15;

/** Picks the first mic that is clearly the one being spoken into. */
export class MicFinder {
  constructor() {
    this.counts = [0, 0];
  }

  /**
   * @param {number[]} levelsDb left and right level over the same 100 ms
   * @returns {number | null} 0 for left, 1 for right, null while undecided
   */
  add(levelsDb) {
    for (const channel of [0, 1]) {
      const isClearlyLouder = levelsDb[channel] - levelsDb[1 - channel] >= GUARD_MARGIN_DB;
      if (levelsDb[channel] < MIC_FOUND_DB || !isClearlyLouder) continue;
      this.counts[channel] += 1;
      if (this.counts[channel] >= MIC_FOUND_CHUNKS) return channel;
    }
    return null;
  }
}

export class MicCheck {
  constructor() {
    this.choices = [byId('mic-left'), byId('mic-right')];
    this.bars = [byId('mic-left-level'), byId('mic-right-level')];
    this.choices.forEach((choice, channel) => {
      choice.addEventListener('click', () => this.choose(channel));
    });
    this.reset();
  }

  /** Ask afresh: whoever set the phone up last time may be wearing the other mic now. */
  reset() {
    this.finder = new MicFinder();
    this.mine = null;
    this.showWarning('');
    this.render();
  }

  /** @param {number} channel 0 for left, 1 for right */
  choose(channel) {
    this.mine = channel;
    this.render();
  }

  /** @returns {boolean} true if the right mic is the English one */
  get areMicsSwapped() {
    const isMineRight = this.mine === 1;
    return getHolder() === 'en' ? isMineRight : !isMineRight;
  }

  showLevels(levelsDb) {
    this.bars.forEach((bar, channel) => {
      const share = (levelsDb[channel] - BAR_FLOOR_DB) / (BAR_CEILING_DB - BAR_FLOOR_DB);
      bar.style.transform = `scaleX(${Math.max(0, Math.min(1, share))})`;
    });
    // Once decided, the other person's voice must not change it. A tap still can.
    if (this.mine !== null) return;
    const found = this.finder.add(levelsDb);
    if (found !== null) this.choose(found);
  }

  showWarning(warning) {
    byId('mic-warning').textContent = warning;
  }

  render() {
    this.choices.forEach((choice, channel) => {
      const isMine = channel === this.mine;
      choice.setAttribute('aria-pressed', String(isMine));
      let language = '';
      if (this.mine !== null) language = text(isMine ? getHolder() : getOther());
      choice.querySelector('.language').textContent = language;
    });
    byId('mic-continue').disabled = this.mine === null;
  }
}
