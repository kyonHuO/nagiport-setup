// Post-setup connectivity check against the Nagiport gateway.
//
// Stage 1: GET  /v1/models            (authentication + reachability)
// Stage 2: POST /v1/chat/completions  (free model, minimal request)
//
// The result classifies failures so the CLI can tell the user what to
// do next:
//   'auth'    -> the key was rejected (401/403)
//   'quota'   -> balance / plan quota / rate limit (402/429)
//   'network' -> the gateway could not be reached at all
//   'upstream'-> the gateway answered with an unexpected status

import { FREE_MODEL_ID, baseUrl } from './models.js';

function classifyHttp(status) {
  if (status === 401 || status === 403) return 'auth';
  if (status === 402 || status === 429) return 'quota';
  return 'upstream';
}

async function request(fetchImpl, url, init, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    return { res };
  } catch (err) {
    return { error: err };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkConnection(
  apiKey,
  { base = baseUrl(), fetchImpl = fetch, timeoutMs = 20000 } = {},
) {
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };

  const modelsResult = await request(
    fetchImpl,
    `${base}/models`,
    { headers: { Authorization: `Bearer ${apiKey}` } },
    timeoutMs,
  );
  if (modelsResult.error) {
    return { ok: false, stage: 'network', at: 'models', reason: modelsResult.error.message };
  }
  if (!modelsResult.res.ok) {
    return {
      ok: false,
      stage: classifyHttp(modelsResult.res.status),
      at: 'models',
      status: modelsResult.res.status,
    };
  }

  const chatResult = await request(
    fetchImpl,
    `${base}/chat/completions`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: FREE_MODEL_ID,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 8,
        stream: false,
      }),
    },
    timeoutMs,
  );
  if (chatResult.error) {
    return { ok: false, stage: 'network', at: 'chat', reason: chatResult.error.message };
  }
  if (!chatResult.res.ok) {
    return {
      ok: false,
      stage: classifyHttp(chatResult.res.status),
      at: 'chat',
      status: chatResult.res.status,
    };
  }

  return { ok: true, stage: 'done' };
}
