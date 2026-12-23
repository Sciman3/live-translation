// The button in the strip that shows what the conversation has cost.
//
// The amount stays hidden until asked for, and hides again by itself: nobody should feel that
// their talking is a burden. Near the spending limit the button turns yellow.

import { text } from './texts.js';

const SHOW_MS = 5000;

export class CostButton {
  /** @param {HTMLButtonElement} button holds an icon and a .amount */
  constructor(button) {
    this.button = button;
    this.icon = button.querySelector('svg');
    this.amount = button.querySelector('.amount');
    this.hideTimer = null;
    button.addEventListener('click', () => this.setOpen(this.amount.hidden));
    this.setOpen(false);
  }

  setOpen(isOpen) {
    clearTimeout(this.hideTimer);
    this.amount.hidden = !isOpen;
    this.icon.toggleAttribute('hidden', isOpen); // an SVG has no .hidden of its own
    if (isOpen) this.hideTimer = setTimeout(() => this.setOpen(false), SHOW_MS);
    this.showLabel();
  }

  /** @param {string} amount for example "US$0.42" */
  update(amount, isNearLimit) {
    this.amount.textContent = amount;
    this.button.classList.toggle('is-near-limit', isNearLimit);
    this.showLabel();
  }

  /** For screen readers, which cannot see the icon. */
  showLabel() {
    const label = this.amount.hidden ? text('showAmount') : this.amount.textContent;
    this.button.setAttribute('aria-label', label);
  }
}
