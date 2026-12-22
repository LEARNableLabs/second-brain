import { sharedWords, siteName, type Short, type ShortScene } from './shorts';

export type SaveTakeaway = (text: string) => Promise<void>;
export interface ShortAction { label: string; href?: string; newTab?: boolean; primary?: boolean; run?: () => void }

const SOUND_KEY = 'second-brain-short-sound';
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function iconButton(className: string, label: string, symbol: string): HTMLButtonElement {
  const button = element('button', `short-control ${className}`, symbol);
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.title = label;
  return button;
}

/** Network voices would send page titles to a speech service, so only voices on this computer are used. */
function localVoice(): SpeechSynthesisVoice | undefined {
  const voices = globalThis.speechSynthesis?.getVoices().filter(voice => voice.localService) ?? [];
  const english = voices.filter(voice => voice.lang.toLowerCase().startsWith('en'));
  const preferred = navigator.language.toLowerCase();
  return english.find(voice => voice.default) ?? english.find(voice => voice.lang.toLowerCase() === preferred) ?? english[0];
}

function drawConstellation(canvas: HTMLCanvasElement, pages: number, progress: () => number): () => void {
  const context = canvas.getContext('2d');
  if (!context) return () => {};
  const count = Math.max(9, Math.min(26, pages + 8));
  // A fixed sequence keeps the same day looking the same each time it plays.
  let seed = pages * 7919 + 17;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const nodes = Array.from({ length: count }, (_, index) => {
    const angle = index / count * Math.PI * 2 + random() * 0.5;
    const reach = 0.22 + random() * 0.3;
    return { x: 0.5 + Math.cos(angle) * reach, y: 0.4 + Math.sin(angle) * reach * 0.72, phase: random() * 6.28, size: 1.4 + random() * 2 };
  });
  let frame = 0;
  const still = reducedMotion();
  const draw = (time: number) => {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const width = canvas.clientWidth * ratio;
    const height = canvas.clientHeight * ratio;
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    context.clearRect(0, 0, width, height);
    const lit = progress() * count;
    const points = nodes.map(node => ({
      x: (node.x + (still ? 0 : Math.sin(time / 2600 + node.phase) * 0.014)) * width,
      y: (node.y + (still ? 0 : Math.cos(time / 3100 + node.phase) * 0.011)) * height,
    }));
    context.lineWidth = ratio;
    for (let index = 0; index < count; index++) {
      for (const step of [1, 3]) {
        const other = (index + step) % count;
        const on = index < lit && other < lit;
        context.strokeStyle = on ? 'rgba(255, 205, 110, .42)' : 'rgba(94, 214, 224, .13)';
        context.beginPath();
        context.moveTo(points[index].x, points[index].y);
        context.lineTo(points[other].x, points[other].y);
        context.stroke();
      }
    }
    points.forEach((point, index) => {
      const on = index < lit;
      context.shadowColor = on ? '#ffb83d' : '#4fd8e0';
      context.shadowBlur = (on ? 16 : 7) * ratio;
      context.fillStyle = on ? '#ffe2a0' : '#7fe3ea';
      context.beginPath();
      context.arc(point.x, point.y, nodes[index].size * ratio * (on ? 1.5 : 1), 0, Math.PI * 2);
      context.fill();
    });
    context.shadowBlur = 0;
    frame = requestAnimationFrame(draw);
  };
  frame = requestAnimationFrame(draw);
  return () => cancelAnimationFrame(frame);
}

/** What the reader typed, shared by every rebuild of a scene, so moving back and forth loses nothing. */
type Draft = { text: string; guess: string; note: 'idle' | 'saving' | 'saved'; saved: string; pending?: Promise<boolean> };

/** Save the note once, whichever form or button asks; resolves true when it is stored. */
function saveNote(save: SaveTakeaway, draft: Draft): Promise<boolean> {
  if (draft.note === 'saved') return Promise.resolve(true);
  if (draft.pending) return draft.pending;
  const text = draft.text;
  if (!text.trim()) return Promise.resolve(false);
  draft.note = 'saving';
  draft.pending = save(text).then(() => {
    draft.note = 'saved';
    draft.saved = text;
    draft.text = '';
    return true;
  }, error => {
    draft.note = 'idle';
    throw error;
  }).finally(() => { draft.pending = undefined; });
  return draft.pending;
}

const noteSubmitters = new WeakMap<HTMLElement, () => Promise<boolean>>();

