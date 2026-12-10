// Fang-Journal als Kartenansicht: 8 Arten, entdeckte mit Anzahl und Rekord, unbekannte als Silhouette.
// Bilder: public/art/fish/<id>.png, Fallback ohne Bild: Name bzw. Fragezeichen.
// Schließen per Klick auf den Hintergrund oder den Button; J schaltet über toggle() um.
import type { FishSpecies } from '../fishing/species';
import type { CatchRecord, Journal } from '../fishing/journal';

export interface JournalView {
  toggle(): void;
  isOpen(): boolean;
}

const HABITAT: Record<FishSpecies['dayAffinity'], string> = {
  day: 'Am Tag',
  dusk: 'In der Dämmerung',
  night: 'Nachts',
  rain: 'Bei Regen',
  any: 'Jederzeit',
};

const de = (n: number): string => n.toLocaleString('de-DE', { maximumFractionDigits: 1 });

/** Fang-Journal als Kartenansicht (public/art/fish/<id>.png, Fallback Name). */
export function createJournalView(
  root: HTMLElement,
  getJournal: () => Journal,
  getSpecies: () => FishSpecies[],
): JournalView {
  const doc = root.ownerDocument;
  const base = import.meta.env.BASE_URL;

  const wrap = doc.createElement('div');
  wrap.className = 'journal';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.setAttribute('aria-label', 'Fang-Journal');

  const panel = doc.createElement('div');
  panel.className = 'journal-panel';

  const head = doc.createElement('header');
  head.className = 'journal-head';
  const h2 = doc.createElement('h2');
  h2.className = 'journal-title';
  h2.textContent = 'Fang-Journal';
  const summary = doc.createElement('p');
  summary.className = 'journal-summary';
  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'journal-close';
  closeBtn.textContent = 'Schließen';
  closeBtn.setAttribute('aria-keyshortcuts', 'J');
  head.append(h2, summary, closeBtn);

  const grid = doc.createElement('div');
  grid.className = 'journal-grid';

  const foot = doc.createElement('p');
  foot.className = 'journal-foot';
  foot.textContent = 'Klick außerhalb des Fensters oder J schließt das Journal.';

  panel.append(head, grid, foot);
  wrap.append(panel);
  root.append(wrap);

  let open = false;

  function card(sp: FishSpecies, rec: CatchRecord | undefined): HTMLElement {
    const known = rec !== undefined && rec.count > 0;
    const c = doc.createElement('article');
    c.className = known ? 'jcard' : 'jcard is-unknown';

    const pic = doc.createElement('div');
    pic.className = 'jcard-pic';
    const img = doc.createElement('img');
    img.alt = known ? sp.name : '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = `${base}art/fish/${sp.id}.png`;
    img.addEventListener('error', () => {
      pic.classList.add('no-img');
      img.remove();
    });
    const fallback = doc.createElement('span');
    fallback.className = 'jcard-fallback';
    fallback.textContent = known ? sp.name : '?';
    pic.append(img, fallback);

    const body = doc.createElement('div');
    body.className = 'jcard-body';

    const name = doc.createElement('h3');
    name.className = 'jcard-name';
    name.textContent = known ? sp.name : 'Unbekannte Art';

    const latin = doc.createElement('p');
    latin.className = 'jcard-latin';
    latin.textContent = known ? sp.latin : 'Noch nicht gefangen';

    const stats = doc.createElement('dl');
    stats.className = 'jcard-stats';
    const addStat = (k: string, v: string): void => {
      const dt = doc.createElement('dt');
      dt.textContent = k;
      const dd = doc.createElement('dd');
      dd.textContent = v;
      stats.append(dt, dd);
    };
    if (known && rec) {
      addStat('Gefangen', `${rec.count}×`);
      addStat('Rekord', `${rec.best} cm`);
    }
    addStat('Lebensweise', HABITAT[sp.dayAffinity]);
    addStat('Tiefe', `${de(sp.depth[0])}–${de(sp.depth[1])} m`);

    body.append(name, latin, stats);
    c.append(pic, body);
    return c;
  }

  function render(): void {
    const j = getJournal();
    const species = getSpecies();
    const found = species.filter((s) => (j.catches[s.id]?.count ?? 0) > 0).length;
    summary.textContent = `${found} von ${species.length} Arten entdeckt`;
    grid.replaceChildren(...species.map((s) => card(s, j.catches[s.id])));
  }

  function setOpen(v: boolean): void {
    if (v === open) return;
    open = v;
    if (v) render();
    wrap.classList.toggle('is-open', v);
    wrap.scrollTop = 0;
  }

  wrap.addEventListener('click', (e) => {
    if (e.target === wrap) setOpen(false);
  });
  closeBtn.addEventListener('click', () => setOpen(false));

  return {
    toggle(): void {
      setOpen(!open);
    },
    isOpen(): boolean {
      return open;
    },
  };
}
