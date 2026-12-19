import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { connect, until } from './chromium-devtools.mjs';

const [chromeExecutable, edgeExecutable, extension, companion] = process.argv.slice(2).map(argument => path.resolve(argument));
assert.ok(chromeExecutable && edgeExecutable && extension && companion,
  'Usage: node scripts/release/test-shared-companion.mjs <Chrome executable> <Edge executable> <unpacked extension> <companion archive directory>');
const extensionDirectory = realpathSync(extension);

const chromeBrowser = process.env.SECOND_BRAIN_TEST_BROWSER === 'chrome-for-testing' ? 'chrome-for-testing' : 'chrome';
const temporary = mkdtempSync(path.join(os.tmpdir(), 'second-brain-shared-companion-'));
const home = path.join(temporary, 'home');
const config = path.join(home, '.config');
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: config, CHROME_CONFIG_HOME: path.join(temporary, 'browser-defaults'),
  SECOND_BRAIN_DATA_DIR: path.join(home, '.second-brain'), TZ: 'UTC' };
const host = 'com.second_brain.export_host';
const date = new Date().toISOString().slice(0, 10);
const prior = new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);
const capture = { url: 'https://example.org/map', title: 'Neighborhood map', domain: 'example.org',
  timestamp: Date.parse(`${date}T12:00:00Z`), source: 'manual' };
const alternate = { url: 'https://example.org/stops', title: 'Transit stops', domain: 'example.org',
  timestamp: Date.parse(`${prior}T12:00:00Z`), source: 'manual' };
const opened = [];

