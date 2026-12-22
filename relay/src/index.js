// Passes messages between one iPad (the host) and the phones in its room (the guests).
//
// Everything that matters is encrypted before it gets here, with a key that is only in the QR
// code. The relay sees who is connected, when, and how much they send, and keeps none of it.
//
// A client's first message says who it is; after that, plain JSON envelopes:
//   {hello: 'host', secret} or {hello: 'guest'}   -> {you, guests?}
//   {to: 'all' | 'host' | <guest id>, data}       -> {from, data} at the other end
//   host only: {admit: id}, {remove: id}, {close: true}
//   to the host: {event: 'joined' | 'left', id}
// Until the host admits a guest, that guest can only talk to the host and hears only the host.

import { DurableObject } from 'cloudflare:workers';

const ROOM_PATH = /^\/room\/([\w-]{22})$/;
const MAX_CONNECTIONS = 14; // six people, the host, and some that are reconnecting
const MAX_MESSAGE_CHARACTERS = 16000;
const MAX_MESSAGES_PER_SECOND = 40;

// Also in docs/js/relayClient.js
const CLOSED = { ended: 4001, removed: 4003, full: 4004, replaced: 4005, misused: 4008 };

export default {
  async fetch(request, env) {
    const room = new URL(request.url).pathname.match(ROOM_PATH)?.[1];
    if (!room) return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket', { status: 426 });
    }
    // Keeps other websites from using this relay. Not a real lock: other programs can lie.
    const allowedOrigins = env.ALLOWED_ORIGINS.split(',');
    if (!allowedOrigins.includes(request.headers.get('Origin'))) {
      return new Response('Not allowed', { status: 403 });
    }
    return env.ROOMS.getByName(room).fetch(request);
  },
};

/** A room id is the hash of the host's secret, so nothing has to be stored to check it. */
async function toRoomId(secret) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  const base64 = btoa(String.fromCharCode(...new Uint8Array(digest)));
  return base64.replaceAll('+', '-').replaceAll('/', '_').slice(0, 22);
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rates = new WeakMap(); // may be lost while hibernating, which does no harm
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(request) {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    const roomId = new URL(request.url).pathname.match(ROOM_PATH)[1];
    server.serializeAttachment({ roomId, id: crypto.randomUUID().slice(0, 8), role: null });
    return new Response(null, { status: 101, webSocket: client });
  }

  /** @returns {{socket: WebSocket, id: string, role: string, isAdmitted?: boolean}[]} */
  get members() {
    const members = [];
    for (const socket of this.ctx.getWebSockets()) {
      const { id, role, isAdmitted } = socket.deserializeAttachment();
      if (role && socket.readyState === WebSocket.OPEN) members.push({ socket, id, role, isAdmitted });
    }
    return members;
  }

  sendTo(members, message) {
    const json = JSON.stringify(message);
    for (const { socket } of members) {
      try {
        socket.send(json);
      } catch {
        // It is closing. webSocketClose tells the host.
      }
    }
  }

  async webSocketMessage(socket, message) {
    const envelope = this.parse(socket, message);
    if (!envelope) {
      socket.close(CLOSED.misused, 'not understood');
      return;
    }
    const sender = socket.deserializeAttachment();
    if (!sender.role) await this.welcome(socket, sender, envelope);
    else if (envelope.data !== undefined) this.pass(sender, envelope);
    else if (sender.role === 'host') this.control(envelope);
  }

  /** @returns {object | null} null for anything a real client would not send */
  parse(socket, message) {
    const isSmallText = typeof message === 'string' && message.length <= MAX_MESSAGE_CHARACTERS;
    if (!isSmallText || this.isTooFast(socket)) return null;
    try {
      const envelope = JSON.parse(message);
      return typeof envelope === 'object' ? envelope : null;
    } catch {
      return null;
    }
  }

  isTooFast(socket) {
    const second = Math.floor(Date.now() / 1000);
    const rate = this.rates.get(socket);
    const count = rate?.second === second ? rate.count + 1 : 1;
    this.rates.set(socket, { second, count });
    return count > MAX_MESSAGES_PER_SECOND;
  }

  async welcome(socket, sender, { hello, secret }) {
    if (hello === 'guest') {
      if (this.members.length >= MAX_CONNECTIONS) {
        socket.close(CLOSED.full, 'full');
        return;
      }
      socket.serializeAttachment({ ...sender, role: 'guest', isAdmitted: false });
      this.sendTo([{ socket }], { you: sender.id });
      this.tellHost({ event: 'joined', id: sender.id });
      return;
    }
    const isHost = hello === 'host' && (await toRoomId(String(secret))) === sender.roomId;
    if (!isHost) {
      socket.close(CLOSED.misused, 'wrong secret');
      return;
    }
    // The host is back, perhaps before its old connection was noticed to be dead
    for (const old of this.members.filter(member => member.role === 'host')) {
      old.socket.serializeAttachment({ ...old.socket.deserializeAttachment(), role: null });
      old.socket.close(CLOSED.replaced, 'replaced');
    }
    socket.serializeAttachment({ ...sender, role: 'host' });
    const guests = this.members.filter(member => member.role === 'guest').map(({ id }) => id);
    this.sendTo([{ socket }], { you: 'host', guests });
  }

  pass(sender, { to, data }) {
    const isHost = sender.role === 'host';
    const receivers = this.members.filter(member => {
      if (member.id === sender.id) return false;
      if (member.role === 'host') return to === 'host' || to === 'all';
      if (isHost) return to === member.id || (to === 'all' && member.isAdmitted);
      return to === 'all' && sender.isAdmitted && member.isAdmitted;
    });
    this.sendTo(receivers, { from: isHost ? 'host' : sender.id, data });
  }

  control({ admit, remove, close }) {
    for (const { socket, id, role } of this.members) {
      if (role !== 'guest') continue;
      if (id === admit) {
        socket.serializeAttachment({ ...socket.deserializeAttachment(), isAdmitted: true });
      }
      if (id === remove) socket.close(CLOSED.removed, 'removed');
      if (close === true) socket.close(CLOSED.ended, 'ended');
    }
  }

  tellHost(message) {
    this.sendTo(this.members.filter(member => member.role === 'host'), message);
  }

  webSocketClose(socket) {
    const { id, role } = socket.deserializeAttachment();
    if (role === 'guest') this.tellHost({ event: 'left', id });
    socket.close(); // answers the goodbye; without it the other end waits for a while
  }

  webSocketError(socket) {
    this.webSocketClose(socket);
  }
}
