// The shared screen of own-phones mode: the code to join, the conversation, and the money.

import { STORAGE_KEYS } from './config.js';
import { CostButton } from './costButton.js';
import { getSavedKey, isUsingFakeServer } from './credentials.js';
import { GroupView } from './groupView.js';
import { HostRoom } from './hostRoom.js';
import { formatAmount } from './meter.js';
import { nameFor } from './names.js';
import { OwnerLock } from './ownerLock.js';
import { PinScreen } from './pinScreen.js';
import { toJoinCode } from './roomCode.js';
import { SpendLimit } from './spendLimit.js';
import { getHolder, loadHolder, saveHolder, showTexts, text } from './texts.js';
import qrcode from './vendor/qrcode.mjs';

const CHECK_INTERVAL_MS = 1000;
const QR_MODULE_PX = 8;
const QR_QUIET_MODULES = 4; // blank edge that scanners need
const STATE_TEXTS = { open: 'stateOpen', muted: 'stateMuted', hold: 'stateHold', away: 'stateAway' };
const READERS = ['en', 'uk'];

const byId = id => document.getElementById(id);

const views = READERS.map(reader => new GroupView(byId(`lines-for-${reader}`), reader));
const spending = new SpendLimit();
const costButton = new CostButton(byId('cost'));
const pinScreen = new PinScreen(new OwnerLock());
let pausedProblem = null; // what the paused screen is about, while it shows
let isAmountShown = false; // on the paused screen, once asked for
let hasStartedShowing = false; // the code gave way to the conversation once
let isConversationHidden = sessionStorage.getItem(STORAGE_KEYS.isRoomHidden) === 'yes';
let drawnUrl = ''; // what the code on screen says
let wakeLock = null;

const room = new HostRoom({
  onPeople: showPeople,
  onLine: showLine,
  onStatus: showStatus,
  onProblem: detail => pause({ title: 'passProblem', detail }),
  onReplaced: () => pause({ title: 'pausedTitle', detail: 'replacedDetail' }),
});

// ---------- The code to join ----------

/** @returns {string} what a phone opens after scanning */
function getJoinUrl() {
  const url = new URL('join.html', location.href);
  url.search = isUsingFakeServer() ? '?fake' : '';
  url.hash = toJoinCode(room.room);
  return url.href;
}

function drawCode() {
  const url = getJoinUrl();
  if (url === drawnUrl) return;
  drawnUrl = url;
  const code = qrcode(0, 'M'); // 0: as small as the text allows
  code.addData(url);
  code.make();
  const count = code.getModuleCount();
  const canvas = byId('qr');
  canvas.width = canvas.height = (count + 2 * QR_QUIET_MODULES) * QR_MODULE_PX;
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000000';
  for (let row = 0; row < count; row += 1) {
    for (let column = 0; column < count; column += 1) {
      if (!code.isDark(row, column)) continue;
      const x = (column + QR_QUIET_MODULES) * QR_MODULE_PX;
      const y = (row + QR_QUIET_MODULES) * QR_MODULE_PX;
      context.fillRect(x, y, QR_MODULE_PX, QR_MODULE_PX);
    }
  }
}

/** The whole screen before the conversation or while that is hidden, otherwise a small card. */
function setInviteOpen(isOpen) {
  if (!isOpen) hasStartedShowing = true;
  byId('invite').hidden = !isOpen;
  byId('invite').classList.toggle('is-card', hasStartedShowing && !isConversationHidden);
  byId('people-open').setAttribute('aria-expanded', String(isOpen));
}

/**
 * Keep the conversation on the phones, with the code on this screen in its place. This screen
 * still runs the room. The choice outlasts a reload and a new conversation, so that nothing
 * appears here unasked, and ends when the room is closed.
 */
function setConversationHidden(isHidden) {
  isConversationHidden = isHidden;
  sessionStorage.setItem(STORAGE_KEYS.isRoomHidden, isHidden ? 'yes' : 'no');
  setFinishOpen(false);
  setInviteOpen(isHidden);
  showInviteButtons();
}

