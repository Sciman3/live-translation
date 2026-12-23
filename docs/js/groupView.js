// The conversation as one reader sees it: everybody's lines in the reader's language, each
// with a name. Someone who speaks that language appears as heard, everyone else translated.

import { nameFor } from './names.js';

const FOLLOW_DISTANCE_PX = 80; // close enough to the bottom to count as following along
const MAX_LINES = 40; // on the shared screen, which an old iPad has to keep up with

export class GroupView {
  /**
   * @param {HTMLElement} panel
   * @param {'en' | 'uk'} reader
   * @param {number} maxLines
   */
  constructor(panel, reader, maxLines = MAX_LINES) {
    this.maxLines = maxLines;
    this.panel = panel;
    this.reader = reader;
    this.people = [];
    /** @type {Map<string, HTMLElement>} */
    this.elements = new Map();
    this.isScrollDue = false;
    this.ownId = null; // on a phone: the person holding it
  }

  setReader(reader) {
    this.reader = reader;
    this.panel.lang = reader;
  }

  setPeople(people) {
    this.people = people;
    for (const element of this.panel.children) this.label(element);
  }

  label(element) {
    const person = this.people.find(({ id }) => String(id) === element.dataset.person);
    // Someone who left keeps the name on what they said
    if (person) element.firstElementChild.textContent = nameFor(this.reader, person.name);
  }

  /** @param {{person: number, id: string, lang: string, text: string}} line */
  show({ person, id, lang, text }) {
    if (lang !== this.reader) return;
    this.followSoon();
    const { panel } = this;
    const key = `${person}-${id}`;
    let element = this.elements.get(key);
    if (!element) {
      element = document.createElement('p');
      this.elements.set(key, element);
      element.dataset.key = key;
      element.dataset.person = person;
      element.classList.toggle('own', person === this.ownId);
      element.append(document.createElement('b'), document.createElement('span'));
      this.label(element);
      panel.append(element);
      if (panel.children.length > this.maxLines) this.removeOldest();
    }
    element.lastElementChild.textContent = text;
  }

  removeOldest() {
    const oldest = this.panel.firstElementChild;
    this.elements.delete(oldest.dataset.key);
    oldest.remove();
  }

  /** Scroll at most once per frame, however many words arrive: measuring is slow. */
  followSoon() {
    if (this.isScrollDue) return;
    const { panel } = this;
    // Do not pull the text away from someone who scrolled back to reread
    const distance = panel.scrollHeight - panel.scrollTop - panel.clientHeight;
    if (distance >= FOLLOW_DISTANCE_PX) return;
    this.isScrollDue = true;
    requestAnimationFrame(() => {
      this.isScrollDue = false;
      this.showLatest();
    });
  }

  showLatest() {
    this.panel.scrollTop = this.panel.scrollHeight;
  }

  clear() {
    this.elements.clear();
    this.panel.replaceChildren();
  }
}
