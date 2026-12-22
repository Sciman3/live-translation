// Notices when the two mics are the wrong way round, from the languages Gemini hears.
//
// A session says nothing about speech already in its target language. With the mics swapped
// that is all speech, so nothing is translated and nothing looks broken either.

import { CHANNELS, SWAP_SUSPECT_CHARACTERS } from './config.js';

export class SwapDetector {
  constructor() {
    this.reset();
  }

  reset() {
    this.languages = ['', '']; // last language heard on each channel, such as "uk"
    this.untranslatable = [0, 0]; // characters heard in a row that needed no translation
  }

  /**
   * @param {number} index channel
   * @param {string} languageCode for example "en" or "en-US"
   * @param {string} text words heard
   */
  hear(index, languageCode, text) {
    const language = languageCode.split('-')[0];
    this.languages[index] = language;
    const isAlreadyInTarget = language === CHANNELS[index].target;
    this.untranslatable[index] = isAlreadyInTarget ? this.untranslatable[index] + text.length : 0;
  }

  get looksSwapped() {
    return this.untranslatable.some(count => count >= SWAP_SUSPECT_CHARACTERS);
  }
}
