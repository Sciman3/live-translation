// Page wiring: screens, buttons, status strip, app switching, and the saved transcript.

import { STORAGE_KEYS } from './config.js';
import { Conversation } from './conversation.js';
import { CostButton } from './costButton.js';
import { forgetKey, getSavedKey, isUsingFakeServer, saveKey } from './credentials.js';
import { formatAmount, Meter } from './meter.js';
import { MicCheck } from './micCheck.js';
import { NoisePanel } from './noisePanel.js';
import { OwnerLock } from './ownerLock.js';
import { PinScreen } from './pinScreen.js';
import { SpendLimit } from './spendLimit.js';
import { TableView } from './tableView.js';
import { getHolder, loadHolder, saveHolder, showTexts, text } from './texts.js';

const SAVE_INTERVAL_MS = 2000;
const MAX_SAVED_LINES = 60;
// Level bar range: background noise to loud speech
const BAR_FLOOR_DB = -60;
const BAR_CEILING_DB = -15;

const byId = id => document.getElementById(id);
const screens = ['setup', 'home', 'speaks', 'mics', 'consent', 'table'];
const levelBars = [byId('level-en'), byId('level-uk')];

const view = new TableView(
  { en: byId('lines-en'), uk: byId('lines-uk') },
  { en: byId('said-en'), uk: byId('said-uk') },
);
loadHolder(); // before anything is written on the page
const conversation = new Conversation({
  onPaused: showPaused,
  onStatus: showStatus,
  onLevels: showLevels,
  onHeard: (speaker, words) => view.showHeard(speaker, words),
  onMicCheck: showMicCheckLevels,
});
const micCheck = new MicCheck();
const noisePanel = new NoisePanel(thresholdsDb => { conversation.gate.thresholdsDb = thresholdsDb; });
conversation.areMicsSwapped = localStorage.getItem(STORAGE_KEYS.areMicsSwapped) === 'yes';
const spending = new SpendLimit();
const costButton = new CostButton(byId('cost'));
const ownerLock = new OwnerLock();
const pinScreen = new PinScreen(ownerLock);
spending.follow(conversation.meter);
let savedLines = [];
let hiddenAt = null;
let wakeLock = null;
let pausedProblem = null; // what the paused screen is about, while it shows
let isAmountShown = false; // on the paused screen, once asked for
let usesPhones = false; // the switch on the home screen; the clip-on mics are the main mode
let isNextPerson = false; // the language question follows a conversation on the same mics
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
  // The table has its own switch, and the language question is one
  byId('page-language').hidden = name === 'table' || name === 'speaks';
}

function showHome() {
  const hasKey = Boolean(getSavedKey()) || isUsingFakeServer();
  showScreen(hasKey ? 'home' : 'setup');
  spending.resetIfStale();
  byId('spend-limit').value = String(spending.limit);
  setUsageOpen(false);
  showSpent();
  showPinButton();
  showMode();
}

/** Amounts are out of sight until asked for, so that no guest feels like a burden. */
function setUsageOpen(isOpen) {
  byId('usage').hidden = !isOpen;
  byId('usage-open').setAttribute('aria-expanded', String(isOpen));
}

function setUsesPhones(isOn) {
  usesPhones = isOn;
  showMode();
}

function showMode() {
  byId('mode-mics').setAttribute('aria-pressed', String(!usesPhones));
  byId('mode-phones').setAttribute('aria-pressed', String(usesPhones));
  byId('home-body').textContent = text(usesPhones ? 'phonesHomeBody' : 'homeBody');
}

/** The other mode has a page of its own, so that neither can get in the other's way. */
function startNewConversation() {
  if (usesPhones) location.href = `group.html${location.search}`;
  else askLanguage(false);
}

function showPinButton() {
  byId('change-pin').textContent = text(ownerLock.hasPin ? 'pinChange' : 'pinSet');
}

function showSpent() {
  const amount = formatAmount(spending.spent);
  byId('spent').textContent = spending.spent > 0 ? text('spent', { amount }) : '';
  byId('home-near-limit').hidden = !spending.isNear;
}

// ---------- Who is running the app ----------

