import browser from 'webextension-polyfill';
import { z } from 'zod';
import { NATIVE_HOST, PASSAGE_SYNC_CONFLICT, PASSAGE_SYNC_UNSUPPORTED } from '../../components/native-sync';
import { captureDate } from '../../components/capture-store';
import { loadStorage } from '../../components/storage';

const picker = document.querySelector<HTMLSelectElement>('#setup-browser')!;
const command = document.querySelector<HTMLTextAreaElement>('#install-command')!;
const commandPanel = document.getElementById('command-panel')!;
const copyStatus = document.getElementById('copy-status')!;
const check = document.querySelector<HTMLButtonElement>('#check-connection')!;
const status = document.getElementById('connection-status')!;
const syncPanel = document.getElementById('companion-sync')!;
const syncButton = document.querySelector<HTMLButtonElement>('#sync-saved-pages')!;
const syncStatus = document.getElementById('companion-sync-status')!;
const reviewToday = document.querySelector<HTMLAnchorElement>('#review-synced-today')!;
const tools = document.getElementById('video-tools')!;
const checkTools = document.querySelector<HTMLButtonElement>('#check-video-tools')!;
const toolsStatus = document.getElementById('video-tools-status')!;
const toolsResults = document.getElementById('video-tools-results')!;
const issue = z.string().min(1).max(250).nullable();
const VideoCheck = z.object({ webm: issue, mp4: issue });
const modelSection = document.getElementById('lesson-model')!;
const checkModel = document.querySelector<HTMLButtonElement>('#check-lesson-model')!;
const modelStatus = document.getElementById('lesson-model-status')!;
const listModels = document.querySelector<HTMLButtonElement>('#list-lesson-models')!;
const modelPicker = document.getElementById('local-model-picker')!;
const modelSelect = document.querySelector<HTMLSelectElement>('#local-model')!;
const saveModel = document.querySelector<HTMLButtonElement>('#save-local-model')!;
const resetModel = document.querySelector<HTMLButtonElement>('#reset-local-model')!;
const choiceStatus = document.getElementById('model-choice-status')!;
const ModelCheck = z.discriminatedUnion('ready', [
  z.object({ ready: z.literal(true), model: z.string().min(1) }),
  z.object({ ready: z.literal(false), error: z.string().min(1) }),
]);
const ModelChoiceError = z.object({ error: z.string().min(1) });
const SelectedModel = z.object({ selected: z.string().min(1).nullable() });
const ModelList = SelectedModel.extend({ models: z.array(z.string().min(1)) });
let focusVideoTools = location.hash === '#video-tools';
let modelChoicePending = false;

async function checkConnection() {
  if (check.hasAttribute('aria-disabled')) return;
  check.setAttribute('aria-disabled', 'true');
  status.textContent = 'Checking the local companion…';
  try {
    const reply = await browser.runtime.sendNativeMessage(NATIVE_HOST, { action: 'ping' }) as { pong?: boolean } | null;
    if (reply?.pong !== true) throw new Error('No companion response');
    status.textContent = 'Desktop companion connected.';
    syncPanel.hidden = false;
    tools.hidden = false;
    modelSection.hidden = false;
    if (focusVideoTools) {
      checkTools.focus();
      focusVideoTools = false;
    }
  } catch {
    status.textContent = 'The desktop companion is unavailable. You can still save pages and review them in this browser.';
    syncPanel.hidden = true;
    syncStatus.textContent = '';
    reviewToday.hidden = true;
    tools.hidden = true;
    toolsResults.hidden = true;
    toolsStatus.textContent = '';
    modelSection.hidden = true;
    modelPicker.hidden = true;
    modelStatus.textContent = '';
    choiceStatus.textContent = '';
  } finally {
    check.removeAttribute('aria-disabled');
  }
}

async function syncSavedPages() {
  if (syncPanel.hidden || syncButton.hasAttribute('aria-disabled')) return;
  syncButton.setAttribute('aria-disabled', 'true');
  syncStatus.textContent = 'Syncing with the desktop companion…';
  reviewToday.hidden = true;
  const unavailable = 'Local sync unavailable. Your saved pages are still in this browser. Check the connection and try again.';
  try {
    const result = await browser.runtime.sendMessage({ action: 'syncCaptures' }) as { success?: boolean } | undefined;
    if (result?.success) {
      if (syncPanel.hidden) return;
      syncStatus.textContent = 'Saved pages are synced to the desktop companion.';
      reviewToday.href = `replay.html?date=${captureDate()}`;
      reviewToday.hidden = false;
    } else {
      const { syncError } = await loadStorage();
      if (!syncPanel.hidden) {
        syncStatus.textContent = syncError === PASSAGE_SYNC_CONFLICT || syncError === PASSAGE_SYNC_UNSUPPORTED
          ? syncError : unavailable;
      }
    }
  } catch {
    if (!syncPanel.hidden) syncStatus.textContent = unavailable;
  } finally {
    syncButton.removeAttribute('aria-disabled');
  }
}

function updateModelChoiceActions() {
  for (const control of [listModels, resetModel, saveModel]) {
    if (modelChoicePending) control.setAttribute('aria-disabled', 'true');
    else control.removeAttribute('aria-disabled');
  }
  saveModel.disabled = !modelSelect.value;
}

