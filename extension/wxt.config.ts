import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { defineConfig } from 'wxt';
import { readBundledSampleVideo } from '../pipeline/src/replay/bundled-sample-video.js';

const iconFiles = { '16': 'icon-16.png', '32': 'icon-32.png', '48': 'icon-48.png', '128': 'icon-128.png' };

export default defineConfig({
  srcDir: '.',
  hooks: {
    'build:publicAssets': async (wxt, assets) => {
      assets.push({
        absoluteSrc: resolve(wxt.config.root, '../docs/privacy/privacy.html'),
        relativeDest: 'privacy.html',
      });
      await mkdir(wxt.config.wxtDir, { recursive: true });
      const sample = resolve(wxt.config.wxtDir, 'heat-map.second-brain.mp4');
      await writeFile(sample, await readBundledSampleVideo('phone-replay'));
      assets.push({ absoluteSrc: sample, relativeDest: 'demo/heat-map.second-brain.mp4' });
    },
  },
  manifest: ({ command, manifestVersion }) => ({
    name: 'Second Brain: remember what you read',
    short_name: 'Second Brain',
    version: '1.0.0',
    description: 'Save pages you care about and watch your day back as a one-minute short. Private, with no account.',
    permissions: ['activeTab', 'scripting', 'storage', 'unlimitedStorage', 'nativeMessaging', 'contextMenus', 'alarms'],
    optional_permissions: ['tabs', 'webNavigation', 'notifications'],
    incognito: 'not_allowed',
    host_permissions: [],
    ...(command === 'build' && manifestVersion === 3 ? {
      content_security_policy: {
        extension_pages: "default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
    } : {}),
    icons: { ...iconFiles, '128': 'icon-store-128.png' },
    action: {
      default_icon: iconFiles,
    },
    commands: {
      'save-current-page': {
        suggested_key: {
          default: 'Ctrl+Shift+S',
          mac: 'Command+Shift+S',
        },
        description: 'Save current page to Second Brain',
      },
    },
  }),
});
