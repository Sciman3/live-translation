// The "Mics" panel: shows what each mic hears, turns the silence gate on or off, and sets the
// level of each mic against its live meter.
// The choice is kept in this browser.

import { GATE_DEFAULT_DB, GATE_MAX_DB, GATE_MIN_DB, STORAGE_KEYS } from './config.js';
import { getHolder, text } from './texts.js';

const byId = id => document.getElementById(id);

// Names of languages, in the holder's language
const LANGUAGE_NAMES = {
  en: new Intl.DisplayNames(['en'], { type: 'language' }),
  uk: new Intl.DisplayNames(['uk'], { type: 'language' }),
};

const SPEAKERS = ['en', 'uk']; // in the order of the channels

function isLevel(levelDb) {
  return levelDb >= GATE_MIN_DB && levelDb <= GATE_MAX_DB;
}

/** @returns {{isOn: boolean, levelsDb: number[]}} */
function loadSettings() {
  const defaults = { isOn: true, levelsDb: SPEAKERS.map(() => GATE_DEFAULT_DB) };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.noiseGate)) ?? defaults;
    // Before 2026-12-23 there was one level for both mics
    const levelsDb = saved.levelsDb ?? SPEAKERS.map(() => saved.levelDb);
    const isValid =
      typeof saved.isOn === 'boolean' && levelsDb.length === 2 && levelsDb.every(isLevel);
    return isValid ? { isOn: saved.isOn, levelsDb } : defaults;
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
  /** @param {(thresholdsDb: (number | null)[]) => void} onChange null: the gate is off */
  constructor(onChange) {
    this.onChange = onChange;
    this.panel = byId('noise');
    this.openButton = byId('noise-open');
    this.toggle = byId('noise-on');
    this.sliders = SPEAKERS.map(speaker => byId(`noise-level-${speaker}`));
    this.lines = SPEAKERS.map(speaker => byId(`noise-line-${speaker}`));
    this.values = SPEAKERS.map(speaker => byId(`noise-value-${speaker}`));
    this.bars = SPEAKERS.map(speaker => byId(`noise-${speaker}`));
    this.languageLabels = SPEAKERS.map(speaker => byId(`heard-${speaker}`));

    const { isOn, levelsDb } = loadSettings();
    this.toggle.checked = isOn;
    this.sliders.forEach((slider, index) => {
      slider.min = GATE_MIN_DB;
      slider.max = GATE_MAX_DB;
      slider.value = levelsDb[index];
      slider.addEventListener('input', () => this.save());
    });

    this.toggle.addEventListener('change', () => this.save());
    byId('noise-done').addEventListener('click', () => this.setOpen(false));
    this.apply();
  }

  setOpen(isOpen) {
    this.panel.hidden = !isOpen;
    this.openButton.setAttribute('aria-expanded', String(isOpen));
  }

  save() {
    const levelsDb = this.sliders.map(slider => slider.valueAsNumber);
    const settings = { isOn: this.toggle.checked, levelsDb };
    localStorage.setItem(STORAGE_KEYS.noiseGate, JSON.stringify(settings));
    this.apply();
  }

  apply() {
    const isOn = this.toggle.checked;
    this.sliders.forEach((slider, index) => {
      const levelDb = slider.valueAsNumber;
      const label = `${levelDb} dB`.replace('-', '−');
      slider.disabled = !isOn;
      slider.setAttribute('aria-valuetext', label);
      this.values[index].textContent = isOn ? label : text('off');
      this.lines[index].hidden = !isOn;
      this.lines[index].style.left = `${toShare(levelDb) * 100}%`;
    });
    this.onChange(this.sliders.map(slider => (isOn ? slider.valueAsNumber : null)));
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