function showInviteButtons() {
  byId('table').classList.toggle('is-hidden', isConversationHidden);
  const isEmpty = room.people.length === 0;
  byId('only-phones').hidden = !isConversationHidden;
  byId('use-only-phones').hidden = isConversationHidden;
  byId('show-conversation').disabled = isEmpty && !isConversationHidden;
  byId('close-room').textContent = text(isConversationHidden ? 'end' : 'closeRoom');
}

/** People may be talking while the conversation is hidden, so then it asks first. */
function handleCloseRoom() {
  if (isConversationHidden && room.people.length > 0) setFinishOpen(true);
  else goHome();
}

// ---------- People ----------

function showPeople() {
  drawCode(); // it changes when someone is removed
  const items = room.people.map(createPersonItem);
  byId('people').replaceChildren(...items);
  byId('nobody').hidden = items.length > 0;
  showInviteButtons();
  byId('people-open').textContent = `${text('addPeople')} ${items.length}`;
  for (const view of views) view.setPeople(room.people);
  showStatus();
}

function createPersonItem({ id, name, lang, state }) {
  const item = document.createElement('li');
  const label = document.createElement('b');
  const detail = document.createElement('small');
  const remove = document.createElement('button');
  const shownName = nameFor(getHolder(), name);
  label.textContent = shownName;
  detail.textContent = `${text(lang)}, ${text(STATE_TEXTS[state] ?? 'stateOpen')}`;
  remove.type = 'button';
  remove.className = 'quiet';
  remove.textContent = text('remove');
  remove.setAttribute('aria-label', text('removeName', { name: shownName }));
  remove.addEventListener('click', () => room.remove(id));
  item.append(label, detail, remove);
  return item;
}

// ---------- The conversation ----------

function showLine(line) {
  for (const view of views) view.show(line);
  // Two people are here and talking: they no longer need the code in front of them
  const canShow = !hasStartedShowing && !isConversationHidden;
  if (canShow && room.people.length > 1) setInviteOpen(false);
}

function setView(view) {
  localStorage.setItem(STORAGE_KEYS.roomView, view);
  byId('table').dataset.view = view;
  byId('view').textContent = text(view === 'flat' ? 'viewStanding' : 'viewFlat');
  showLatestLines();
}

/** After the halves change size. */
function showLatestLines() {
  for (const groupView of views) groupView.showLatest();
}

function getView() {
  return localStorage.getItem(STORAGE_KEYS.roomView) === 'flat' ? 'flat' : 'standing';
}

function showHolder() {
  showTexts();
  byId('table').dataset.holder = getHolder();
  setView(getView());
  showPeople();
  if (pausedProblem) showPausedTexts();
}

function showStatus() {
  const isFine = room.isConnected || room.isPaused;
  let notice = '';
  if (!isFine) {
    notice = `${text('connecting')} ${room.relay?.trouble ?? ''}`;
  } else if (spending.isNear && !room.isPaused) {
    notice = text('nearLimit');
  }
  byId('notice').textContent = notice;
  byId('invite-notice').textContent = notice;
  costButton.update(room.meter.formatCost(), spending.isNear);
}

// ---------- Spending and pausing ----------

function checkSpending() {
  if (pausedProblem || room.people.length === 0) return;
  spending.update();
  spending.save();
  room.save();
  showStatus();
  if (spending.isReached) pause({ title: 'limitTitle', detail: '' });
}

/** Phones stop using Gemini when they hear of it, or when they stop hearing from here. */
function pause(problem) {
  pausedProblem = problem;
  isAmountShown = false;
  room.setPaused(true);
  setFinishOpen(false);
  setInviteOpen(false);
  showPausedTexts();
  byId('paused').hidden = false;
}

function showPausedTexts() {
  let { title, detail } = pausedProblem;
  title = text(title);
  detail = text(detail);
  if (spending.isReached) {
    title = text('limitTitle');
    detail = text('limitDetail');
    if (isAmountShown) {
      detail = text('limitAmounts', {
        spent: formatAmount(spending.spent),
        limit: formatAmount(spending.limit),
      });
    }
  }
  byId('paused-title').textContent = title;
  byId('paused-detail').textContent = detail;
  byId('resume').textContent = text(spending.isReached ? 'continue' : 'resume');
  byId('show-amount').hidden = !spending.isReached || isAmountShown;
}

