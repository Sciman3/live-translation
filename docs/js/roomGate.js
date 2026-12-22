// Finds the level that counts as speech from the room itself, since phone mics differ and are
// held at different distances: a margin above the quiet moments of the last few seconds.

import {
  ROOM_GATE_MAX_DB,
  ROOM_GATE_MIN_DB,
  ROOM_LEVEL_CHUNKS,
  ROOM_LEVEL_SHARE,
  ROOM_MARGIN_DEFAULT_DB,
} from './config.js';

const MIN_CHUNKS = 5; // before that, let everything through

export class RoomGate {
  constructor() {
    this.marginDb = ROOM_MARGIN_DEFAULT_DB;
    this.levels = [];
  }

  /** @returns {number} threshold in dBFS after hearing this 100 ms */
  add(levelDb) {
    this.levels.push(levelDb);
    if (this.levels.length > ROOM_LEVEL_CHUNKS) this.levels.shift();
    if (this.levels.length < MIN_CHUNKS) return ROOM_GATE_MIN_DB;
    // The quietest tenth: even someone talking without a break pauses between words
    const sorted = [...this.levels].sort((a, b) => a - b);
    const roomLevel = sorted[Math.floor(sorted.length * ROOM_LEVEL_SHARE)];
    return Math.max(ROOM_GATE_MIN_DB, Math.min(ROOM_GATE_MAX_DB, roomLevel + this.marginDb));
  }
}
