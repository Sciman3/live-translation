// The conversation as one reader sees it: everybody's lines in the reader's language, each
// with a name. Someone who speaks that language appears as heard, everyone else translated.

import { nameFor } from './names.js';

const FOLLOW_DISTANCE_PX = 80; // close enough to the bottom to count as following along
const MAX_LINES = 60;

export class GroupView {
  /**
   * @param {HTMLElement} panel
   * @param {'en' | 'uk'} reader
   */
  constructor(panel, reader) {
    this.panel = panel;
    this.reader = reader;
    this.people = [];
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
    const { panel } = this;
    const isFollowing =
      panel.scrollHeight - panel.scrollTop - panel.clientHeight < FOLLOW_DISTANCE_PX;

    const key = `${person}-${id}`;
    let element = [...panel.children].find(child => child.dataset.key === key);
    if (!element) {
      element = document.createElement('p');
      element.dataset.key = key;
      element.dataset.person = person;
      element.classList.toggle('own', person === this.ownId);
      element.append(document.createElement('b'), document.createElement('span'));
      this.label(element);
      panel.append(element);
      if (panel.children.length > MAX_LINES) panel.firstElementChild.remove();
    }
    element.lastElementChild.textContent = text;
    // Do not pull the text away from someone who scrolled back to reread
    if (isFollowing) panel.scrollTop = panel.scrollHeight;
  }

  showLatest() {
    this.panel.scrollTop = this.panel.scrollHeight;
  }

  clear() {
    this.panel.replaceChildren();
  }
}
