import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { connect, until } from './chromium-devtools.mjs';

const [browserPath, extension, companion, sampleScreenshot, standaloneDemo, recallScreenshot, generatedDemo] =
  process.argv.slice(2).map(argument => path.resolve(argument));
assert.ok(browserPath && extension && companion,
  'Usage: node scripts/release/test-chromium.mjs <browser executable> <extension directory> <companion directory> [sample screenshot JPEG] [standalone sample HTML] [recall screenshot JPEG] [generated demo HTML]');
const browser = process.env.SECOND_BRAIN_TEST_BROWSER ?? 'chrome-for-testing';
const configFolders = new Map([
  ['chrome', 'google-chrome'], ['chrome-for-testing', 'google-chrome-for-testing'], ['edge', 'microsoft-edge'],
]);
assert.ok(configFolders.has(browser), 'SECOND_BRAIN_TEST_BROWSER must be chrome, chrome-for-testing, or edge');

const temporary = mkdtempSync(path.join(os.tmpdir(), 'second-brain-browser-'));
const home = path.join(temporary, 'home');
const config = path.join(home, '.config');
const profile = path.join(config, configFolders.get(browser));
const data = path.join(home, '.second-brain');
const notes = path.join(home, 'Notes');
const videoTestBin = path.join(temporary, 'video-test-bin');
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: config, SECOND_BRAIN_DATA_DIR: data, TZ: 'UTC',
  PATH: `${videoTestBin}${path.delimiter}${process.env.PATH}` };
