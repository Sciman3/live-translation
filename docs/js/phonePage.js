// A person's own phone: join, talk, and read everyone else in their own language.

import {
  HOST_MISSING_AFTER_MS,
  KEEP_LINES_MS,
  PHONE_METER_MAX_DB,
  PHONE_METER_MIN_DB,
  STORAGE_KEYS,
} from './config.js';
import { GroupView } from './groupView.js';
import { PassHolder } from './passes.js';
import { PhoneSpeaker } from './phoneSpeaker.js';
import { RelayClient } from './relayClient.js';
import { randomCode, readJoinCode } from './roomCode.js';
import { getOther, loadHolder, saveHolder, showTexts, text } from './texts.js';

const CHECK_INTERVAL_MS = 2000;
const JOIN_RETRY_MS = 3000;
const MAX_SHOWN_LINES = 300; // a long evening, to scroll back through
const SCREENS = ['no-code', 'speaks', 'details', 'talk', 'message'];

const byId = id => document.getElementById(id);

const view = new GroupView(byId('lines'), 'en', MAX_SHOWN_LINES);
const passes = new PassHolder(() => relay?.send({ type: 'pass' }, 'host'));
const languageNames = {
  en: new Intl.DisplayNames(['en'], { type: 'language' }),
  uk: new Intl.DisplayNames(['uk'], { type: 'language' }),
};
let code = null;
let person = null; // {token, name, lang, roomId}: who this phone is in this room
let ownId = null; // set once the shared screen has let them in
let relay = null;
let speaker = null;
let lastHeardFromHost = 0;
let isHostPaused = false;
let sentUsage = '';
let recentLines = []; // {line, at}: final ones, in case the shared screen missed them
let checkTimer = null;
let joinTimer = null;
let hiddenAt = null;
let wakeLock = null;

function showScreen(name) {
  for (const screen of SCREENS) byId(screen).hidden = screen !== name;
}

/** @param {{label: string, action: () => void}} [button] */
function showMessage(titleKey, bodyKey = '', button = null) {
  byId('message-title').textContent = text(titleKey);
  byId('message-body').textContent = text(bodyKey);
  byId('message-button').hidden = !button;
  if (button) {
    byId('message-button').textContent = text(button.label);
    byId('message-button').onclick = button.action;
  }
  showScreen('message');
}

// ---------- Joining ----------

function loadPerson() {
  const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEYS.person));
  return saved?.roomId === code.roomId ? saved : null;
}

function chooseLanguage(language) {
  saveHolder(language);
  showTexts();
  view.setReader(language);
  byId('lines').dataset.empty = text('talkAppearsHere');
  byId('name').value = person?.name ?? localStorage.getItem(STORAGE_KEYS.personName) ?? '';
  byId('join-warning').textContent = '';
  showScreen('details');
}

/** Runs in the tap on "I agree, join": Safari starts the mic only then. */
async function join(event) {
  event.preventDefault();
  const name = byId('name').value.trim();
  if (!name) return;
  const lang = view.reader;
  localStorage.setItem(STORAGE_KEYS.personName, name); // so that next time is quicker
  // The same token lets a reloaded page come back as the same person
  const token = person?.token ?? randomCode(16);
  person = { token, name, lang, roomId: code.roomId };
  sessionStorage.setItem(STORAGE_KEYS.person, JSON.stringify(person));

  byId('join').disabled = true;
  byId('join-warning').textContent = '';
  speaker = createSpeaker(lang);
  try {
    await speaker.start();
  } catch (error) {
    speaker.stop();
    speaker = null;
    byId('join-warning').textContent = text(describeMicError(error));
    return;
  } finally {
    byId('join').disabled = false;
  }
  byId('own-name').textContent = name;
  showControls();
  showScreen('talk');
  connect();
  keepScreenOn();
}

function describeMicError(error) {
  if (error.name === 'NotAllowedError') return 'micNotAllowed';
  if (error.name === 'NotFoundError') return 'micNotFound';
  return error.message;
}

