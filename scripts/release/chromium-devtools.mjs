import { setTimeout as delay } from 'node:timers/promises';

export function connect(browser) {
  const input = browser.stdio[3];
  const output = browser.stdio[4];
  const waiting = new Map();
  let partial = '';
  let sequence = 0;

  output.setEncoding('utf8');
  output.on('data', chunk => {
    const messages = (partial + chunk).split('\0');
    partial = messages.pop();
    for (const message of messages) {
      const { id, result, error } = JSON.parse(message);
      const finish = waiting.get(id);
      if (finish) finish(error ? new Error(error.message) : null, result);
    }
  });
  function disconnected(error = new Error('Chrome closed its debugging pipe')) {
    for (const finish of waiting.values()) finish(error);
  }
  output.on('close', () => disconnected());
  input.on('error', disconnected);
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (input.destroyed || output.destroyed) {
      reject(new Error(`Chrome is unavailable: ${method}`));
      return;
    }
    const id = ++sequence;
    // Loading an unpacked extension can require extra time on shared CI runners.
    const timeout = method === 'Extensions.loadUnpacked' ? 60_000 : 15_000;
    const timer = setTimeout(() => waiting.get(id)?.(new Error(`Chrome timed out: ${method}`)), timeout);
    waiting.set(id, (error, result) => {
      waiting.delete(id);
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    });
    input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}

export async function until(probe, description, timeout = 15_000) {
  const end = performance.now() + timeout;
  do {
    const result = await probe();
    if (result) return result;
    await delay(150);
  } while (performance.now() < end);
  throw new Error(`Timed out waiting for ${description}`);
}
