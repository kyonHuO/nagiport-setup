// Nagiport gateway constants and the provider definition builder.
//
// The API key is only ever sent to api.nagiport.com. There is no
// telemetry of any kind. NAGIPORT_BASE_URL exists purely as a
// development/testing override; the CLI always prints the base URL it
// is about to use so an override is never silent.

export const DEFAULT_BASE_URL = 'https://api.nagiport.com/v1';
export const PROVIDER_ID = 'nagiport';
export const CONSOLE_URL = 'https://app.nagiport.com';
export const FREE_MODEL_ID = 'qwen4-35b-a3b-uncensored-free';

export function baseUrl(env = process.env) {
  const override = env.NAGIPORT_BASE_URL;
  if (typeof override === 'string' && override.trim() !== '') {
    return override.replace(/\/+$/, '');
  }
  return DEFAULT_BASE_URL;
}

// Static fallback list: the model IDs that exist on the gateway.
// Used when /v1/models cannot be fetched (offline, older gateway, ...).
// Mirrors the live gateway lineup as of 2026-12-16 (10 models).
export const FALLBACK_MODELS = [
  { id: 'deepseek-v4.1-flash-fast', name: 'DeepSeek V4.1 Flash Fast' },
  { id: 'deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash 1214' },
  { id: 'deepseek-v4.1-flash-abliterated', name: 'DeepSeek V4.1 Flash 1214 Abliterated' },
  { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro' },
  { id: 'qwen3.8-27b-abliterated', name: 'Qwen3.8 27B Abliterated' },
  { id: 'glm-5.3-flash-abliterated', name: 'GLM 5.3 Flash Abliterated' },
  { id: 'minimax-m3.1-flash', name: 'MiniMax M3.1 Flash' },
  { id: 'glm-5.3-flash-uncensored', name: 'GLM 5.3 Flash Uncensored' },
  { id: 'qwen4-35b-a3b-uncensored', name: 'Qwen4 35B-A3B Uncensored' },
  { id: 'qwen4-35b-a3b-uncensored-free', name: 'Qwen4 35B-A3B Uncensored (Free)' },
  { id: 'muse-ember-1.1', name: 'Muse Ember 1.1' },
  { id: 'kimi-k3.2-flash', name: 'Kimi K3.2 Flash' },
  { id: 'glm-5.4-abliterated', name: 'GLM 5.4 Abliterated' },
  { id: 'glm-5.4', name: 'GLM 5.4' },
  { id: 'mistral-5-nano', name: 'Mistral 5 Nano' },
  { id: 'mistral-5-nano-abliterated', name: 'Mistral 5 Nano Abliterated' },
  { id: 'mistral-5-flash', name: 'Mistral 5 Flash' },
];

const DISPLAY_NAMES = new Map(FALLBACK_MODELS.map((m) => [m.id, m.name]));

export function displayNameFor(id) {
  return DISPLAY_NAMES.get(id) ?? id;
}

// Effective admission limits enforced by the gateway, mirrored from
// the production metering configuration (verified 2026-12-16).
// `context` is the gateway's combined ceiling (estimated input +
// requested output), `output` is the per-request output cap.
// Writing these into the OpenCode model definitions lets OpenCode
// compact context before a session runs into the gateway ceiling
// instead of failing mid-request.
// Note: the free model's ceiling rises to 524,288 for customers with
// an active paid plan; the standard 262,144 is written here because
// the tool cannot know the user's plan.
export const MODEL_LIMITS = {
  'deepseek-v4.1-flash-fast': { context: 1_048_576, output: 65_536 },
  'deepseek-v4.1-flash-1214': { context: 900_000, output: 65_536 },
  'deepseek-v4.1-flash-abliterated': { context: 1_048_576, output: 131_072 },
  'kimi-k3.1-pro': { context: 1_048_576, output: 65_536 },
  'qwen3.8-27b-abliterated': { context: 296_960, output: 65_536 },
  'glm-5.3-flash-abliterated': { context: 1_048_576, output: 131_072 },
  'minimax-m3.1-flash': { context: 1_048_576, output: 65_536 },
  'glm-5.3-flash-uncensored': { context: 262_144, output: 65_536 },
  'qwen4-35b-a3b-uncensored': { context: 524_288, output: 65_536 },
  'qwen4-35b-a3b-uncensored-free': { context: 262_144, output: 65_536 },
  'muse-ember-1.1': { context: 1_048_576, output: 131_072 },
  'kimi-k3.2-flash': { context: 950_000, output: 32_000 },
  'glm-5.4-abliterated': { context: 1_048_576, output: 131_072 },
  'glm-5.4': { context: 1_048_576, output: 131_072 },
  'mistral-5-nano': { context: 1_048_576, output: 131_072 },
  'mistral-5-nano-abliterated': { context: 1_048_576, output: 131_072 },
  'mistral-5-flash': { context: 1_048_576, output: 131_072 },
};

export function limitFor(id) {
  return MODEL_LIMITS[id] ?? null;
}

// Fetch the live model list from the gateway with the user's key.
// Returns { ok: true, models: [{id, name}] } or
//         { ok: false, status?: number, reason: string }.
export async function fetchModels(apiKey, { base = baseUrl(), fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${base}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: ctrl.signal,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, reason: `HTTP ${res.status}` };
    }
    const body = await res.json();
    const ids = Array.isArray(body?.data)
      ? body.data.map((m) => m?.id).filter((id) => typeof id === 'string' && id !== '')
      : [];
    if (ids.length === 0) {
      return { ok: false, reason: 'empty model list' };
    }
    return { ok: true, models: ids.map((id) => ({ id, name: displayNameFor(id) })) };
  } catch (err) {
    return { ok: false, reason: err?.name === 'AbortError' ? 'timeout' : 'network error' };
  } finally {
    clearTimeout(timer);
  }
}

// Build the OpenCode provider block for Nagiport.
// The API key is stored in the provider's `options.apiKey`, which is
// OpenCode's standard documented field for provider credentials.
// Known models also get a `limit` block (context/output) so OpenCode
// can manage context against the gateway's real ceilings.
export function buildProviderDefinition({ apiKey, models }) {
  const modelMap = {};
  for (const m of models) {
    const entry = { name: m.name };
    const limit = limitFor(m.id);
    if (limit) {
      entry.limit = { context: limit.context, output: limit.output };
    }
    modelMap[m.id] = entry;
  }
  return {
    npm: '@ai-sdk/openai-compatible',
    name: 'Nagiport',
    options: {
      baseURL: baseUrl(),
      apiKey,
    },
    models: modelMap,
  };
}
