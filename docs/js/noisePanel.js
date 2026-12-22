// The "Mics" panel: shows what each mic hears, turns the silence gate on or off and sets its level against live meters.
// The choice is kept in this browser.

import { GATE_DEFAULT_DB, GATE_MAX_DB, GATE_MIN_DB, STORAGE_KEYS } from './config.js';
import { getHolder, text } from './texts.js';

const byId = id => document.getElementById(id);

// Names of languages, in the holder's language
const LANGUAGE_NAMES = {
  en: new Intl.DisplayNames(['en'], { type: 'language' }),
  uk: new Intl.DisplayNames(['uk'], { type: 'language' }),
};

/** @returns {{isOn: boolean, levelDb: number}} */
function loadSettings() {
  const defaults = { isOn: true, levelDb: GATE_DEFAULT_DB };
  try {
    const { isOn, levelDb } = JSON.parse(localStorage.getItem(STORAGE_KEYS.noiseGate)) ?? defaults;
    const isValid =
      typeof isOn === 'boolean' && levelDb >= GATE_MIN_DB && levelDb <= GATE_MAX_DB;
    return isValid ? { isOn, levelDb } : defaults;
  } catch {
    return defaults; // unreadable setting: start again from the default
  }
}

/** Where a level falls on the slider, from 0 to 1. */
function toShare(levelDb) {
  const share = (levelDb - GATE_MIN_DB) / (GATE_MAX_DB - GATE_MIN_DB);
  return Math.max(0, Math.min(1, share));
}

export class NoisePanel {
  /** @param {(thresholdDb: number | null) => void} onChange null means the gate is off */
  constructor(onChange) {
    this.onChange = onChange;
    this.panel = byId('noise');
    this.openButton = byId('noise-open');
    this.toggle = byId('noise-on');
    this.slider = byId('noise-level');
    this.bars = [byId('noise-en'), byId('noise-uk')];
    this.languageLabels = [byId('heard-en'), byId('heard-uk')];

    const { isOn, levelDb } = loadSettings();
    this.toggle.checked = isOn;
    this.slider.min = GATE_MIN_DB;
    this.slider.max = GATE_MAX_DB;
    this.slider.value = levelDb;

    this.toggle.addEventListener('change', () => this.save());
    this.slider.addEventListener('input', () => this.save());
    byId('noise-done').addEventListener('click', () => this.setOpen(false));
    this.apply();
  }

  setOpen(isOpen) {
    this.panel.hidden = !isOpen;
    this.openButton.setAttribute('aria-expanded', String(isOpen));
  }

  save() {
    const settings = { isOn: this.toggle.checked, levelDb: this.slider.valueAsNumber };
    localStorage.setItem(STORAGE_KEYS.noiseGate, JSON.stringify(settings));
    this.apply();
  }

  apply() {
    const isOn = this.toggle.checked;
    const levelDb = this.slider.valueAsNumber;
    const label = `${levelDb} dB`.replace('-', '−');
    this.slider.disabled = !isOn;
    this.slider.setAttribute('aria-valuetext', label);
    byId('noise-value').textContent = isOn ? label : text('off');
    byId('noise-line').hidden = !isOn;
    byId('noise-line').style.left = `${toShare(levelDb) * 100}%`;
    this.onChange(isOn ? levelDb : null);
  }

  /** @param {string[]} languages last language heard on each mic, or '' */
  showLanguages(languages) {
    if (this.panel.hidden) return;
    this.languageLabels.forEach((label, index) => {
      const language = languages[index];
      if (language) {
        const name = LANGUAGE_NAMES[getHolder()].of(language);
        label.textContent = text('heardLanguage', { language: name });
      } else {
        label.textContent = text('heardNothing');
      }
    });
  }

  showLevels(levelsDb, isIgnored) {
    if (this.panel.hidden) return;
    this.bars.forEach((bar, index) => {
      bar.style.transform = `scaleX(${toShare(levelsDb[index])})`;
      bar.classList.toggle('ignored', isIgnored[index]);
    });
  }
}
