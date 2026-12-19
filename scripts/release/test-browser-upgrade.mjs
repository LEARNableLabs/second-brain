import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { connect, until } from './chromium-devtools.mjs';

const [executable, previousExtension, currentExtension, companion] = process.argv.slice(2).map(argument => path.resolve(argument));
assert.ok(executable && previousExtension && currentExtension,
  'Usage: node scripts/release/test-browser-upgrade.mjs <browser executable> <previous extension> <current extension> [companion archive directory]');
const temporary = mkdtempSync(path.join(os.tmpdir(), 'second-brain-extension-upgrade-'));
const home = path.join(temporary, 'home');
const config = path.join(home, '.config');
const browser = process.env.SECOND_BRAIN_TEST_BROWSER ?? 'chrome';
const configFolders = new Map([
  ['chrome', 'google-chrome'], ['chrome-for-testing', 'google-chrome-for-testing'], ['edge', 'microsoft-edge'],
]);
assert.ok(configFolders.has(browser), 'SECOND_BRAIN_TEST_BROWSER must be chrome, chrome-for-testing, or edge');
const profile = path.join(config, configFolders.get(browser));
const installed = path.join(temporary, 'extension');
const update = path.join(temporary, 'update');
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: config, TZ: 'UTC',
  SECOND_BRAIN_DATA_DIR: path.join(home, '.second-brain') };
const currentManifest = JSON.parse(readFileSync(path.join(currentExtension, 'manifest.json'), 'utf8'));
const site = http.createServer((_, response) => response.end('<title>A visit after the update</title>'));
const optedIn = process.env.SECOND_BRAIN_TEST_CAPTURE_OPT_IN === '1';
let chrome;
let exited;
let cdp;

function launch() {
  const browserEnv = browser === 'chrome-for-testing' ? env
    : { ...env, CHROME_CONFIG_HOME: path.join(temporary, 'browser-defaults') };
  chrome = spawn(executable, ['--no-sandbox', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    `--user-data-dir=${profile}`, 'about:blank'], {
    env: browserEnv,
    stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'],
  });
  exited = new Promise(resolve => {
    chrome.once('close', resolve);
    chrome.once('error', resolve);
  });
  cdp = connect(chrome);
}

async function closeBrowser() {
  if (!chrome || chrome.exitCode !== null || chrome.signalCode !== null) return;
  void cdp('Browser.close').catch(() => {});
  await Promise.race([exited, delay(2500, undefined, { ref: false })]);
  if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGKILL');
  await exited;
}

async function openPage(url) {
  const { targetId } = await cdp('Target.createTarget', { url });
  return (await cdp('Target.attachToTarget', { targetId, flatten: true })).sessionId;
}

