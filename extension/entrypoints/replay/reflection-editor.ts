import {
  REFLECTION_LIMIT, listReflections, writeReflection, type ReflectionHistoryEntry, type ReplayReflection,
} from '../../components/capture-store';

function reflectionSearchText(text: string) {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

export function prepareReflectionEditor(openDate: (date: string, link: HTMLAnchorElement) => void) {
  const panel = document.querySelector<HTMLElement>('#reflection-panel')!;
  const field = document.querySelector<HTMLTextAreaElement>('#reflection-text')!;
  const context = document.querySelector<HTMLElement>('#reflection-context')!;
  const status = document.querySelector<HTMLElement>('#reflection-status')!;
  const save = document.querySelector<HTMLButtonElement>('#reflection-save')!;
  const remove = document.querySelector<HTMLButtonElement>('#reflection-remove')!;
  const download = document.querySelector<HTMLButtonElement>('#reflection-download')!;
  const history = document.querySelector<HTMLDetailsElement>('#reflection-history')!;
  const dates = document.querySelector<HTMLUListElement>('#reflection-dates')!;
  const search = document.querySelector<HTMLInputElement>('#reflection-search')!;
  const searchStatus = document.querySelector<HTMLElement>('#reflection-search-status')!;
  field.maxLength = REFLECTION_LIMIT;

  let active: { date: string; prompt: string; draftPrompt?: string; saved?: ReplayReflection; writing: boolean } | undefined;
  let historyRequest = 0;
  let reflections: (Pick<ReflectionHistoryEntry, 'date' | 'prompt'> & { searchable: string })[] = [];

  function updateControls() {
    const text = field.value.trim();
    const writing = Boolean(active?.writing);
    field.readOnly = writing;
    save.disabled = writing || !text || text.length > REFLECTION_LIMIT || text === active?.saved?.text;
    remove.hidden = download.hidden = !active?.saved;
    remove.disabled = download.disabled = writing;
  }

  function show(date: string, prompt: string, saved?: ReplayReflection) {
    active = { date, prompt, saved, writing: false };
    field.value = saved?.text ?? '';
    updateContext(prompt);
    status.textContent = '';
    panel.hidden = false;
    updateControls();
  }

  function updateContext(prompt: string) {
    if (!active) return;
    active.prompt = prompt;
    const savedPrompt = active.saved?.prompt;
    const question = savedPrompt ?? active.draftPrompt ?? prompt;
    context.hidden = !question;
    context.textContent = question ? `${savedPrompt ? 'Original question' : 'Reflection question'}: ${question}` : '';
    // One question at a time: the general prompt gives way to the specific one.
    const label = document.querySelector<HTMLLabelElement>('label[for="reflection-text"]');
    if (label) label.textContent = question ? 'Your answer' : 'What will you remember or try?';
  }

  function clear() {
    active = undefined;
    panel.hidden = true;
    field.value = '';
    context.textContent = '';
    status.textContent = '';
  }

  function addRecallResponse(response: string) {
    if (!active || active.writing) return 'The reflection is still opening or saving. Try again.';
    const existing = field.value.trim();
    const originalPrompt = active.saved?.prompt ?? active.draftPrompt ?? active.prompt;
    const includeQuestion = originalPrompt !== active.prompt;
    const addition = includeQuestion ? `${active.prompt}\n\n${response}` : response;
    const alreadyPresent = includeQuestion
      ? `\n\n${existing}\n\n`.includes(`\n\n${addition}\n\n`)
      : existing === addition || existing.endsWith(`\n\n${addition}`);
    if (alreadyPresent) {
      status.textContent = existing === active.saved?.text
        ? 'This answer is already in your reflection.' : 'This answer is already in the draft.';
      return '';
    }
    const combined = existing ? `${existing}\n\n${addition}` : addition;
    if (combined.length > REFLECTION_LIMIT) return 'Shorten your answer or reflection to keep both within 4,000 characters.';
    if (!active.saved) active.draftPrompt ??= originalPrompt;
    field.value = combined;
    updateContext(active.prompt);
    status.textContent = 'Review the draft and choose Save reflection to keep it.';
    updateControls();
    return '';
  }

  function showReflections() {
    const terms = reflectionSearchText(search.value).trim().split(/\s+/u).filter(Boolean);
    const matches = reflections.filter(({ searchable }) => terms.every(term => searchable.includes(term)));
    searchStatus.textContent = terms.length
      ? matches.length === 0 ? 'No matching reflections.' : `${matches.length} ${matches.length === 1 ? 'reflection' : 'reflections'} found.`
      : '';
    dates.replaceChildren(...matches.map(({ date, prompt }) => {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = `?date=${date}#reflection-heading`;
      link.textContent = date;
      link.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openDate(date, link);
      });
      item.append(link);
      if (terms.length && prompt) {
        const question = document.createElement('small');
        question.className = 'reflection-result-question';
        question.textContent = prompt;
        item.append(question);
      }
      return item;
    }));
    history.hidden = reflections.length === 0;
  }

  async function refreshDates() {
    const request = ++historyRequest;
    try {
      const saved = await listReflections();
      if (request !== historyRequest) return;
      reflections = saved.map(({ date, prompt, text }) => ({
        date, prompt, searchable: reflectionSearchText(`${date}\n${prompt}\n${text}`),
      }));
      showReflections();
    } catch {
      if (request === historyRequest) history.hidden = true;
    }
  }

  search.addEventListener('input', showReflections);

  async function persist(deleting: boolean) {
    const entry = active;
    if (!entry || entry.writing) return;
    const text = field.value.trim();
    if (deleting ? !entry.saved : !text || text.length > REFLECTION_LIMIT || text === entry.saved?.text) return;
    entry.writing = true;
    updateControls();
    status.textContent = '';
    try {
      const prompt = entry.saved?.prompt ?? entry.draftPrompt ?? entry.prompt;
      entry.saved = await writeReflection(entry.date, deleting ? null : {
        text, prompt: prompt.slice(0, REFLECTION_LIMIT).replace(/[\uD800-\uDBFF]$/u, ''),
      }, entry.saved?.revision);
      if (active !== entry) return;
      entry.draftPrompt = undefined;
      field.value = entry.saved?.text ?? '';
      updateContext(entry.prompt);
      status.textContent = deleting ? 'Reflection removed.' : 'Reflection saved in this browser.';
    } catch (error) {
      if (active === entry) status.textContent = error instanceof Error ? error.message : 'Could not save the reflection.';
    } finally {
      entry.writing = false;
      if (active === entry) updateControls();
    }
  }

  field.addEventListener('input', () => {
    if (active && !active.saved) {
      active.draftPrompt = field.value.trim() ? active.draftPrompt ?? active.prompt : undefined;
      updateContext(active.prompt);
    }
    status.textContent = '';
    updateControls();
  });
  document.querySelector<HTMLFormElement>('#reflection-form')!.addEventListener('submit', event => {
    event.preventDefault();
    void persist(false);
  });
  remove.addEventListener('click', () => {
    if (window.confirm('Remove this reflection from the browser?')) void persist(true);
  });
  download.addEventListener('click', () => {
    if (!active?.saved) return;
    const { date, saved } = active;
    const lines = [`Daily Replay · ${date}`, ...(saved.prompt ? ['', saved.prompt] : []), '', saved.text, ''];
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${date}-reflection.txt`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const hasDraft = () => Boolean(active && field.value.trim() !== (active.saved?.text ?? ''));
  return { clear, show, refreshDates, updateContext, hasDraft, addRecallResponse };
}
