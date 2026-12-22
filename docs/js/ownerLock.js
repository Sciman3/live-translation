// The owner's PIN. It stops a guest from casually spending more or removing the key.
//
// It is not strong security: someone with developer tools could get around it. Only a salted
// hash is stored, so that the PIN itself is not lying in the browser. Forgotten PIN: clearing
// this site's data in Safari removes it, and the saved key with it.

import { STORAGE_KEYS } from './config.js';

const MAX_WRONG_TRIES = 5;
const WAIT_AFTER_WRONG_MS = 30000;
const VALID_PIN = /^\d{4,8}$/;

async function hash(pin, salt) {
  const bytes = new TextEncoder().encode(`${salt}:${pin}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export class OwnerLock {
  constructor() {
    this.wrongTries = 0;
    this.waitUntil = 0;
  }

  static isValid(pin) {
    return VALID_PIN.test(pin);
  }

  get hasPin() {
    return localStorage.getItem(STORAGE_KEYS.ownerPin) !== null;
  }

  /** After several wrong tries, even the right PIN has to wait. */
  get mustWait() {
    return Date.now() < this.waitUntil;
  }

  async setPin(pin) {
    const salt = crypto.randomUUID();
    const saved = { salt, hash: await hash(pin, salt) };
    localStorage.setItem(STORAGE_KEYS.ownerPin, JSON.stringify(saved));
  }

  removePin() {
    localStorage.removeItem(STORAGE_KEYS.ownerPin);
  }

  /** @returns {Promise<boolean>} true if this is the PIN */
  async check(pin) {
    if (this.mustWait) return false;
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.ownerPin));
    if ((await hash(pin, saved.salt)) === saved.hash) {
      this.wrongTries = 0;
      return true;
    }
    this.wrongTries += 1;
    if (this.wrongTries >= MAX_WRONG_TRIES) {
      this.wrongTries = 0;
      this.waitUntil = Date.now() + WAIT_AFTER_WRONG_MS;
    }
    return false;
  }
}