async function launch(browser, executable, configFolder) {
  const unpacked = path.join(temporary, browser);
  cpSync(extensionDirectory, unpacked, { recursive: true });
  const profile = path.join(config, configFolder);
  const browserProcess = spawn(executable, ['--no-sandbox', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    `--user-data-dir=${profile}`, 'about:blank'], { env, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  // Native messaging children can keep writing to stderr after their browser exits.
  browserProcess.stderr.pipe(process.stderr, { end: false });
  const closed = new Promise(resolve => {
    browserProcess.once('close', resolve);
    browserProcess.once('error', resolve);
  });
  const cdp = connect(browserProcess);
  opened.push({ cdp, browserProcess, closed });
  const { id } = await cdp('Extensions.loadUnpacked', { path: unpacked });
  const origin = `chrome-extension://${id}`;
  const manifest = path.join(profile, 'NativeMessagingHosts', `${host}.json`);
  execFileSync(path.join(companion, 'install.sh'), ['--browser', browser, '--extension-id', id],
    { env, stdio: 'inherit', timeout: 90_000 });
  async function page(location) {
    const { targetId } = await cdp('Target.createTarget', { url: `${origin}/${location}` });
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    return async expression => {
      const { result, exceptionDetails } = await cdp('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true, userGesture: true,
      }, sessionId).catch(error => {
        throw new Error(`${browser} could not evaluate ${expression.slice(0, 100)}`, { cause: error });
      });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
  }
  const evaluate = await page('replay.html?sample=1');
  await until(() => evaluate("Boolean(globalThis.chrome?.storage?.local && document.querySelector('#topic')?.textContent)"),
    `${browser} sample replay`);
  const native = message => evaluate(`chrome.runtime.sendNativeMessage(${JSON.stringify(host)}, ${JSON.stringify(message)})`);
  const write = data => evaluate(`chrome.storage.local.set(${JSON.stringify(data)})`);
  const read = keys => evaluate(`chrome.storage.local.get(${JSON.stringify(keys)})`);
  const sync = () => evaluate("chrome.runtime.sendMessage({ action: 'syncCaptures' })");
  return { id, manifest, page, native, write, read, sync };
}

async function closeBrowser({ cdp, browserProcess, closed }) {
  if (browserProcess.exitCode === null && browserProcess.signalCode === null) {
    void cdp('Browser.close').catch(() => {});
    await Promise.race([closed, delay(2500, undefined, { ref: false })]);
    if (browserProcess.exitCode === null && browserProcess.signalCode === null) browserProcess.kill('SIGKILL');
  }
  const closedPipes = await Promise.race([closed.then(() => true), delay(10_000, false, { ref: false })]);
  if (!closedPipes) {
    for (const stream of browserProcess.stdio) stream?.destroy();
  }
  return closedPipes;
}

try {
  mkdirSync(home);
  const chrome = await launch(chromeBrowser, chromeExecutable, chromeBrowser === 'chrome' ? 'google-chrome' : 'google-chrome-for-testing');
  const edge = await launch('edge', edgeExecutable, 'microsoft-edge');
  assert.notEqual(chrome.id, edge.id);
  for (const browser of [chrome, edge]) {
    const registration = JSON.parse(readFileSync(browser.manifest, 'utf8'));
    assert.deepEqual(registration.allowed_origins, [`chrome-extension://${browser.id}/`]);
    assert.deepEqual(await browser.native({ action: 'ping' }), { pong: true });
  }
  console.log('PASS both browser registrations reached the same companion with distinct extension IDs');

  const bucket = `captures:${date}`;
  await chrome.write({ captureLayout: 1, [bucket]: [capture] });
  assert.equal((await chrome.sync()).success, true);
  const sharedReplay = await edge.native({ action: 'getReplay', date });
  assert.equal(sharedReplay.replay.captures[0]?.url, capture.url);
  console.log('PASS Edge opened a captured item synced from Chrome');

  const recovery = `${edge.manifest}.offline`;
  renameSync(edge.manifest, recovery);
  const otherBucket = `captures:${prior}`;
  const reflection = `reflection:${date}`;
  const bookmark = `playback:${date}`;
  const otherBookmark = `playback:${prior}`;
  const videoDigest = 'a'.repeat(64);
  await edge.write({ captureLayout: 1, [bucket]: [capture], [otherBucket]: [alternate],
    [bookmark]: { [videoDigest]: 184 }, [otherBookmark]: { [videoDigest]: 48 },
    [reflection]: { prompt: 'What should I check?', text: 'Review the map.', revision: 'b2f39af2-f486-4dcf-bdd5-c60855d29bbb' } });
  assert.equal((await edge.sync()).success, false);
  assert.equal((await edge.read([bucket]))[bucket]?.[0]?.acknowledged, undefined);

  const review = await chrome.page(`replay.html?date=${date}`);
  await until(() => review("document.querySelector('#primary-source')?.textContent.includes('Neighborhood map')"), 'Chrome’s shared source');
  await review("document.querySelector('#remove-day').click(); document.querySelector('#remove-confirmation button[value=remove]').click()");
  await until(async () => (await chrome.read([`removedDay:${date}`]))[`removedDay:${date}`] === 'removed', 'companion removal confirmed in Chrome');

  renameSync(recovery, edge.manifest);
  assert.equal((await edge.sync()).success, true);
  const stored = await edge.read([bucket, otherBucket, reflection, bookmark, otherBookmark, `removedDay:${date}`]);
  assert.equal(stored[`removedDay:${date}`], 'removed');
  assert.deepEqual(stored[bucket], []);
  assert.equal(stored[reflection], null);
  assert.equal(stored[bookmark], null);
  assert.deepEqual(stored[otherBookmark], { [videoDigest]: 48 });
  assert.equal(stored[otherBucket]?.[0]?.acknowledged, true);
  assert.deepEqual(await chrome.native({ action: 'getReplay', date }), { replay: null, removal: 'removed' });
  assert.equal((await chrome.native({ action: 'getReplay', date: prior })).replay.captures[0]?.url, alternate.url);
  console.log('PASS Chrome removal cleared Edge’s stale local day and bookmark on reconnect and preserved the other day');

  const mixedDate = new Date(Date.parse(prior) - 86_400_000).toISOString().slice(0, 10);
  const mixedBucket = `captures:${mixedDate}`;
  const timestamp = Date.parse(`${mixedDate}T12:00:00Z`);
  const savedByChrome = { ...capture, timestamp };
  const savedByEdge = { ...alternate, timestamp: timestamp - 60_000 };
  const visitedByEdge = { ...capture, url: 'https://example.org/exhibit', title: 'Pottery studio collection',
    timestamp: timestamp + 60_000, source: 'live' };
  await chrome.write({ [mixedBucket]: [savedByChrome] });
  assert.equal((await chrome.sync()).success, true);
  renameSync(edge.manifest, recovery);
  try {
    await edge.write({ [mixedBucket]: [visitedByEdge, savedByEdge] });
    assert.equal((await edge.sync()).success, false);
    const offlineReview = await edge.page(`replay.html?date=${mixedDate}`);
    await until(() => offlineReview("document.querySelector('#primary-source')?.textContent.includes('Transit stops')"),
      'saved source from the offline browser');
  } finally {
    renameSync(recovery, edge.manifest);
  }
  const mixedReview = await edge.page(`replay.html?date=${mixedDate}`);
  await until(() => mixedReview("document.querySelector('#primary-source')?.textContent.includes('Neighborhood map')"),
    'the later manual save from the companion');
  assert.equal(await mixedReview("document.querySelector('#why').textContent"),
    'Start with a source you saved. Look for one idea you can put into practice.');
  assert.deepEqual(await mixedReview("[...document.querySelectorAll('#sources li a')].map(link => link.textContent)"),
    ['Transit stops', 'Neighborhood map', 'Pottery studio collection']);
  await mixedReview("document.querySelector('#sources-button').click()");
  assert.equal(await mixedReview("document.querySelector('#sources-dialog').open"), true);
  await mixedReview(`document.querySelector('button[aria-label="Review Pottery studio collection"]').click()`);
  await until(() => mixedReview("document.querySelector('#primary-source')?.textContent.includes('Pottery studio collection')"),
    'the visit explicitly selected from the browsing log');
  assert.equal(await mixedReview("document.querySelector('#why').textContent"),
    'Revisit the selected capture and look for one idea you can put into practice.');
  assert.equal((await edge.sync()).success, true);
  const combined = await chrome.native({ action: 'getReplay', date: mixedDate, includeCaptureTimestamps: true });
  assert.deepEqual(combined.captureTimestamps, [savedByEdge.timestamp, timestamp, visitedByEdge.timestamp]);
  const reopened = await chrome.page(`replay.html?date=${mixedDate}`);
  await until(() => reopened("document.querySelector('#primary-source')?.textContent.includes('Neighborhood map')"),
    'the same suggestion after both browsers synced');
  console.log('PASS the merged timeline stayed chronological and kept the later manual save as the suggestion after sync');
} finally {
  const closed = await Promise.all(opened.map(closeBrowser));
  if (closed.every(Boolean)) {
    rmSync(temporary, { recursive: true, force: true });
  } else {
    process.exitCode = 1;
    console.error(`Browser subprocesses did not release their pipes. Kept the test profile at ${temporary}`);
  }
}
