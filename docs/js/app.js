// Page wiring: screens, buttons, status strip, app switching, and the saved transcript.

import { CHANNELS, STORAGE_KEYS } from './config.js';
import { Conversation } from './conversation.js';
import { forgetKey, getSavedKey, isUsingFakeServer, saveKey } from './credentials.js';
import { Meter } from './meter.js';
import { MicCheck } from './micCheck.js';
import { NoisePanel } from './noisePanel.js';
import { SpendLimit } from './spendLimit.js';
import { TableView } from './tableView.js';

const END_CONFIRM_MS = 3000;
const SAVE_INTERVAL_MS = 2000;
const MAX_SAVED_LINES = 60;
// Level bar range: background noise to loud speech
const BAR_FLOOR_DB = -60;
const BAR_CEILING_DB = -15;

const byId = id => document.getElementById(id);
const screens = ['setup', 'home', 'mics', 'consent', 'table'];
const levelBars = [byId('level-me'), byId('level-them')];

const view = new TableView(
  { me: byId('lines-me'), them: byId('lines-them') },
  { me: byId('said-me'), them: byId('said-them') },
);
const conversation = new Conversation({
  onPaused: showPaused,
  onStatus: showStatus,
  onLevels: showLevels,
  onHeard: (speaker, text) => view.showHeard(speaker, text),
  onMicCheck: showMicCheckLevels,
});
const micCheck = new MicCheck();
const noisePanel = new NoisePanel(thresholdDb => { conversation.gate.thresholdDb = thresholdDb; });
conversation.areMicsSwapped = localStorage.getItem(STORAGE_KEYS.areMicsSwapped) === 'yes';
const spending = new SpendLimit();
spending.follow(conversation.meter);
let savedLines = [];
let hiddenAt = null;
let wakeLock = null;
let endTimer = null;
let saveTimer = null;

conversation.feed.subscribe(caption => view.showCaption(caption));
conversation.feed.subscribe(caption => {
  if (!caption.final) return;
  savedLines.push(caption);
  savedLines = savedLines.slice(-MAX_SAVED_LINES);
});

// ---------- Screens ----------

function showScreen(name) {
  for (const screen of screens) byId(screen).hidden = screen !== name;
}

function showHome() {
  const hasKey = Boolean(getSavedKey()) || isUsingFakeServer();
  showScreen(hasKey ? 'home' : 'setup');
  spending.resetIfStale();
  byId('spend-limit').value = String(spending.limit);
  byId('spent').textContent = spending.spent > 0 ? `About ${formatAmount(spending.spent)} used so far.` : '';
}

// ---------- Spending ----------

function formatAmount(amount) {
  return `US$${amount.toFixed(2)}`;
}

function checkSpending() {
  spending.update();
  if (spending.isReached) conversation.pause('limit', '');
}

// ---------- Which mic is whose ----------

async function openMicCheck() {
  showScreen('mics');
  micCheck.reset();
  try {
    await conversation.startMicCheck();
  } catch (error) {
    micCheck.showWarning(describeMicError(error));
  }
}

function showMicCheckLevels(levelsDb) {
  let warning = '';
  if (conversation.isMono) {
    warning = 'Both mics sound the same. Set the receiver to Stereo.';
  } else if (!conversation.isUsingReceiver) {
    warning = 'Not using the DJI mics. Plug in the receiver, then go back and start again.';
  }
  micCheck.showWarning(warning);
  micCheck.showLevels(levelsDb);
}

function setMicsSwapped(areSwapped) {
  conversation.setMicsSwapped(areSwapped);
  // Kept so that Resume after a page reload uses the same mics
  localStorage.setItem(STORAGE_KEYS.areMicsSwapped, areSwapped ? 'yes' : 'no');
}

/** Leave before the conversation starts: the mic must not stay on. */
function cancelStart() {
  conversation.stop();
  showHome();
}

// ---------- Starting, pausing, ending ----------

async function startConversation() {
  showScreen('table');
  spending.resetIfStale();
  if (spending.isReached) {
    showPaused({ kind: 'limit', detail: '' });
    return;
  }
  byId('paused').hidden = true;
  byId('notice').textContent = 'Starting…';
  try {
    await conversation.start();
  } catch (error) {
    showPaused({ kind: 'mic', detail: describeMicError(error) });
    return;
  }
  saveConversation();
  clearInterval(saveTimer);
  saveTimer = setInterval(saveConversation, SAVE_INTERVAL_MS);
  keepScreenOn();
}

function describeMicError(error) {
  if (error.name === 'NotAllowedError') {
    return 'Safari is not allowed to use the microphone. Allow it for this site, then resume.';
  }
  if (error.name === 'NotFoundError') return 'No microphone found. Plug in the receiver.';
  return error.message;
}

/** Resume button. At the spending limit it also allows the same amount again. */
function resumeConversation() {
  if (spending.isReached) spending.extend();
  startConversation();
}

function showPaused({ kind, detail }) {
  let title = 'Translation is paused';
  if (kind === 'refused') title = 'Gemini refused the connection';
  // Whatever the cause, Resume spends more from here, so the limit must be what it says
  if (spending.isReached) {
    title = 'Spending limit reached';
    detail =
      `About ${formatAmount(spending.spent)} used so far. ` +
      `Continue allows another ${formatAmount(spending.limit)}.`;
  }
  byId('paused-title').textContent = title;
  byId('paused-detail').textContent = detail;
  byId('resume').textContent = spending.isReached ? 'Continue' : 'Resume';
  byId('change-key').hidden = kind !== 'refused';
  byId('paused').hidden = false;
  clearInterval(saveTimer);
  saveConversation();
  showStatus();
  releaseScreen();
}

