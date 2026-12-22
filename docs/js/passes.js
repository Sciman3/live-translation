// Passes ("ephemeral tokens") that let a phone use Gemini without ever seeing the key.
// The iPad creates them; each is locked to the translator and to one target language.
// Checked against the real API on 2026-12-22.

import {
  CREATE_PASS_URL,
  PASS_API_URL,
  PASS_ASK_AGAIN_MS,
  PASS_OPEN_MS,
  PASS_RENEW_MS,
  PASS_RENEW_USES,
  PASS_USES,
  PASS_VALID_MS,
  PASS_WAIT_MS,
} from './config.js';
import { getSavedKey, isUsingFakeServer } from './credentials.js';
import { buildSetup } from './liveSession.js';

/**
 * iPad only.
 * @returns {Promise<{token: string, uses: number, openMs: number, validMs: number}>}
 *   times count from now, because the clocks of two devices may differ
 */
export async function createPass(target) {
  const limits = { uses: PASS_USES, openMs: PASS_OPEN_MS, validMs: PASS_VALID_MS };
  if (isUsingFakeServer()) return { token: `fake-${target}`, ...limits };

  const inFuture = ms => new Date(Date.now() + ms).toISOString();
  const response = await fetch(CREATE_PASS_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': getSavedKey() },
    body: JSON.stringify({
      uses: PASS_USES,
      newSessionExpireTime: inFuture(PASS_OPEN_MS),
      expireTime: inFuture(PASS_VALID_MS),
      bidiGenerateContentSetup: buildSetup(target).setup,
    }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error?.message ?? `Google answered ${response.status}`);
  return { token: body.name, ...limits };
}

/** A phone's current pass. Asks for the next one early, so that speech never waits for it. */
export class PassHolder {
  /** @param {() => void} askForPass the answer comes back through accept() */
  constructor(askForPass) {
    this.askForPass = askForPass;
    this.askedAt = -Infinity;
    this.pass = null;
    this.waiting = [];
    /** When the newest session stops working, because the pass it used runs out */
    this.sessionEndsAt = Infinity;
  }

  accept({ token, uses, openMs, validMs }) {
    const now = Date.now();
    this.askedAt = -Infinity;
    this.pass = { token, usesLeft: uses, openUntil: now + openMs, validUntil: now + validMs };
    for (const resolve of this.waiting) resolve();
    this.waiting = [];
  }

  /** Google refused it: do not try it again. */
  discard() {
    this.pass = null;
    this.askedAt = -Infinity;
  }

  ask() {
    if (Date.now() - this.askedAt < PASS_ASK_AGAIN_MS) return;
    this.askedAt = Date.now();
    this.askForPass();
  }

  get isUsable() {
    return this.pass !== null && this.pass.usesLeft > 0 && Date.now() < this.pass.openUntil;
  }

  /** Call now and then. Asks again each time until a new pass arrives. */
  keepFresh() {
    const isFresh =
      this.isUsable &&
      this.pass.usesLeft > PASS_RENEW_USES &&
      this.pass.openUntil - Date.now() > PASS_RENEW_MS;
    if (!isFresh) this.ask();
  }

  /** @returns {Promise<string>} address for one new Gemini session; rejects if no pass comes */
  async getUrl() {
    if (!this.isUsable) await this.waitForPass();
    this.pass.usesLeft -= 1;
    this.sessionEndsAt = this.pass.validUntil;
    if (isUsingFakeServer()) return `ws://127.0.0.1:8765/?access_token=${this.pass.token}`;
    return `${PASS_API_URL}?access_token=${encodeURIComponent(this.pass.token)}`;
  }

  waitForPass() {
    this.ask();
    return new Promise((resolve, reject) => {
      this.waiting.push(resolve);
      setTimeout(() => reject(new Error('No pass arrived')), PASS_WAIT_MS);
    });
  }
}