delete env.NODE_OPTIONS;
delete env.NODE_PATH;
mkdirSync(home);
let generatedLesson;
let modelRequests = 0;
let requestedModel;
let ollamaCloudDisabled = true;
let installedModels = [];
let sendModelResponse;
let directNetworkRequests = 0;
const fixture = http.createServer((request, response) => {
  if (request.url === '/extension-network-probe') {
    directNetworkRequests++;
    response.writeHead(204).end();
    return;
  }
  if (request.url === '/api/status') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ cloud: { disabled: ollamaCloudDisabled } }));
    return;
  }
  if (request.url === '/api/tags') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ models: installedModels }));
    return;
  }
  if (request.method === 'POST' && request.url === '/api/generate') {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      modelRequests++;
      requestedModel = JSON.parse(Buffer.concat(chunks).toString()).model;
      if (!generatedLesson) {
        response.writeHead(503);
        response.end();
        return;
      }
      sendModelResponse = () => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ response: JSON.stringify({ lesson: generatedLesson }) }));
      };
    });
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end('<!doctype html><title>Measuring shade</title><meta name="description" content="Take both readings at the same time and height."><h1>How can we measure shade?</h1>');
});
let chrome;
let closed;
let browserPipesClosed = false;
let cdp;
try {
  await new Promise((resolve, reject) => {
    fixture.once('error', reject);
    fixture.listen(0, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${fixture.address().port}/study`;
  // Stable browsers can require a non-default profile for DevTools. Keep the test profile at the installer’s registration path.
  const browserEnv = browser === 'chrome-for-testing' ? env : { ...env, CHROME_CONFIG_HOME: path.join(temporary, 'browser-defaults') };
  chrome = spawn(browserPath, [
    '--no-sandbox', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    `--user-data-dir=${profile}`, 'about:blank',
  ], { env: browserEnv, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  // The native messaging helper can still hold Chrome's stderr after Chrome exits.
  chrome.stderr.pipe(process.stderr, { end: false });
  closed = new Promise(resolve => {
    chrome.once('error', error => console.error(error.message));
    chrome.once('close', () => {
      browserPipesClosed = true;
      resolve();
    });
  });
  cdp = connect(chrome);
  const { id } = await cdp('Extensions.loadUnpacked', { path: extension });
  assert.match(id, /^[a-p]{32}$/);

  async function attach(targetId) {
    return (await cdp('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  }
  async function evaluate(session, expression) {
    const { result, exceptionDetails } = await cdp('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, userGesture: true,
    }, session);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  async function findTarget(url, type) {
    return until(async () => {
      const { targetInfos } = await cdp('Target.getTargets');
      return targetInfos.find(target => target.url === url && (!type || target.type === type));
    }, url);
  }

  async function assertRecallDescriptions(session, dialogSelector, questionSelector, draftHelp = '') {
    const question = await evaluate(session, `document.querySelector(${JSON.stringify(questionSelector)}).textContent.trim()`);
    assert.ok(question);
    const { root } = await cdp('DOM.getDocument', {}, session);
    for (const [selector, role, description] of [
      [dialogSelector, 'dialog', question],
      ['#recall-response', 'textbox', [question, draftHelp].filter(Boolean).join(' ')],
    ]) {
      const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector }, session);
      const { nodes } = await cdp('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false }, session);
      assert.equal(nodes[0]?.role?.value, role);
      assert.equal(nodes[0]?.description?.value, description);
    }
  }

  async function captureListingScreenshot(session, filename) {
    const { data } = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 95, fromSurface: true }, session);
    mkdirSync(path.dirname(filename), { recursive: true });
    writeFileSync(filename, Buffer.from(data, 'base64'));
  }

  const sampleAnswer = JSON.parse(readFileSync(new URL('../../shared/src/demo/sample-replay.json', import.meta.url), 'utf8')).lesson.answer;
  for (const demo of [standaloneDemo, generatedDemo].filter(Boolean)) {
    const recallChapter = demo === generatedDemo ? 'Check your understanding' : 'Can you explain the gap?';
    const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
    const session = await attach(targetId);
    await cdp('Page.bringToFront', {}, session);
    await cdp('Network.enable', {}, session);
    await cdp('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
    }, session);
    await cdp('Page.navigate', { url: pathToFileURL(demo).href }, session);
    await until(() => evaluate(session, "document.querySelector('.sample-video')?.readyState >= 2"),
      'the embedded sample video');
    await evaluate(session, `(() => {
      const player = document.querySelector('.sample-video');
      player.muted = true;
      return player.play();
    })()`);
    await until(() => evaluate(session, `(() => {
      const player = document.querySelector('.sample-video');
      return player.currentTime > 0 && Math.abs(player.duration - 300) < 0.1;
    })()`), 'the five-minute video playing from the standalone file');
    const recallStart = await evaluate(session, `(() => {
      const player = document.querySelector('.sample-video');
      const select = document.querySelector('#video-chapter');
      const recall = Array.from(select.options).find(option => option.textContent === ${JSON.stringify(recallChapter)});
      if (!recall) throw new Error('Missing standalone recall chapter');
      player.pause();
      select.value = recall.value;
      select.dispatchEvent(new Event('change'));
      return Number(recall.value);
    })()`);
    assert.ok(recallStart > 0);
    await until(() => evaluate(session, `Math.abs(document.querySelector('.sample-video').currentTime - ${recallStart}) < 0.1`),
      'the standalone recall chapter');
    await evaluate(session, `(async () => {
      await document.querySelector('.sample-video').play();
      document.querySelector('.transcript summary').click();
    })()`);
    await until(() => evaluate(session, "document.querySelector('.transcript').open && document.querySelector('.sample-video').paused"),
      'the playing video to pause when the transcript opens');
    const transcriptStart = await evaluate(session, `(() => {
      const chapter = document.querySelectorAll('.transcript button[data-chapter-start]')[3];
      if (!chapter || chapter.disabled) throw new Error('Missing transcript playback control');
      chapter.focus();
      return Number(chapter.dataset.chapterStart);
    })()`);
    assert.ok(transcriptStart > 0 && transcriptStart < recallStart);
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
    }, session);
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, session);
    await until(() => evaluate(session, `(() => {
      const player = document.querySelector('.sample-video');
      return player.paused && document.activeElement === player && Math.abs(player.currentTime - ${transcriptStart}) < 0.1;
    })()`), 'a keyboard transcript jump to seek and return focus to the paused player');
    assert.equal(await evaluate(session, `(() => {
      const cover = document.querySelector('.cover');
      const player = cover.querySelector('video');
      const sources = document.querySelector('.sources');
      const sourcesButton = cover.querySelector('#browse-captures');
      if (sourcesButton.textContent !== 'Browse 9 captured items') return false;
      sourcesButton.click();
      const visits = [...sources.querySelectorAll('li')];
      const focus = visits.filter(item => item.querySelector('small').textContent.includes('Deep-dive source'));
      const differentSites = ['science.nasa.gov', 'developer.mozilla.org', 'ciechanow.ski', 'metmuseum.org'];
      if (sources.hidden || document.activeElement !== sources.querySelector('h2') || !sources.querySelector('details').open
        || visits.length !== 9 || focus.length !== 1 || focus[0].querySelector('a').textContent !== 'What Are Heat Islands?'
        || !differentSites.every(site => visits.some(item => item.querySelector('small').textContent.startsWith(site)))) return false;
      const europa = sources.querySelector('[aria-label="Review Europa Clipper"]');
      const search = sources.querySelector('#visit-search');
      const searchFor = query => {
        search.value = query;
        search.dispatchEvent(new Event('input'));
        return visits.filter(item => !item.hidden);
      };
      if (searchFor('no-such-capture').length || sources.querySelector('#visit-search-status').textContent !== 'No matching captures.') return false;
      const filtered = searchFor('NASA.GOV');
      if (filtered.length !== 1 || !filtered[0].contains(europa)) return false;
      const response = sources.querySelector('#visit-response');
      const review = sources.querySelector('#visit-review');
      const checkSource = sources.querySelector('#visit-source');
      const back = sources.querySelector('#back-to-visit-list');
      europa.click();
      if (review.hidden || document.activeElement.id !== 'visit-title' || document.activeElement.textContent !== 'Europa Clipper'
        || checkSource.open || checkSource.querySelector('a').hostname !== 'science.nasa.gov') return false;
      response.value = 'Look for conditions that could support life.';
      back.click();
      if (!review.hidden || document.activeElement !== europa || search.value !== 'NASA.GOV' || searchFor('').length !== 9) return false;
      sources.querySelector('[aria-label="Review Sketching a shade map for my walk home"]').click();
      if (response.value || !checkSource.hidden) return false;
      back.click();
      europa.click();
      if (response.value !== 'Look for conditions that could support life.' || document.querySelector('#recall-response').value) {
        return false;
      }
      sources.querySelector('#return-to-lesson').click();
      if (cover.hidden || document.activeElement !== cover.querySelector('h1') || !player.paused
        || Math.abs(player.currentTime - ${transcriptStart}) >= 0.1) return false;
      cover.querySelector('#slides-from-cover').click();
      const idea = document.querySelector('.slide:not([hidden]) h2');
      if (idea?.textContent !== 'Understand it' || document.activeElement !== idea) return false;
      document.querySelector('#previous').click();
      return !cover.hidden;
    })()`), true);
    assert.equal(await evaluate(session, `(async () => {
      const recall = document.querySelector('.slide.recall');
      const player = document.querySelector('.sample-video');
      await player.play();
      document.querySelector('#recall-from-video').click();
      return player.paused && !recall.hidden && document.activeElement === recall.querySelector('h2')
        && !document.querySelector('#recall-answer').open;
    })()`), true);
    assert.equal(await evaluate(session, `(() => {
      const response = document.querySelector('#recall-response');
      const answer = document.querySelector('#recall-answer');
      const recall = document.querySelector('.slide.recall');
      response.focus();
      response.value = 'Measure the air along both routes.';
      const moveCaret = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true });
      response.dispatchEvent(moveCaret);
      if (moveCaret.defaultPrevented || recall.hidden) return false;
      answer.querySelector('summary').click();
      if (!answer.open || answer.querySelector('p').textContent !== ${JSON.stringify(sampleAnswer)}) return false;
      document.querySelector('#next').click();
      document.querySelector('#previous').click();
      return !recall.hidden && !answer.open && response.value === 'Measure the air along both routes.';
    })()`), true);
    if (demo === generatedDemo) {
      const reflectionDir = path.join(temporary, 'offline-demo-reflection');
      mkdirSync(reflectionDir);
      const reflection = await evaluate(session, `(() => {
        const response = document.querySelector('#recall-response');
        const download = document.querySelector('#download-reflection');
        const type = value => {
          response.value = value;
          response.dispatchEvent(new Event('input', { bubbles: true }));
        };
        type('  ');
        if (!download.disabled) throw new Error('A blank reflection can be downloaded');
        const text = 'Compare “air temperature” along both routes.';
        type('  ' + text + '  ');
        if (download.disabled) throw new Error('A written reflection cannot be downloaded');
        download.focus();
        return {
          text,
          date: document.querySelector('.cover time').dateTime,
          topic: document.querySelector('.cover h1').textContent,
          question: document.querySelector('#recall-question').textContent,
        };
      })()`);
      const reflectionPath = path.join(reflectionDir, reflection.date + '.second-brain-reflection.txt');
      const expectedReflection = [reflection.topic, reflection.date, reflection.question, reflection.text].join('\n\n') + '\n';
      await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: reflectionDir });
      try {
        await cdp('Input.dispatchKeyEvent', {
          type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
        }, session);
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, session);
        await until(() => existsSync(reflectionPath) && readFileSync(reflectionPath, 'utf8') === expectedReflection,
          'download the lesson question and reflection without networking');
      } finally {
        await cdp('Browser.setDownloadBehavior', { behavior: 'default' });
      }
      console.log('PASS the offline demo downloaded the exact question and typed reflection by keyboard');

      await cdp('Emulation.setDeviceMetricsOverride', { width: 320, height: 732, deviceScaleFactor: 2, mobile: true }, session);
      await cdp('Page.reload', {}, session);
      await until(() => evaluate(session, `document.documentElement?.clientWidth === 320
        && document.querySelector('.cover:not([hidden]) .cover-actions')
        && document.querySelector('nav')?.hidden === false`), 'the mobile-sized standalone demo');
      const embedded = /<video class="sample-video"[^>]*\bsrc="data:video\/mp4;base64,([A-Za-z0-9+/]+={0,2})"/u.exec(readFileSync(demo, 'utf8'));
      assert.ok(embedded, 'the generated demo contains its MP4');
      const expectedDownload = Buffer.from(embedded[1], 'base64');
      const downloadDir = path.join(temporary, 'offline-demo-download');
      mkdirSync(downloadDir);
      const downloaded = path.join(downloadDir, 'second-brain-five-minute-recap.mp4');
      await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
      try {
        await evaluate(session, "document.querySelector('#download-mp4').focus()");
        await cdp('Input.dispatchKeyEvent', {
          type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
        }, session);
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, session);
        await until(() => existsSync(downloaded) && readFileSync(downloaded).equals(expectedDownload), 'download the embedded MP4 without networking');
      } finally {
        await cdp('Browser.setDownloadBehavior', { behavior: 'default' });
      }
      console.log('PASS the offline demo downloaded the full embedded MP4 by keyboard');
      assert.equal(await evaluate(session, `(() => {
        const fits = () => document.documentElement.scrollWidth <= document.documentElement.clientWidth;
        const coverFits = fits() && [...document.querySelectorAll('.cover-actions button')].every(button => {
          const bounds = button.getBoundingClientRect();
          return bounds.left >= 0 && bounds.right <= 320 && bounds.height >= 44;
        });
        document.querySelector('#browse-captures').click();
        const capturesFit = fits() && document.querySelectorAll('.sources li').length === 9;
        document.querySelector('[aria-label="Review Europa Clipper"]').click();
        const visitFits = fits() && !document.querySelector('#visit-review').hidden;
        document.querySelector('#return-to-lesson').click();
        document.querySelector('#recall-from-video').click();
        return coverFits && capturesFit && visitFits && fits() && !document.querySelector('.recall').hidden;
      })()`), true);
      console.log('PASS the generated demo, source list, and recall fit a 320px mobile browser viewport');
    }
    await cdp('Target.closeTarget', { targetId });
    console.log(`PASS offline playback, keyboard transcript navigation, source list, and recall in ${path.basename(demo)}`);
  }

  const { targetId: tab } = await cdp('Target.createTarget', { url, forTab: true });
  const site = await attach((await findTarget(url, 'page')).targetId);
  await until(() => evaluate(site, 'document.title === "Measuring shade"'), 'fixture page');
  const manifest = JSON.parse(readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
  const origin = `chrome-extension://${id}`;
  async function openPopup() {
    await cdp('Target.activateTarget', { targetId: tab });
    await cdp('Extensions.triggerAction', { id, targetId: tab });
    const popup = await attach((await findTarget(origin + '/' + manifest.action.default_popup)).targetId);
    await until(() => evaluate(popup, "Boolean(document.querySelector('#saveButton')?.dataset.url)"), 'toolbar popup');
    return popup;
  }
  let popup = await openPopup();
  const networkProbe = JSON.stringify(new URL('/extension-network-probe', url).href);
  async function verifyLocalContentPolicy(session) {
    const result = await evaluate(session, `(async () => {
      const resource = ${networkProbe};
      const blocked = new Promise(resolve => {
        function violation(event) {
          if (event.blockedURI === resource || event.blockedURI === new URL(resource).origin) resolve(event.effectiveDirective);
        }
        addEventListener('securitypolicyviolation', violation);
        setTimeout(() => {
          removeEventListener('securitypolicyviolation', violation);
          resolve(null);
        }, 2000);
      });
      const reached = await fetch(resource, { method: 'POST', mode: 'no-cors', body: 'fictional capture' })
        .then(() => true, () => false);
      return { reached, directive: await blocked };
    })()`);
    assert.deepEqual(result, { reached: false, directive: 'connect-src' });
  }
  await verifyLocalContentPolicy(popup);
  const worker = await attach((await findTarget(origin + '/' + manifest.background.service_worker, 'service_worker')).targetId);
  try {
    await verifyLocalContentPolicy(worker);
  } finally {
    await cdp('Target.detachFromTarget', { sessionId: worker });
  }
  assert.equal(directNetworkRequests, 0);
  console.log('PASS extension pages and the worker blocked direct network requests before they reached the server');
  assert.deepEqual(await evaluate(popup, `(async () => ({
    enabled: document.querySelector('#pauseToggle').checked,
    granted: (await chrome.permissions.getAll()).permissions.filter(permission => ['tabs', 'webNavigation', 'notifications'].includes(permission)),
    captures: document.querySelector('#todayCount').textContent,
  }))()`), { enabled: false, granted: [], captures: '0' });

  await evaluate(popup, "document.querySelector('#pauseToggle').click()");
  const setupTarget = await findTarget(origin + '/capture-setup.html', 'page');
  const setup = await attach(setupTarget.targetId);
  await until(() => evaluate(setup, "Boolean(document.querySelector('#enable-capture'))"), 'automatic capture setup');
  assert.equal(await evaluate(setup, "chrome.permissions.contains({permissions:['tabs','webNavigation']})"), false);
  await cdp('Target.closeTarget', { targetId: setupTarget.targetId });
  popup = await openPopup();
  assert.equal(await evaluate(popup, "document.querySelector('#pauseToggle').checked"), false);

  await evaluate(popup, "document.querySelector('#sampleReplayButton').click()");
  const sampleTarget = await findTarget(origin + '/replay.html?sample=1');
  const sample = await attach(sampleTarget.targetId);
  await until(() => evaluate(sample, "document.querySelector('#mode')?.textContent.includes('Fictional activity')"), 'sample lesson');
  await cdp('Network.enable', {}, sample);
  await cdp('Network.emulateNetworkConditions', {
    offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
  }, sample);
  assert.equal(await evaluate(sample, "!document.querySelector('#worked-example').hidden && document.querySelector('#example').textContent.includes('45°C')"), true);
  await evaluate(sample, "document.querySelector('#video-transcript summary').click()");
  assert.equal(await evaluate(sample, `document.querySelector('#video-transcript').matches('[open]:not([hidden])')
    && document.querySelectorAll('#transcript-text h3').length === 8
    && document.querySelector('#transcript-text').innerText.includes("Today's browsing went")
    && !document.querySelector('#video-player').hasAttribute('src')`), true);
  await evaluate(sample, `(() => {
    const chooser = document.querySelector('#focus-source');
    chooser.selectedIndex = 1;
    chooser.dispatchEvent(new Event('change'));
  })()`);
  assert.equal(await evaluate(sample, "document.querySelector('#replay-video').hidden && document.querySelector('#worked-example').hidden"), true);
  assert.equal(await evaluate(sample, "document.querySelector('#video-transcript').hidden && !document.querySelector('#transcript-text').textContent"), true);
  assert.equal(await evaluate(sample, "document.querySelector('#primary-source').textContent.includes(document.querySelector('#focus-source').selectedOptions[0].text)"), true);
  assert.equal(await evaluate(sample, "document.querySelector('#start-recall').hidden && !document.querySelector('#source-recall').hidden"), true);
  await evaluate(sample, `(() => {
    const chooser = document.querySelector('#focus-source');
    chooser.selectedIndex = 0;
    chooser.dispatchEvent(new Event('change'));
  })()`);
  assert.equal(await evaluate(sample, "!document.querySelector('#replay-video').hidden && !document.querySelector('#worked-example').hidden"), true);
  assert.equal(await evaluate(sample, "document.querySelectorAll('#sources > li').length"), 9);
  assert.equal(await evaluate(sample, "document.querySelector('#personal-replay-settings').hidden"), true);
  const samplePhone = execFileSync(path.join(companion, 'runtime/node'), [
    path.join(companion, 'pipeline/bin/second-brain.js'), 'recap', '--demo', '--mp4',
  ], { env, maxBuffer: 8 * 1024 * 1024 });
  const sampleDownloadDir = path.join(temporary, 'sample-phone-download');
  mkdirSync(sampleDownloadDir);
  const sampleDownloaded = path.join(sampleDownloadDir, 'second-brain-sample.second-brain.mp4');
  await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: sampleDownloadDir });
  try {
    await cdp('Page.bringToFront', {}, sample);
    await evaluate(sample, "document.querySelector('#save-phone-video').focus()");
    assert.equal(await evaluate(sample, 'document.activeElement.id'), 'save-phone-video');
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
    }, sample);
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sample);
    await until(() => existsSync(sampleDownloaded) && readFileSync(sampleDownloaded).equals(samplePhone),
      'download the same phone replay the companion packages, with networking disabled');
  } finally {
    await cdp('Browser.setDownloadBehavior', { behavior: 'default' });
  }
  console.log('PASS the packaged sample downloaded its portable MP4 by keyboard without a companion or network connection');
  await evaluate(sample, "document.querySelector('#watch-video').click()");
  await until(() => evaluate(sample, `(() => {
    const player = document.querySelector('#video-player');
    return player.readyState >= 2 && Math.abs(player.duration - 300) < 0.5 && player.textTracks[0]?.cues?.length > 0;
  })()`), 'offline five-minute sample and captions');
  await cdp('Page.bringToFront', {}, sample);
  await evaluate(sample, `(async () => {
    const player = document.querySelector('#video-player');
    await player.play();
    document.querySelector('#sources-from-video').focus();
  })()`);
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
  }, sample);
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sample);
  assert.deepEqual(await evaluate(sample, `({
    paused: document.querySelector('#video-player').paused,
    modal: document.querySelector('#sources-dialog').matches(':modal'),
    focus: document.activeElement.id,
    visits: document.querySelectorAll('#sources li').length,
    markedSource: [...document.querySelectorAll('#sources li')]
      .filter(item => item.querySelector('small').textContent.includes('Deep-dive source'))
      .map(item => item.querySelector('a').href),
  })`), {
    paused: true, modal: true, focus: 'sources-heading', visits: 9,
    markedSource: ['https://www.epa.gov/heatislands/what-are-heat-islands'],
  });
  const visitsTime = await evaluate(sample, "document.querySelector('#video-player').currentTime");
  await evaluate(sample, "document.querySelector('#close-sources').click()");
  await until(() => evaluate(sample, `!document.querySelector('#sources-dialog').open
    && document.activeElement.id === 'sources-from-video'
    && document.querySelector('#video-player').paused
    && Math.abs(document.querySelector('#video-player').currentTime - ${visitsTime}) < 0.1`),
    'return to the same point in the sample video after checking the visits');
  console.log('PASS the video opened all nine visits by keyboard, identified the deep dive, and kept its playback position');
  await evaluate(sample, `(() => {
    const recall = document.querySelector('#recall-from-video');
    recall.focus();
    recall.click();
  })()`);
  assert.equal(await evaluate(sample, `document.querySelector('#video-player').paused
    && document.querySelector('#lesson-recall').matches(':modal') && !document.querySelector('#answer-box').open`), true);
  assert.equal(await evaluate(sample, "document.querySelector('#recall-reflection').hidden"), true);
  await assertRecallDescriptions(sample, '#lesson-recall', '#question');
  console.log('PASS the sample recall dialog and answer editor expose the question to assistive technology');
  await evaluate(sample, "document.querySelector('#lesson-recall button[type=submit]').click()");
  await until(() => evaluate(sample, `!document.querySelector('#lesson-recall').open
    && document.activeElement.id === 'recall-from-video'`), 'return focus to the video’s recall button');
  const workedStart = await evaluate(sample, `(() => {
    const player = document.querySelector('#video-player');
    const select = document.querySelector('#video-chapter');
    const worked = Array.from(select.options).find(option => option.textContent === 'A fifteen-degree gap');
    if (!worked) throw new Error('Missing packaged worked example chapter');
    player.pause();
    select.value = worked.value;
    select.dispatchEvent(new Event('change'));
    return Number(worked.value);
  })()`);
  assert.ok(workedStart > 0);
  await until(() => evaluate(sample, `Math.abs(document.querySelector('#video-player').currentTime - ${workedStart}) < 0.1`),
    'the work-through chapter in the packaged sample');
  if (sampleScreenshot) {
    // Capture a wider viewport at 80% so the lesson and its playback controls fit in the 1280 × 800 image.
    await cdp('Emulation.setDeviceMetricsOverride', {
      width: 1600, height: 1000, deviceScaleFactor: 0.8, mobile: false,
    }, sample);
    await cdp('Emulation.setScrollbarsHidden', { hidden: true }, sample);
    await evaluate(sample, `(() => {
      const video = document.querySelector('#video-player');
      video.pause();
      video.currentTime = 53;
      document.querySelector('.hero').scrollIntoView({ block: 'start' });
      window.scrollBy(0, -12);
    })()`);
    await until(() => evaluate(sample, `(() => {
      const video = document.querySelector('#video-player');
      return !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - 53) < 0.1;
    })()`), 'sample screenshot frame');
    assert.ok(await evaluate(sample, `['.hero', '#video-player', '#video-chapters', '#recall-from-video', '#sources-from-video', '#save-phone-video'].every(selector => {
      const { width, height, top, bottom } = document.querySelector(selector).getBoundingClientRect();
      return width > 0 && height > 0 && top >= 0 && bottom <= innerHeight;
    })`), 'The lesson, video, and all video controls must fit in the listing screenshot');
    await captureListingScreenshot(sample, sampleScreenshot);
  }
  if (recallScreenshot) {
    await cdp('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
    }, sample);
    await evaluate(sample, `(() => {
      document.querySelector('#recall-from-video').click();
      const response = document.querySelector('#recall-response');
      response.value = 'I would compare the air along both routes at the same height.';
      response.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    assert.ok(await evaluate(sample, `document.querySelector('#lesson-recall').matches(':modal')
      && !document.querySelector('#answer-box').open`), 'The listing recall example must hide the answer');
    await captureListingScreenshot(sample, recallScreenshot);
  }
  assert.equal(await evaluate(sample, `(async () => Object.keys(await chrome.storage.local.get())
    .some(key => key.startsWith('recallDraft:')))()`), false);
  await evaluate(sample, `(() => {
    const recall = document.querySelector('#lesson-recall');
    if (recall.open) recall.close();
    document.querySelector('#sources-from-video').click();
    document.querySelector('[aria-label="Review Europa Clipper"]').focus();
  })()`);
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
  }, sample);
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sample);
  assert.equal(await evaluate(sample, `!document.querySelector('#sources-dialog').open
    && document.activeElement.id === 'topic'
    && document.querySelector('#primary-source a').href === 'https://science.nasa.gov/mission/europa-clipper/'
    && !document.querySelector('#review-slides').hidden
    && document.querySelector('#video-player').hidden`), true);
  await evaluate(sample, `(() => {
    document.querySelector('#sources-button').click();
    document.querySelector('[aria-label="Review What Are Heat Islands?"]').click();
  })()`);
  assert.equal(await evaluate(sample, `document.querySelector('#focus-source').value === ''
    && !document.querySelector('#worked-example').hidden`), true);
  console.log('PASS the visit list opened a guided review by keyboard and returned to the suggested lesson');
  await cdp('Target.closeTarget', { targetId: sampleTarget.targetId });
  console.log('PASS packaged sample lesson, local video, and captions without the companion');

  popup = await openPopup();
  assert.equal(await evaluate(popup, "document.querySelector('#todayCount').textContent"), '0');
  const recentDay = new Date();
  recentDay.setUTCDate(recentDay.getUTCDate() - 2);
  const recentDate = recentDay.toISOString().slice(0, 10);
  const archivedDay = new Date(recentDay);
  archivedDay.setUTCDate(archivedDay.getUTCDate() - 1);
  const archivedDate = archivedDay.toISOString().slice(0, 10);
  const earlierDays = {
    [`captures:${recentDate}`]: [{
      url: 'https://example.org/removed-visit', title: 'Removed field notes', domain: 'example.org',
      source: 'manual', timestamp: recentDay.getTime(),
    }],
    [`removedDay:${recentDate}`]: 'archived',
    [`captures:${archivedDate}`]: [{
      url: 'https://example.org/weekend-review', title: 'Weekend field notes', domain: 'example.org',
      source: 'manual', timestamp: archivedDay.getTime(),
    }],
  };
  await evaluate(popup, `chrome.storage.local.set(${JSON.stringify(earlierDays)})`);
  const weekendPage = await cdp('Target.createTarget', { url: origin + '/replay.html' });
  const weekend = await attach(weekendPage.targetId);
  try {
    await until(() => evaluate(weekend, `document.querySelector('#day')?.value === ${JSON.stringify(archivedDate)}
      && document.querySelector('#primary-source')?.textContent.includes('Weekend field notes')`),
      'return to the most recent available replay after a gap');
  } finally {
    await evaluate(weekend, `chrome.storage.local.remove(${JSON.stringify(Object.keys(earlierDays))})`);
    await cdp('Target.closeTarget', { targetId: weekendPage.targetId });
  }
  console.log('PASS an undated replay reopened an earlier captured day and skipped a removed day during an offline gap');
  popup = await openPopup();
  await evaluate(popup, "document.querySelector('#saveButton').click()");
  await until(() => evaluate(popup, "document.querySelector('#todayCount').textContent === '1'"), 'manual capture');
  assert.deepEqual(await evaluate(popup, `chrome.storage.local.get().then(state =>
    Object.entries(state).filter(([key]) => key.startsWith('captures:')).flatMap(([, entries]) => entries.map(entry => entry.description)))`),
  ['Take both readings at the same time and height.']);
  console.log('PASS a toolbar save kept the page’s own description in the browser');
  await evaluate(popup, "document.querySelector('#shortButton').click()");
  const homeTarget = await until(async () => (await cdp('Target.getTargets')).targetInfos
    .find(target => target.type === 'page' && target.url.startsWith(origin + '/home.html?date=')), 'the dashboard');
  const home = await attach(homeTarget.targetId);
  await until(() => evaluate(home, "document.querySelector('.short-dialog[open] .short-intro h2')?.getAttribute('aria-label') === 'Today'"),
    'one click from the toolbar plays today’s short');
  await evaluate(home, `(() => {
    const next = document.querySelector('.short-next');
    while (!next.disabled) next.click();
    document.querySelector('.short-takeaway textarea').value = 'Match the height of both readings.';
    document.querySelector('.short-takeaway').requestSubmit();
  })()`);
  await until(() => evaluate(home, "document.querySelector('.short-takeaway button').textContent === '✓ Saved to your dashboard'"), 'the takeaway saved');
  await evaluate(home, "document.querySelector('.short-close').click()");
  await until(() => evaluate(home, `document.querySelector('#takeaway-text').textContent.includes('Match the height')
    && document.querySelector('#saved .description').textContent.includes('same time and height')`), 'the dashboard shows the page and takeaway');
  await evaluate(home, `(() => {
    const search = document.querySelector('#search');
    search.value = 'same height';
    search.dispatchEvent(new Event('input'));
  })()`);
  assert.equal(await evaluate(home, "document.querySelectorAll('#result-list .card').length"), 1);
  await evaluate(home, `chrome.storage.local.get().then(state =>
    chrome.storage.local.remove(Object.keys(state).filter(key => key.startsWith('reflection:'))))`);
  await cdp('Target.closeTarget', { targetId: homeTarget.targetId });
  console.log('PASS one click played today’s short offline, saved a takeaway, and found the page by its description');
  popup = await openPopup();
  await evaluate(popup, "document.querySelector('#syncButton').click()");
  await until(() => evaluate(popup, "document.querySelector('#syncStatus').textContent.includes('unavailable')"), 'offline sync status');
  await evaluate(popup, "document.querySelector('#desktopSetupButton').click()");
  const setupPage = await findTarget(origin + '/companion-setup.html', 'page');
  const desktopSetup = await attach(setupPage.targetId);
  await until(() => evaluate(desktopSetup, `document.querySelector('#desktop-install')?.hidden === false
    && document.querySelector('#connection-status')?.textContent.includes('unavailable')`), 'offline companion setup');
  assert.equal(await evaluate(desktopSetup, "document.querySelector('#command-panel').hidden"), true);
  assert.equal(await evaluate(desktopSetup, "document.querySelector('#companion-sync').hidden"), true);
  assert.equal(await evaluate(desktopSetup, "document.querySelector('#setup-comet').disabled"), true);
  await evaluate(desktopSetup, `(() => {
    const picker = document.querySelector('#setup-browser');
    picker.value = ${JSON.stringify(browser)};
    picker.dispatchEvent(new Event('change'));
  })()`);
  assert.equal(await evaluate(desktopSetup, "document.querySelector('#install-command').value"),
    `./install.sh --browser ${browser} --extension-id ${id}`);

  popup = await openPopup();
  await evaluate(popup, "document.querySelector('#replayButton').click()");
  const replay = await attach((await findTarget(origin + '/replay.html')).targetId);
  await until(() => evaluate(replay, "typeof globalThis.chrome?.runtime?.sendMessage === 'function' && Boolean(document.querySelector('#day')?.value)"), 'replay page');
  const date = await evaluate(replay, `chrome.runtime.sendMessage({ action: 'getCaptures' }).then(({ captures }) =>
    Object.keys(captures)[0])`);
  assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
  await until(() => evaluate(replay, `document.querySelector('#day').value === ${JSON.stringify(date)}
    && document.querySelector('#primary-source').textContent.includes('Measuring shade')`), 'first undated replay opens today');
  const prior = new Date(`${date}T12:00:00Z`);
  prior.setUTCDate(prior.getUTCDate() - 1);
  const yesterday = prior.toISOString().slice(0, 10);
  await evaluate(replay, "document.querySelector('#review-yesterday').click()");
  await until(() => evaluate(replay, `document.querySelector('#day').value === ${JSON.stringify(yesterday)}
    && document.querySelector('#status').textContent.includes('No browser captures')`), 'explicit yesterday stays on the empty date');
  await evaluate(replay, "document.querySelector('#review-today').click()");
  await until(() => evaluate(replay, "document.querySelector('#primary-source').textContent.includes('Measuring shade')"), 'today shortcut restores capture');

  const oldBucket = `captures:${yesterday}`;
  const guidePassage = 'Compare two paths at the same hour before attributing the difference to shade.';
  await evaluate(replay, `chrome.storage.local.set(${JSON.stringify({ [oldBucket]: [{ url: 'https://example.org/yesterday',
    title: 'Yesterday’s guide', domain: 'example.org', source: 'manual', timestamp: prior.getTime(),
    passage: { text: guidePassage, savedAt: prior.getTime() } }, { url: 'https://example.net/exhibit',
    title: 'Museum exhibit inventory', domain: 'example.net', source: 'live', timestamp: prior.getTime() - 60_000 }] })})`);
  const returningPage = await cdp('Target.createTarget', { url: origin + '/replay.html' });
  try {
    const returningSession = await attach(returningPage.targetId);
    await until(() => evaluate(returningSession, `document.querySelector('#day')?.value === ${JSON.stringify(yesterday)}
      && document.querySelector('#primary-source')?.textContent.includes('Yesterday’s guide')`), 'returning reader opens yesterday when available');
    assert.equal(await evaluate(returningSession, `(() => {
      document.querySelector('#review-slides').click();
      return document.querySelector('#source-slides').open && document.activeElement.id === 'slide-heading'
        && document.querySelector('#slide-heading').textContent === '2 captured items'
        && document.querySelector('#slide-captures').textContent.includes('Museum exhibit inventory');
    })()`), true);
    assert.equal(await evaluate(returningSession, `(() => {
      document.querySelector('#slide-next').click();
      return document.querySelector('#slide-passage').textContent;
    })()`), guidePassage);
    assert.deepEqual(await evaluate(returningSession, `(() => {
      document.querySelector('#slide-back').click();
      document.querySelector('#slide-next').click();
      document.querySelector('#slide-next').click();
      const answer = document.querySelector('#answer-box');
      return { recall: document.querySelector('#lesson-recall').open, slides: document.querySelector('#source-slides').open,
        answerAvailable: !answer.hidden, answerRevealed: answer.open, question: document.querySelector('#question').textContent };
    })()`), { recall: true, slides: false, answerAvailable: true, answerRevealed: false,
      question: 'What from “Yesterday’s guide” supports your example?' });
    assert.equal(await evaluate(returningSession, `(() => {
      document.querySelector('#answer-box summary').click();
      return document.querySelector('#answer').textContent;
    })()`), guidePassage);
  } finally {
    await cdp('Target.closeTarget', { targetId: returningPage.targetId });
    await evaluate(replay, `chrome.storage.local.remove(${JSON.stringify(oldBucket)})`);
  }
  console.log('PASS an undated replay opens today for a first save and prefers yesterday when both are available');
  const draftText = 'I will compare shade at the same time on both routes.';
  await evaluate(replay, `(() => {
    document.querySelector('#review-slides').click();
    document.querySelector('#slide-next').click();
    document.querySelector('#slide-next').click();
    const field = document.querySelector('#recall-response');
    field.value = ${JSON.stringify(draftText)};
    field.dispatchEvent(new Event('input'));
  })()`);
  const draftBucket = `recallDraft:${date}`;
  await until(() => evaluate(replay, `(async () => {
    const data = await chrome.storage.local.get(${JSON.stringify(draftBucket)});
    return data[${JSON.stringify(draftBucket)}]?.some(draft => draft.text === ${JSON.stringify(draftText)});
  })()`), 'the answer draft saved in this browser');
  await evaluate(replay, "document.querySelector('#lesson-recall').close()");
  const draftPage = await cdp('Target.createTarget', { url: origin + '/replay.html?date=' + date });
  try {
    const reopened = await attach(draftPage.targetId);
    await until(() => evaluate(reopened, "Boolean(document.querySelector('#review-slides')?.matches(':not([hidden])'))"), 'browser-only replay in a new tab');
    await evaluate(reopened, `(() => {
      document.querySelector('#review-slides').click();
      document.querySelector('#slide-next').click();
      document.querySelector('#slide-next').click();
    })()`);
    await until(() => evaluate(reopened, `document.querySelector('#lesson-recall').open
      && !document.querySelector('#answer-box').open && document.querySelector('#recall-response').value === ${JSON.stringify(draftText)}`),
    'recall answer restored in a new browser tab');
  } finally {
    await cdp('Target.closeTarget', { targetId: draftPage.targetId });
  }
  console.log('PASS a local recall draft reopened in a new tab with the answer hidden');
  assert.equal(await evaluate(replay, `(() => {
    document.querySelector('#review-slides').click();
    document.querySelector('#slide-next').click();
    document.querySelector('#slide-next').click();
    if (!document.querySelector('#lesson-recall').open || !document.querySelector('#answer-box').hidden) return false;
    const field = document.querySelector('#recall-response');
    field.value = 'I will compare shade at the same time on both routes.';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#recall-reflection').click();
    if (document.querySelector('#lesson-recall').open || document.activeElement.id !== 'reflection-text') return false;
    document.querySelector('#reflection-form').requestSubmit();
    return true;
  })()`), true);
  await until(() => evaluate(replay, "document.querySelector('#reflection-status').textContent.includes('Reflection saved')"), 'local reflection');
  console.log('PASS the browser-only slides used a saved passage and copied a recall response into a local reflection');
  const reflectionLink = await until(() => evaluate(replay, `document.querySelector('#reflection-dates a[href="?date=${date}#reflection-heading"]')?.href`),
    'saved reflection history link');
  const filterReflections = value => evaluate(replay, `(() => {
    document.querySelector('#reflection-history').open = true;
    const field = document.querySelector('#reflection-search');
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input'));
    return { count: document.querySelectorAll('#reflection-dates a').length,
      status: document.querySelector('#reflection-search-status').textContent };
  })()`);
  assert.deepEqual(await filterReflections('absent search term'), { count: 0, status: 'No matching reflections.' });
  assert.deepEqual(await filterReflections('SHADE routes'), { count: 1, status: '1 reflection found.' });
  await evaluate(replay, `(() => {
    document.querySelector('#reflection-history').open = true;
    const link = document.querySelector('#reflection-dates a[href="?date=${date}#reflection-heading"]');
    link.focus();
    link.click();
  })()`);
  await until(() => evaluate(replay, `document.activeElement?.id === 'reflection-heading'
    && document.querySelector('#reflection-text').value.startsWith('I will compare')
    && document.querySelector('#reflection-context').textContent.startsWith('Original question:')`), 'reopened reflection and original question');
  const reflectionTab = await cdp('Target.createTarget', { url: reflectionLink });
  try {
    const detachedReflection = await attach(reflectionTab.targetId);
    await until(() => evaluate(detachedReflection, `document.activeElement?.id === 'reflection-heading'
      && document.querySelector('#reflection-text').value.startsWith('I will compare')`), 'direct reflection link');
  } finally {
    await cdp('Target.closeTarget', { targetId: reflectionTab.targetId });
  }

  const downloadBackup = () => evaluate(replay, `new Promise((resolve, reject) => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download !== 'second-brain-browser-backup.json') return click.call(this);
      HTMLAnchorElement.prototype.click = click;
      fetch(this.href).then(response => response.json()).then(resolve, reject);
    };
    document.querySelector('#backup').click();
  })`);
  const archive = await downloadBackup();
  assert.equal(archive.captures[date][0].url, url);
  assert.equal(archive.reflections[date].text, 'I will compare shade at the same time on both routes.');
  assert.match(archive.reflections[date].prompt, /Without looking back/);
  assert.ok(!Object.hasOwn(archive.reflections[date], 'revision'));
  const outsideDate = new Date(prior.getTime() - 86_400_000).toISOString().slice(0, 10);
  const rangeKeys = [`captures:${outsideDate}`, `removedDay:${yesterday}`];
  await evaluate(replay, `chrome.storage.local.set(${JSON.stringify({
    [rangeKeys[0]]: archive.captures[date], [rangeKeys[1]]: 'archived',
  })})`);
  try {
    const portable = await evaluate(replay, `new Promise((resolve, reject) => {
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.download !== 'second-brain-browser-backup-${yesterday}-to-${date}.json') return click.call(this);
        HTMLAnchorElement.prototype.click = click;
        fetch(this.href).then(response => response.json()).then(resolve, reject);
      };
      const range = document.querySelector('#backup-range');
      range.closest('details').open = true;
      document.querySelector('#backup-start').value = '${yesterday}';
      document.querySelector('#backup-end').value = '${date}';
      range.requestSubmit();
    })`);
    assert.deepEqual(portable.captures, { [date]: archive.captures[date] });
    assert.deepEqual(portable.reflections, { [date]: archive.reflections[date] });
    assert.deepEqual(portable.removedDates, [yesterday]);
  } finally {
    await evaluate(replay, `chrome.storage.local.remove(${JSON.stringify(rangeKeys)})`);
  }
  const backupFile = path.join(temporary, 'browser-backup.json');
  writeFileSync(backupFile, JSON.stringify(archive), { mode: 0o600 });
  async function openBackupFile(file = backupFile) {
    const { root } = await cdp('DOM.getDocument', {}, replay);
    const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#backup-file' }, replay);
    await cdp('DOM.setFileInputFiles', { nodeId, files: [file] }, replay);
  }
  await evaluate(replay, `chrome.storage.local.remove(${JSON.stringify([`captures:${date}`, `reflection:${date}`])})`);
  await evaluate(replay, "document.querySelector('#day-form').requestSubmit()");
  await until(() => evaluate(replay, "document.querySelector('#status').textContent.includes('No browser captures')"), 'empty local library');
  await openBackupFile();
  await until(() => evaluate(replay, "document.querySelector('#backup-status').textContent.includes('Restored 1 capture, 1 reflection')"), 'restored browser backup');
  await until(() => evaluate(replay, "document.querySelector('#reflection-text').value.startsWith('I will compare')"), 'restored reflection');
  console.log('PASS browser backup and restore without the companion');

  const phoneCapture = { ...archive.captures[date][0],
    passage: { text: 'Compare air readings at the same height.', savedAt: Date.now() } };
  const conversation = {
    url: 'claude-code://conversation/compare%20measurements', title: 'Compare measurements',
    domain: 'conversation', timestamp: Date.now(), source: 'manual',
  };
  const phoneReflection = { prompt: 'How would you compare the air?', text: 'Keep both thermometers at the same height.' };
  const removedOnPhone = new Date(prior.getTime() - 86_400_000).toISOString().slice(0, 10);
  const phoneBackup = path.join(temporary, 'phone-backup.json');
  writeFileSync(phoneBackup, JSON.stringify({
    format: 'second-brain-library-backup', version: 1, exportedAt: Date.now(),
    captures: { [date]: [phoneCapture, conversation] },
    reflections: { [date]: phoneReflection }, removedDates: [removedOnPhone],
  }), { mode: 0o600 });
  const phoneTestKeys = [`captures:${date}`, `reflection:${date}`, `removedDay:${removedOnPhone}`];
  await evaluate(replay, `chrome.storage.local.remove(${JSON.stringify(phoneTestKeys)})`);
  await openBackupFile(phoneBackup);
  await until(() => evaluate(replay,
    "document.querySelector('#backup-status').textContent.includes('Restored 2 captures, 1 reflection, 1 removed-date record')"),
  'restored phone-format backup');
  await until(() => evaluate(replay, `document.querySelector('#reflection-context').textContent.includes(${JSON.stringify(phoneReflection.prompt)})
    && document.querySelector('#reflection-text').value === ${JSON.stringify(phoneReflection.text)}
    && [...document.querySelectorAll('#sources li')].some(row => row.textContent.includes('Compare measurements') && !row.querySelector('a'))`),
  'original reflection question and offline conversation reference');
  const phoneRoundTrip = await downloadBackup();
  assert.deepEqual(phoneRoundTrip.captures[date], [phoneCapture, conversation]);
  assert.deepEqual(phoneRoundTrip.reflections[date], phoneReflection);
  assert.ok(phoneRoundTrip.removedDates.includes(removedOnPhone));
  await evaluate(replay, `chrome.storage.local.remove(${JSON.stringify(phoneTestKeys)})`);
  await openBackupFile();
  await until(() => evaluate(replay, "document.querySelector('#backup-status').textContent.includes('Restored 1 capture, 1 reflection')"),
    'restored original browser test data');
  console.log('PASS phone-format backup reopened and re-exported in the packaged browser without the companion');

  execFileSync(path.join(companion, 'install.sh'), ['--extension-id', id, '--browser', browser], { env, stdio: 'inherit' });
  await evaluate(desktopSetup, "document.querySelector('#check-connection').click()");
  await until(() => evaluate(desktopSetup, "document.querySelector('#connection-status').textContent.includes('companion connected')"),
    'newly installed companion is reachable from setup');
  const videoPython = path.join(data, 'video-env', 'bin', 'python3');
  mkdirSync(path.dirname(videoPython), { recursive: true });
  writeFileSync(videoPython, '#!/bin/sh\nunset PYTHONPATH\nexec /usr/bin/python3 -S "$@"\n', { mode: 0o700 });
  try {
    await evaluate(desktopSetup, "document.querySelector('#check-video-tools').click()");
    await until(() => evaluate(desktopSetup, `document.querySelector('#webm-status').textContent.includes('Pillow')
      && document.querySelector('#mp4-status').textContent.includes('Pillow')`), 'missing video dependency reported for both formats', 30_000);
  } finally {
    rmSync(videoPython);
  }
  const brokenEncoder = path.join(videoTestBin, 'ffmpeg');
  mkdirSync(videoTestBin);
  writeFileSync(brokenEncoder, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  try {
    await evaluate(desktopSetup, "document.querySelector('#check-video-tools').click()");
    await until(() => evaluate(desktopSetup, "!document.querySelector('#check-video-tools').hasAttribute('aria-disabled')"),
      'video check with the failing phone encoder', 30_000);
    const encoderStatus = await evaluate(desktopSetup, `({
      message: document.querySelector('#video-tools-status').textContent,
      webm: document.querySelector('#webm-status').textContent,
      mp4: document.querySelector('#mp4-status').textContent,
    })`);
    assert.equal(encoderStatus.webm, 'Ready', JSON.stringify(encoderStatus));
    assert.match(encoderStatus.mp4, /H\.264/, JSON.stringify(encoderStatus));
  } finally {
    rmSync(brokenEncoder);
  }
  await evaluate(desktopSetup, "document.querySelector('#check-video-tools').click()");
  await until(() => evaluate(desktopSetup, `document.querySelector('#webm-status').textContent === 'Ready'
    && document.querySelector('#mp4-status').textContent === 'Ready'`), 'both video tools ready from the setup page', 30_000);
  await evaluate(desktopSetup, "document.querySelector('#check-lesson-model').click()");
  await until(() => evaluate(desktopSetup, "document.querySelector('#lesson-model-status').textContent.includes('Configure Ollama')"),
    'setup reports no configured Ollama model');
  const modelConfig = path.join(data, 'config.json');
  writeFileSync(modelConfig, JSON.stringify({ outputDir: notes, llm: {
    provider: 'ollama', model: 'fixture', ollamaUrl: new URL(url).origin,
  } }), { mode: 0o600 });
  try {
    ollamaCloudDisabled = false;
    await evaluate(desktopSetup, "document.querySelector('#check-lesson-model').click()");
    await until(() => evaluate(desktopSetup, "document.querySelector('#lesson-model-status').textContent.includes('OLLAMA_NO_CLOUD=1')"),
      'setup requires cloud-disabled Ollama');
    ollamaCloudDisabled = true;
    await evaluate(desktopSetup, "document.querySelector('#check-lesson-model').click()");
    await until(() => evaluate(desktopSetup, "document.querySelector('#lesson-model-status').textContent.includes('fixture is not installed')"),
      'setup reports that the model is missing');
    installedModels = [
      { name: 'fixture:latest', capabilities: ['completion'] },
      { name: 'second-fixture:latest', capabilities: ['completion'] },
      { name: 'remote-fixture:latest', remote_model: 'upstream' },
      { name: 'embeddings:latest', capabilities: ['embedding'] },
    ];
    await evaluate(desktopSetup, "document.querySelector('#check-lesson-model').click()");
    await until(() => evaluate(desktopSetup, "document.querySelector('#lesson-model-status').textContent.includes('fixture is installed')"),
      'setup finds the installed local model');
    const unchangedConfig = readFileSync(modelConfig, 'utf8');
    await evaluate(desktopSetup, "document.querySelector('#list-lesson-models').click()");
    await until(() => evaluate(desktopSetup, "!document.querySelector('#local-model-picker').hidden"), 'selector lists installed local models');
    assert.deepEqual(await evaluate(desktopSetup, "Array.from(document.querySelector('#local-model').options, option => option.value)"),
      ['', 'fixture:latest', 'second-fixture:latest']);
    await evaluate(desktopSetup, `(() => {
      const select = document.querySelector('#local-model');
      select.value = 'second-fixture:latest';
      select.dispatchEvent(new Event('change'));
      document.querySelector('#save-local-model').click();
    })()`);
    await until(() => evaluate(desktopSetup, "document.querySelector('#model-choice-status').textContent.includes('New local lessons will use second-fixture:latest')"),
      'selected local model saved');
    assert.equal(readFileSync(modelConfig, 'utf8'), unchangedConfig);
    await evaluate(desktopSetup, "document.querySelector('#check-lesson-model').click()");
    await until(() => evaluate(desktopSetup, "document.querySelector('#lesson-model-status').textContent.includes('second-fixture:latest is installed')"),
      'model check uses the saved selection');
    await evaluate(desktopSetup, "document.querySelector('#reset-local-model').click()");
    await until(() => evaluate(desktopSetup, "document.querySelector('#model-choice-status').textContent.includes('New lessons will use your desktop configuration')"),
      'desktop model setting restored');
  } finally {
    rmSync(modelConfig);
  }
  assert.equal(modelRequests, 0, 'Readiness checks should not send prompts');
  assert.equal(existsSync(path.join(data, 'data.db')), false, 'Checking availability should not create the library');
  console.log('PASS setup checked connection and missing and working video tools without syncing');
  console.log('PASS setup checked cloud settings and model availability without sending a prompt');
  const videoTools = execFileSync(path.join(data, 'bin', 'second-brain'), ['doctor'], { env, encoding: 'utf8', timeout: 30_000 });
  assert.match(videoTools, /Browser video \(WebM\) · Ready/);
  assert.match(videoTools, /Phone replay \(MP4\) · Ready/);
  assert.equal(await evaluate(desktopSetup, "document.querySelector('#companion-sync').hidden"), false);
  const setupManifest = path.join(profile, 'NativeMessagingHosts', 'com.second_brain.export_host.json');
  renameSync(setupManifest, setupManifest + '.setup-offline');
  try {
    await evaluate(desktopSetup, "document.querySelector('#sync-saved-pages').click()");
    await until(() => evaluate(desktopSetup, "document.querySelector('#companion-sync-status').textContent.includes('Local sync unavailable')"),
      'setup sync reports a temporary local connection failure');
    assert.equal(await evaluate(desktopSetup, "document.querySelector('#review-synced-today').hidden"), true);
    assert.equal(existsSync(path.join(data, 'data.db')), false);
  } finally {
    renameSync(setupManifest + '.setup-offline', setupManifest);
  }
  await cdp('Page.bringToFront', {}, desktopSetup);
  await evaluate(desktopSetup, "document.querySelector('#sync-saved-pages').focus(); document.querySelector('#sync-saved-pages').click()");
  await until(() => evaluate(desktopSetup, `document.querySelector('#companion-sync-status').textContent.includes('Saved pages are synced')
    && !document.querySelector('#review-synced-today').hidden`), 'setup sync retries to the installed companion');
  assert.equal(await evaluate(desktopSetup, "document.activeElement.id"), 'sync-saved-pages');
  await evaluate(desktopSetup, "document.querySelector('#review-synced-today').click()");
  await until(() => evaluate(desktopSetup, `new URLSearchParams(location.search).get('date') === ${JSON.stringify(date)}
    && document.querySelector('#primary-source')?.textContent.includes('Measuring shade')`), 'setup opens today’s synced replay');
  await cdp('Target.closeTarget', { targetId: setupPage.targetId });
  const database = path.join(data, 'data.db');
  function query(sql, ...params) {
    const db = new DatabaseSync(database, { readOnly: true });
    try { return db.prepare(sql).get(...params); }
    finally { db.close(); }
  }
  assert.equal(query('SELECT source FROM captures WHERE date = ? AND url = ?', date, url)?.source, 'manual');
  assert.ok(readFileSync(database).includes(url));
  console.log('PASS toolbar capture, offline review, and setup sync retry opened today’s replay');

  for (const choice of ['browser', 'desktop']) {
    const conflictDay = new Date(`${date}T12:00:00Z`);
    conflictDay.setUTCDate(conflictDay.getUTCDate() - (choice === 'browser' ? 3 : 4));
    const day = conflictDay.toISOString().slice(0, 10);
    const sourceUrl = new URL(`/compare-${choice}`, url).href;
    const secondUrl = new URL(`/reference-${choice}`, url).href;
    const timestamp = conflictDay.getTime();
    const browserPassage = { text: 'Compare shade at the school entrance.', savedAt: timestamp };
    const desktopPassage = { text: 'Compare shade at the bus stop.', savedAt: timestamp + 1 };
    const primary = { url: sourceUrl, title: 'Compare two drafts', domain: new URL(url).hostname, source: 'manual', timestamp };
    const second = { ...primary, url: secondUrl, title: 'Weather reference' };
    const bucket = `captures:${day}`;
    const native = message => evaluate(replay, `chrome.runtime.sendNativeMessage('com.second_brain.export_host', ${JSON.stringify(message)})`);
    const desktop = await native({ action: 'syncCaptures', captures: { [day]: [{ ...primary, passage: desktopPassage }] }, exportedAt: timestamp });
    assert.equal(desktop.success, true);
    await evaluate(replay, `chrome.storage.local.set(${JSON.stringify({ [bucket]: [{ ...primary, passage: browserPassage }, second] })})`);
    await evaluate(replay, "chrome.runtime.sendMessage({ action: 'syncCaptures' })");
    assert.ok(query('SELECT 1 FROM captures WHERE date = ? AND url = ?', day, secondUrl), 'An unrelated capture should still sync');

    const conflictTarget = await cdp('Target.createTarget', { url: `${origin}/replay.html?date=${day}` });
    try {
      const conflict = await attach(conflictTarget.targetId);
      await until(() => evaluate(conflict, `document.querySelector('#passage-conflict')?.hidden === false
        && document.querySelector('#passage-text')?.textContent === ${JSON.stringify(browserPassage.text)}
        && document.querySelector('#desktop-passage')?.textContent === ${JSON.stringify(desktopPassage.text)}`),
      'both saved-passage versions');
      const selected = choice === 'browser' ? browserPassage : desktopPassage;
      await evaluate(conflict, `document.querySelector('#keep-${choice}-passage').click()`);
      await until(() => evaluate(conflict, `document.querySelector('#status')?.textContent === 'Passage synced.'
        && document.querySelector('#passage-text')?.textContent === ${JSON.stringify(selected.text)}`), 'passage choice saved');
      const stored = await native({ action: 'getSourceReview', date: day, sourceUrl });
      assert.equal(stored.passage.text, selected.text);
      assert.ok(stored.passage.savedAt > desktopPassage.savedAt);
      const local = await evaluate(conflict, `chrome.storage.local.get(${JSON.stringify(bucket)})
        .then(result => result[${JSON.stringify(bucket)}].find(entry => entry.url === ${JSON.stringify(sourceUrl)}))`);
      assert.equal(local.acknowledged, true);
      assert.deepEqual(local.passage, { text: selected.text, savedAt: stored.passage.savedAt });
      const stale = choice === 'browser' ? desktopPassage : browserPassage;
      const retried = await native({ action: 'syncCaptures', captures: { [day]: [{ ...primary, passage: stale }] }, exportedAt: timestamp });
      assert.deepEqual(retried.passageConflicts, [0]);
      assert.equal((await native({ action: 'getSourceReview', date: day, sourceUrl })).passage.text, selected.text);
    } finally {
      await cdp('Target.closeTarget', { targetId: conflictTarget.targetId });
    }
  }
  console.log('PASS resolved both saved-passage choices while other captures synced and stale drafts stayed excluded');

  writeFileSync(path.join(data, 'config.json'), JSON.stringify({ outputDir: notes }), { mode: 0o600 });
  mkdirSync(notes, { recursive: true });
  const dailyNote = path.join(notes, date + '.md');
  const workedSteps = ['Imagine comparing two playgrounds.', 'Place a shielded thermometer at each site.',
    'Read both sensors at the same time.'];
  writeFileSync(dailyNote, `<!-- second-brain:daily-note -->