function takeawayForm(save: SaveTakeaway, draft: Draft): HTMLFormElement {
  const form = element('form', 'short-takeaway');
  const field = element('textarea');
  field.rows = 2;
  field.maxLength = 1000;
  field.value = draft.note === 'saved' ? draft.saved : draft.text;
  field.addEventListener('input', () => { draft.text = field.value; });
  field.placeholder = 'One thing I’ll remember…';
  field.setAttribute('aria-label', 'Your takeaway');
  const button = element('button', 'short-action primary', 'Save takeaway');
  const status = element('p', 'short-hint');
  status.setAttribute('role', 'status');
  form.append(field, button, status);
  const showSaved = () => {
    field.readOnly = true;
    button.setAttribute('aria-disabled', 'true');
    button.textContent = '✓ Saved to your dashboard';
    // The button already says so on screen; the status line is for screen readers only.
    status.classList.add('visually-hidden');
    status.textContent = 'Saved. You’ll find it on this day’s dashboard.';
  };
  const submit = async (): Promise<boolean> => {
    if (draft.note === 'saved') return true;
    if (!draft.pending && !field.value.trim()) { field.focus(); return false; }
    if (!draft.pending) draft.text = field.value;
    // The text being saved stays as it is until the save is done. A disabled button would drop keyboard focus,
    // so the button only reads as disabled and repeat presses reuse the same save.
    field.readOnly = true;
    button.setAttribute('aria-disabled', 'true');
    try {
      await saveNote(save, draft);
      if (form.isConnected) showSaved();
      return true;
    } catch (error) {
      field.readOnly = false;
      status.classList.remove('visually-hidden');
      button.removeAttribute('aria-disabled');
      status.textContent = error instanceof RangeError ? error.message : 'Could not save your takeaway. Try again.';
      return false;
    }
  };
  noteSubmitters.set(form, submit);
  form.addEventListener('submit', event => { event.preventDefault(); void submit(); });
  if (draft.note === 'saved') showSaved();
  else if (draft.pending) void submit();
  return form;
}

function renderScene(scene: ShortScene, actions: ShortAction[], replay: () => void, reveal: () => void, hold: () => void, draft: Draft, save?: SaveTakeaway): HTMLElement {
  const card = element('div', `short-scene short-${scene.kind}`);
  card.append(element('p', 'short-eyebrow', scene.eyebrow));
  if (scene.domain) {
    const site = element('p', 'short-site');
    const tile = element('span', 'short-tile', siteName(scene.domain).charAt(0).toUpperCase() || '•');
    tile.setAttribute('aria-hidden', 'true');
    site.append(tile, scene.domain);
    card.append(site);
  }
  const title = element('h2', scene.title.length > 110 ? 'short-title long' : 'short-title');
  // Reveal word by word, with the text itself left intact for screen readers.
  title.setAttribute('aria-label', scene.title);
  scene.title.split(/\s+/u).forEach((word, index) => {
    const span = element('span', '', word);
    span.setAttribute('aria-hidden', 'true');
    span.style.animationDelay = `${Math.min(index * 55, 1400)}ms`;
    title.append(span, ' ');
  });
  card.append(title);
  if (scene.kind === 'answer' && draft.guess.trim()) {
    const guess = element('p', 'short-your-guess');
    const shared = sharedWords(draft.guess, `${scene.title} ${scene.body ?? ''}`);
    const words = shared.slice(0, 3).map(word => `“${word}”`).join(', ');
    const verdict = shared.length >= 3 ? `Well done: you remembered the main point (${words}).`
      : shared.length ? `About half right: you remembered ${words}. The page’s words above show what you missed.`
        : 'Not this time. The page’s words above show what it said.';
    guess.append(element('b', '', 'Your guess: '), draft.guess.trim(), element('span', 'short-guess-hint', ` ${verdict}`));
    card.append(guess);
  }
  if (scene.body) card.append(element(scene.quote ? 'blockquote' : 'p', 'short-body', scene.body));
  if (scene.kind === 'question') {
    const form = element('form', 'short-takeaway short-guess');
    const field = element('textarea');
    field.rows = 2;
    field.maxLength = 300;
    field.value = draft.guess;
    field.placeholder = 'Type a guess, or just think of one';
    field.setAttribute('aria-label', 'Your guess');
    field.addEventListener('input', () => { draft.guess = field.value; });
    // While someone types, the scene must not move on without them.
    field.addEventListener('focus', hold);
    // Enter shows the answer; Shift+Enter starts a new line.
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
    });
    const answer = element('button', 'short-action primary short-reveal', 'Show the answer');
    form.append(field, answer);
    form.addEventListener('submit', event => { event.preventDefault(); reveal(); });
    card.append(form);
  }
  if (scene.kind === 'end') {
    if (save) card.append(takeawayForm(save, draft));
    const list = element('div', 'short-actions');
    const again = element('button', 'short-action', 'Replay');
    again.type = 'button';
    again.addEventListener('click', replay);
    for (const action of actions) {
      const className = `short-action${action.primary ? ' primary' : ''}`;
      if (action.href) {
        const link = element('a', className, action.label);
        link.href = action.href;
        if (action.newTab) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
        list.append(link);
      } else {
        const button = element('button', className, action.label);
        button.type = 'button';
        button.addEventListener('click', () => action.run?.());
        list.append(button);
      }
    }
    const done = element('button', 'short-action', 'Done');
    done.type = 'button';
    // Done keeps a note that was typed but not saved yet, so there is only one way to finish.
    // If saving fails, the dialog stays open with the text and the error, so nothing is lost.
    done.addEventListener('click', async () => {
      const form = card.querySelector<HTMLElement>('.short-takeaway');
      const submit = form && noteSubmitters.get(form);
      const unsaved = draft.note === 'saving' || (draft.note === 'idle' && draft.text.trim());
      if (submit && unsaved && !await submit()) return;
      done.closest('dialog')?.close();
    });
    list.append(again, done);
    card.append(list);
    if (scene.tip) card.append(element('p', 'short-tip', scene.tip));
  }
  return card;
}