async function chooseModel(model?: string | null) {
  if (modelChoicePending) return;
  modelChoicePending = true;
  updateModelChoiceActions();
  choiceStatus.textContent = model === undefined ? 'Finding installed local models…' : 'Saving the local model setting…';
  try {
    const response = await browser.runtime.sendNativeMessage(NATIVE_HOST, model === undefined
      ? { action: 'listLocalLessonModels' }
      : { action: 'setLocalLessonModel', model });
    if (modelSection.hidden) return;
    const error = ModelChoiceError.safeParse(response);
    if (error.success) {
      choiceStatus.textContent = error.data.error.startsWith('Unknown action:')
        ? 'Update the desktop companion to choose a local model here.' : error.data.error;
      if (model === undefined) modelPicker.hidden = true;
      return;
    }
    if (model === undefined) {
      const { models, selected } = ModelList.parse(response);
      modelSelect.replaceChildren(new Option('Choose a local model', ''), ...models.map(name => new Option(name, name)));
      modelSelect.value = selected && models.includes(selected) ? selected : '';
      modelPicker.hidden = models.length === 0;
      choiceStatus.textContent = models.length ? '' : 'Ollama has no installed local text models. Install a model and check again.';
    } else {
      const { selected } = SelectedModel.parse(response);
      if (selected === null) modelSelect.value = '';
      modelStatus.textContent = '';
      choiceStatus.textContent = selected ? `New local lessons will use ${selected}.` : 'New lessons will use your desktop configuration.';
    }
  } catch {
    choiceStatus.textContent = 'Could not update the local model setting. Check the companion connection and try again.';
  } finally {
    modelChoicePending = false;
    updateModelChoiceActions();
  }
}

async function checkLessonModel() {
  if (checkModel.hasAttribute('aria-disabled')) return;
  checkModel.setAttribute('aria-disabled', 'true');
  modelStatus.textContent = 'Checking local Ollama…';
  try {
    const reply = await browser.runtime.sendNativeMessage(NATIVE_HOST, { action: 'checkLocalCuration' });
    const result = ModelCheck.safeParse(reply);
    if (modelSection.hidden) return;
    if (!result.success) {
      modelStatus.textContent = 'Update the desktop companion to check the local model here.';
    } else if (!result.data.ready) {
      modelStatus.textContent = result.data.error;
    } else {
      modelStatus.textContent = `${result.data.model} is installed. Local Ollama is running with cloud features disabled.`;
    }
  } catch {
    modelStatus.textContent = 'Could not check the local model. Check the companion connection and try again.';
  } finally {
    checkModel.removeAttribute('aria-disabled');
  }
}

async function checkVideoReadiness() {
  if (checkTools.hasAttribute('aria-disabled')) return;
  checkTools.setAttribute('aria-disabled', 'true');
  toolsResults.hidden = true;
  toolsStatus.textContent = 'Checking local video tools…';
  try {
    const reply = await browser.runtime.sendNativeMessage(NATIVE_HOST, { action: 'checkVideoTools' });
    const result = VideoCheck.safeParse(reply);
    if (!result.success) {
      toolsStatus.textContent = 'Update the desktop companion to check video tools here, or run "$HOME/.second-brain/bin/second-brain" doctor in a terminal.';
      return;
    }
    if (tools.hidden) return;
    document.getElementById('webm-status')!.textContent = result.data.webm ?? 'Ready';
    document.getElementById('mp4-status')!.textContent = result.data.mp4 ?? 'Ready';
    toolsResults.hidden = false;
    toolsStatus.textContent = result.data.webm || result.data.mp4 ? 'Video check complete. See the setup details below.' : 'Browser videos and phone exports are ready.';
  } catch {
    toolsStatus.textContent = 'Could not check video tools. Check the companion connection and try again.';
  } finally {
    checkTools.removeAttribute('aria-disabled');
  }
}

picker.addEventListener('change', () => {
  const selected = picker.selectedOptions[0];
  const id = browser.runtime.id;
  command.value = selected?.value && !selected.disabled && /^[a-p]{32}$/.test(id)
    ? `./install.sh --browser ${selected.value} --extension-id ${id}` : '';
  commandPanel.hidden = !command.value;
  copyStatus.textContent = '';
});

document.getElementById('copy-command')!.addEventListener('click', async () => {
  if (!command.value) return;
  try {
    await navigator.clipboard.writeText(command.value);
    copyStatus.textContent = 'Install command copied.';
  } catch {
    command.focus();
    command.select();
    copyStatus.textContent = 'Copy the selected command.';
  }
});

void browser.runtime.getPlatformInfo().then(({ os }) => {
  const mac = os === 'mac';
  const supported = mac || os === 'linux';
  const comet = document.querySelector<HTMLOptionElement>('#setup-comet')!;
  comet.disabled = comet.hidden = !mac;
  document.getElementById('desktop-install')!.hidden = !supported;
  document.getElementById('unsupported-platform')!.hidden = supported;
}).catch(() => { document.getElementById('unsupported-platform')!.hidden = false; });

check.addEventListener('click', () => { void checkConnection(); });
syncButton.addEventListener('click', () => { void syncSavedPages(); });
checkTools.addEventListener('click', () => { void checkVideoReadiness(); });
checkModel.addEventListener('click', () => { void checkLessonModel(); });
listModels.addEventListener('click', () => { void chooseModel(); });
modelSelect.addEventListener('change', updateModelChoiceActions);
saveModel.addEventListener('click', () => { if (modelSelect.value) void chooseModel(modelSelect.value); });
resetModel.addEventListener('click', () => { void chooseModel(null); });
void checkConnection();
