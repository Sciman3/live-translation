// Secrets of one room in own-phones mode, and the encryption that uses them.
//
// The QR code holds, after the "#" that browsers never send to a server:
//   room id . encryption key . door code
// The host also keeps the secret behind the room id, which proves to the relay that it is the
// host. The door code can change, to keep someone out who was removed.

const DOOR_BYTES = 6;
const CODE = /^#?([\w-]{22})\.([\w-]{22})\.([\w-]{8})$/;
const IV_BYTES = 12;

function toBase64Url(bytes) {
  const base64 = btoa(String.fromCharCode(...bytes));
  return base64.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function fromBase64Url(encoded) {
  const base64 = encoded.replaceAll('-', '+').replaceAll('_', '/');
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
}

export function randomCode(byteCount) {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(byteCount)));
}

export function createDoor() {
  return randomCode(DOOR_BYTES);
}

/** @returns {Promise<{secret: string, roomId: string, key: string, door: string}>} */
export async function createRoom() {
  const secret = randomCode(32);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  const roomId = toBase64Url(new Uint8Array(digest)).slice(0, 22); // the relay checks the same
  return { secret, roomId, key: randomCode(16), door: createDoor() };
}

export function toJoinCode({ roomId, key, door }) {
  return `${roomId}.${key}.${door}`;
}

/** @returns {{roomId: string, key: string, door: string} | null} null if it is not a code */
export function readJoinCode(hash) {
  const parts = hash.match(CODE);
  return parts && { roomId: parts[1], key: parts[2], door: parts[3] };
}

export function importKey(key) {
  return crypto.subtle.importKey('raw', fromBase64Url(key), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(cryptoKey, message) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plain = new TextEncoder().encode(JSON.stringify(message));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, plain);
  return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(sealed))}`;
}

/** Throws if the message was not sealed with this key. */
export async function unseal(cryptoKey, sealed) {
  const [iv, data] = sealed.split('.').map(fromBase64Url);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, data);
  return JSON.parse(new TextDecoder().decode(plain));
}