export function playShort(short: Short, actions: ShortAction[] = [], options: {
  save?: SaveTakeaway; onClose?: () => void;
} = {}): HTMLDialogElement {
  const dialog = element('dialog', 'short-dialog');
  dialog.setAttribute('aria-label', `Short: ${short.title}`);
  const stage = element('div', 'short-stage');
  const canvas = element('canvas', 'short-canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const bars = element('div', 'short-bars');
  bars.setAttribute('aria-hidden', 'true');
  const fills = short.scenes.map(() => {
    const bar = element('span');
    const fill = element('i');
    bar.append(fill);
    bars.append(bar);
    return fill;
  });
  const controls = element('div', 'short-controls');
  const pause = iconButton('short-pause', 'Pause', '❚❚');
  const sound = element('button', 'short-control short-sound');
  sound.type = 'button';
  const close = iconButton('short-close', 'Close short', '✕');
  controls.append(pause, sound, close);
  const view = element('div', 'short-view');
  view.setAttribute('aria-live', 'polite');
  const previous = iconButton('short-previous', 'Previous', '‹');
  const next = iconButton('short-next', 'Next', '›');
  stage.append(canvas, bars, controls, view, previous, next);
  dialog.append(stage);
  document.body.append(dialog);

  // Kept outside the scene so looking back at an earlier one does not lose what was typed.
  const draft: Draft = { text: '', guess: '', note: 'idle', saved: '' };
  let index = 0;
  let elapsed = 0;
  let last = 0;
  let playing = true;
  // Set while a scene waits for the reader to type: narration goes on, but the scene does not move on.
  let waiting = false;
  let autoFocusing = false;
  let speaking = false;
  let frame = 0;
  let closed = false;
  let wantsSound = localStorage.getItem(SOUND_KEY) !== 'off';
  let utterance: SpeechSynthesisUtterance | undefined;
  const speech = globalThis.speechSynthesis as SpeechSynthesis | undefined;
  // Chrome ignores speech until the reader interacts with the page.
  const mayspeak = () => navigator.userActivation?.hasBeenActive ?? true;

  function stopSpeech() {
    utterance = undefined;
    speaking = false;
    speech?.cancel();
  }

  function showSound() {
    const voice = localVoice();
    sound.hidden = !voice;
    const audible = wantsSound && mayspeak();
    sound.textContent = audible ? '🔊' : '🔇 Sound';
    sound.setAttribute('aria-label', audible ? 'Turn narration off' : 'Turn narration on');
    sound.setAttribute('aria-pressed', String(audible));
    sound.classList.toggle('needs-tap', wantsSound && !mayspeak());
  }

  function speak() {
    stopSpeech();
    const voice = localVoice();
    if (!voice || !speech || !wantsSound || !mayspeak() || !playing) return;
    const current = new SpeechSynthesisUtterance(short.scenes[index].speech);
    current.voice = voice;
    current.lang = voice.lang;
    current.rate = 1.03;
    current.onend = current.onerror = () => { if (utterance === current) speaking = false; };
    utterance = current;
    speaking = true;
    speech.speak(current);
  }

  function showPlaying() {
    pause.textContent = playing ? '❚❚' : '▶';
    pause.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    pause.title = playing ? 'Pause' : 'Play';
    stage.classList.toggle('paused', !playing);
  }

  function show(target: number) {
    index = Math.max(0, Math.min(short.scenes.length - 1, target));
    elapsed = 0;
    waiting = false;
    const scene = short.scenes[index];
    stage.style.setProperty('--scene-seconds', `${scene.seconds}s`);
    stage.dataset.kind = scene.kind;
    const card = renderScene(scene, actions, () => { playing = true; showPlaying(); show(0); }, () => { show(index + 1); pause.focus(); }, () => { if (autoFocusing) waiting = true; else if (playing) toggle(false); }, draft, options.save);
    view.replaceChildren(card);
    fills.forEach((fill, position) => { fill.style.width = position < index ? '100%' : '0%'; });
    // The last scene waits for the reader, so its bar shows the short as finished.
    if (scene.kind === 'end') fills[index].style.width = '100%';
    previous.disabled = index === 0;
    next.disabled = index === short.scenes.length - 1;
    speak();
    // Both scenes wait for the reader: the guess before the answer, and the takeaway at the end.
    if ((scene.kind === 'end' || scene.kind === 'question') && dialog.open) {
      autoFocusing = true;
      card.querySelector('textarea')?.focus();
      autoFocusing = false;
    }
  }

  /** The last scene waits for the reader, so a stray click or key there must not restart the short. */
  const atEnd = () => short.scenes[index].kind === 'end';

  function toggle(value = !playing) {
    playing = value;
    if (playing && index === short.scenes.length - 1 && elapsed >= short.scenes[index].seconds) show(0);
    // Pausing and resuming speech is unreliable across platforms, so narration restarts with the scene.
    else if (playing) { elapsed = 0; speak(); }
    else stopSpeech();
    showPlaying();
  }

  function tick(time: number) {
    if (closed) return;
    const step = last ? Math.min((time - last) / 1000, 0.25) : 0;
    last = time;
    const { seconds } = short.scenes[index];
    if (playing) {
      elapsed += step;
      fills[index].style.width = `${short.scenes[index].kind === 'end' ? 100 : Math.min(elapsed / seconds, 1) * 100}%`;
      // Let a slower voice finish, but never wait forever for a voice that stopped responding.
      const finished = elapsed >= seconds && (!speaking || elapsed >= seconds * 2 + 4);
      if (finished && waiting) { /* the reader is guessing or writing */ }
      else if (finished && index < short.scenes.length - 1) show(index + 1);
      else if (finished) { playing = false; stopSpeech(); showPlaying(); }
    }
    frame = requestAnimationFrame(tick);
  }

  pause.addEventListener('click', () => toggle());
  previous.addEventListener('click', () => show(index - 1));
  next.addEventListener('click', () => show(index + 1));
  close.addEventListener('click', () => dialog.close());
  sound.addEventListener('click', event => {
    event.stopPropagation();
    // The first click supplies the interaction Chrome needs, so it turns the sound on.
    wantsSound = sound.classList.contains('needs-tap') ? true : !wantsSound;
    localStorage.setItem(SOUND_KEY, wantsSound ? 'on' : 'off');
    if (wantsSound) speak(); else stopSpeech();
    showSound();
  });
  view.addEventListener('click', event => {
    if (!atEnd() && !(event.target as Element).closest('a, button, form')) { toggle(); showSound(); }
  });
  dialog.addEventListener('keydown', event => {
    if ((event.target as Element).closest('textarea')) return;
    if (event.key === 'ArrowRight') show(index + 1);
    else if (event.key === 'ArrowLeft') show(index - 1);
    else if (event.key === ' ' && !(event.target as Element).closest('a, button')) { event.preventDefault(); if (!atEnd()) toggle(); }
    else return;
    showSound();
  });
  const stopDrawing = drawConstellation(canvas, short.pages, () => (index + 1) / short.scenes.length);
  const pauseWhenHidden = () => { if (document.hidden && playing) toggle(false); };
  document.addEventListener('visibilitychange', pauseWhenHidden);
  speech?.addEventListener?.('voiceschanged', showSound);
  dialog.addEventListener('close', () => {
    closed = true;
    cancelAnimationFrame(frame);
    stopDrawing();
    stopSpeech();
    speech?.removeEventListener?.('voiceschanged', showSound);
    document.removeEventListener('visibilitychange', pauseWhenHidden);
    dialog.remove();
    options.onClose?.();
  });

  dialog.showModal();
  show(0);
  showPlaying();
  showSound();
  if (!view.querySelector('textarea')) pause.focus();
  frame = requestAnimationFrame(tick);
  return dialog;
}
