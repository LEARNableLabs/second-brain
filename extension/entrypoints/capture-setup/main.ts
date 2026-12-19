import browser from 'webextension-polyfill';
import { setAutomaticCapture } from '../../components/storage';
import { AUTOMATIC_CAPTURE_PERMISSIONS } from '../../components/types';

const enable = document.querySelector<HTMLButtonElement>('#enable-capture')!;
const status = document.getElementById('capture-status')!;

enable.addEventListener('click', async () => {
  enable.disabled = true;
  status.textContent = '';
  let enabled = false;
  try {
    if (await browser.permissions.request(AUTOMATIC_CAPTURE_PERMISSIONS)) {
      enabled = await setAutomaticCapture(true);
    }
    status.textContent = enabled ? 'Automatic capture is on.' : 'Automatic capture is off.';
  } catch {
    status.textContent = 'Could not turn on automatic capture. Try again.';
  } finally {
    enable.disabled = enabled;
  }
});