function endConversation() {
  conversation.stop();
  spending.update();
  spending.save();
  clearInterval(saveTimer);
  releaseScreen();
  // Nothing is kept once a conversation ends
  sessionStorage.removeItem(STORAGE_KEYS.conversation);
  savedLines = [];
  conversation.clearHeard();
  conversation.meter = new Meter();
  spending.follow(conversation.meter);
  conversation.hasUsedReceiver = false;
  view.clear();
  noisePanel.setOpen(false);
  byId('paused').hidden = true;
  showHome();
}

/** The End button sits between two people, so it needs a second tap. */
function handleEndTap() {
  const button = byId('end');
  if (endTimer) {
    clearTimeout(endTimer);
    endTimer = null;
    button.textContent = 'End';
    endConversation();
    return;
  }
  button.textContent = 'Tap to end';
  endTimer = setTimeout(() => {
    endTimer = null;
    button.textContent = 'End';
  }, END_CONFIRM_MS);
}

// ---------- Status strip ----------

function showStatus() {
  let notice = '';
  if (!conversation.isRunning) {
    notice = 'Paused';
  } else if (!conversation.isConnected) {
    notice = 'Connecting…';
  } else if (conversation.isMono) {
    notice = 'Mono: set receiver to Stereo';
  } else if (conversation.swapDetector.looksSwapped) {
    notice = 'Mics look swapped: tap Mics, then Swap';
  } else if (!conversation.isUsingReceiver) {
    notice = 'Not using the DJI mics';
  }
  byId('notice').textContent = notice;
  showMeter();
}

function showMeter() {
  byId('time').textContent = conversation.meter.formatTime();
  byId('cost').textContent = conversation.meter.formatCost();
}

function showLevels(levelsDb, isIgnored) {
  levelBars.forEach((bar, index) => {
    const share = (levelsDb[index] - BAR_FLOOR_DB) / (BAR_CEILING_DB - BAR_FLOOR_DB);
    bar.style.transform = `scaleX(${Math.max(0, Math.min(1, share))})`;
    bar.classList.toggle('ignored', isIgnored[index]);
  });
  noisePanel.showLevels(levelsDb, isIgnored);
  noisePanel.showLanguages(conversation.swapDetector.languages);
  checkSpending();
  showMeter();
}

// ---------- Transcript that survives an iOS page reload (this tab only) ----------

function saveConversation() {
  const saved = { lines: savedLines, meter: conversation.meter };
  sessionStorage.setItem(STORAGE_KEYS.conversation, JSON.stringify(saved));
  spending.save();
}

/** @returns {boolean} true if a conversation was interrupted by a reload */
function restoreConversation() {
  const stored = sessionStorage.getItem(STORAGE_KEYS.conversation);
  if (!stored) return false;
  const saved = JSON.parse(stored);
  savedLines = saved.lines;
  for (const line of savedLines) view.showCaption(line);
  conversation.meter = new Meter(saved.meter);
  spending.follow(conversation.meter);
  showScreen('table');
  // Safari needs a tap before audio can start again
  showPaused({ kind: 'mic', detail: 'The page was reloaded. Tap to carry on.' });
  return true;
}

// ---------- Screen lock and app switching ----------

async function keepScreenOn() {
  if (!('wakeLock' in navigator) || document.hidden) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    // Refused, for example in Low Power Mode. Translation still works.
    wakeLock = null;
  }
}

function releaseScreen() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

function handleVisibilityChange() {
  if (document.hidden) {
    hiddenAt = Date.now();
    if (conversation.isRunning) saveConversation();
    return;
  }
  const awayMs = hiddenAt === null ? 0 : Date.now() - hiddenAt;
  hiddenAt = null;
  if (!byId('mics').hidden && !conversation.mic.isLive) openMicCheck();
  if (!conversation.isRunning) return;
  keepScreenOn(); // iOS drops the lock whenever the page is hidden
  conversation.returnFromAway(awayMs);
}

// ---------- Buttons ----------

byId('key-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = byId('key-input');
  if (!input.value.trim()) return;
  saveKey(input.value);
  input.value = '';
  showHome();
});
byId('forget-key').addEventListener('click', () => {
  forgetKey();
  showHome();
});
byId('change-key').addEventListener('click', () => {
  forgetKey();
  endConversation();
});
byId('new-conversation').addEventListener('click', openMicCheck);
byId('mic-continue').addEventListener('click', () => {
  setMicsSwapped(micCheck.mine === 1);
  showScreen('consent');
});
byId('mic-cancel').addEventListener('click', cancelStart);
byId('consent-no').addEventListener('click', cancelStart);
byId('consent-yes').addEventListener('click', startConversation);
byId('resume').addEventListener('click', resumeConversation);
byId('spend-limit').addEventListener('change', event => {
  spending.setLimit(Number(event.target.value));
});
byId('swap-mics').addEventListener('click', () => setMicsSwapped(!conversation.areMicsSwapped));
byId('end').addEventListener('click', handleEndTap);
byId('end-paused').addEventListener('click', endConversation);
document.addEventListener('visibilitychange', handleVisibilityChange);

// The panels say who they belong to, for screen readers and the right hyphenation
for (const { speaker, target } of CHANNELS) byId(`lines-${speaker}`).lang = target;

if (!restoreConversation()) showHome();
