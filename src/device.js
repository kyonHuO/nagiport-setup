// Device-flow login (RFC 8628 style) against the Nagiport gateway,
// plus discovery of a previously stored key in a client's config.
//
// Flow: POST /device/code -> the user approves in the browser on
// app.nagiport.com -> POST /device/token polling returns a freshly
// issued API key exactly once. The device endpoints live on the API
// origin (the gateway serves them next to /v1), so the device base
// is the API base with the trailing /v1 removed.
//
// The API key is only ever sent to / received from the configured
// Nagiport origin. No telemetry.

import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { loadConfig } from './config.js';
import { resolveConfigPath } from './paths.js';
import {
  aiderConfPath,
  continueConfigPath,
  crushConfigPath,
  gooseSecretsPath,
  hermesEnvPath,
} from './clients.js';

export const CLIENT_NAME = 'nagiport-setup';

// The gateway base ends in /v1; device endpoints hang off the origin.
export function deviceBase(base) {
  return base.replace(/\/v1\/?$/, '');
}

async function postJson(fetchImpl, url, body, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    let parsed = null;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
    return { status: res.status, body: parsed };
  } finally {
    clearTimeout(timer);
  }
}

// Ask the gateway for a device + user code pair.
// Returns { ok: true, deviceCode, userCode, verificationUrlComplete,
//           expiresIn, interval } or { ok: false, reason }.
export async function requestDeviceCode({ base, fetchImpl = fetch, clientName = CLIENT_NAME } = {}) {
  try {
    const { status, body } = await postJson(fetchImpl, `${deviceBase(base)}/device/code`, {
      client_name: clientName,
    });
    if (status !== 200 || !body?.device_code || !body?.user_code) {
      return { ok: false, reason: `HTTP ${status}` };
    }
    return {
      ok: true,
      deviceCode: body.device_code,
      userCode: body.user_code,
      verificationUrl: body.verification_url,
      verificationUrlComplete: body.verification_url_complete,
      expiresIn: typeof body.expires_in === 'number' ? body.expires_in : 600,
      interval: typeof body.interval === 'number' ? body.interval : 5,
    };
  } catch {
    return { ok: false, reason: 'network error' };
  }
}

const sleepDefault = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

// Poll /device/token until the user approves, denies, the code
// expires, or the deadline passes. Transient network errors and
// rate limiting are tolerated until the deadline.
// Returns { ok: true, apiKey, keyPrefix } or
//         { ok: false, reason: 'denied' | 'expired' | 'timeout' | 'unexpected', status? }.
export async function pollForApiKey({
  base,
  deviceCode,
  intervalSec = 5,
  expiresInSec = 600,
  fetchImpl = fetch,
  sleep = sleepDefault,
  now = () => Date.now(),
  onPending = null,
} = {}) {
  const deadline = now() + expiresInSec * 1000;
  let interval = Math.max(1, intervalSec);
  for (;;) {
    let outcome = null;
    try {
      const { status, body } = await postJson(fetchImpl, `${deviceBase(base)}/device/token`, {
        device_code: deviceCode,
      });
      if (status === 200 && typeof body?.api_key === 'string' && body.api_key !== '') {
        return { ok: true, apiKey: body.api_key, keyPrefix: body.key_prefix ?? '' };
      }
      const error = body?.error;
      if (error === 'authorization_pending') {
        outcome = 'pending';
      } else if (error === 'slow_down') {
        interval += 5;
        outcome = 'pending';
      } else if (error === 'access_denied') {
        return { ok: false, reason: 'denied' };
      } else if (error === 'expired_token') {
        return { ok: false, reason: 'expired' };
      } else if (error === 'rate_limited') {
        outcome = 'pending';
      } else {
        return { ok: false, reason: 'unexpected', status };
      }
    } catch {
      outcome = 'pending'; // transient network error: keep waiting
    }
    if (onPending) onPending();
    if (now() + interval * 1000 > deadline) {
      return { ok: false, reason: 'timeout' };
    }
    await sleep(interval);
  }
}

// Best-effort browser open. Returns true when the opener process was
// spawned; the caller prints the URL either way, so a failure here
// never blocks the flow.
export function openBrowser(url, { platform = process.platform, spawnImpl = spawn } = {}) {
  try {
    let command;
    let args;
    if (platform === 'win32') {
      command = 'cmd';
      args = ['/c', 'start', '""', url];
    } else if (platform === 'darwin') {
      command = 'open';
      args = [url];
    } else {
      command = 'xdg-open';
      args = [url];
    }
    const child = spawnImpl(command, args, { detached: true, stdio: 'ignore' });
    if (child && typeof child.on === 'function') child.on('error', () => {});
    if (child && typeof child.unref === 'function') child.unref();
    return true;
  } catch {
    return false;
  }
}

const KEY_PATTERN = /ngp_[A-Za-z0-9_-]{20,}/;

function readTextOrNull(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function keyInText(text) {
  if (!text) return null;
  const match = text.match(KEY_PATTERN);
  return match ? match[0] : null;
}

// Find an API key this tool (or the user) previously stored in the
// chosen client's own config, so a re-run can validate and reuse it
// instead of logging in again. Zed never stores the key (env var /
// keychain only), so it always returns null there.
export function findExistingKey(clientId, opts = {}) {
  try {
    switch (clientId) {
      case 'opencode': {
        const { config } = loadConfig(resolveConfigPath(opts));
        const apiKey = config?.provider?.nagiport?.options?.apiKey;
        return typeof apiKey === 'string' && KEY_PATTERN.test(apiKey) ? apiKey : null;
      }
      case 'crush':
        return keyInText(readTextOrNull(crushConfigPath(opts)));
      case 'continue':
        return keyInText(readTextOrNull(continueConfigPath(opts)));
      case 'goose':
        return keyInText(readTextOrNull(gooseSecretsPath(opts)));
      case 'aider':
        return keyInText(readTextOrNull(aiderConfPath(opts)));
      case 'hermes':
        return keyInText(readTextOrNull(hermesEnvPath(opts)));
      default:
        return null;
    }
  } catch {
    return null;
  }
}
