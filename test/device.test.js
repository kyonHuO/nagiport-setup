import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  deviceBase,
  findExistingKey,
  openBrowser,
  pollForApiKey,
  requestDeviceCode,
} from '../src/device.js';

const BASE = 'https://api.nagiport.com/v1';
const SAMPLE_KEY = 'ngp_' + 'TESTKEY0123456789abcdefghij';

function jsonResponse(status, body) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}

test('deviceBase strips the trailing /v1', () => {
  assert.equal(deviceBase('https://api.nagiport.com/v1'), 'https://api.nagiport.com');
  assert.equal(deviceBase('http://127.0.0.1:8000/v1'), 'http://127.0.0.1:8000');
});

test('requestDeviceCode posts to /device/code and maps the response', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(200, {
      device_code: 'secret-device-code',
      user_code: 'ABCD-2345',
      verification_url: 'https://app.nagiport.com/account/device',
      verification_url_complete: 'https://app.nagiport.com/account/device?code=ABCD-2345',
      expires_in: 600,
      interval: 5,
    });
  };
  const result = await requestDeviceCode({ base: BASE, fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.deviceCode, 'secret-device-code');
  assert.equal(result.userCode, 'ABCD-2345');
  assert.equal(result.expiresIn, 600);
  assert.equal(result.interval, 5);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.nagiport.com/device/code');
  assert.deepEqual(JSON.parse(calls[0].init.body), { client_name: 'nagiport-setup' });
});

test('requestDeviceCode reports failure without throwing', async () => {
  const fetchImpl = async () => jsonResponse(429, { error: 'rate_limited' });
  const result = await requestDeviceCode({ base: BASE, fetchImpl });
  assert.equal(result.ok, false);
});

test('pollForApiKey waits through pending and returns the key', async () => {
  const responses = [
    jsonResponse(400, { error: 'authorization_pending' }),
    jsonResponse(400, { error: 'authorization_pending' }),
    jsonResponse(200, { api_key: SAMPLE_KEY, key_prefix: SAMPLE_KEY.slice(0, 12) }),
  ];
  const fetchImpl = async () => responses.shift();
  const sleeps = [];
  const result = await pollForApiKey({
    base: BASE,
    deviceCode: 'dc',
    intervalSec: 5,
    expiresInSec: 600,
    fetchImpl,
    sleep: async (s) => sleeps.push(s),
    now: () => 0,
  });
  assert.equal(result.ok, true);
  assert.equal(result.apiKey, SAMPLE_KEY);
  assert.deepEqual(sleeps, [5, 5]);
});

test('pollForApiKey backs off on slow_down', async () => {
  const responses = [
    jsonResponse(400, { error: 'slow_down' }),
    jsonResponse(200, { api_key: SAMPLE_KEY, key_prefix: SAMPLE_KEY.slice(0, 12) }),
  ];
  const fetchImpl = async () => responses.shift();
  const sleeps = [];
  const result = await pollForApiKey({
    base: BASE,
    deviceCode: 'dc',
    intervalSec: 5,
    expiresInSec: 600,
    fetchImpl,
    sleep: async (s) => sleeps.push(s),
    now: () => 0,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(sleeps, [10]);
});

test('pollForApiKey maps denied and expired', async () => {
  const denied = await pollForApiKey({
    base: BASE,
    deviceCode: 'dc',
    fetchImpl: async () => jsonResponse(400, { error: 'access_denied' }),
    sleep: async () => {},
    now: () => 0,
  });
  assert.deepEqual(denied, { ok: false, reason: 'denied' });
  const expired = await pollForApiKey({
    base: BASE,
    deviceCode: 'dc',
    fetchImpl: async () => jsonResponse(400, { error: 'expired_token' }),
    sleep: async () => {},
    now: () => 0,
  });
  assert.deepEqual(expired, { ok: false, reason: 'expired' });
});

test('pollForApiKey tolerates network errors and times out at the deadline', async () => {
  let clock = 0;
  const result = await pollForApiKey({
    base: BASE,
    deviceCode: 'dc',
    intervalSec: 5,
    expiresInSec: 12,
    fetchImpl: async () => {
      throw new Error('connection reset');
    },
    sleep: async (s) => {
      clock += s * 1000;
    },
    now: () => clock,
  });
  assert.deepEqual(result, { ok: false, reason: 'timeout' });
});

test('openBrowser picks the platform opener and never throws', () => {
  const spawned = [];
  const spawnImpl = (command, args) => {
    spawned.push([command, args]);
    return { on: () => {}, unref: () => {} };
  };
  assert.equal(openBrowser('https://example.invalid/x', { platform: 'win32', spawnImpl }), true);
  assert.equal(openBrowser('https://example.invalid/x', { platform: 'darwin', spawnImpl }), true);
  assert.equal(openBrowser('https://example.invalid/x', { platform: 'linux', spawnImpl }), true);
  assert.deepEqual(spawned, [
    ['cmd', ['/c', 'start', '""', 'https://example.invalid/x']],
    ['open', ['https://example.invalid/x']],
    ['xdg-open', ['https://example.invalid/x']],
  ]);
  assert.equal(
    openBrowser('https://example.invalid/x', {
      platform: 'linux',
      spawnImpl: () => {
        throw new Error('no xdg-open');
      },
    }),
    false,
  );
});

test('findExistingKey reads the OpenCode provider key', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ngp-device-'));
  try {
    const configDir = path.join(home, '.config', 'opencode');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'opencode.json'),
      JSON.stringify({ provider: { nagiport: { options: { apiKey: SAMPLE_KEY } } } }),
    );
    assert.equal(findExistingKey('opencode', { env: {}, homedir: home }), SAMPLE_KEY);
    // An env-reference placeholder is not a stored key.
    fs.writeFileSync(
      path.join(configDir, 'opencode.json'),
      JSON.stringify({ provider: { nagiport: { options: { apiKey: '{env:NAGIPORT_API_KEY}' } } } }),
    );
    assert.equal(findExistingKey('opencode', { env: {}, homedir: home }), null);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('findExistingKey scans text configs and skips zed', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ngp-device-'));
  try {
    fs.writeFileSync(path.join(home, '.aider.conf.yml'), `openai-api-key: ${SAMPLE_KEY}\n`);
    assert.equal(findExistingKey('aider', { env: {}, homedir: home }), SAMPLE_KEY);
    assert.equal(findExistingKey('crush', { env: {}, homedir: home }), null);
    assert.equal(findExistingKey('zed', { env: {}, homedir: home }), null);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
