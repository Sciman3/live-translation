// Sends silence while nobody speaks into a mic, so that people talking in the background are
// not translated. Mirrored in bench/audio_utils.py (apply_silence_gate).

import { GATE_HOLD_CHUNKS } from './config.js';

export class SilenceGate {
  constructor() {
    /** Level that opens the gate of each channel, in dBFS. null turns it off. */
    this.thresholdsDb = [null, null];
    this.reset();
  }

  /** Forget the previous audio, for a new start. */
  reset() {
    this.holdRemaining = [0, 0];
    this.previous = null;
  }

  /** Do not wait for the hold time: what follows is somebody else. */
  close() {
    this.holdRemaining = [0, 0];
  }

  /**
   * Takes the newest 100 ms and returns the 100 ms before it, ready to send. The short delay
   * lets the gate open just before the first loud chunk, which keeps the start of a word.
   * @param {{pcm: ArrayBuffer[], levelsDb: number[]}} chunk both channels, same 100 ms
   * @returns {{pcm: ArrayBuffer[], levelsDb: number[], isClosed: boolean[]} | null}
   *   null for the first chunk, when there is nothing earlier to send
   */
  process({ pcm, levelsDb }) {
    const isLoud = levelsDb.map((level, channel) => {
      const thresholdDb = this.thresholdsDb[channel];
      return thresholdDb === null || level >= thresholdDb;
    });
    const released = this.previous && this.release(this.previous, isLoud);
    const isOpen = isLoud.map((loud, channel) => this.updateHold(loud, channel));
    this.previous = { pcm, levelsDb, isOpen };
    return released;
  }

  release({ pcm, levelsDb, isOpen }, isNextLoud) {
    const isClosed = isOpen.map((open, channel) => !open && !isNextLoud[channel]);
    const audio = pcm.map((samples, channel) => {
      return isClosed[channel] ? new ArrayBuffer(samples.byteLength) : samples;
    });
    return { pcm: audio, levelsDb, isClosed };
  }

  /** Stays open for the hold time after the last loud chunk, to bridge gaps between words. */
  updateHold(isLoud, channel) {
    if (isLoud) {
      this.holdRemaining[channel] = GATE_HOLD_CHUNKS;
      return true;
    }
    if (this.holdRemaining[channel] === 0) return false;
    this.holdRemaining[channel] -= 1;
    return true;
  }
}
