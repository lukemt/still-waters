// Startbildschirm: Vollbild-Titelbild (public/art/title.png, Fallback: dunkler Verlauf),
// Titel in Serif, Untertitel, Start-Button und ein leiser Steuerungs-Hinweis.
// Alle Texte Deutsch.

export interface TitleScreen {
  hide(): void;
  /** Zusätzlich: Titel erneut zeigen (z. B. Esc aus dem Spiel). */
  show(): void;
  /** Zusätzlich: Element entfernen. */
  dispose(): void;
}

/** Startbildschirm mit public/art/title.png, Button "Angeln beginnen". */
export function createTitle(root: HTMLElement, onStart: () => void): TitleScreen {
  const doc = root.ownerDocument;
  const base = import.meta.env.BASE_URL;

  const wrap = doc.createElement('section');
  wrap.className = 'title';
  wrap.setAttribute('aria-label', 'Stille Gewässer');

  const bg = doc.createElement('div');
  bg.className = 'title-bg';
  const img = doc.createElement('img');
  img.className = 'title-img';
  img.alt = '';
  img.decoding = 'async';
  img.src = `${base}art/title.png`;
  img.addEventListener('error', () => {
    wrap.classList.add('no-art');
    img.remove();
  });
  bg.append(img);

  const shade = doc.createElement('div');
  shade.className = 'title-shade';

  const content = doc.createElement('div');
  content.className = 'title-content';

  const h1 = doc.createElement('h1');
  h1.className = 'title-h';
  h1.textContent = 'Stille Gewässer';

  const sub = doc.createElement('p');
  sub.className = 'title-sub';
  sub.textContent = 'Ein Angeltag am stillen See';

  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'title-btn';
  btn.textContent = 'Angeln beginnen';

  const hint = doc.createElement('p');
  hint.className = 'title-hint';
  hint.textContent =
    'Maus gedrückt halten zum Aufladen, loslassen zum Werfen. Klick oder Leertaste zum Anhauen. ' +
    'J Journal, B Meditation, M Ton, Esc Titel.';

  content.append(h1, sub, btn, hint);
  wrap.append(bg, shade, content);
  root.append(wrap);

  let started = false;

  const onClick = (): void => {
    if (started) return;
    started = true;
    hide();
    onStart();
  };
  btn.addEventListener('click', onClick);

  function hide(): void {
    wrap.classList.add('is-hidden');
    if (doc.activeElement === btn) btn.blur();
  }

  return {
    hide,

    show(): void {
      started = false;
      wrap.classList.remove('is-hidden');
    },

    dispose(): void {
      btn.removeEventListener('click', onClick);
      wrap.remove();
    },
  };
}
