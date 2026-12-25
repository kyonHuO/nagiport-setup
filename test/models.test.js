import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProviderDefinition, FALLBACK_MODELS, limitFor } from '../src/models.js';

test('fallback list mirrors the live gateway lineup (17 models)', () => {
  const ids = FALLBACK_MODELS.map((m) => m.id);
  assert.equal(ids.length, 17);
  assert.ok(ids.includes('deepseek-v4.1-flash-1214'));
  assert.ok(ids.includes('deepseek-v4.1-flash-abliterated'));
  assert.ok(ids.includes('qwen4-35b-a3b-uncensored-free'));
  // Wired into the gateway on 2026-12-16 (previously site-listed only).
  assert.ok(ids.includes('minimax-m3.1-flash'));
  assert.ok(ids.includes('glm-5.3-flash-uncensored'));
  // Wired into the gateway on 2026-12-25.
  assert.ok(ids.includes('kimi-k3.2-flash'));
  assert.ok(ids.includes('glm-5.4-abliterated'));
  assert.ok(ids.includes('glm-5.4'));
  assert.ok(ids.includes('mistral-5-nano'));
  assert.ok(ids.includes('mistral-5-nano-abliterated'));
  assert.ok(ids.includes('mistral-5-flash'));
});

test('every fallback model has a known limit', () => {
  for (const m of FALLBACK_MODELS) {
    const limit = limitFor(m.id);
    assert.ok(limit, `missing limit for ${m.id}`);
    assert.ok(Number.isInteger(limit.context) && limit.context > 0);
    assert.ok(Number.isInteger(limit.output) && limit.output > 0);
  }
});

test('GLM-5.4 limits follow the official Z.ai figures', () => {
  assert.deepEqual(limitFor('glm-5.4-abliterated'), { context: 1_048_576, output: 131_072 });
  assert.deepEqual(limitFor('glm-5.4'), { context: 1_048_576, output: 131_072 });
});

test('Mistral 5 limits follow the gateway metering configuration', () => {
  assert.deepEqual(limitFor('mistral-5-nano'), { context: 1_048_576, output: 131_072 });
  assert.deepEqual(limitFor('mistral-5-nano-abliterated'), { context: 1_048_576, output: 131_072 });
  assert.deepEqual(limitFor('mistral-5-flash'), { context: 1_048_576, output: 131_072 });
});

test('free model limit is the standard 262,144 combined ceiling', () => {
  assert.deepEqual(limitFor('qwen4-35b-a3b-uncensored-free'), { context: 262_144, output: 65_536 });
});

test('provider definition carries limit blocks for known models only', () => {
  const def = buildProviderDefinition({
    apiKey: 'ngp_test_key',
    models: [...FALLBACK_MODELS, { id: 'future-model-x', name: 'Future Model X' }],
  });
  assert.deepEqual(def.models['qwen4-35b-a3b-uncensored-free'].limit, {
    context: 262_144,
    output: 65_536,
  });
  assert.deepEqual(def.models['deepseek-v4.1-flash-1214'].limit, {
    context: 900_000,
    output: 65_536,
  });
  assert.equal(def.models['future-model-x'].limit, undefined);
  assert.equal(def.models['future-model-x'].name, 'Future Model X');
});
