import { accessSync, constants, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const hostName = 'com.second_brain.export_host';
const macBrowsers = {
  chrome: ['Google', 'Chrome'], 'chrome-for-testing': ['Google', 'ChromeForTesting'],
  chromium: ['Chromium'], edge: ['Microsoft Edge'], comet: ['Comet'],
};
const linuxBrowsers = {
  chrome: 'google-chrome', 'chrome-for-testing': 'google-chrome-for-testing', chromium: 'chromium',
  edge: 'microsoft-edge',
};

export function userConfigDirectory() {
  const config = process.env.XDG_CONFIG_HOME;
  return config && path.isAbsolute(config) ? config : path.join(os.homedir(), '.config');
}

export function validateExtensionId(id) {
  if (!/^[a-p]{32}$/.test(id ?? '')) throw new Error('Enter the 32-letter ID shown on the browser’s Extensions page.');
  return id;
}

export function nativeHostDirectory(browser, platform = process.platform) {
  const home = os.homedir();
  if (platform === 'darwin' && Object.hasOwn(macBrowsers, browser)) {
    return path.join(home, 'Library', 'Application Support', ...macBrowsers[browser], 'NativeMessagingHosts');
  }
  if (platform === 'linux' && Object.hasOwn(linuxBrowsers, browser)) {
    return path.join(userConfigDirectory(), linuxBrowsers[browser], 'NativeMessagingHosts');
  }
  throw new Error(`Unsupported browser on this platform: ${browser}`);
}

export function nativeHostManifests() {
  const browsers = process.platform === 'darwin' ? macBrowsers : linuxBrowsers;
  return Object.keys(browsers).map(browser => path.join(nativeHostDirectory(browser), hostName + '.json'));
}

export function atomicWrite(file, content, mode) {
  const directory = path.dirname(file);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(path.join(directory, '.second-brain-'));
  try {
    const temporary = path.join(staging, 'file');
    writeFileSync(temporary, content, { mode, flag: 'wx' });
    renameSync(temporary, file);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function registerNativeHost({ browser, extensionId, launcher }) {
  validateExtensionId(extensionId);
  if (!path.isAbsolute(launcher)) throw new Error('The host launcher path must be absolute.');
  accessSync(launcher, constants.X_OK);
  const manifest = path.join(nativeHostDirectory(browser), hostName + '.json');
  atomicWrite(manifest, JSON.stringify({
    name: hostName,
    description: 'Second Brain local companion',
    path: launcher,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId}/`],
  }, null, 2) + '\n', 0o600);
  return manifest;
}
