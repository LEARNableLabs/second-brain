export interface LLMProvider {
  complete(prompt: string, format?: Record<string, unknown>): Promise<string>;
}

export interface LLMConfig {
  provider: 'claude' | 'claude-code' | 'ollama';
  model?: string;
  apiKey?: string;
  ollamaUrl?: string;
}

export function isLocalProvider(config: LLMConfig): boolean {
  if (config.provider !== 'ollama') return false;
  const address = config.ollamaUrl || 'http://localhost:11434';
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return ['http:', 'https:'].includes(url.protocol)
    && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && !url.username && !url.password;
}

export class LocalCurationUnavailable extends Error {}

function ollamaConnection(config: LLMConfig) {
  return {
    baseUrl: (config.ollamaUrl || 'http://localhost:11434').replace(/\/+$/, ''),
    model: config.model || 'llama3.1',
  };
}

function localModelName(name: string): string {
  const shortName = name.toLowerCase().replace(/^registry\.ollama\.ai\//, '').replace(/^library\//, '');
  return /:[^/]+$/.test(shortName) ? shortName : `${shortName}:latest`;
}

type InstalledModel = { model?: unknown; name?: unknown; remote_model?: unknown; remote_host?: unknown; capabilities?: unknown };

function installedName(entry: InstalledModel | null): string | undefined {
  const name = entry?.model ?? entry?.name;
  return typeof name === 'string' && name.trim() ? name : undefined;
}

function textModelIssue(model: InstalledModel): string | undefined {
  if (model.remote_model || model.remote_host) {
    return 'The configured Ollama model uses a remote service. Choose an installed local model for daily lessons.';
  }
  if (Array.isArray(model.capabilities) && model.capabilities.length > 0 && !model.capabilities.includes('completion')) {
    return 'The configured Ollama model does not support text generation. Choose a local text model for daily lessons.';
  }
}

export async function listLocalTextModels(config: LLMConfig): Promise<string[]> {
  if (!isLocalProvider(config)) throw new LocalCurationUnavailable('Choose Ollama on this computer for daily lessons.');
  const models = await readLocalModels(ollamaConnection(config).baseUrl);
  const names = new Set<string>();
  for (const model of models) {
    const name = installedName(model);
    if (model && name && !textModelIssue(model)) names.add(name);
  }
  return [...names].sort();
}

export async function checkLocalCuration(config?: LLMConfig) {
  if (!config || !isLocalProvider(config)) {
    return { ready: false, error: 'Configure Ollama on this computer to prepare lessons from captured material.' };
  }
  const { baseUrl, model } = ollamaConnection(config);
  try {
    await verifyLocalOllama(baseUrl, model);
    return { ready: true, model };
  } catch (error) {
    if (error instanceof LocalCurationUnavailable) return { ready: false, error: error.message };
    throw error;
  }
}

export function createProvider(config: LLMConfig, localOnly = false): LLMProvider {
  if (localOnly && !isLocalProvider(config)) {
    throw new LocalCurationUnavailable('Local curation requires Ollama on this computer.');
  }
  switch (config.provider) {
    case 'claude':
      return createClaudeProvider(config);
    case 'claude-code':
      return createClaudeCodeProvider(config);
    case 'ollama':
      return createOllamaProvider(config, localOnly);
    default:
      throw new Error(`Unknown LLM provider: ${config.provider}`);
  }
}

function createClaudeProvider(config: LLMConfig): LLMProvider {
  // Lazy import to avoid loading SDK when using Ollama
  return {
    async complete(prompt: string): Promise<string> {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      const client = new Anthropic({ apiKey: config.apiKey });
      const response = await client.messages.create({
        model: config.model || 'claude-sonnet-4-20250514',
        max_tokens: 2048,
        messages: [{ role: 'user', content: prompt }],
      });
      const block = response.content[0];
      if (block.type !== 'text') throw new Error('Unexpected response type');
      return block.text;
    },
  };
}

function createClaudeCodeProvider(config: LLMConfig): LLMProvider {
  return {
    async complete(prompt: string): Promise<string> {
      const { execFile } = await import('child_process');
      const { promisify } = await import('util');
      const execFileAsync = promisify(execFile);

      const args = ['-p', prompt, '--output-format', 'text', '--tools', ''];
      if (config.model) {
        args.push('--model', config.model);
      }

      const { stdout } = await execFileAsync('claude', args, {
        timeout: 120_000,
        maxBuffer: 10 * 1024 * 1024,
      });
      return stdout.trim();
    },
  };
}

async function readLocalModels(baseUrl: string): Promise<(InstalledModel | null)[]> {
  const settings = { redirect: 'error' as const };
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/status`, { ...settings, signal: AbortSignal.timeout(5_000) });
  } catch {
    throw new LocalCurationUnavailable('Could not reach local Ollama. Start the server and check its address in the companion configuration.');
  }
  const status = response.ok ? await response.json().catch(() => null) as { cloud?: { disabled?: unknown } } | null : null;
  if (status?.cloud?.disabled !== true) {
    throw new LocalCurationUnavailable(
      'Ollama could not confirm that cloud features are disabled. Start a recent Ollama with OLLAMA_NO_CLOUD=1 to use local curation.',
    );
  }

  try {
    const list = await fetch(`${baseUrl}/api/tags`, { ...settings, signal: AbortSignal.timeout(5_000) });
    const body = list.ok ? await list.json() as { models?: unknown } | null : null;
    if (!Array.isArray(body?.models)) throw new Error('Invalid model list');
    return body.models as (InstalledModel | null)[];
  } catch {
    throw new LocalCurationUnavailable('Could not read the installed model list from local Ollama.');
  }
}

async function verifyLocalOllama(baseUrl: string, model: string): Promise<void> {
  const models = await readLocalModels(baseUrl);
  const expected = localModelName(model);
  const installed = models.find(entry => {
    const name = installedName(entry);
    return name !== undefined && localModelName(name) === expected;
  });
  if (!installed) throw new LocalCurationUnavailable(`The model ${model} is not installed in local Ollama.`);
  const issue = textModelIssue(installed);
  if (issue) throw new LocalCurationUnavailable(issue);
}

function createOllamaProvider(config: LLMConfig, localOnly: boolean): LLMProvider {
  const { baseUrl, model } = ollamaConnection(config);

  return {
    async complete(prompt: string, format?: Record<string, unknown>): Promise<string> {
      if (localOnly) await verifyLocalOllama(baseUrl, model);
      const signal = AbortSignal.timeout(format ? 300_000 : 120_000);
      try {
        const response = await fetch(`${baseUrl}/api/generate`, {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model, prompt, stream: false,
            ...(format && { format, options: { temperature: 0, num_predict: 1024 } }),
          }),
          signal,
        });
        if (!response.ok) throw new Error(`Ollama HTTP ${response.status}`);
        const data = await response.json() as { response: string };
        return data.response;
      } catch (error) {
        if (localOnly && signal.aborted) {
          throw new LocalCurationUnavailable('Ollama took too long to prepare the lesson. You can still review the saved source.');
        }
        throw error;
      }
    },
  };
}