function createSpeaker(lang) {
  const created = new PhoneSpeaker(lang, passes, {
    onLine: sendLine,
    onLevel: showLevel,
    onVoice: db => {
      if (ownId !== null) relay?.sendToPhones({ type: 'voice', db: Math.round(db) });
    },
    onStatus: showStatus,
    onMicLost: () => {
      // iOS may take the mic while the page is hidden; coming back asks for it again
      if (!document.hidden) askToCarryOn();
    },
    onRefused: reason => {
      stopEverything();
      showMessage('refusedTitle', reason, { label: 'joinAgain', action: () => location.reload() });
    },
  });
  created.mic.reducesNoise = byId('reduce-noise').checked;
  created.roomGate.fixedDb = byId('gate-auto').checked ? null : byId('gate').valueAsNumber;
  return created;
}

function connect() {
  relay = new RelayClient(code, {
    onOpen: () => {
      ownId = null; // a new connection has to be let in again
      askToJoin();
    },
    onMessage: (from, message) => handleMessage(from, message),
    onLost: showStatus,
    onEnded: handleEnded,
  });
  relay.start();
  clearInterval(checkTimer);
  checkTimer = setInterval(check, CHECK_INTERVAL_MS);
}

function askToJoin() {
  clearTimeout(joinTimer);
  if (ownId !== null || !relay) return;
  const { token, name, lang } = person;
  relay.send({ type: 'join', token, name, lang, door: code.door }, 'host');
  // The shared screen may be away for a moment and not have heard
  joinTimer = setTimeout(askToJoin, JOIN_RETRY_MS);
}

// ---------- Messages ----------

function handleMessage(from, message) {
  if (message.type === 'line') {
    view.show(message.line);
    return;
  }
  if (message.type === 'voice') {
    speaker?.nearest.addReport(message.db);
    return;
  }
  if (message.type === 'lines' && from === 'host') {
    for (const line of message.lines) view.show(line);
    return;
  }
  if (from !== 'host') return; // everything else is only the shared screen's to say
  lastHeardFromHost = Date.now();
  if (message.type === 'welcome') {
    ownId = message.person;
    view.ownId = ownId;
    passes.keepFresh();
    sendMode();
  } else if (message.type === 'refused') {
    stopEverything();
    showMessage(`${message.reason}Title`, `${message.reason}Body`);
  } else if (message.type === 'pass') {
    passes.accept(message.pass);
  } else if (message.type === 'resend') {
    if (ownId !== null) resendLines(message.sinceMs);
  } else if (message.type === 'state') {
    isHostPaused = message.isPaused;
    view.setPeople(message.people);
  }
  updatePermission();
}

function handleEnded(reason) {
  stopEverything();
  view.clear();
  sessionStorage.removeItem(STORAGE_KEYS.person);
  person = null;
  if (reason === 'removed') showMessage('removedTitle');
  else if (reason === 'full') showMessage('fullTitle', 'fullBody');
  else showMessage('endedTitle', 'endedBody');
}

function sendLine(line) {
  if (line.final) keepLine(line);
  if (ownId === null) return;
  const own = { ...line, person: ownId };
  view.show(own); // the relay does not send it back here
  relay?.send({ type: 'line', line: own });
}

function keepLine(line) {
  const now = Date.now();
  recentLines = recentLines.filter(({ at }) => now - at < KEEP_LINES_MS);
  recentLines.push({ line, at: now });
}

function resendLines(sinceMs) {
  const now = Date.now();
  for (const { line, at } of recentLines) {
    if (now - at < sinceMs) relay.send({ type: 'line', line: { ...line, person: ownId } }, 'host');
  }
}

/** The shared screen enforces the spending limit, so without it Gemini is not used. */
function updatePermission() {
  const isHostHere = Date.now() - lastHeardFromHost < HOST_MISSING_AFTER_MS;
  speaker?.setAllowed(ownId !== null && isHostHere && !isHostPaused);
  showStatus();
}

function check() {
  if (!speaker) return;
  updatePermission();
  if (speaker.isAllowed) passes.keepFresh();
  speaker.checkSession();
  sendUsage();
}

