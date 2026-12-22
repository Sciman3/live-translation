// The screen that asks for the owner's PIN, or sets a new one. It covers whatever is showing.

import { OwnerLock } from './ownerLock.js';
import { text } from './texts.js';

const byId = id => document.getElementById(id);

export class PinScreen {
  /** @param {OwnerLock} lock */
  constructor(lock) {
    this.lock = lock;
    this.answer = null; // resolves the question on screen: the digits, '' to remove, or null
    byId('pin-form').addEventListener('submit', event => {
      event.preventDefault();
      this.answer?.(byId('pin-input').value);
    });
    byId('pin-cancel').addEventListener('click', () => this.answer?.(null));
    byId('pin-remove').addEventListener('click', () => this.answer?.(''));
  }

  /** @returns {Promise<string | null>} what was typed, '' for Remove PIN, null for Cancel */
  ask(titleKey, bodyKey, { problemKey = '', canRemove = false } = {}) {
    byId('pin-title').textContent = text(titleKey);
    byId('pin-body').textContent = text(bodyKey);
    byId('pin-problem').textContent = problemKey ? text(problemKey) : '';
    byId('pin-remove').hidden = !canRemove;
    byId('pin-input').value = '';
    byId('pin').hidden = false;
    byId('pin-input').focus();
    return new Promise(resolve => { this.answer = resolve; });
  }

  close() {
    this.answer = null;
    byId('pin-input').value = '';
    byId('pin').hidden = true;
  }

  /** @returns {Promise<boolean>} true if there is no PIN, or the right one was given */
  async unlock() {
    if (!this.lock.hasPin) return true;
    let problemKey = '';
    while (true) {
      const pin = await this.ask('pinAskTitle', 'pinAskBody', { problemKey });
      if (pin === null) {
        this.close();
        return false;
      }
      if (await this.lock.check(pin)) {
        this.close();
        return true;
      }
      problemKey = this.lock.mustWait ? 'pinWait' : 'pinWrong';
    }
  }

  /** Set, change or remove the PIN. */
  async change() {
    if (!(await this.unlock())) return;
    const canRemove = this.lock.hasPin;
    let problemKey = '';
    while (true) {
      const pin = await this.ask('pinNewTitle', 'pinNewBody', { problemKey, canRemove });
      if (pin === null) break;
      if (pin === '' && canRemove) {
        this.lock.removePin();
        break;
      }
      if (!OwnerLock.isValid(pin)) {
        problemKey = 'pinInvalid';
        continue;
      }
      const repeated = await this.ask('pinRepeatTitle', 'pinRepeatBody');
      if (repeated === null) break;
      if (repeated === pin) {
        await this.lock.setPin(pin);
        break;
      }
      problemKey = 'pinDifferent';
    }
    this.close();
  }
}
