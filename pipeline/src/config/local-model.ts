import { promises as fs } from 'node:fs';
import path from 'node:path';
import writeFileAtomic from 'write-file-atomic';
import { z } from 'zod';
import { isLocalProvider, type LLMConfig } from '../ai/provider.js';
import { getDataDir } from '../db/connection.js';

const filename = 'local-model.json';
const Preference = z.string().min(1).nullable();

export function localOllamaTarget(config?: LLMConfig): LLMConfig {
  return config && isLocalProvider(config) ? config : { provider: 'ollama' };
}

export async function getLocalModelPreference(): Promise<string | null> {
  try {
    const raw = await fs.readFile(path.join(getDataDir(), filename), 'utf8');
    return Preference.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function localCurationConfig(config?: LLMConfig): Promise<LLMConfig | undefined> {
  const model = await getLocalModelPreference();
  return model === null ? config : { ...localOllamaTarget(config), model };
}

export async function setLocalModelPreference(model: string | null): Promise<void> {
  const directory = getDataDir();
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFileAtomic(path.join(directory, filename), JSON.stringify(model) + '\n', { mode: 0o600 });
}