function sendUsage() {
  const usage = JSON.stringify(speaker.usage);
  if (usage === sentUsage || ownId === null) return;
  sentUsage = usage;
  relay.send({ type: 'usage', run: speaker.run, ...speaker.usage }, 'host');
}

// ---------- Talking ----------

function sendMode() {
  let state = 'open';
  if (speaker.mustHold) state = 'hold';
  else if (speaker.isMuted) state = 'muted';
  relay?.send({ type: 'status', state }, 'host');
}

function setMustHold(mustHold) {
  speaker.mustHold = mustHold;
  speaker.isHolding = false;
  speaker.isMuted = false;
  showControls();
  sendMode();
}

function toggleMute() {
  if (speaker.mustHold) return;
  speaker.isMuted = !speaker.isMuted;
  showControls();
  sendMode();
}

function setHolding(isHolding) {
  if (!speaker?.mustHold) return;
  speaker.isHolding = isHolding;
  byId('talk-button').classList.toggle('is-on', isHolding);
}

function showControls() {
  const { mustHold, isMuted } = speaker;
  const button = byId('talk-button');
  byId('mode-free').setAttribute('aria-pressed', String(!mustHold));
  byId('mode-hold').setAttribute('aria-pressed', String(mustHold));
  button.classList.toggle('is-hold', mustHold);
  button.classList.toggle('is-on', !mustHold && isMuted);
  if (mustHold) button.textContent = text('holdToTalk');
  else button.textContent = text(isMuted ? 'unmute' : 'mute');
  showStatus();
}

function showStatus() {
  if (!speaker) return;
  let notice = text('listening');
  if (!relay?.isOpen) {
    notice = `${text('connecting')} ${relay?.trouble ?? ''}`;
  } else if (ownId === null) {
    notice = text('joining');
  } else if (isHostPaused) {
    notice = text('pausedByScreen');
  } else if (!speaker.isAllowed) {
    notice = text('waitingForScreen');
  } else if (!speaker.session.isHealthy) {
    notice = text('connecting');
  } else if (speaker.mustHold) {
    notice = text('holdNotice');
  } else if (speaker.isMuted) {
    notice = text('mutedNotice');
  } else if (speaker.hearsOtherLanguage) {
    notice = text('hearsOther', { language: languageNames[view.reader].of(getOther()) });
  }
  byId('notice').textContent = notice;
}

/** Where a level falls on the bar, from 0 to 1. */
function toShare(levelDb) {
  const share = (levelDb - PHONE_METER_MIN_DB) / (PHONE_METER_MAX_DB - PHONE_METER_MIN_DB);
  return Math.max(0, Math.min(1, share));
}

function showLevel({ levelDb, thresholdDb, isSending }) {
  byId('level').style.transform = `scaleX(${toShare(levelDb)})`;
  byId('level').classList.toggle('ignored', !isSending);
  const usesGate = Number.isFinite(thresholdDb); // not while muted or holding the button
  byId('gate-line').hidden = !usesGate;
  if (!usesGate) return;
  // On automatic the slider follows the room, so line and thumb are always the same thing
  if (byId('gate-auto').checked) byId('gate').value = thresholdDb;
  byId('gate-line').style.left = `${toShare(byId('gate').valueAsNumber) * 100}%`;
}

function loadGate() {
  const saved = localStorage.getItem(STORAGE_KEYS.phoneGate);
  byId('gate').min = PHONE_METER_MIN_DB;
  byId('gate').max = PHONE_METER_MAX_DB;
  byId('gate-auto').checked = saved === null;
  if (saved !== null) byId('gate').value = saved;
}

/** Moving the slider takes over from automatic. */
function setGate(isAutomatic) {
  const levelDb = byId('gate').valueAsNumber;
  byId('gate-auto').checked = isAutomatic;
  speaker.roomGate.fixedDb = isAutomatic ? null : levelDb;
  byId('gate-line').style.left = `${toShare(levelDb) * 100}%`;
  if (isAutomatic) localStorage.removeItem(STORAGE_KEYS.phoneGate);
  else localStorage.setItem(STORAGE_KEYS.phoneGate, levelDb);
}