/** Turn the whole app to face a speaker of this language. The mics stay as they are. */
function setHolder(language) {
  saveHolder(language);
  showHolder();
}

function showHolder() {
  showTexts();
  byId('table').dataset.holder = getHolder();
  noisePanel.apply();
  setView(getView());
  showSpent();
  showPinButton();
  showMode();
  showStatus();
  if (pausedProblem) showPausedTexts();
}

/** Flat: the halves face opposite ways. Standing: two columns, both read from one side. */
function setView(name) {
  localStorage.setItem(STORAGE_KEYS.tableView, name);
  byId('table').dataset.view = name;
  byId('view').textContent = text(name === 'flat' ? 'viewStanding' : 'viewFlat');
  view.showLatest();
}

function getView() {
  return localStorage.getItem(STORAGE_KEYS.tableView) === 'standing' ? 'standing' : 'flat';
}

function switchLanguage() {
  setHolder(getHolder() === 'en' ? 'uk' : 'en');
  // The mic step listens for the holder, who may now be the other person
  if (!byId('mics').hidden) micCheck.reset();
}

/** @param {boolean} isSameMics true when the last conversation has only just ended */
function askLanguage(isSameMics) {
  isNextPerson = isSameMics;
  showScreen('speaks');
}

function chooseLanguage(language) {
  // The same holder is still wearing the same mic, so there is nothing to find out
  const canKeepMics = isNextPerson && language === getHolder();
  setHolder(language);
  if (canKeepMics) {
    showScreen('consent');
  } else {
    openMicCheck();
  }
}

// ---------- Spending ----------

function checkSpending() {
  const wasNear = spending.isNear;
  spending.update();
  if (spending.isReached) conversation.pause('limit', '');
  if (spending.isNear !== wasNear) showStatus();
}

// ---------- Which mic is whose ----------

async function openMicCheck() {
  showScreen('mics');
  micCheck.reset();
  conversation.hasUsedReceiver = false;
  try {
    await conversation.startMicCheck();
  } catch (error) {
    micCheck.showWarning(text(describeMicError(error)));
  }
}

