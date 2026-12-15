import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  hasNagiport,
  loadConfig,
  mergeProvider,
  parseConfigText,
  writeConfig,
} from '../src/config.js';
import { buildProviderDefinition, FALLBACK_MODELS } from '../src/models.js';

const definition = buildProviderDefinition({ apiKey: 'ngp_test_key', models: FALLBACK_MODELS });

test('parse plain JSON', () => {
  assert.deepEqual(parseConfigText('{"a": 1}'), { a: 1 });
  assert.deepEqual(parseConfigText(''), {});
  assert.deepEqual(parseConfigText('   \n'), {});
});

test('parse JSONC with comments and trailing commas', () => {
  const text = `{
    // a comment with a "quote" and a fake // marker
    "provider": {
      "openrouter": { "options": { "baseURL": "https://example.com/v1" } }, /* block */
    },
    "theme": "opencode",
  }`;
  const parsed = parseConfigText(text);
  assert.equal(parsed.theme, 'opencode');
  assert.equal(parsed.provider.openrouter.options.baseURL, 'https://example.com/v1');
});

test('parse errors are reported, not swallowed', () => {
  assert.throws(() => parseConfigText('{not json'), /解釈できません/);
});

test('merge adds nagiport and preserves everything else', () => {
  const before = {
    $schema: 'https://opencode.ai/config.json',
    theme: 'opencode',
    model: 'openrouter/some-model',
    provider: {
      openrouter: { npm: '@ai-sdk/openai-compatible', options: { baseURL: 'https://example.com/v1' } },
    },
    permission: { edit: 'ask' },
  };
  const merged = mergeProvider(before, definition);
  assert.equal(merged.provider.nagiport.options.baseURL, 'https://api.nagiport.com/v1');
  assert.equal(merged.provider.nagiport.options.apiKey, 'ngp_test_key');
  assert.deepEqual(merged.provider.openrouter, before.provider.openrouter);
  assert.equal(merged.theme, 'opencode');
  assert.equal(merged.model, 'openrouter/some-model');
  assert.deepEqual(merged.permission, { edit: 'ask' });
  // input not mutated
  assert.equal(before.provider.nagiport, undefined);
});

test('merge is idempotent and updates the key', () => {
  const once = mergeProvider({ provider: { openrouter: {} } }, definition);
  const twice = mergeProvider(
    once,
    buildProviderDefinition({ apiKey: 'ngp_new_key', models: FALLBACK_MODELS }),
  );
  assert.equal(twice.provider.nagiport.options.apiKey, 'ngp_new_key');
  assert.deepEqual(Object.keys(twice.provider).sort(), ['nagiport', 'openrouter']);
  assert.equal(hasNagiport(twice), true);
  assert.equal(hasNagiport(once), true);
  assert.equal(hasNagiport({}), false);
});

test('writeConfig preserves an existing file mode; new files get 0600', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nagiport-setup-test-'));
  const file = path.join(dir, 'opencode.json');

  writeConfig(file, { a: 1 }, { existingMode: null });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  fs.chmodSync(file, 0o640);
  const loaded = loadConfig(file);
  assert.equal(loaded.mode, 0o640);
  writeConfig(file, { a: 2 }, { existingMode: loaded.mode });
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 2 });

  fs.rmSync(dir, { recursive: true, force: true });
});

test('loadConfig on a missing file', () => {
  const loaded = loadConfig(path.join(os.tmpdir(), 'nagiport-setup-definitely-missing.json'));
  assert.equal(loaded.exists, false);
  assert.deepEqual(loaded.config, {});
  assert.equal(loaded.mode, null);
});