## Highlights
### Deep Dive
- Topic: Compare two places fairly
- Source: ${url}
- Why: Direct sunlight can warm the instrument.
- Idea: Shield both instruments and read them at the same time.
- Example: ${workedSteps.join(' ')}
- Exercise: Plan a comparison for two bus stops.
- Question: What should you check before you compare the readings?
- Answer: Use matching instruments under comparable conditions.
`, { mode: 0o600 });
  const videoPage = path.join(notes, 'recaps', date + '-video.html');
  const recapArgs = ['recap', '--date', date, '--scheduled'];
  const cli = path.join(data, 'bin', 'second-brain');
  execFileSync(cli, recapArgs, { env, stdio: 'inherit', timeout: 25_000 });
  assert.equal(existsSync(videoPage), false);

  await cdp('Page.reload', {}, replay);
  await until(() => evaluate(replay, "document.querySelector('#daily-video-enabled')?.disabled === false"), 'connected daily video setting');
  assert.equal(await evaluate(replay, "document.querySelector('#daily-video-enabled').checked"), false);
  await evaluate(replay, "document.querySelector('#daily-video-enabled').click()");
  await until(() => evaluate(replay, "document.querySelector('#daily-video-status').textContent.includes('generation is on')"),
    'daily video preference saved');
  assert.equal(readFileSync(path.join(data, 'config.json'), 'utf8'), JSON.stringify({ outputDir: notes }));
  await cdp('Page.reload', {}, replay);
  await until(() => evaluate(replay, "document.querySelector('#daily-video-enabled')?.checked === true"), 'daily video preference after reload');
  execFileSync(cli, recapArgs, { env, stdio: 'inherit', timeout: 180_000 });
  assert.ok(existsSync(videoPage));
  await evaluate(replay, "document.querySelector('#daily-video-enabled').click()");
  await until(() => evaluate(replay, "document.querySelector('#daily-video-status').textContent.includes('generation is off')"),
    'daily video generation turned off');
  assert.ok(existsSync(videoPage), 'Changing the setting must preserve existing videos');
  console.log('PASS Daily Replay setting enabled a real scheduled render and preserved the video when turned off');

  const { targetId: offlineVideoTarget } = await cdp('Target.createTarget', { url: pathToFileURL(videoPage).href });
  const offlineVideo = await attach(offlineVideoTarget);
  await cdp('Page.bringToFront', {}, offlineVideo);
  await cdp('Network.enable', {}, offlineVideo);
  await cdp('Network.emulateNetworkConditions', {
    offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
  }, offlineVideo);
  await until(() => evaluate(offlineVideo, "document.querySelector('video')?.readyState >= 2"), 'the local daily video file');
  await evaluate(offlineVideo, `(() => {
    const player = document.querySelector('video');
    player.muted = true;
    return player.play();
  })()`);
  await until(() => evaluate(offlineVideo, "document.querySelector('video').currentTime > 0"), 'daily video playing offline');
  const chapterStart = await evaluate(offlineVideo, `(() => {
    const chapters = document.querySelector('#video-chapter');
    const chapter = [...chapters.options].find(option => option.textContent === 'Check your understanding');
    if (!chapter) throw new Error('Missing the daily video recall chapter');
    document.querySelector('video').pause();
    chapters.value = chapter.value;
    chapters.dispatchEvent(new Event('change'));
    return Number(chapter.value);
  })()`);
  assert.ok(chapterStart > 0);
  await until(() => evaluate(offlineVideo, `(() => {
    const player = document.querySelector('video');
    return !player.seeking && Math.abs(player.currentTime - ${chapterStart}) < 0.1;
  })()`), 'daily video seeking to the recall chapter offline');
  await evaluate(offlineVideo, "document.querySelector('video').play()");
  assert.equal(await evaluate(offlineVideo, `(() => {
    const start = document.querySelector('#start-recall');
    const dialog = document.querySelector('#video-recall');
    const answer = document.querySelector('#recall-answer');
    const draft = document.querySelector('#recall-response');
    start.focus();
    start.click();
    if (!dialog.matches(':modal') || !document.querySelector('video').paused || answer.open
        || document.activeElement.id !== 'recall-heading'
        || document.querySelector('#recall-question').textContent !== 'What should you check before you compare the readings?') return false;
    draft.value = 'I would check that both instruments are shielded.';
    answer.querySelector('summary').click();
    if (!answer.open || answer.querySelector('p').textContent !== 'Use matching instruments under comparable conditions.') return false;
    document.querySelector('#back-to-video').click();
    if (dialog.open || document.activeElement !== start) return false;
    start.click();
    return dialog.matches(':modal') && !answer.open && draft.value === 'I would check that both instruments are shielded.';
  })()`), true);
  await assertRecallDescriptions(offlineVideo, '#video-recall', '#recall-question');
  console.log('PASS the standalone video recall dialog and answer editor expose the question offline');
  assert.equal(await evaluate(offlineVideo, `(async () => {
    document.querySelector('#back-to-video').click();
    const video = document.querySelector('video');
    const open = document.querySelector('#view-visits');
    const visits = document.querySelector('#video-visits');
    const response = visits.querySelector('#visit-response');
    const review = visits.querySelector('[data-review-visit]');
    const title = review.closest('li').querySelector('.visit-source').textContent;
    open.focus();
    open.click();
    if (!visits.matches(':modal') || !video.paused || document.activeElement.id !== 'video-visits-heading') return false;
    const position = video.currentTime;
    review.click();
    if (document.activeElement.id !== 'visit-title' || document.activeElement.textContent !== title) return false;
    response.value = 'I learned to compare readings taken in the same conditions.';
    const closed = new Promise(resolve => visits.addEventListener('close', resolve, {once: true}));
    visits.querySelector('#close-visits').click();
    await closed;
    if (document.activeElement !== open || Math.abs(video.currentTime - position) > 0.1) return false;
    open.click();
    review.click();
    return response.value === 'I learned to compare readings taken in the same conditions.'
      && document.querySelector('#recall-response').value === 'I would check that both instruments are shielded.';
  })()`), true);
  await cdp('Network.emulateNetworkConditions', {
    offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  }, offlineVideo);
  await cdp('Target.closeTarget', { targetId: offlineVideoTarget });
  await cdp('Page.bringToFront', {}, replay);
  console.log('PASS the daily video HTML reviewed a captured visit offline and retained separate visit and lesson answers');

  await evaluate(replay, `document.querySelector('#day').value = ${JSON.stringify(date)}; document.querySelector('#day-form').requestSubmit()`);
  await until(() => evaluate(replay, `document.querySelector('#topic').textContent === 'Compare two places fairly'
    && !document.querySelector('#replay-video').hidden`), 'watch video button for the reopened lesson');
  await evaluate(replay, "document.querySelector('#watch-video').focus(); document.querySelector('#watch-video').click()");
  await until(() => evaluate(replay, `(() => {
    const player = document.querySelector('#video-player');
    const status = document.querySelector('#video-status').textContent;
    if (/could not|reopen/i.test(status)) throw new Error(status);
    return !player.hidden && player.hasAttribute('src');
  })()`), 'the replay video loaded from the companion', 35_000);
  await evaluate(replay, `(() => {
    const player = document.querySelector('#video-player');
    player.muted = true;
    void player.play().catch(() => {});
  })()`);
  await until(() => evaluate(replay, `(() => {
    const status = document.querySelector('#video-status').textContent;
    if (/could not|reopen/i.test(status)) throw new Error(status);
    const player = document.querySelector('#video-player');
    if (player.error) throw new Error(player.error.message);
    return player.readyState >= 2;
  })()`), 'decoded replay video', 35_000);
  await evaluate(replay, `(async () => {
    const player = document.querySelector('#video-player');
    player.muted = true;
    player.textTracks[0].mode = 'showing';
    await player.play();
  })()`);
  await until(() => evaluate(replay, `(() => {
    const player = document.querySelector('#video-player');
    return player.videoWidth > 0 && player.currentTime > 0 && player.textTracks[0].cues?.length > 0;
  })()`), 'video playback and captions');
  assert.equal(await evaluate(replay, "document.querySelector('#recall-from-video').hidden"), false);
  const captionText = await evaluate(replay,
    "Array.from(document.querySelector('#video-player').textTracks[0].cues).map(cue => cue.text)");
  const firstStep = captionText.indexOf(workedSteps[0]);
  assert.ok(firstStep >= 0, 'The worked example should appear in the local captions');
  assert.deepEqual(captionText.slice(firstStep, firstStep + workedSteps.length), workedSteps);
  const playbackKey = 'playback:' + date;
  const playbackSeconds = `chrome.storage.local.get(${JSON.stringify(playbackKey)}).then(state =>
    Object.values(state[${JSON.stringify(playbackKey)}] ?? {}))`;
  await evaluate(replay, `(() => {
    const player = document.querySelector('#video-player');
    player.pause();
    player.currentTime = 135.25;
  })()`);
  await until(async () => (await evaluate(replay, playbackSeconds)).includes(135), 'a local playback bookmark');
  const { targetId: resumedTarget } = await cdp('Target.createTarget', { url: `${origin}/replay.html?date=${date}` });
  try {
    const resumed = await attach(resumedTarget);
    await cdp('Page.bringToFront', {}, resumed);
    await cdp('Network.enable', {}, resumed);
    await cdp('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
    }, resumed);
    await until(() => evaluate(resumed, `!document.querySelector('#replay-video').hidden
      && document.querySelector('#topic').textContent === 'Compare two places fairly'`), 'the bookmarked replay in a fresh tab');
    await evaluate(resumed, "document.querySelector('#watch-video').focus(); document.querySelector('#watch-video').click()");
    await until(() => evaluate(resumed, `(() => {
      const player = document.querySelector('#video-player');
      return player.readyState >= 2 && !player.seeking && Math.abs(player.currentTime - 135) < 2;
    })()`), 'the bookmarked position playing offline in a fresh tab', 35_000);
    await evaluate(resumed, `(() => {
      const player = document.querySelector('#video-player');
      player.pause();
      player.currentTime = player.duration - 1;
    })()`);
    await until(async () => (await evaluate(resumed, playbackSeconds)).length === 0, 'clear playback progress at the end');
  } finally {
    await cdp('Target.closeTarget', { targetId: resumedTarget });
    await cdp('Page.bringToFront', {}, replay);
  }
  console.log('PASS separate narration cues and offline playback resumed in a fresh tab and cleared at the end');

  await evaluate(replay, "document.querySelector('#day-form').requestSubmit()");
  await until(() => evaluate(replay, `document.querySelector('#topic').textContent === 'Compare two places fairly'
    && !document.querySelector('#replay-video').hidden && !document.querySelector('#video-player').hasAttribute('src')`), 'reopened original lesson');
  const originalNote = readFileSync(dailyNote, 'utf8');
  writeFileSync(dailyNote, originalNote.replace('Compare two places fairly', 'An updated comparison'));
  try {
    for (const selector of ['#watch-video', '#save-phone-video', '#save-standalone-replay']) {
      await evaluate(replay, `document.querySelector('#video-status').textContent = ''; document.querySelector('${selector}').click()`);
      await until(() => evaluate(replay, `document.querySelector('#video-status').textContent.includes('Reopen the day')
        && !document.querySelector('${selector}').hasAttribute('aria-disabled')`), 'reopen notice for changed lesson');
    }
    assert.equal(await evaluate(replay, "document.querySelector('#video-player').hasAttribute('src')"), false);
    assert.ok(!existsSync(path.join(notes, 'recaps', date + '-mobile-video')));
    await evaluate(replay, "document.querySelector('#day-form').requestSubmit()");
    await until(() => evaluate(replay, "document.querySelector('#topic').textContent === 'An updated comparison'"), 'updated lesson after reopening');
  } finally {
    writeFileSync(dailyNote, originalNote);
  }
  console.log('PASS a stale lesson cannot play or export another lesson’s video');

  const alternateUrl = new URL('/alternate', url).href;
  const alternatePassage = 'Set both thermometers at shoulder height. Record the height in your field notes.';
  const alternate = { url: alternateUrl, title: 'Compare readings taken at the same height',
    domain: new URL(alternateUrl).hostname, source: 'manual', timestamp: Date.now(),
    passage: { text: alternatePassage, savedAt: Date.now() } };
  const captures = { [date]: [alternate] };
  const response = await evaluate(replay, `chrome.runtime.sendNativeMessage('com.second_brain.export_host',
    ${JSON.stringify({ action: 'syncCaptures', captures, exportedAt: Date.now() })})`);
  assert.equal(response.inserted, 1);
  await evaluate(replay, "document.querySelector('#day-form').requestSubmit()");
  await until(() => evaluate(replay, `[...document.querySelector('#focus-source').options]
    .some(option => option.value === ${JSON.stringify(alternateUrl)})`), 'alternate captured source');
  await evaluate(replay, `(() => {
    document.querySelector('#sources-button').click();
    document.querySelector('[aria-label="Review Compare readings taken at the same height"]').click();
  })()`);
  assert.equal(await evaluate(replay, "document.querySelector('#watch-video').textContent"), 'Make video for this source');
  await until(() => evaluate(replay, `document.querySelector('#passage-text').textContent === ${JSON.stringify(alternatePassage)}`),
    'saved passage for the selected video source');
  await evaluate(replay, `(() => {
    const watch = document.querySelector('#watch-video');
    watch.focus();
    watch.click();
    document.querySelector('#continue-with-text').click();
  })()`);
  assert.equal(await evaluate(replay, 'document.activeElement.id'), 'passage-heading');
  await until(() => evaluate(replay, "document.querySelector('#watch-video').textContent === 'Play replay video'"),
    'finished video while reading the saved passage', 180_000);
  assert.equal(await evaluate(replay, 'document.activeElement.id'), 'passage-heading');
  assert.equal(await evaluate(replay, "document.querySelector('#video-player').hasAttribute('src')"), false);
  assert.equal(await evaluate(replay, `!document.querySelector('#video-transcript').hidden
    && [...document.querySelectorAll('#transcript-text h3')].some(heading => heading.textContent === 'Saved passage')
    && document.querySelector('#transcript-text').textContent.includes('Set both thermometers at shoulder height.')`), true);
  await evaluate(replay, "document.querySelector('#watch-video').click()");
  await until(() => evaluate(replay, `(() => {
    const player = document.querySelector('#video-player');
    return player.readyState >= 2 && Math.abs(player.duration - 300) < 1;
  })()`), 'generated alternate-source video', 180_000);
  assert.equal(await evaluate(replay, "document.querySelector('#recall-from-video').hidden"), false);
  assert.match(await evaluate(replay, "document.querySelector('#primary-source').textContent"), /Compare readings/);
  await evaluate(replay, "document.querySelector('#video-player').textTracks[0].mode = 'hidden'");
  const openingCues = await until(() => evaluate(replay, `(() => {
    const cues = document.querySelector('#video-player').textTracks[0].cues;
    return cues?.length >= 3 ? Array.from(cues).slice(0, 3).map(cue => cue.text) : null;
  })()`), 'generated opening captions');
  assert.match(openingCues[1], /Measuring shade/);
  assert.match(openingCues[2], /Compare readings taken at the same height/);
  assert.equal(await evaluate(replay, `Array.from(document.querySelector('#video-player').textTracks[0].cues)
    .some(cue => cue.text === 'Set both thermometers at shoulder height.')`), true);
  assert.equal(await evaluate(replay, `Array.from(document.querySelector('#video-chapter').options)
    .some(option => option.text === 'Saved passage')`), true);
  console.log('PASS kept the reader on their passage during rendering and played the prepared video on request');

  await evaluate(replay, `(() => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download.endsWith('.second-brain.mp4')) return click.call(this);
      HTMLAnchorElement.prototype.click = click;
      fetch(this.href).then(response => response.arrayBuffer()).then(buffer => {
        const view = new DataView(buffer);
        const decoder = new TextDecoder();
        const magic = decoder.decode(buffer.slice(-8));
        const size = view.getUint32(buffer.byteLength - 12);
        const lesson = JSON.parse(decoder.decode(buffer.slice(-12 - size, -12)));
        const replayStart = buffer.byteLength - size - 36;
        const transcriptMarker = decoder.decode(buffer.slice(replayStart - 8, replayStart));
        const transcriptSize = view.getUint32(replayStart - 12);
        const transcript = transcriptMarker === 'SBTXTV01'
          ? JSON.parse(decoder.decode(buffer.slice(replayStart - 12 - transcriptSize, replayStart - 12)))
          : [];
        window.phoneReplayDownload = { magic, lesson, transcript, filename: this.download };
      }).catch(error => { window.phoneReplayDownload = { error: String(error) }; });
    };
    document.querySelector('#save-phone-video').click();
  })()`);
  const phoneDownload = await until(() => evaluate(replay, 'window.phoneReplayDownload'), 'phone replay download', 180_000);
  assert.equal(phoneDownload.magic, 'SBMP4V01');
  assert.equal(phoneDownload.filename, date + '.second-brain.mp4');
  assert.equal(phoneDownload.lesson.focusUrl, alternateUrl);
  assert.ok(!JSON.stringify(phoneDownload.lesson).includes(alternatePassage));
  assert.ok(phoneDownload.transcript[0].speech.some(line => line.includes('Compare readings taken at the same height')));
  assert.ok(!JSON.stringify(phoneDownload.transcript).includes('shoulder height'));
  const phoneMediaDir = path.join(notes, 'recaps', date + '-mobile-video');
  const [phoneDigest] = readdirSync(phoneMediaDir);
  assert.ok(!readFileSync(path.join(phoneMediaDir, phoneDigest, 'replay.vtt'), 'utf8').includes('shoulder height'));
  console.log('PASS exported the selected capture as one phone replay from the extension');

  const portableDir = path.join(temporary, 'portable-replay');
  mkdirSync(portableDir);
  const portable = path.join(portableDir, date + '-standalone.html');
  await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: portableDir });
  try {
    await evaluate(replay, "document.querySelector('#save-standalone-replay').click()");
    await until(() => existsSync(portable) && readFileSync(portable, 'utf8').includes('</html>'),
      'download the selected source as a standalone HTML replay', 180_000);
  } finally {
    await cdp('Browser.setDownloadBehavior', { behavior: 'default' });
  }
  const portableHTML = readFileSync(portable, 'utf8');
  const embeddedPhone = portableHTML.match(/data:video\/mp4;base64,([A-Za-z0-9+/=]+)/u);
  assert.ok(embeddedPhone);
  assert.deepEqual(Buffer.from(embeddedPhone[1], 'base64'), readFileSync(path.join(phoneMediaDir, phoneDigest, 'replay.mp4')));
  assert.ok(!portableHTML.includes('shoulder height'));
  const { targetId: portableTarget } = await cdp('Target.createTarget', { url: 'about:blank' });
  try {
    const session = await attach(portableTarget);
    await cdp('Network.enable', {}, session);
    await cdp('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
    }, session);
    await cdp('Page.navigate', { url: pathToFileURL(portable).href }, session);
    await until(() => evaluate(session, "document.querySelector('video')?.readyState >= 2"), 'the downloaded replay works offline');
    assert.ok(Math.abs(await evaluate(session, "document.querySelector('video').duration") - 300) < 0.5);
    const transcriptJump = await evaluate(session, `(() => {
      const transcript = document.querySelector('.transcript');
      if (transcript.open || !transcript.textContent.includes('Find a passage, diagram, or number')) return null;
      transcript.querySelector('summary').click();
      const chapter = transcript.querySelector('button[aria-label^="Jump to Find an answer"]');
      if (!transcript.open || !chapter || chapter.disabled) return null;
      chapter.click();
      return Number(chapter.dataset.chapterStart);
    })()`);
    assert.ok(transcriptJump > 0);
    await until(() => evaluate(session, `(() => {
      const video = document.querySelector('video');
      return video.paused && Math.abs(video.currentTime - ${transcriptJump}) < 0.3;
    })()`), 'jump to a chapter from the offline transcript');
    await evaluate(session, "document.querySelector('#start-recall').click()");
    assert.equal(await evaluate(session, "document.querySelector('#video-recall').matches(':modal')"), true);
    const question = 'What backs up your idea? What remains uncertain?';
    assert.equal(await evaluate(session, "document.querySelector('#recall-question').textContent"), question);
    assert.equal(await evaluate(session, "document.querySelector('#download-replay-reflection').disabled"), true);
    const reflection = 'I’d take both readings at the same height.\nI’d repeat them at the same time.';
    assert.equal(await evaluate(session, `(() => {
      const field = document.querySelector('#recall-response');
      const download = document.querySelector('#download-replay-reflection');
      field.value = '  ';
      field.dispatchEvent(new Event('input'));
      if (!download.disabled) return false;
      field.value = ${JSON.stringify('  ' + reflection + '  ')};
      field.dispatchEvent(new Event('input'));
      download.focus();
      return !download.disabled && document.activeElement === download;
    })()`), true);
    await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: portableDir });
    try {
      await cdp('Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
      }, session);
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, session);
      const saved = path.join(portableDir, date + '.second-brain-reflection.txt');
      const expected = [alternate.title, date, question, reflection].join('\n\n') + '\n';
      await until(() => existsSync(saved) && readFileSync(saved, 'utf8') === expected, 'download the exact offline reflection');
    } finally {
      await cdp('Browser.setDownloadBehavior', { behavior: 'default' });
    }
  } finally {
    await cdp('Target.closeTarget', { targetId: portableTarget });
    await cdp('Page.bringToFront', {}, replay);
  }
  console.log('PASS saved the selected source as offline HTML with transcript navigation and reflection download');

  const measurementSteps = 'Use shielded thermometers. Place both sensors at the same height. Read them at the same time.';
  const passage = measurementSteps.replace('height. Read', 'height.\nRead') + ' Record which sites you compared.';
  const savedAt = Date.now();
  const passageSync = await evaluate(replay, `chrome.runtime.sendNativeMessage('com.second_brain.export_host',
    ${JSON.stringify({ action: 'syncCaptures', captures: { [date]: [{ url, title: 'Measuring shade',
      domain: new URL(url).hostname, source: 'manual', timestamp: savedAt, passage: { text: passage, savedAt } }] },
    exportedAt: savedAt })})`);
  assert.equal(passageSync.success, true);
  writeFileSync(dailyNote, `<!-- second-brain:daily-note -->