async function resume() {
  if (spending.isReached) {
    if (!(await pinScreen.unlock())) return;
    spending.extend();
  }
  if (pausedProblem.detail === 'replacedDetail') {
    location.reload(); // takes the room back from the other tab
    return;
  }
  pausedProblem = null;
  byId('paused').hidden = true;
  room.setPaused(false);
  if (isConversationHidden) setInviteOpen(true);
  showStatus();
  keepScreenOn();
}

// ---------- Ending ----------

function setFinishOpen(isOpen) {
  // While the conversation is hidden, the panel opens over the code instead
  if (isOpen && !isConversationHidden) setInviteOpen(false);
  byId('finish').hidden = !isOpen;
  byId('end').setAttribute('aria-expanded', String(isOpen));
}

async function closeRoom() {
  spending.update();
  spending.save();
  await room.close();
  for (const view of views) view.clear();
}

async function goHome() {
  await closeRoom();
  sessionStorage.removeItem(STORAGE_KEYS.isRoomHidden);
  location.href = `./${location.search}`;
}

async function startNewRoom() {
  await closeRoom();
  setFinishOpen(false);
  await openRoom();
}

async function openRoom() {
  hasStartedShowing = false;
  await room.open();
  spending.resetIfStale();
  spending.follow(room.meter);
  showPeople();
  setInviteOpen(true);
  if (spending.isReached) pause({ title: 'limitTitle', detail: '' });
}

// ---------- Screen lock ----------

async function keepScreenOn() {
  if (!('wakeLock' in navigator) || document.hidden) return;
  try {
    await wakeLock?.release();
    wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    wakeLock = null; // refused, for example in Low Power Mode
  }
}

function handleVisibilityChange() {
  if (document.hidden) {
    room.save();
    return;
  }
  keepScreenOn();
  room.relay?.check();
  room.sendState();
}

// ---------- Start ----------

for (const button of document.querySelectorAll('.language-switch')) {
  button.addEventListener('click', () => {
    saveHolder(getHolder() === 'en' ? 'uk' : 'en');
    showHolder();
  });
}
byId('view').addEventListener('click', () => setView(getView() === 'flat' ? 'standing' : 'flat'));
byId('people-open').addEventListener('click', () => setInviteOpen(byId('invite').hidden));
byId('invite-close').addEventListener('click', () => setInviteOpen(false));
byId('show-conversation').addEventListener('click', () => setConversationHidden(false));
byId('hide-conversation').addEventListener('click', () => setConversationHidden(true));
byId('use-only-phones').addEventListener('click', () => setConversationHidden(true));
byId('close-room').addEventListener('click', handleCloseRoom);
byId('end').addEventListener('click', () => setFinishOpen(byId('finish').hidden));
byId('keep-talking').addEventListener('click', () => setFinishOpen(false));
byId('new-room').addEventListener('click', startNewRoom);
byId('end-conversation').addEventListener('click', goHome);
byId('end-paused').addEventListener('click', goHome);
byId('show-amount').addEventListener('click', () => {
  isAmountShown = true;
  showPausedTexts();
});
byId('resume').addEventListener('click', resume);
// Safari may only allow the screen lock after a tap
document.addEventListener('click', () => { if (!wakeLock) keepScreenOn(); });
document.addEventListener('visibilitychange', handleVisibilityChange);
window.addEventListener('resize', showLatestLines);

async function begin() {
  loadHolder();
  if (!getSavedKey() && !isUsingFakeServer()) {
    location.replace('./');
    return;
  }
  if (room.restore()) {
    spending.follow(room.meter);
    showHolder();
    for (const { line } of room.lines) for (const view of views) view.show(line);
    hasStartedShowing = room.people.length > 0;
    setInviteOpen(!hasStartedShowing || isConversationHidden);
    // A pause for the limit, or for Google's refusal, still stands
    if (room.isPaused) pause({ title: 'pausedTitle', detail: 'pageReloaded' });
  } else {
    await openRoom();
    showHolder();
  }
  setInterval(checkSpending, CHECK_INTERVAL_MS);
  keepScreenOn();
}

begin();
