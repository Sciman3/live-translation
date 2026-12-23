// The level that counts as speech on a phone. It follows the noise of the room by itself,
// since phone mics differ and are held at different distances, until the owner sets it.

import {
  ROOM_GATE_MAX_DB,
  ROOM_GATE_MIN_DB,
  ROOM_LEVEL_CHUNKS,
  ROOM_LEVEL_SHARE,
  ROOM_MARGIN_DB,
} from './config.js';

const MIN_CHUNKS = 5; // before that, let everything through

export class RoomGate {
  constructor() {
    /** Set by hand, in dBFS. null follows the room. */
    this.fixedDb = null;
    this.reset();
  }

  /** The mic sounds different from now on. */
  reset() {
    this.levels = [];
    this.roomDb = null;
  }

  /** @returns {number} threshold in dBFS after hearing this 100 ms */
  add(levelDb) {
    this.levels.push(levelDb);
    if (this.levels.length > ROOM_LEVEL_CHUNKS) this.levels.shift();
    if (this.levels.length >= MIN_CHUNKS) {
      // The quietest tenth: even someone talking without a break pauses between words
      const sorted = [...this.levels].sort((a, b) => a - b);
      const quietDb = sorted[Math.floor(sorted.length * ROOM_LEVEL_SHARE)];
      // Noise reduction can make pauses digitally silent, which says nothing about the room
      this.roomDb = Math.max(ROOM_GATE_MIN_DB, quietDb);
    }
    if (this.fixedDb !== null) return this.fixedDb;
    if (this.roomDb === null) return ROOM_GATE_MIN_DB;
    return Math.min(ROOM_GATE_MAX_DB, this.roomDb + ROOM_MARGIN_DB);
  }

  getAboveRoom(levelDb) {
    return this.roomDb === null ? 0 : levelDb - this.roomDb;
  }
}
