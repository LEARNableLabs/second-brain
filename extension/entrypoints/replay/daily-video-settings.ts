import browser from 'webextension-polyfill';
import { z } from 'zod';
import { NATIVE_HOST } from '../../components/native-sync';

const Settings = z.object({
  enabled: z.boolean(),
  automationActive: z.boolean(),
  platform: z.enum(['linux', 'darwin', 'other']),
});
const EnabledReply = Settings.pick({ enabled: true });

export async function initializeDailyVideoSettings() {
  const toggle = document.querySelector<HTMLInputElement>('#daily-video-enabled')!;
  const setup = document.getElementById('daily-video-setup')!;
  const status = document.getElementById('daily-video-status')!;
  let settings: z.infer<typeof Settings>;
  try {
    settings = Settings.parse(await browser.runtime.sendNativeMessage(NATIVE_HOST, { action: 'getDailyVideoSettings' }));
  } catch {
    status.textContent = 'Connect or update the local companion to configure daily videos.';
    return;
  }

  toggle.checked = settings.enabled;
  toggle.disabled = false;
  const schedule = settings.automationActive ? 'Hourly processing is active.' : 'Hourly processing is inactive.';
  status.textContent = schedule;
  if (!settings.automationActive && settings.platform !== 'other') {
    const scheduler = settings.platform === 'linux' ? 'systemd' : 'launchd';
    document.getElementById('daily-video-command')!.textContent =
      `bash "$HOME/.second-brain/companion/current/pipeline/${scheduler}/install.sh"`;
    setup.hidden = false;
  }

  toggle.addEventListener('change', async () => {
    toggle.disabled = true;
    try {
      const reply = await browser.runtime.sendNativeMessage(NATIVE_HOST, {
        action: 'setDailyVideoEnabled', enabled: toggle.checked,
      });
      settings.enabled = EnabledReply.parse(reply).enabled;
      status.textContent = `Daily video generation is ${settings.enabled ? 'on' : 'off'}. ${schedule}`;
    } catch {
      status.textContent = 'Could not save the daily video setting.';
    } finally {
      toggle.checked = settings.enabled;
      toggle.disabled = false;
    }
  });
}