function showMicCheckLevels(levelsDb) {
  let warning = '';
  if (conversation.isMono) {
    warning = text('monoWarning');
  } else if (!conversation.isUsingReceiver) {
    warning = text('noReceiverWarning');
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
  hidePaused();
  byId('notice').textContent = text('starting');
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

/** @returns {string} key in texts.js, or the browser's own words */
function describeMicError(error) {
  if (error.name === 'NotAllowedError') return 'micNotAllowed';
  if (error.name === 'NotFoundError') return 'micNotFound';
  return error.message;
}

/** Resume button. At the spending limit it also allows the same amount again. */
async function resumeConversation() {
  if (!spending.isReached) {
    startConversation();
    return;
  }
  if (!ownerLock.hasPin) {
    spending.extend();
    startConversation();
    return;
  }
  if (!(await pinScreen.unlock())) return;
  spending.extend();
  // Safari may refuse to start audio this long after the tap, so Resume needs a new one
  showPaused({ kind: 'limit', detail: 'limitRaised' });
}

async function changeSpendLimit() {
  const select = byId('spend-limit');
  const chosen = Number(select.value);
  select.value = String(spending.limit); // until allowed
  if (!(await pinScreen.unlock())) return;
  spending.setLimit(chosen);
  select.value = String(spending.limit);
  showSpent();
}

function showPaused(problem) {
  pausedProblem = problem;
  isAmountShown = false;
  showPausedTexts();
  byId('change-key').hidden = problem.kind !== 'refused';
  byId('paused').hidden = false;
  closePanels();
  clearInterval(saveTimer);
  saveConversation();
  showStatus();
  releaseScreen();
}

function hidePaused() {
  pausedProblem = null;
  byId('paused').hidden = true;
}

function showPausedTexts() {
  let title = text(pausedProblem.kind === 'refused' ? 'refusedTitle' : 'pausedTitle');
  let detail = text(pausedProblem.detail);
  // Whatever the cause, Resume spends more from here, so the limit must be what it says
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

/** Stop, and keep nothing. The caller shows the next screen. */
function clearConversation() {
  conversation.stop();
  spending.update();
  spending.save();
  clearInterval(saveTimer);
  releaseScreen();
  sessionStorage.removeItem(STORAGE_KEYS.conversation);
  savedLines = [];
  conversation.clearHeard();
  conversation.meter = new Meter();
  spending.follow(conversation.meter);
  view.clear();
  closePanels();
  hidePaused();
}

function endConversation() {
  clearConversation();
  showHome();
}

function startNextPerson() {
  clearConversation();
  askLanguage(true);
}

// ---------- Panels over the holder's half: finishing, and the mics ----------

function setFinishOpen(isOpen) {
  if (isOpen) noisePanel.setOpen(false);
  byId('finish').hidden = !isOpen;
  byId('end').setAttribute('aria-expanded', String(isOpen));
}

function setMicsOpen(isOpen) {
  if (isOpen) setFinishOpen(false);
  noisePanel.setOpen(isOpen);
}

function closePanels() {
  setFinishOpen(false);
  noisePanel.setOpen(false);
}

// ---------- Status strip ----------

function showStatus() {
  let notice = '';
  if (!conversation.isRunning) {
    notice = text('paused');
  } else if (!conversation.isConnected) {
    notice = text('connecting');
  } else if (conversation.isMono) {
    notice = text('monoNotice');
  } else if (conversation.swapDetector.looksSwapped) {
    notice = text('swappedNotice');
  } else if (!conversation.isUsingReceiver) {
    notice = text('noReceiverNotice');
  } else if (spending.isNear) {
    notice = text('nearLimit');
  }
  byId('notice').textContent = notice;
  showMeter();
}

function showMeter() {
  byId('time').textContent = conversation.meter.formatTime();
  costButton.update(conversation.meter.formatCost(), spending.isNear);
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
  showPaused({ kind: 'mic', detail: 'pageReloaded' });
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
byId('forget-key').addEventListener('click', async () => {
  if (!(await pinScreen.unlock())) return;
  forgetKey();
  showHome();
});
byId('change-key').addEventListener('click', async () => {
  if (!(await pinScreen.unlock())) return;
  forgetKey();
  endConversation();
});
for (const button of document.querySelectorAll('.language-switch')) {
  button.addEventListener('click', switchLanguage);
}
byId('mode-mics').addEventListener('click', () => setUsesPhones(false));
byId('mode-phones').addEventListener('click', () => setUsesPhones(true));
byId('new-conversation').addEventListener('click', startNewConversation);
byId('speaks-en').addEventListener('click', () => chooseLanguage('en'));
byId('speaks-uk').addEventListener('click', () => chooseLanguage('uk'));
byId('speaks-cancel').addEventListener('click', showHome);
byId('mic-continue').addEventListener('click', () => {
  setMicsSwapped(micCheck.areMicsSwapped);
  showScreen('consent');
});
byId('mic-cancel').addEventListener('click', cancelStart);
byId('consent-no').addEventListener('click', cancelStart);
byId('consent-yes').addEventListener('click', startConversation);
byId('resume').addEventListener('click', resumeConversation);
byId('show-amount').addEventListener('click', () => {
  isAmountShown = true;
  showPausedTexts();
});
byId('usage-open').addEventListener('click', () => setUsageOpen(byId('usage').hidden));
byId('spend-limit').addEventListener('change', changeSpendLimit);
byId('change-pin').addEventListener('click', async () => {
  await pinScreen.change();
  showPinButton();
});
byId('view').addEventListener('click', () => setView(getView() === 'flat' ? 'standing' : 'flat'));
window.addEventListener('resize', () => view.showLatest());
byId('swap-mics').addEventListener('click', () => setMicsSwapped(!conversation.areMicsSwapped));
byId('noise-open').addEventListener('click', () => setMicsOpen(byId('noise').hidden));
byId('end').addEventListener('click', () => setFinishOpen(byId('finish').hidden));
byId('keep-talking').addEventListener('click', () => setFinishOpen(false));
byId('next-person').addEventListener('click', startNextPerson);
byId('end-conversation').addEventListener('click', endConversation);
byId('end-paused').addEventListener('click', endConversation);
document.addEventListener('visibilitychange', handleVisibilityChange);

showHolder();
if (!restoreConversation()) showHome();
