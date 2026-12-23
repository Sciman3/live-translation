// A connection to one room on the relay (relay/src/index.js) that keeps itself open.

import { RETRY_DELAYS_MS, getRelayUrl } from './config.js';
import { importKey, seal, unseal } from './roomCode.js';

const PING_INTERVAL_MS = 8000;
const PONG_TIMEOUT_MS = 6000;

// Also in relay/src/index.js. After these there is no point in connecting again.
export const FINAL_CLOSE = { 4001: 'ended', 4003: 'removed', 4004: 'full', 4005: 'replaced' };

// Marks messages that only matter to the phones, so that the host need not decrypt them
const PHONES_ONLY = '~';

export class RelayClient {
  /**
   * @param {{roomId: string, key: string, secret?: string}} room with the secret for the host
   * @param {object} handlers
   * @param {(from: string, message: object) => void} handlers.onMessage from 'host' or a guest id
   * @param {(event: {event: string, id: string}) => void} [handlers.onEvent] host only
   * @param {(hello: {you: string, guests?: string[]}) => void} handlers.onOpen
   * @param {() => void} handlers.onLost disconnected, and trying again
   * @param {(reason: string) => void} handlers.onEnded a value of FINAL_CLOSE
   */
  constructor(room, handlers) {
    this.room = room;
    this.handlers = handlers;
    this.socket = null;
    this.isOpen = false; // the relay has said hello back
    this.isStopped = true;
    this.failedAttempts = 0;
    this.keyReady = importKey(room.key);
    // Encrypting takes a varying moment; these chains keep messages in order
    this.sending = Promise.resolve();
    this.receiving = Promise.resolve();
  }

  start() {
    this.isStopped = false;
    this.connect();
  }

  stop() {
    this.isStopped = true;
    this.drop();
  }

  /** Forget the current socket without waiting for it to notice. */
  drop() {
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    const { socket } = this;
    this.socket = null;
    this.isOpen = false;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close();
  }

  connect() {
    this.drop();
    if (this.isStopped) return;
    const socket = new WebSocket(`${getRelayUrl()}/room/${this.room.roomId}`);
    this.socket = socket;
    const { secret } = this.room;
    const hello = secret ? { hello: 'host', secret } : { hello: 'guest' };
    socket.onopen = () => {
      socket.send(JSON.stringify(hello));
      this.pingTimer = setInterval(() => this.ping(), PING_INTERVAL_MS);
    };
    socket.onmessage = event => this.receive(event.data);
    socket.onclose = event => this.handleClose(event.code);
    // Covers a connection that never opens as well
    this.pongTimer = setTimeout(() => this.handleClose(0), PING_INTERVAL_MS + PONG_TIMEOUT_MS);
  }

  ping() {
    clearTimeout(this.pongTimer);
    this.pongTimer = setTimeout(() => this.handleClose(0), PONG_TIMEOUT_MS);
    this.socket.send('ping');
  }

  /** Back from another app: the socket may be dead without knowing. */
  check() {
    if (this.isStopped) return;
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.ping();
    } else {
      this.failedAttempts = 0;
      this.connect();
    }
  }

  handleClose(code) {
    const wasOpen = this.isOpen;
    this.drop();
    const reason = FINAL_CLOSE[code];
    if (reason) {
      this.isStopped = true;
      this.handlers.onEnded(reason);
      return;
    }
    if (wasOpen) this.handlers.onLost();
    const delayIndex = Math.min(this.failedAttempts, RETRY_DELAYS_MS.length - 1);
    this.failedAttempts += 1;
    this.retryTimer = setTimeout(() => this.connect(), RETRY_DELAYS_MS[delayIndex]);
  }

  receive(data) {
    clearTimeout(this.pongTimer);
    if (data === 'pong') return;
    const envelope = JSON.parse(data);
    this.receiving = this.receiving.then(async () => {
      if (this.isStopped) return;
      if (envelope.you) {
        this.isOpen = true;
        this.failedAttempts = 0;
        this.handlers.onOpen(envelope);
      } else if (envelope.event) {
        this.handlers.onEvent?.(envelope);
      } else {
        await this.deliver(envelope);
      }
    }).catch(error => console.error(error)); // one bad message must not stop the rest
  }

  async deliver({ from, data }) {
    const isForPhones = data.startsWith(PHONES_ONLY);
    if (isForPhones && this.room.secret) return;
    let message;
    try {
      message = await unseal(await this.keyReady, isForPhones ? data.slice(1) : data);
    } catch {
      return; // not from someone with the code
    }
    this.handlers.onMessage(from, message);
  }

  /** Lost while disconnected. Anything important is sent again, or asked for again. */
  send(message, to = 'all') {
    this.sending = this.sending.then(async () => {
      const data = await seal(await this.keyReady, message);
      if (this.isOpen) this.socket.send(JSON.stringify({ to, data }));
    });
  }

  /** To the other phones, many times a second. */
  sendToPhones(message) {
    this.sending = this.sending.then(async () => {
      const data = PHONES_ONLY + (await seal(await this.keyReady, message));
      if (this.isOpen) this.socket.send(JSON.stringify({ to: 'all', data }));
    });
  }

  /** Host only: {admit: id}, {remove: id} or {close: true}. In order with send(). */
  control(command) {
    this.sending = this.sending.then(() => {
      if (this.isOpen) this.socket.send(JSON.stringify(command));
    });
    return this.sending;
  }
}
