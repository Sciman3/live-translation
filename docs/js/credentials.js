// Where the app gets permission to talk to Gemini.
//
// PHASE 2 HOOK: with the home server, getConnectionUrl() asks POST /token for an
// ephemeral token locked to this target language and returns
//   ...BidiGenerateContentConstrained?access_token=<token>
// Nothing else in the app knows how a session is authorised.

import { LIVE_API_URL, STORAGE_KEYS } from './config.js';

export function getSavedKey() {
  return localStorage.getItem(STORAGE_KEYS.apiKey) ?? '';
}

export function saveKey(key) {
  localStorage.setItem(STORAGE_KEYS.apiKey, key.trim());
}

export function forgetKey() {
  localStorage.removeItem(STORAGE_KEYS.apiKey);
}

/** Local testing only: ?fake uses bench/fake_gemini.py, and never sends it a real key. */
export function isUsingFakeServer() {
  const isLocalPage = ['localhost', '127.0.0.1'].includes(location.hostname);
  return isLocalPage && new URLSearchParams(location.search).has('fake');
}

/**
 * WebSocket URL for one new session.
 * @param {string} _target translation language; unused until tokens are locked to one
 * @returns {Promise<string>}
 */
export async function getConnectionUrl(_target) {
  if (isUsingFakeServer()) return 'ws://127.0.0.1:8765/?key=fake';
  return `${LIVE_API_URL}?key=${encodeURIComponent(getSavedKey())}`;
}