async function evaluate(session, expression) {
  const { result, exceptionDetails } = await cdp('Runtime.evaluate', {
    expression, awaitPromise: true, returnByValue: true, userGesture: true,
  }, session);
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

function dateDaysEarlier(day, days) {
  const value = new Date(`${day}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() - days);
  return value.toISOString().slice(0, 10);
}

async function readLocalState(session, keys) {
  return evaluate(session, `chrome.storage.local.get(${JSON.stringify(keys)})`);
}

async function setLocalState(session, values) {
  await evaluate(session, `chrome.storage.local.set(${JSON.stringify(values)})`);
}

async function readBackup(session) {
  return evaluate(session, `new Promise((resolve, reject) => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download !== 'second-brain-browser-backup.json') return click.call(this);
      HTMLAnchorElement.prototype.click = click;
      fetch(this.href).then(response => response.json()).then(resolve, reject);
    };
    document.querySelector('#backup').click();
  })`);
}

async function sendToCompanion(session, message) {
  return evaluate(session, `chrome.runtime.sendNativeMessage('com.second_brain.export_host', ${JSON.stringify(message)})`);
}

function seedDesktopCapture(date, capture) {
  const payload = Buffer.from(JSON.stringify({ action: 'syncCaptures', captures: { [date]: [capture] }, exportedAt: Date.now() }));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  const reply = execFileSync(path.join(companion, 'runtime/node'), [path.join(companion, 'pipeline/bin/native-host.js')], {
    env, input: Buffer.concat([header, payload]), timeout: 25_000,
  });
  assert.equal(reply.readUInt32LE(), reply.length - 4);
  assert.equal(JSON.parse(reply.subarray(4)).received, 1);
}

try {
  mkdirSync(home);
  cpSync(realpathSync(previousExtension), installed, { recursive: true });
  cpSync(realpathSync(currentExtension), update, { recursive: true });
  const manifestFile = path.join(installed, 'manifest.json');
  const previousManifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  const legacy = previousManifest.permissions.includes('history');
  assert.ok(legacy || !optedIn, 'The permission-grant fixture requires the legacy package');
  const testVersion = previousManifest.version === currentManifest.version ? '0.9.0' : previousManifest.version;
  writeFileSync(manifestFile, JSON.stringify({ ...previousManifest, version: testVersion }));
  launch();
  const { id } = await cdp('Extensions.loadUnpacked', { path: installed });
  const origin = `chrome-extension://${id}`;
  const previousPopup = await openPage(`${origin}/${previousManifest.action.default_popup}`);
  await until(() => evaluate(previousPopup, "Boolean(chrome.storage?.local && document.querySelector('#todayCount'))"), 'legacy popup');
  const timestamp = Date.now();
  const day = new Date(timestamp).toISOString().slice(0, 10);
  const passage = 'Use the same height and time for both readings.';
  const captures = [
    { url: 'https://example.org/old-manual', title: 'A previously saved reading', domain: 'example.org', timestamp, source: 'manual' },
    { url: 'https://example.org/old-history', title: 'An earlier visit', domain: 'example.org', timestamp, source: legacy ? 'backfill' : 'live' },
  ];
  const replayUrl = `${origin}/replay.html?date=${day}`;
  const bucket = `captures:${day}`;
  const reflectionDay = dateDaysEarlier(day, 21);
  const pendingDay = dateDaysEarlier(day, 22);
  const removedDay = dateDaysEarlier(day, 23);
  const reflectionKey = `reflection:${reflectionDay}`;
  const pendingKey = `removedDay:${pendingDay}`;
  const removedKey = `removedDay:${removedDay}`;
  const olderReflection = { prompt: 'How could you compare the café terrace and courtyard?',
    text: 'Record the evening shade before making a decision.\n\nWhat would you check on the route map?\n\nUse the same scale for both routes.',
    revision: '3067244d-2978-4ec0-8b99-ba3d725a6c3d' };
  if (!legacy) {
    captures[0].passage = { text: passage, savedAt: timestamp };
    captures[1].acknowledged = true;
  }
  const priorState = legacy
    ? { captures: { [day]: captures }, isPaused: false, ...(optedIn ? { automaticCapture: true } : {}) }
    : { captureLayout: 1, captures: {}, automaticCapture: false, [bucket]: captures,
      [reflectionKey]: olderReflection, [pendingKey]: 'pending', [removedKey]: 'removed' };
  await setLocalState(previousPopup, priorState);
  if (!legacy) {
    const oldReplay = await openPage(replayUrl);
    await until(() => evaluate(oldReplay, `document.querySelector('#passage-text')?.textContent === ${JSON.stringify(passage)}`),
      'saved passage in the previous release');
    const oldReflection = await openPage(`${origin}/replay.html?date=${reflectionDay}`);
    await until(() => evaluate(oldReflection, `document.querySelector('#reflection-text')?.value === ${JSON.stringify(olderReflection.text)}`),
      'saved reflection in the previous release');
  }

  renameSync(installed, path.join(temporary, 'previous'));
  renameSync(update, installed);
  assert.equal((await cdp('Extensions.loadUnpacked', { path: installed })).id, id);
  const replay = await openPage(replayUrl);
  await until(() => evaluate(replay, "document.querySelector('#primary-source')?.textContent.includes('A previously saved reading')"),
    'migrated manual capture');
  assert.equal(await evaluate(replay, 'chrome.runtime.getManifest().version'), currentManifest.version);
  const stateKeys = ['captureLayout', 'captures', bucket, 'automaticCapture', reflectionKey, pendingKey, removedKey];
  const stored = await readLocalState(replay, stateKeys);
  assert.equal(stored.captureLayout, 1);
  assert.deepEqual(stored.captures, {});
  assert.deepEqual(stored[`captures:${day}`], captures);
  assert.equal(stored.automaticCapture === true, optedIn);
  if (!legacy) {
    assert.deepEqual(stored[reflectionKey], olderReflection);
    assert.equal(stored[pendingKey], 'pending');
    assert.equal(stored[removedKey], 'removed');
    const archive = await readBackup(replay);
    assert.deepEqual(archive.reflections[reflectionDay], { prompt: olderReflection.prompt, text: olderReflection.text });
    assert.deepEqual(archive.removedDates, [removedDay, pendingDay]);
    assert.equal(archive.captures[day][0].passage.text, passage);
    assert.equal(archive.captures[day][1].acknowledged, undefined);
    const staleCaptures = Object.fromEntries([pendingDay, removedDay].map(date => [date, [
      { ...captures[0], timestamp: Date.parse(`${date}T12:00:00Z`) },
    ]]));
    await evaluate(replay, `(() => {
      const file = document.querySelector('#backup-file');
      const selection = new DataTransfer();
      const archive = ${JSON.stringify(JSON.stringify({ captures: staleCaptures, exportedAt: timestamp }))};
      selection.items.add(new File([archive], 'old-backup.json', { type: 'application/json' }));
      file.files = selection.files;
      file.dispatchEvent(new Event('change'));
    })()`);
    await until(() => evaluate(replay, "document.querySelector('#backup-status').textContent.includes('Skipped 2 dates marked as removed.')"),
      'both removed dates excluded from an older backup');
    console.log('PASS the upgrade retained the local passage, sync receipt, original reflection, and both removal states');
  }
  if (optedIn) {
    const popupUrl = `${origin}/${currentManifest.action.default_popup}`;
    const popup = await openPage(popupUrl);
    await until(() => evaluate(popup, "document.querySelector('#pauseToggle')?.checked === true"), 'explicit opt-in preserved');
    const pending = { 123: { url: captures[0].url, title: captures[0].title, startTime: timestamp } };
    await evaluate(popup, `chrome.storage.local.set(${JSON.stringify({ dwellTimestamps: pending })})`);
    await evaluate(popup, "document.querySelector('#pauseToggle').click()");
    await until(() => evaluate(replay, `chrome.storage.local.get(['automaticCapture','dwellTimestamps'])
      .then(state => state.automaticCapture === false && Object.keys(state.dwellTimestamps).length === 0)`),
    'capture disabled and pending dwell cleared');
  }
  await until(() => evaluate(replay, `chrome.permissions.getAll().then(({permissions}) =>
    !permissions.some(permission => ['history', 'tabs', 'webNavigation'].includes(permission)))`), 'capture permissions released');
  console.log(`PASS upgraded the same extension ID from ${testVersion} to ${currentManifest.version} with capture permissions absent ${optedIn ? 'after turning capture off' : 'while capture was off'}`);

  await new Promise((resolve, reject) => {
    site.once('error', reject);
    site.listen(0, '127.0.0.1', resolve);
  });
  const visited = await openPage(`http://127.0.0.1:${site.address().port}/after-upgrade`);
  await until(() => evaluate(visited, 'document.title === "A visit after the update"'), 'page load after upgrade');
  await delay(5500);
  assert.deepEqual(await evaluate(replay, `chrome.storage.local.get(${JSON.stringify(bucket)})
    .then(state => state[${JSON.stringify(bucket)}])`), captures);
  if (legacy) {
    const withPassage = [{ ...captures[0], passage: { text: passage, savedAt: Date.now() } }, captures[1]];
    await setLocalState(replay, { [bucket]: withPassage });
  }

  const reflection = 'Compare the evidence before returning to the original page.';
  await evaluate(replay, `(() => {
    const field = document.querySelector('#reflection-text');
    field.value = ${JSON.stringify(reflection)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#reflection-form').requestSubmit();
  })()`);
  await until(() => evaluate(replay, "document.querySelector('#reflection-status')?.textContent.includes('Reflection saved')"), 'saved reflection');
  await closeBrowser();
  launch();
  assert.equal((await cdp('Extensions.loadUnpacked', { path: installed })).id, id);
  const reopened = await openPage(replayUrl);
  await until(() => evaluate(reopened, `document.querySelector('#reflection-text')?.value === ${JSON.stringify(reflection)}
    && document.querySelector('#passage-text')?.textContent === ${JSON.stringify(passage)}
    && document.querySelector('#primary-source')?.textContent.includes('A previously saved reading')`), 'the saved capture and reflection after restart');
  if (!legacy) {
    const recovered = await readLocalState(reopened, [reflectionKey, pendingKey, removedKey]);
    assert.deepEqual(recovered, { [reflectionKey]: olderReflection, [pendingKey]: 'pending', [removedKey]: 'removed' });
    const searchResult = await until(() => evaluate(reopened, `(() => {
      document.querySelector('#reflection-history').open = true;
      const search = document.querySelector('#reflection-search');
      search.value = 'CAFE shade';
      search.dispatchEvent(new Event('input'));
      return document.querySelector('#reflection-dates a')?.href;
    })()`), 'the upgraded reflection search result');
    assert.equal(searchResult, `${origin}/replay.html?date=${reflectionDay}#reflection-heading`);
    const original = await openPage(searchResult);
    await until(() => evaluate(original, `document.querySelector('#reflection-context')?.textContent.includes(${JSON.stringify(olderReflection.prompt)})
      && document.querySelector('#reflection-text')?.value === ${JSON.stringify(olderReflection.text)}`), 'the original question after upgrade and restart');
    console.log('PASS a reflection saved before the update remained searchable after restarting the upgraded browser');
    if (companion) {
      seedDesktopCapture(pendingDay, { ...captures[0], timestamp: Date.parse(`${pendingDay}T12:00:00Z`) });
      execFileSync(path.join(companion, 'install.sh'), ['--extension-id', id, '--browser', browser],
        { env, stdio: 'inherit', timeout: 120_000 });
      const sync = await evaluate(reopened, "chrome.runtime.sendMessage({ action: 'syncCaptures' })");
      assert.equal(sync.success, true, (await readLocalState(reopened, ['syncError'])).syncError);
      assert.equal((await readLocalState(reopened, [pendingKey]))[pendingKey], 'removed');
      const removed = await sendToCompanion(reopened, { action: 'getReplay', date: pendingDay });
      assert.equal(removed.removal, 'removed');
      const source = await sendToCompanion(reopened, { action: 'getSourceReview', date: day, sourceUrl: captures[0].url });
      assert.equal(source.passage?.text, passage);
      assert.equal((await readLocalState(reopened, [bucket]))[bucket][0].acknowledged, true);
      console.log('PASS reconnecting applied the queued removal on desktop and synced the pre-upgrade passage');
    }
  }
  console.log('PASS the first visit stayed private and the replay, saved passage, and reflection survived a browser restart');
} finally {
  await closeBrowser();
  site.closeAllConnections();
  site.close();
  rmSync(temporary, { recursive: true, force: true });
}
