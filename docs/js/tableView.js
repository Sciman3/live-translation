// Table mode: each half shows the other person's words, translated, facing the reader, and in
// small text what was heard from the reader's own mic.
//
// PHASE 2 HOOK: another view (iPad two-up, the viewer page) is another class with
// showCaption() and clear(), subscribed to the same CaptionFeed.

// Close enough to the bottom to count as "following along"
const FOLLOW_DISTANCE_PX = 80;
const MAX_LINES = 60;

export class TableView {
  /**
   * @param {{en: HTMLElement, uk: HTMLElement}} panels element holding each speaker's lines
   * @param {{en: HTMLElement, uk: HTMLElement}} heardPanels where each speaker checks their
   *   own words
   */
  constructor(panels, heardPanels) {
    this.panels = panels;
    this.heardPanels = heardPanels;
    this.currentLines = { en: null, uk: null };
  }

  showCaption({ speaker, lang, text, final }) {
    const panel = this.panels[speaker];
    const isFollowing =
      panel.scrollHeight - panel.scrollTop - panel.clientHeight < FOLLOW_DISTANCE_PX;

    let line = this.currentLines[speaker];
    if (!line) {
      line = document.createElement('p');
      line.lang = lang;
      panel.append(line);
      if (panel.children.length > MAX_LINES) panel.firstElementChild.remove();
    }
    line.textContent = text;
    line.classList.toggle('partial', !final);
    this.currentLines[speaker] = final ? null : line;

    // Do not pull the text away from someone who scrolled back to reread
    if (isFollowing) panel.scrollTop = panel.scrollHeight;
  }

  /** After the halves change size. */
  showLatest() {
    for (const panel of Object.values(this.panels)) panel.scrollTop = panel.scrollHeight;
  }

  showHeard(speaker, text) {
    const panel = this.heardPanels[speaker];
    panel.textContent = text;
    panel.parentElement.classList.toggle('is-empty', !text);
  }

  clear() {
    for (const speaker of ['en', 'uk']) {
      this.panels[speaker].replaceChildren();
      this.currentLines[speaker] = null;
    }
  }
}
