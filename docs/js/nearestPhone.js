// Which phone is nearest to the voice that everybody's phones can hear?
//
// Mics differ in sensitivity, so phones do not compare plain levels but how far the voice
// stands out from the noise of the room, which is about the same for all of them.

import { NEAREST_MARGIN_DB, NEAREST_REPORT_VALID_MS } from './config.js';

export class NearestPhone {
  constructor() {
    /** @type {{aboveRoomDb: number, arrivedAt: number}[]} from the other phones */
    this.reports = [];
  }

  addReport(aboveRoomDb) {
    this.reports.push({ aboveRoomDb, arrivedAt: performance.now() });
  }

  /** @param {number} ownDb how far the voice stands out here */
  isAnotherCloser(ownDb) {
    const oldest = performance.now() - NEAREST_REPORT_VALID_MS;
    this.reports = this.reports.filter(({ arrivedAt }) => arrivedAt >= oldest);
    return this.reports.some(({ aboveRoomDb }) => aboveRoomDb >= ownDb + NEAREST_MARGIN_DB);
  }
}