## Highlights
### Deep Dive
- Topic: Where to walk on a warm day
- Source: ${url}
- Why: You saved a page about shade.
- Idea: Compare two routes.
- Exercise: Pick a sunny route and a shaded route.
- Question: Where would you compare readings?
- Answer: Pick spots that represent both routes.
`, { mode: 0o600 });
  const subsection = 'Place sensors at a matching height';
  generatedLesson = {
    topic: subsection, why: 'You saved a measurement method.',
    exampleGoal: 'Imagine you want to compare a shaded bench with one in full sun.', exampleStep: 3,
    exerciseSituation: 'A gardener plans to compare the air in a greenhouse and on the patio.',
    recallSituation: 'A volunteer wants to compare air temperatures at two bus stops.',
    evidenceStart: 1, evidenceEnd: 4, evidence: 'The open stop will be warmer.',
    example: 'The open stop will be warmer.', answer: 'The open stop will be warmer.',
  };
  writeFileSync(path.join(data, 'config.json'), JSON.stringify({ outputDir: notes, llm: {
    provider: 'ollama', model: 'fixture', ollamaUrl: new URL(url).origin,
  } }), { mode: 0o600 });
  const modelSelection = await evaluate(replay, `chrome.runtime.sendNativeMessage('com.second_brain.export_host',
    { action: 'setLocalLessonModel', model: 'second-fixture:latest' })`);
  assert.deepEqual(modelSelection, { selected: 'second-fixture:latest' });
  const invalidSelection = await evaluate(replay, `chrome.runtime.sendNativeMessage('com.second_brain.export_host',
    { action: 'setLocalLessonModel', model: 'remote-fixture:latest' })`);
  assert.match(invalidSelection.error, /no longer available/);
  async function pressReplayKey(key, windowsVirtualKeyCode) {
    const text = key === 'Enter' ? '\r' : '';
    await cdp('Input.dispatchKeyEvent', {
      type: text ? 'keyDown' : 'rawKeyDown', key, code: key, windowsVirtualKeyCode, text, unmodifiedText: text,
    }, replay);
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode }, replay);
  }
  await cdp('Page.bringToFront', {}, replay);
  await evaluate(replay, "document.querySelector('#focus-source').value = ''; document.querySelector('#day-form button').focus()");
  await pressReplayKey('Enter', 13);
  await until(() => evaluate(replay, "document.querySelector('#topic').textContent === 'Where to walk on a warm day'"), 'suggested lesson');
  assert.equal(await evaluate(replay, 'document.activeElement.id'), 'topic');
  await until(() => evaluate(replay, `(() => {
    const button = document.querySelector('#prepare-source-lesson');
    return !button.hidden && button.textContent === 'Prepare a deep dive';
  })()`), 'prepare a lesson on the suggested source');
  await evaluate(replay, "document.querySelector('#prepare-source-lesson').focus()");
  await pressReplayKey('Enter', 13);
  await until(() => sendModelResponse, 'the pending local lesson request');
  assert.equal(await evaluate(replay, "document.activeElement.id === 'prepare-source-lesson' && document.activeElement.ariaDisabled"), 'true');
  await pressReplayKey('Enter', 13);
  await pressReplayKey('Tab', 9);
  assert.equal(await evaluate(replay, 'document.activeElement.id'), 'watch-video');
  sendModelResponse();
  await until(() => evaluate(replay, `document.querySelector('#topic').textContent === ${JSON.stringify(subsection)}`), 'opened saved-passage lesson');
  assert.equal(modelRequests, 1);
  assert.equal(requestedModel, 'second-fixture:latest');
  assert.equal(await evaluate(replay, 'document.activeElement.id'), 'watch-video');
  assert.equal(await evaluate(replay, "document.querySelector('#passage-text mark').textContent"), passage);
  assert.equal(await evaluate(replay, "document.querySelector('#idea').textContent"), `“${passage.replace(/\s+/g, ' ')}”`);
  assert.equal(await evaluate(replay, "document.querySelector('#example').textContent"),
    `Imagine you want to compare a shaded bench with one in full sun. Here is the guidance to apply. “${measurementSteps}”`);
  await evaluate(replay, "document.querySelector('#start-recall').focus()");
  await pressReplayKey('Enter', 13);
  assert.equal(await evaluate(replay, `(() => {
    const recall = document.querySelector('#lesson-recall');
    return recall.matches(':modal') && document.activeElement.id === 'recall-heading'
      && getComputedStyle(recall, '::backdrop').backgroundColor === 'rgb(10, 18, 51)';
  })()`), true);
  assert.equal(await evaluate(replay, "document.querySelector('#answer-box').open"), false);
  await pressReplayKey('Tab', 9);
  assert.equal(await evaluate(replay, 'document.activeElement.id'), 'recall-response');
  await assertRecallDescriptions(replay, '#lesson-recall', '#question', 'Your draft stays in this browser.');
  console.log('PASS the focused answer editor exposes the current question and local draft note');
  await evaluate(replay, `(() => {
    const response = document.querySelector('#recall-response');
    response.value = 'Match the sensor heights before measuring.';
    response.dispatchEvent(new Event('input'));
  })()`);
  await evaluate(replay, "document.querySelector('#answer-box summary').click()");
  assert.equal(await evaluate(replay, "document.querySelector('#answer-box').open && document.querySelector('#answer').textContent"), `“${passage.replace(/\s+/g, ' ')}”`);
  await pressReplayKey('Escape', 27);
  await until(() => evaluate(replay,
    "!document.querySelector('#lesson-recall').open && document.activeElement.id === 'start-recall'"), 'return from recall');
  await pressReplayKey('Enter', 13);
  assert.equal(await evaluate(replay, "document.querySelector('#lesson-recall').open && !document.querySelector('#answer-box').open"), true);
  assert.equal(await evaluate(replay, "document.querySelector('#recall-response').value"), 'Match the sensor heights before measuring.');
  await evaluate(replay, "document.querySelector('#recall-reflection').click()");
  await until(() => evaluate(replay, `!document.querySelector('#lesson-recall').open && document.activeElement.id === 'reflection-text'
    && document.querySelector('#reflection-text').value.endsWith('Match the sensor heights before measuring.')`), 'recall response in the reflection draft');
  await evaluate(replay, "document.querySelector('#reflection-save').click()");
  await until(() => evaluate(replay, "document.querySelector('#reflection-status').textContent.includes('Reflection saved')"), 'saved recall reflection');
  await evaluate(replay, "document.querySelector('#watch-video').click()");
  await until(() => evaluate(replay, "document.querySelector('#video-player').readyState >= 2"),
    'generated saved-passage video', 180_000);
  await evaluate(replay, "document.querySelector('#video-player').textTracks[0].mode = 'hidden'");
  const sourceLessonCaptions = await until(() => evaluate(replay, `(() => {
    const cues = document.querySelector('#video-player').textTracks[0].cues;
    return cues?.length ? Array.from(cues, cue => cue.text).join(' ') : null;
  })()`), 'saved-passage video captions');
  assert.ok(sourceLessonCaptions.includes(`Here is the guidance to apply. “${measurementSteps}”`));
  console.log('PASS kept the linked measurement instructions together in the saved-passage video');
  await evaluate(replay, "document.querySelector('#back-to-suggested-lesson').click()");
  await until(() => evaluate(replay, "document.querySelector('#topic').textContent === 'Where to walk on a warm day'"), 'returned to suggested lesson');
  assert.equal(await evaluate(replay, "document.querySelector('#passage-text mark')"), null);
  await until(() => evaluate(replay, "document.querySelector('#prepare-source-lesson').textContent === 'Open saved-passage lesson'"), 'cached saved-passage lesson');
  console.log('PASS learned from a saved passage, revealed the source quote, and returned to the suggested lesson');

  const nativeManifest = path.join(profile, 'NativeMessagingHosts', 'com.second_brain.export_host.json');
  renameSync(nativeManifest, nativeManifest + '.offline');
  await evaluate(replay, "document.querySelector('#personal-replay-settings').open = true; document.querySelector('#remove-day').focus()");
  await pressReplayKey('Enter', 13);
  assert.equal(await evaluate(replay, "document.activeElement.matches('#remove-confirmation button[value=cancel]')"), true);
  await pressReplayKey('Escape', 27);
  await until(() => evaluate(replay, "!document.querySelector('#remove-confirmation').open && document.activeElement.id === 'remove-day'"), 'focus returns after cancelling removal');
  assert.equal(await evaluate(replay, "document.querySelector('#topic').textContent"), 'Where to walk on a warm day');
  await pressReplayKey('Enter', 13);
  await pressReplayKey('Tab', 9);
  assert.equal(await evaluate(replay, "document.activeElement.matches('#remove-confirmation button[value=remove]')"), true);
  await pressReplayKey('Enter', 13);
  try {
    await until(() => evaluate(replay, `
      document.querySelector('#status').textContent.includes('Removed from this browser') &&
      document.activeElement.matches('#remove-day:not(:disabled):not([aria-disabled])')
    `), 'queued removal with focus on retry');
  } catch (error) {
    const state = await evaluate(replay, `({ status: document.querySelector('#status').textContent,
      active: document.activeElement.id || document.activeElement.tagName,
      open: document.querySelector('#remove-confirmation').open,
      button: document.querySelector('#remove-day').outerHTML })`);
    throw new Error(`Queued removal state: ${JSON.stringify(state)}`, { cause: error });
  }
  assert.equal(await evaluate(replay, "document.activeElement.textContent"), 'Retry desktop removal');
  assert.equal(query('SELECT COUNT(*) AS count FROM captures WHERE date = ?', date).count, 2);

  renameSync(nativeManifest + '.offline', nativeManifest);
  await pressReplayKey('Enter', 13);
  await until(() => evaluate(replay, `
    document.querySelector('#status').textContent.includes('was removed') &&
    document.activeElement === document.querySelector('input[type=date]')
  `), 'confirmed removal with focus on the date');
  assert.equal(query('SELECT COUNT(*) AS count FROM captures WHERE date = ?', date).count, 0);
  assert.equal(query('SELECT cleanup_pending FROM removed_days WHERE date = ?', date).cleanup_pending, 0);
  for (const filename of [database, database + '-wal']) {
    let bytes;
    try { bytes = readFileSync(filename); }
    catch (error) {
      if (filename === database || error.code !== 'ENOENT') throw error;
      continue;
    }
    assert.ok(!bytes.includes(url), `Removed URL remains in ${filename}`);
    assert.ok(!bytes.includes('Measuring shade'), `Removed title remains in ${filename}`);
  }
  assert.ok(!existsSync(path.join(notes, 'recaps', date + '-video.html')));
  assert.ok(!existsSync(path.join(notes, 'recaps', date + '-video')));
  assert.ok(!existsSync(path.join(notes, 'recaps', date + '-mobile-video')));
  assert.ok(!existsSync(dailyNote));
  assert.equal(await evaluate(replay, "document.querySelector('#video-player').hasAttribute('src')"), false);
  assert.equal(await evaluate(replay, "document.querySelector('#reflection-panel').hidden && document.querySelector('#reflection-text').value === ''"), true);
  assert.equal(await evaluate(replay, `(async () => (await chrome.storage.local.get(${JSON.stringify(draftBucket)}))[${JSON.stringify(draftBucket)}])()`), null);
  await openBackupFile();
  await until(() => evaluate(replay, "document.querySelector('#backup-status').textContent.includes('Skipped 1 date marked as removed')"), 'restore skips a removed day');
  assert.equal(query('SELECT COUNT(*) AS count FROM captures WHERE date = ?', date).count, 0);
  console.log('PASS browser, reflection, and desktop removal after reconnecting');

  const freshnessDate = '2025-10-14';
  const freshnessUrl = 'https://example.org/compare-shade';
  const quotedRule = 'Measure both sections at the same height.';
  const oldExplanation = 'Differences in sensor height can affect the reading.';
  const newExplanation = 'Matching the height keeps the comparison consistent.';
  async function syncReview(explanation, savedAt) {
    const message = { action: 'syncCaptures', exportedAt: savedAt, captures: { [freshnessDate]: [{
      url: freshnessUrl, title: 'Compare shade fairly', domain: 'example.org', timestamp: savedAt, source: 'manual',
      passage: { text: `${quotedRule} ${explanation}`, savedAt },
    }] } };
    const result = await evaluate(replay, `chrome.runtime.sendNativeMessage('com.second_brain.export_host', ${JSON.stringify(message)})`);
    assert.equal(result.passagesSupported, true);
    assert.deepEqual(result.passageConflicts, []);
  }
  await syncReview(oldExplanation, 1);
  writeFileSync(path.join(notes, freshnessDate + '.md'), `## Highlights