async function changeNoiseReduction() {
  try {
    await speaker.setReducesNoise(byId('reduce-noise').checked);
  } catch {
    askToCarryOn();
  }
}

// ---------- Stopping, and coming back ----------

function stopEverything() {
  clearInterval(checkTimer);
  clearTimeout(joinTimer);
  if (speaker && ownId !== null) sendUsage();
  speaker?.stop();
  speaker = null;
  relay?.stop();
  relay = null;
  ownId = null;
  isHostPaused = false;
  sentUsage = '';
  recentLines = [];
  passes.discard();
  releaseScreen();
}

async function leave() {
  sendUsage();
  relay.send({ type: 'leave' }, 'host');
  await relay.sending; // before the connection goes
  stopEverything();
  view.clear();
  sessionStorage.removeItem(STORAGE_KEYS.person);
  person = null;
  showMessage('leftTitle', '', { label: 'joinAgain', action: () => showScreen('speaks') });
}

/** iOS wants a tap before it gives the mic back. */
function askToCarryOn() {
  speaker.setAllowed(false);
  showMessage('micStoppedTitle', '', {
    label: 'carryOn',
    action: async () => {
      try {
        await speaker.start();
      } catch (error) {
        byId('message-body').textContent = text(describeMicError(error));
        return;
      }
      showScreen('talk');
      updatePermission();
    },
  });
}

async function handleVisibilityChange() {
  if (!speaker) return;
  if (document.hidden) {
    hiddenAt = Date.now();
    relay?.send({ type: 'status', state: 'away' }, 'host');
    return;
  }
  const awayMs = hiddenAt === null ? 0 : Date.now() - hiddenAt;
  hiddenAt = null;
  keepScreenOn();
  relay?.check();
  const isMicBack = await speaker.returnFromAway(awayMs);
  if (!speaker || document.hidden) return;
  sendMode();
  if (!isMicBack) askToCarryOn();
}

async function keepScreenOn() {
  if (!('wakeLock' in navigator) || document.hidden) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    wakeLock = null; // refused, for example in Low Power Mode
  }
}

function releaseScreen() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

// ---------- Start ----------

byId('speaks-en').addEventListener('click', () => chooseLanguage('en'));
byId('speaks-uk').addEventListener('click', () => chooseLanguage('uk'));
byId('change-language').addEventListener('click', () => showScreen('speaks'));
byId('join-form').addEventListener('submit', join);
byId('leave').addEventListener('click', leave);
byId('settings-open').addEventListener('click', () => {
  byId('settings').hidden = !byId('settings').hidden;
  byId('settings-open').setAttribute('aria-expanded', String(!byId('settings').hidden));
  view.showLatest(); // the text has less room now
});
byId('mode-free').addEventListener('click', () => setMustHold(false));
byId('mode-hold').addEventListener('click', () => setMustHold(true));
byId('talk-button').addEventListener('click', toggleMute);
byId('talk-button').addEventListener('pointerdown', event => {
  setHolding(true);
  // Still counts when the finger slides off the button
  byId('talk-button').setPointerCapture(event.pointerId);
});
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  byId('talk-button').addEventListener(name, () => setHolding(false));
}
byId('talk-button').addEventListener('contextmenu', event => event.preventDefault());
byId('gate').addEventListener('input', () => setGate(false));
byId('gate-auto').addEventListener('change', event => setGate(event.target.checked));
byId('reduce-noise').addEventListener('change', changeNoiseReduction);
document.addEventListener('visibilitychange', handleVisibilityChange);
window.addEventListener('resize', () => view.showLatest());
// Another code scanned into the same tab
window.addEventListener('hashchange', () => location.reload());

function begin() {
  loadHolder();
  showTexts();
  loadGate();
  code = readJoinCode(location.hash);
  if (!code) {
    showScreen('no-code');
    return;
  }
  person = loadPerson();
  if (person) chooseLanguage(person.lang); // the page was reloaded: one tap to come back
  else showScreen('speaks');
}

begin();
