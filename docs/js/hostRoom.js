// The iPad's side of own-phones mode, without its screen: who is here, their passes, their
// usage and the lines so far. hostPage.js shows it.

import {
  HEARTBEAT_MS,
  MAX_NAME_CHARACTERS,
  MAX_PEOPLE,
  PASS_MAX_FAILURES,
  STORAGE_KEYS,
} from './config.js';
import { Meter } from './meter.js';
import { createPass } from './passes.js';
import { RelayClient } from './relayClient.js';
import { createDoor, createRoom } from './roomCode.js';

const MAX_KEPT_LINES = 300; // as heard and translated, so half as many sentences
const LINES_PER_MESSAGE = 10; // the relay limits both the size and the number of messages
const LANGUAGES = ['en', 'uk'];

/**
 * @typedef {object} Person
 * @property {number} id 1 to 6, also their colour
 * @property {string} token secret of their phone's visit, so that it can come back as itself
 * @property {string} name
 * @property {'en' | 'uk'} lang
 * @property {string | null} connection relay id; null while away
 * @property {'open' | 'muted' | 'hold' | 'away'} state
 * @property {Record<string, {input: number, output: number}>} usage by visit
 * @property {number} firstLine how many lines there were before they came
 */

export class HostRoom {
  /**
   * @param {object} handlers
   * @param {() => void} handlers.onPeople
   * @param {(line: object) => void} handlers.onLine
   * @param {() => void} handlers.onStatus
   * @param {(reason: string) => void} handlers.onProblem Google refused to make a pass
   * @param {() => void} handlers.onReplaced this room was opened in another tab
   */
  constructor(handlers) {
    this.handlers = handlers;
    this.isPaused = false;
    this.failedPasses = 0; // in a row
    this.reset();
  }

  reset() {
    this.room = null;
    this.relay = null;
    /** @type {Person[]} */
    this.people = [];
    this.lines = [];
    this.lineCount = 0;
    this.meter = new Meter();
    this.lastConnectedAt = null;
  }

  get isConnected() {
    return Boolean(this.relay?.isOpen);
  }

  // ---------- Opening and closing ----------

  async open() {
    this.room = await createRoom();
    this.connect();
    this.save();
  }