<!-- second-brain:curation ${'0'.repeat(64)} -->
### Deep Dive
- Topic: Compare shade fairly
- Source: ${freshnessUrl}
- Why: “${oldExplanation}”
- Idea: “${quotedRule}”
- Exercise: Plan a comparison at two parks.
- Question: Which condition should you match?
- Answer: “${quotedRule}”
`, { mode: 0o600 });
  await evaluate(replay, `document.querySelector('#day').value = ${JSON.stringify(freshnessDate)};
    document.querySelector('#day-form').requestSubmit()`);
  await until(() => evaluate(replay, `document.querySelector('#mode').textContent === 'Deep dive'
    && document.querySelector('#why').textContent.includes(${JSON.stringify(oldExplanation)})`), 'the original quoted explanation');
  const freshnessKey = `captures:${freshnessDate}`;
  const draft = `${quotedRule} ${newExplanation}`;
  await evaluate(replay, `chrome.storage.local.set(${JSON.stringify({ [freshnessKey]: [{
    url: freshnessUrl, title: 'Compare shade fairly', domain: 'example.org', timestamp: 1, source: 'manual',
    passage: { text: draft, savedAt: 1 },
  }] })})`);
  await evaluate(replay, "document.querySelector('#day-form').requestSubmit()");
  await until(() => evaluate(replay, `document.querySelector('#mode').textContent === 'Look again'
    && document.querySelector('#passage-text').textContent === ${JSON.stringify(draft)}
    && !document.querySelector('#passage-conflict').hidden
    && document.querySelector('#watch-video').hidden && document.querySelector('#save-phone-video').hidden`),
  'the browser draft opens before sync and hides videos for a stale lesson');
  await evaluate(replay, "document.querySelector('#keep-desktop-passage').click()");
  await until(() => evaluate(replay, `document.querySelector('#mode').textContent === 'Deep dive'
    && document.querySelector('#why').textContent.includes(${JSON.stringify(oldExplanation)})
    && !document.querySelector('#watch-video').hidden`), 'the desktop choice restores the supported lesson and video actions');
  console.log('PASS a browser draft opens before sync and keeping the desktop passage restores the lesson');
  await syncReview(newExplanation, Date.now() + 5000);
  await evaluate(replay, "document.querySelector('#day-form').requestSubmit()");
  await until(() => evaluate(replay, `document.querySelector('#mode').textContent === 'Look again'
    && document.querySelector('#passage-text').textContent.includes(${JSON.stringify(newExplanation)})`),
  'the current passage replaces a lesson with an outdated explanation');
  console.log('PASS a changed explanation falls back to the current passage in the packaged browser');

  const cachedDate = '2025-10-15';
  const savedVisit = { url: 'https://example.org/planters', title: 'Planter notes', domain: 'example.org',
    source: 'manual', timestamp: 1, passage: { text: 'To compare drainage, use planters of the same size.', savedAt: 1 } };
  const cachedVisit = { url: 'https://example.org/route-guide', title: 'Route guide', domain: 'example.org', source: 'live', timestamp: 2 };
  const cachedRule = 'To compare route lengths, use the same map scale for both routes.';
  const unquotedBackground = 'The map stand opens at noon.';
  const firstQuestion = 'What makes two planters comparable?';
  const firstAnswer = 'Choose planters of the same size.';
  const secondAnswer = 'Use the same scale for both routes.';
  const cachedCaptureBatch = { action: 'syncCaptures', exportedAt: 2, captures: { [cachedDate]: [savedVisit, cachedVisit] } };
  await evaluate(replay, `chrome.runtime.sendNativeMessage('com.second_brain.export_host', ${JSON.stringify(cachedCaptureBatch)})`);
  const fixtureDatabase = new DatabaseSync(database);
  try {
    fixtureDatabase.prepare(`INSERT INTO content (url, date, body, content_type, word_count, extracted_at)
      VALUES (?, ?, ?, 'article', 20, 2)`).run(cachedVisit.url, cachedDate, cachedRule + '\n' + unquotedBackground);
  } finally { fixtureDatabase.close(); }
  writeFileSync(path.join(notes, `${cachedDate}.md`), [
    '## Highlights', '### Deep Dive', '- Topic: Compare drainage', `- Source: ${savedVisit.url}`,
    '- Why: Keep the comparison fair.', `- Idea: ${savedVisit.passage.text}`, '- Exercise: Choose two planters.',
    `- Question: ${firstQuestion}`, `- Answer: ${firstAnswer}`,
  ].join('\n'));
  await evaluate(replay, `document.querySelector('#day').value = ${JSON.stringify(cachedDate)};
    document.querySelector('#day-form').requestSubmit()`);
  await until(() => evaluate(replay, "document.querySelector('#topic').textContent === 'Compare drainage'"), 'saved passage remains the suggested lesson');
  async function stageRecall(control, answer) {
    return evaluate(replay, `(() => {
      document.querySelector(${JSON.stringify(control)}).click();
      const prompt = document.querySelector('#question').textContent;
      const response = document.querySelector('#recall-response');
      response.value = ${JSON.stringify(answer)};
      response.dispatchEvent(new Event('input'));
      document.querySelector('#recall-reflection').click();
      return prompt;
    })()`);
  }
  assert.equal(await stageRecall('#start-recall', firstAnswer), firstQuestion);
  await evaluate(replay, `document.querySelector('#sources-button').click();
    document.querySelector('[aria-label="Review Route guide"]').click();`);
  await until(() => evaluate(replay, `document.querySelector('#topic').textContent === 'Compare route lengths'
    && document.querySelector('#idea').textContent.includes(${JSON.stringify(cachedRule)})
    && document.querySelector('#saved-passage').hidden`), 'alternate cached source opens its own quoted lesson');
  await evaluate(replay, `document.querySelector('#watch-video').focus(); document.querySelector('#watch-video').click()`);
  await until(() => evaluate(replay, `(() => {
    const player = document.querySelector('#video-player');
    const status = document.querySelector('#video-status').textContent;
    if (/could not|reopen/i.test(status)) throw new Error(status);
    return player.readyState >= 2 && Math.abs(player.duration - 300) < 1;
  })()`), 'playable cached source lesson video', 180_000);
  assert.equal(await evaluate(replay, `document.querySelector('#transcript-text').textContent.includes(${JSON.stringify(cachedRule)})
    && !document.querySelector('#transcript-text').textContent.includes(${JSON.stringify(unquotedBackground)})`), true);
  console.log('PASS chose a cached visit and watched its own locally generated five-minute lesson');
  const secondQuestion = await stageRecall('#recall-from-video', secondAnswer);
  assert.notEqual(secondQuestion, firstQuestion);
  const expectedReflection = `${firstAnswer}\n\n${secondQuestion}\n\n${secondAnswer}`;
  assert.deepEqual(await evaluate(replay, `({
    text: document.querySelector('#reflection-text').value,
    context: document.querySelector('#reflection-context').textContent,
  })`), { text: expectedReflection, context: `Reflection question: ${firstQuestion}` });
  await evaluate(replay, "document.querySelector('#reflection-form').requestSubmit()");
  await until(() => evaluate(replay, "document.querySelector('#reflection-status').textContent.includes('Reflection saved')"), 'the combined reflection saved locally');
  const reflectionBucket = `reflection:${cachedDate}`;
  const verifiedReflection = await evaluate(replay, `chrome.storage.local.get(${JSON.stringify(reflectionBucket)})
    .then(entries => entries[${JSON.stringify(reflectionBucket)}])`);
  assert.equal(verifiedReflection.prompt, firstQuestion);
  assert.equal(verifiedReflection.text, expectedReflection);
  console.log('PASS a saved browser reflection kept both recall answers with their original questions');

  const sourceReviewDate = '2025-10-16';
  const replayExcerpt = 'A route map can show where a path goes while leaving out what the walk feels like.';
  const nativeReview = message => evaluate(replay, `chrome.runtime.sendNativeMessage('com.second_brain.export_host', ${JSON.stringify(message)})`);
  const sourceReviewBatch = { action: 'syncCaptures', exportedAt: 2, captures: { [sourceReviewDate]: [cachedVisit] } };
  assert.equal((await nativeReview(sourceReviewBatch)).success, true);
  const sourceReviewDatabase = new DatabaseSync(database);
  try {
    sourceReviewDatabase.prepare(`INSERT INTO content (url, date, body, content_type, word_count, extracted_at)
      VALUES (?, ?, ?, 'article', 17, 2)`).run(cachedVisit.url, sourceReviewDate, replayExcerpt);
  } finally { sourceReviewDatabase.close(); }
  assert.deepEqual(await nativeReview({ action: 'setDailyVideoEnabled', enabled: true }), { enabled: true });
  execFileSync(cli, ['recap', '--date', sourceReviewDate, '--scheduled'], { env, stdio: 'inherit', timeout: 180_000 });
  assert.deepEqual(await nativeReview({ action: 'setDailyVideoEnabled', enabled: false }), { enabled: false });
  const readyReview = await nativeReview({ action: 'getReplay', date: sourceReviewDate });
  assert.equal(readyReview.video, true);
  assert.equal(readyReview.replay.focusUrl, cachedVisit.url);
  assert.equal(readyReview.replay.lesson, undefined);
  assert.ok(!JSON.stringify(readyReview).includes(replayExcerpt));
  await evaluate(replay, `document.querySelector('#day').value = ${JSON.stringify(sourceReviewDate)};
    document.querySelector('#day-form').requestSubmit()`);
  await until(() => evaluate(replay, `document.querySelector('#mode').textContent === 'Look again'
    && document.querySelector('#primary-source').textContent.includes('Route guide')
    && !document.querySelector('#watch-video').hidden`), 'the source review has a rendered local video');
  await cdp('Network.enable', {}, replay);
  await cdp('Network.emulateNetworkConditions', {
    offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
  }, replay);
  await evaluate(replay, "document.querySelector('#watch-video').click()");
  await until(() => evaluate(replay, `(() => {
    const player = document.querySelector('#video-player');
    const status = document.querySelector('#video-status').textContent;
    if (/could not|reopen/i.test(status)) throw new Error(status);
    return player.readyState >= 2 && Math.abs(player.duration - 300) < 1
      && document.querySelector('#transcript-text').textContent.includes(${JSON.stringify(replayExcerpt)});
  })()`), 'the five-minute source review used a cached excerpt', 35_000);
  await evaluate(replay, `(() => {
    const player = document.querySelector('#video-player');
    player.muted = true;
    return player.play();
  })()`);
  await until(() => evaluate(replay, "document.querySelector('#video-player').currentTime > 0"), 'the local source review played offline');
  console.log('PASS the generic source review video played offline with its cached excerpt from the local companion');
  const reviewAnswer = 'The map shows where the path goes. I would walk it to check how it feels.';
  const reviewQuestion = await evaluate(replay, `(() => {
    const recall = document.querySelector('#recall-from-video');
    if (recall.hidden) throw new Error('Look again video has no recall button');
    recall.focus();
    recall.click();
    return document.querySelector('#question').textContent;
  })()`);
  assert.match(reviewQuestion, /Route guide/);
  const pausedAt = await evaluate(replay, `(() => {
    const player = document.querySelector('#video-player');
    if (!document.querySelector('#lesson-recall').matches(':modal') || !player.paused
        || !document.querySelector('#answer-box').hidden) throw new Error('Guided recall did not open over the paused video');
    const close = document.querySelector('#lesson-recall button[type="submit"]');
    if (close.textContent !== 'Back to video') throw new Error('Guided recall did not offer a return to the video');
    close.click();
    return player.currentTime;
  })()`);
  await until(() => evaluate(replay, `document.activeElement?.id === 'recall-from-video'
    && document.querySelector('#video-player').paused
    && document.querySelector('#video-player').currentTime === ${pausedAt}`), 'return to the paused source review');
  assert.equal(await stageRecall('#recall-from-video', reviewAnswer), reviewQuestion);
  await evaluate(replay, "document.querySelector('#reflection-form').requestSubmit()");
  await until(() => evaluate(replay, "document.querySelector('#reflection-status').textContent.includes('Reflection saved')"), 'the guided video takeaway saved');
  const reviewReflection = await evaluate(replay, `chrome.storage.local.get(${JSON.stringify(`reflection:${sourceReviewDate}`)})
    .then(entries => entries[${JSON.stringify(`reflection:${sourceReviewDate}`)}])`);
  assert.equal(reviewReflection.prompt, reviewQuestion);
  assert.equal(reviewReflection.text, reviewAnswer);
  console.log('PASS offline guided video recall kept its playback position and saved a source-specific reflection');

  const busyDate = '2025-10-17';
  const busyCaptures = Array.from({ length: 620 }, (_, index) => ({
    url: `https://example.org/archive-${index}`, title: `Archive visit ${index}: ${'🌿'.repeat(430)}`,
    domain: 'example.org', timestamp: index + 1, source: 'live',
  }));
  const busySource = { ...cachedVisit, source: 'manual', timestamp: 1000,
    passage: { text: 'Compare the distances on the map before choosing a route.', savedAt: 1000 } };
  busyCaptures.push(busySource);
  assert.equal((await nativeReview({
    action: 'syncCaptures', exportedAt: 1000, captures: { [busyDate]: busyCaptures },
  })).inserted, busyCaptures.length);
  assert.match((await nativeReview({ action: 'getReplay', date: busyDate })).error, /too large/);
  await evaluate(replay, `document.querySelector('#day').value = ${JSON.stringify(busyDate)};
    document.querySelector('#day-form').requestSubmit()`);
  await until(() => evaluate(replay, `document.querySelector('#sources-heading').textContent === '621 captured items'
    && document.querySelector('#primary-source').textContent.includes('Route guide')
    && document.querySelector('#passage-text').textContent === ${JSON.stringify(busySource.passage.text)}
    && [...document.querySelectorAll('.visit-row a')].some(a => a.textContent === ${JSON.stringify(busyCaptures[0].title)})`),
  'the busy archived day opens offline with all visits and its selected passage');
  console.log('PASS the offline browser reopened 621 archived visits and their selected passage beyond the native message limit');
  assert.equal(await evaluate(replay, `(() => {
    document.querySelector('#sources-button').click();
    const search = document.querySelector('#sources-search');
    search.value = 'ARCHIVE VISIT 619:';
    search.dispatchEvent(new Event('input'));
    const matches = [...document.querySelectorAll('#sources > li:not([hidden])')];
    const correct = matches.length === 1 && matches[0].querySelector('a').textContent === ${JSON.stringify(busyCaptures[619].title)};
    search.value = '';
    search.dispatchEvent(new Event('input'));
    const restored = document.querySelectorAll('#sources > li:not([hidden])').length === 621;
    document.querySelector('#sources-dialog').close();
    return correct && restored;
  })()`), true);
  console.log('PASS offline capture search found the last archive page by title and restored all 621 visits');

  const standaloneSourceReview = path.join(notes, 'recaps', `${sourceReviewDate}-video.html`);
  const { targetId: guidedTarget } = await cdp('Target.createTarget', { url: pathToFileURL(standaloneSourceReview).href });
  try {
    const guided = await attach(guidedTarget);
    await cdp('Page.bringToFront', {}, guided);
    await cdp('Network.enable', {}, guided);
    await cdp('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
    }, guided);
    await until(() => evaluate(guided, `document.querySelector('video')?.readyState >= 2
      && document.querySelector('#review-passage')?.disabled === false`), 'the standalone video and its excerpt chapter');
    const excerptStart = await evaluate(guided, `(() => {
      const player = document.querySelector('video');
      const select = document.querySelector('#video-chapter');
      const excerpt = [...select.options].find(option => option.textContent === 'From the captured page');
      const recall = [...select.options].find(option => option.textContent === 'Check your reasoning');
      if (!excerpt || !recall) throw new Error('Missing the excerpt or recall chapter');
      player.currentTime = Number(recall.value);
      document.querySelector('#start-recall').click();
      document.querySelector('#recall-response').value = ${JSON.stringify(reviewAnswer)};
      const check = document.querySelector('#review-passage');
      if (check.textContent !== 'Check the captured excerpt') throw new Error('Incorrect excerpt label');
      check.focus();
      return Number(excerpt.value);
    })()`);
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r',
    }, guided);
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, guided);
    await until(() => evaluate(guided, `(() => {
      const player = document.querySelector('video');
      return !document.querySelector('#video-recall').open && document.activeElement === player
        && player.paused && !player.seeking && Math.abs(player.currentTime - ${excerptStart}) < 0.1;
    })()`), 'seek to the cached excerpt from recall without networking');
    assert.equal(await evaluate(guided, `(() => {
      document.querySelector('#start-recall').click();
      return document.querySelector('#recall-response').value;
    })()`), reviewAnswer);
    console.log('PASS the standalone guided video returned to its captured excerpt and kept the draft offline');
  } finally {
    await cdp('Target.closeTarget', { targetId: guidedTarget });
  }
} finally {
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
    void cdp?.('Browser.close').catch(() => {});
    await Promise.race([closed, delay(2500, undefined, { ref: false })]);
    if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGKILL');
  }
  if (chrome && !browserPipesClosed) {
    await Promise.race([closed, delay(10_000, undefined, { ref: false })]);
  }
  fixture.closeAllConnections();
  fixture.close();
  if (chrome && !browserPipesClosed) {
    for (const stream of chrome.stdio) stream?.destroy();
    process.exitCode = 1;
    console.error(`The browser's subprocesses did not release their pipes. The test profile was kept at ${temporary}`);
  } else {
    rmSync(temporary, { recursive: true, force: true });
  }
}