  /** @returns {boolean} true if this tab had a room before the page was reloaded */
  restore() {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEYS.room));
    if (!saved) return false;
    this.room = saved.room;
    this.people = saved.people;
    this.lines = saved.lines;
    this.lineCount = saved.lineCount;
    this.isPaused = saved.isPaused;
    this.meter = new Meter(saved.meter);
    this.connect();
    return true;
  }

  connect() {
    this.relay = new RelayClient(this.room, {
      onOpen: ({ guests }) => this.handleOpen(guests),
      onMessage: (from, message) => this.handleMessage(from, message),
      onEvent: ({ event, id }) => {
        if (event === 'left') this.markAway(id);
      },
      onLost: () => this.handlers.onStatus(),
      onEnded: () => this.handlers.onReplaced(),
    });
    this.relay.start();
    clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => this.beat(), HEARTBEAT_MS);
  }

  beat() {
    if (this.isConnected) this.lastConnectedAt = Date.now();
    this.sendState();
  }

  /** Everyone leaves, and nothing is kept. */
  async close() {
    clearInterval(this.heartbeat);
    sessionStorage.removeItem(STORAGE_KEYS.room);
    const { relay } = this;
    this.reset();
    this.isPaused = false;
    await relay?.control({ close: true });
    relay?.stop();
  }

  save() {
    if (!this.room) return;
    const { room, people, lines, lineCount, isPaused, meter } = this;
    const saved = { room, people, lines, lineCount, isPaused, meter };
    sessionStorage.setItem(STORAGE_KEYS.room, JSON.stringify(saved));
  }

  handleOpen(guests) {
    for (const person of this.people) {
      if (!guests.includes(person.connection)) this.markAway(person.connection);
    }
    this.sendState();
    this.askForMissedLines();
    this.handlers.onStatus();
  }

  /** Whatever was said while this screen was cut off. Phones answer with final lines. */
  askForMissedLines() {
    if (this.lastConnectedAt !== null) {
      const sinceMs = Date.now() - this.lastConnectedAt + HEARTBEAT_MS;
      this.relay.send({ type: 'resend', sinceMs });
    }
    this.lastConnectedAt = Date.now();
  }

  // ---------- People ----------

  findByConnection(connection) {
    return this.people.find(person => person.connection === connection);
  }

  markAway(connection) {
    const person = this.findByConnection(connection);
    if (!person || connection === null) return;
    person.connection = null;
    person.state = 'away';
    this.handlePeopleChange();
  }

  handlePeopleChange() {
    this.sendState();
    this.save();
    this.handlers.onPeople();
  }

  /** Doubles as the heartbeat that lets phones use Gemini. */
  sendState() {
    const people = this.people.map(({ id, name, lang, state }) => ({ id, name, lang, state }));
    this.relay?.send({ type: 'state', isPaused: this.isPaused, people });
  }

  setPaused(isPaused) {
    this.isPaused = isPaused;
    this.sendState();
    this.save();
  }

  /** The code changes too, so that they cannot simply come back with the old one. */
  remove(id) {
    const person = this.people.find(candidate => candidate.id === id);
    if (!person) return;
    this.people = this.people.filter(candidate => candidate !== person);
    if (person.connection) this.relay.control({ remove: person.connection });
    this.room.door = createDoor();
    this.handlePeopleChange();
  }

  admit(connection, { name, lang, token, door }) {
    const isValid =
      typeof name === 'string' && name.trim() && LANGUAGES.includes(lang) && typeof token === 'string';
    if (!isValid) return;
    let person = this.people.find(candidate => candidate.token === token);
    if (!person) {
      if (door !== this.room.door) {
        this.relay.send({ type: 'refused', reason: 'code' }, connection);
        return;
      }
      if (this.people.length >= MAX_PEOPLE) {
        this.relay.send({ type: 'refused', reason: 'full' }, connection);
        return;
      }
      person = { id: this.findFreeId(), token, usage: {}, firstLine: this.lineCount };
      this.people.push(person);
    }
    person.name = name.trim().slice(0, MAX_NAME_CHARACTERS);
    person.lang = lang;
    person.connection = connection;
    person.state = 'open';
    this.relay.control({ admit: connection });
    this.relay.send({ type: 'welcome', person: person.id }, connection);
    this.sendMissedLines(person);
    this.handlePeopleChange();
  }

  findFreeId() {
    let id = 1;
    while (this.people.some(person => person.id === id)) id += 1;
    return id;
  }

  /** What was said while they were away, but nothing from before they first came. */
  sendMissedLines(person) {
    const missed = this.lines
      .filter(({ number, line }) => number >= person.firstLine && line.lang === person.lang)
      .map(({ line }) => line);
    for (let start = 0; start < missed.length; start += LINES_PER_MESSAGE) {
      const lines = missed.slice(start, start + LINES_PER_MESSAGE);
      this.relay.send({ type: 'lines', lines }, person.connection);
    }
  }

  // ---------- Messages from phones ----------

  handleMessage(from, message) {
    if (message.type === 'join') {
      this.admit(from, message);
      return;
    }
    const person = this.findByConnection(from);
    if (!person) return;
    if (message.type === 'line') this.addLine(person, message.line);
    if (message.type === 'pass') this.sendPass(person);
    if (message.type === 'usage') this.countUsage(person, message);
    if (message.type === 'status') {
      person.state = message.state;
      this.handlePeopleChange();
    }
    if (message.type === 'leave') {
      this.people = this.people.filter(candidate => candidate !== person);
      this.handlePeopleChange();
    }
  }

  addLine(person, line) {
    const own = { ...line, person: person.id };
    const isKnown = this.lines.some(({ line: { person: id, id: lineId } }) => {
      return id === own.person && lineId === own.id;
    });
    if (isKnown) return; // sent again, to be sure
    this.handlers.onLine(own);
    if (!line.final) return;
    this.lines.push({ number: this.lineCount, line: own });
    this.lines = this.lines.slice(-MAX_KEPT_LINES);
    this.lineCount += 1;
    this.save();
  }

  async sendPass(person) {
    if (this.isPaused) return;
    const { connection } = person;
    try {
      const pass = await createPass(person.lang === 'en' ? 'uk' : 'en');
      this.failedPasses = 0;
      this.relay?.send({ type: 'pass', pass }, connection);
    } catch (error) {
      // One failure may pass, and the phone asks again. Do not stop everybody for it.
      this.failedPasses += 1;
      if (this.failedPasses < PASS_MAX_FAILURES || this.isPaused) return;
      this.failedPasses = 0;
      this.handlers.onProblem(error.message);
    }
  }

  /** Phones send their total so far, so a lost message costs nothing. */
  countUsage(person, { run, input, output }) {
    if (!Number.isFinite(input) || !Number.isFinite(output)) return;
    const counted = person.usage[run] ?? { input: 0, output: 0 };
    this.meter.addUsage({
      promptTokenCount: Math.max(0, input - counted.input),
      responseTokenCount: Math.max(0, output - counted.output),
    });
    person.usage[run] = { input, output };
  }
}
