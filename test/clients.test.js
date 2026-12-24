import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildAiderMetadata,
  buildContinueEntries,
  buildCrushProvider,
  buildGooseProvider,
  buildHermesProviderLines,
  buildZedProvider,
  hermesConfigPath,
  hermesEnvPath,
  mergeAiderConf,
  mergeContinueYaml,
  mergeHermesEnv,
  mergeHermesYaml,
  mergeSecretsYaml,
  setupAider,
  setupContinue,
  setupCrush,
  setupGoose,
  setupHermes,
  setupZed,
} from '../src/clients.js';
import { FALLBACK_MODELS } from '../src/models.js';

const BASE = 'https://api.nagiport.com/v1';
const KEY = 'ngp_test_key';
const args = { apiKey: KEY, models: FALLBACK_MODELS, base: BASE };

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nagiport-setup-clients-'));
}

// ------------------------------------------------------------- Crush

test('crush provider definition matches the documented shape', () => {
  const def = buildCrushProvider(args);
  assert.equal(def.type, 'openai-compat');
  assert.equal(def.base_url, BASE);
  assert.equal(def.api_key, KEY);
  assert.equal(def.models.length, 11);
  const free = def.models.find((m) => m.id === 'qwen4-35b-a3b-uncensored-free');
  assert.equal(free.context_window, 262_144);
  assert.equal(free.default_max_tokens, 65_536);
});

test('crush setup writes crush.json, preserves other providers, is idempotent', () => {
  const home = tmpHome();
  const o = { ...args, env: {}, homedir: home, platform: 'linux' };
  const file = path.join(home, '.config', 'crush', 'crush.json');

  const first = setupCrush(o);
  assert.equal(first.updating, false);
  let written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(written.$schema, 'https://charm.land/crush.json');
  assert.equal(written.providers.nagiport.type, 'openai-compat');

  // Pre-existing other provider must survive a re-run.
  written.providers.other = { type: 'openai-compat', base_url: 'https://example.com/v1' };
  fs.writeFileSync(file, JSON.stringify(written));
  const second = setupCrush({ ...o, apiKey: 'ngp_new_key' });
  assert.equal(second.updating, true);
  assert.ok(second.files[0].backup && fs.existsSync(second.files[0].backup));
  written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(written.providers.nagiport.api_key, 'ngp_new_key');
  assert.equal(written.providers.other.base_url, 'https://example.com/v1');
  fs.rmSync(home, { recursive: true, force: true });
});

// ---------------------------------------------------------- Continue

test('continue entries carry provider, apiBase, key, roles and limits', () => {
  const lines = buildContinueEntries(args);
  const text = lines.join('\n');
  assert.ok(text.includes('- name: "Nagiport Qwen4 35B-A3B Uncensored (Free)"'));
  assert.ok(text.includes('provider: openai'));
  assert.ok(text.includes(`apiBase: ${BASE}`));
  assert.ok(text.includes(`apiKey: "${KEY}"`));
  assert.ok(text.includes('roles: [chat, edit, apply]'));
  assert.ok(text.includes('contextLength: 262144'));
  assert.equal(lines.filter((l) => l.includes('apiBase:')).length, 11);
});

test('continue merge: fresh file is a complete schema v1 config', () => {
  const merged = mergeContinueYaml('', args);
  assert.ok(merged.startsWith('name: Local Config\nversion: 1.0.0\nschema: v1\nmodels:\n'));
  assert.equal(merged.split(`apiBase: ${BASE}`).length - 1, 11);
});

test('continue merge: replaces our entries, keeps foreign models and sections', () => {
  const existing = [
    'name: My Config',
    'version: 1.0.0',
    'schema: v1',
    'models:',
    '  - name: GPT',
    '    provider: openai',
    '    model: gpt-5',
    '    apiKey: sk-other',
    '  - name: "Nagiport Old"',
    '    provider: openai',
    '    model: old-model',
    `    apiBase: ${BASE}`,
    '    apiKey: "ngp_old_key"',
    'context:',
    '  - provider: code',
    '',
  ].join('\n');
  const merged = mergeContinueYaml(existing, args);
  assert.ok(merged.includes('model: gpt-5'), 'foreign model kept');
  assert.ok(!merged.includes('old-model'), 'stale nagiport entry removed');
  assert.ok(!merged.includes('ngp_old_key'), 'old key gone');
  assert.ok(merged.includes('context:'), 'later section kept');
  assert.equal(merged.split(`apiBase: ${BASE}`).length - 1, 11);
  // Idempotent: merging again must not duplicate entries.
  const twice = mergeContinueYaml(merged, args);
  assert.equal(twice.split(`apiBase: ${BASE}`).length - 1, 11);
  assert.ok(twice.includes('model: gpt-5'));
});

test('continue merge: models: [] and missing models key', () => {
  const empty = mergeContinueYaml('name: X\nversion: 1.0.0\nschema: v1\nmodels: []\n', args);
  assert.ok(empty.includes('models:\n'));
  assert.equal(empty.split(`apiBase: ${BASE}`).length - 1, 11);

  const noModels = mergeContinueYaml('name: X\nversion: 1.0.0\nschema: v1\n', args);
  assert.ok(noModels.includes('\nmodels:\n'));
  assert.equal(noModels.split(`apiBase: ${BASE}`).length - 1, 11);
});

test('continue merge: one-line flow models is refused, not corrupted', () => {
  assert.throws(
    () => mergeContinueYaml('name: X\nmodels: [{name: a}]\n', args),
    /自動編集できません/,
  );
});

test('continue setup writes config.yaml under ~/.continue with a backup on re-run', () => {
  const home = tmpHome();
  const o = { ...args, env: {}, homedir: home, platform: 'linux' };
  const file = path.join(home, '.continue', 'config.yaml');
  setupContinue(o);
  assert.ok(fs.existsSync(file));
  const second = setupContinue(o);
  assert.equal(second.updating, true);
  assert.ok(second.files[0].backup && fs.existsSync(second.files[0].backup));
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.split(`apiBase: ${BASE}`).length - 1, 11);
  fs.rmSync(home, { recursive: true, force: true });
});

// ------------------------------------------------------------- Goose

test('goose provider file matches the documented custom-provider shape', () => {
  const def = buildGooseProvider({ models: FALLBACK_MODELS, base: BASE });
  assert.equal(def.name, 'nagiport');
  assert.equal(def.engine, 'openai');
  assert.equal(def.api_key_env, 'NAGIPORT_API_KEY');
  assert.equal(def.base_url, `${BASE}/chat/completions`);
  assert.equal(def.models.length, 11);
  assert.equal(def.models.find((m) => m.name === 'minimax-m3.1-flash').context_limit, 1_048_576);
});

test('goose secrets.yaml merge creates, preserves and replaces', () => {
  const created = mergeSecretsYaml('', KEY);
  assert.ok(created.includes(`NAGIPORT_API_KEY: "${KEY}"`));
  const preserved = mergeSecretsYaml('OPENAI_API_KEY: "sk-x"\n', KEY);
  assert.ok(preserved.includes('OPENAI_API_KEY: "sk-x"'));
  assert.ok(preserved.includes(`NAGIPORT_API_KEY: "${KEY}"`));
  const replaced = mergeSecretsYaml(preserved, 'ngp_new_key');
  assert.ok(replaced.includes('NAGIPORT_API_KEY: "ngp_new_key"'));
  assert.ok(!replaced.includes(`"${KEY}"`));
});

test('goose setup writes provider json and secrets.yaml', () => {
  const home = tmpHome();
  const o = { ...args, env: {}, homedir: home, platform: 'linux' };
  const result = setupGoose(o);
  const providerFile = path.join(home, '.config', 'goose', 'custom_providers', 'nagiport.json');
  const secretsFile = path.join(home, '.config', 'goose', 'secrets.yaml');
  assert.deepEqual(result.files.map((f) => f.path), [providerFile, secretsFile]);
  const provider = JSON.parse(fs.readFileSync(providerFile, 'utf8'));
  assert.equal(provider.engine, 'openai');
  assert.ok(fs.readFileSync(secretsFile, 'utf8').includes(`NAGIPORT_API_KEY: "${KEY}"`));
  assert.equal(fs.statSync(secretsFile).mode & 0o777, 0o600);
  fs.rmSync(home, { recursive: true, force: true });
});

// ---------------------------------------------------------------- Zed

test('zed provider block uses api_url and available_models with limits', () => {
  const def = buildZedProvider({ models: FALLBACK_MODELS, base: BASE });
  assert.equal(def.api_url, BASE);
  assert.equal(def.available_models.length, 11);
  const free = def.available_models.find((m) => m.name === 'qwen4-35b-a3b-uncensored-free');
  assert.equal(free.max_tokens, 262_144);
  assert.equal(free.max_output_tokens, 65_536);
});

test('zed setup merges into settings.json and preserves other settings', () => {
  const home = tmpHome();
  const file = path.join(home, '.config', 'zed', 'settings.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ theme: 'One Dark', language_models: { openai: { api_url: 'x' } } }));
  const o = { ...args, env: {}, homedir: home, platform: 'linux' };
  const result = setupZed(o);
  assert.equal(result.updating, false);
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(written.theme, 'One Dark');
  assert.equal(written.language_models.openai.api_url, 'x');
  assert.equal(written.language_models.openai_compatible.nagiport.api_url, BASE);
  fs.rmSync(home, { recursive: true, force: true });
});

// -------------------------------------------------------------- Aider

test('aider conf merge creates the four keys and preserves other lines', () => {
  const created = mergeAiderConf('', args);
  assert.ok(created.includes(`openai-api-base: ${BASE}`));
  assert.ok(created.includes(`openai-api-key: "${KEY}"`));
  assert.ok(created.includes('model: openai/qwen4-35b-a3b-uncensored-free'));
  assert.ok(created.includes('weak-model: openai/qwen4-35b-a3b-uncensored-free'));

  const existing = '# my settings\nopenai-api-base: https://old.example/v1\nmap-tokens: 2048\n';
  const merged = mergeAiderConf(existing, args);
  assert.ok(merged.includes('# my settings'));
  assert.ok(merged.includes('map-tokens: 2048'));
  assert.ok(merged.includes(`openai-api-base: ${BASE}`));
  assert.ok(!merged.includes('old.example'));
  assert.equal(merged.match(/^openai-api-base:/gm).length, 1);
  // Idempotent.
  const twice = mergeAiderConf(merged, args);
  assert.equal(twice.match(/^openai-api-key:/gm).length, 1);
});

test('aider metadata reserves output room inside the combined ceiling', () => {
  const meta = buildAiderMetadata(FALLBACK_MODELS);
  assert.deepEqual(meta['openai/qwen4-35b-a3b-uncensored-free'], {
    max_input_tokens: 262_144 - 65_536,
    max_output_tokens: 65_536,
    litellm_provider: 'openai',
    mode: 'chat',
  });
  assert.equal(Object.keys(meta).length, 11);
});

test('aider setup writes conf and metadata in the home directory', () => {
  const home = tmpHome();
  const o = { ...args, env: {}, homedir: home, platform: 'linux' };
  setupAider(o);
  const conf = fs.readFileSync(path.join(home, '.aider.conf.yml'), 'utf8');
  assert.ok(conf.includes(`openai-api-key: "${KEY}"`));
  const meta = JSON.parse(fs.readFileSync(path.join(home, '.aider.model.metadata.json'), 'utf8'));
  assert.equal(Object.keys(meta).length, 11);
  fs.rmSync(home, { recursive: true, force: true });
});

// -------------------------------------------------------------- Hermes

test('hermes paths honour HERMES_HOME, platform defaults and LOCALAPPDATA', () => {
  assert.equal(
    hermesConfigPath({ env: { HERMES_HOME: '/custom/hermes' }, homedir: '/home/x', platform: 'linux' }),
    '/custom/hermes/config.yaml',
  );
  assert.equal(
    hermesEnvPath({ env: {}, homedir: '/home/x', platform: 'linux' }),
    '/home/x/.hermes/.env',
  );
  assert.equal(
    hermesConfigPath({ env: { LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }, homedir: 'C:\\Users\\x', platform: 'win32' }),
    'C:\\Users\\x\\AppData\\Local\\hermes\\config.yaml',
  );
});

test('hermes provider lines carry api, key_env, transport and 11 models with limits', () => {
  const text = buildHermesProviderLines(args).join('\n');
  assert.ok(text.includes('nagiport:'));
  assert.ok(text.includes(`api: ${BASE}`));
  assert.ok(text.includes('key_env: NAGIPORT_API_KEY'));
  assert.ok(text.includes('transport: chat_completions'));
  assert.ok(text.includes('default_model: qwen4-35b-a3b-uncensored-free'));
  assert.equal(text.split('context_length:').length - 1, 11);
  assert.ok(text.includes('context_length: 262144'));
  // The key itself must never land in config.yaml material.
  assert.ok(!text.includes(KEY));
});

test('hermes merge: fresh file points model at the provider and registers it', () => {
  const merged = mergeHermesYaml('', args);
  assert.ok(merged.includes('model:\n  provider: custom:nagiport\n  default: qwen4-35b-a3b-uncensored-free'));
  assert.ok(merged.includes('providers:\n  nagiport:'));
  assert.equal(merged.split(`api: ${BASE}`).length - 1, 1);
});

test('hermes merge: preserves other providers and sections, replaces ours, idempotent', () => {
  const existing = [
    'model:',
    '  provider: openrouter',
    '  default: some/model',
    '  context_length: 128000',
    'providers:',
    '  local:',
    '    api: http://localhost:8080/v1',
    '  nagiport:',
    `    api: ${BASE}`,
    '    key_env: OLD_KEY',
    'agent:',
    '  reasoning_effort: medium',
    '',
  ].join('\n');
  const merged = mergeHermesYaml(existing, args);
  assert.ok(merged.includes('api: http://localhost:8080/v1'), 'foreign provider kept');
  assert.ok(merged.includes('agent:\n  reasoning_effort: medium'), 'later section kept');
  assert.ok(merged.includes('context_length: 128000'), 'other model keys kept');
  assert.ok(merged.includes('provider: custom:nagiport'), 'model pointed at nagiport');
  assert.ok(merged.includes('default: qwen4-35b-a3b-uncensored-free'), 'default model updated');
  assert.ok(!merged.includes('OLD_KEY'), 'stale entry replaced');
  assert.equal(merged.split(`api: ${BASE}`).length - 1, 1);
  const twice = mergeHermesYaml(merged, args);
  assert.equal(twice.split(`api: ${BASE}`).length - 1, 1);
  assert.equal(twice.split('provider: custom:nagiport').length - 1, 1);
});

test('hermes merge: model: alias key inside the model section is updated in place', () => {
  const merged = mergeHermesYaml('model:\n  model: old-model\n', args);
  assert.ok(merged.includes('model: old-model') === false);
  assert.ok(merged.includes('  model: qwen4-35b-a3b-uncensored-free'));
  assert.ok(merged.includes('  provider: custom:nagiport'));
  assert.ok(!merged.includes('  default:'), 'no duplicate default key added');
});

test('hermes merge: one-line flow sections are refused, not corrupted', () => {
  assert.throws(() => mergeHermesYaml('model: {provider: custom}\n', args), /自動編集できません/);
  assert.throws(() => mergeHermesYaml('providers: [{name: a}]\n', args), /自動編集できません/);
});

test('hermes env merge creates, preserves and replaces in dotenv format', () => {
  const created = mergeHermesEnv('', KEY);
  assert.ok(created.includes(`NAGIPORT_API_KEY=${KEY}`));
  const preserved = mergeHermesEnv('# secrets\nOPENROUTER_API_KEY=sk-or\n', KEY);
  assert.ok(preserved.includes('# secrets'));
  assert.ok(preserved.includes('OPENROUTER_API_KEY=sk-or'));
  assert.ok(preserved.includes(`NAGIPORT_API_KEY=${KEY}`));
  const replaced = mergeHermesEnv(preserved, 'ngp_new_key');
  assert.ok(replaced.includes('NAGIPORT_API_KEY=ngp_new_key'));
  assert.ok(!replaced.includes(KEY));
  assert.equal(replaced.match(/^NAGIPORT_API_KEY=/gm).length, 1);
});

test('hermes setup writes config.yaml and .env, key only in .env', () => {
  const home = tmpHome();
  const o = { ...args, env: {}, homedir: home, platform: 'linux' };
  const result = setupHermes(o);
  const configFile = path.join(home, '.hermes', 'config.yaml');
  const envFile = path.join(home, '.hermes', '.env');
  assert.deepEqual(result.files.map((f) => f.path), [configFile, envFile]);
  assert.equal(result.updating, false);
  const config = fs.readFileSync(configFile, 'utf8');
  assert.ok(config.includes('key_env: NAGIPORT_API_KEY'));
  assert.ok(!config.includes(KEY), 'config.yaml must not contain the key');
  assert.ok(fs.readFileSync(envFile, 'utf8').includes(`NAGIPORT_API_KEY=${KEY}`));
  assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
  const second = setupHermes({ ...o, apiKey: 'ngp_new_key' });
  assert.equal(second.updating, true);
  assert.ok(second.files.every((f) => f.backup && fs.existsSync(f.backup)));
  assert.ok(fs.readFileSync(envFile, 'utf8').includes('NAGIPORT_API_KEY=ngp_new_key'));
  fs.rmSync(home, { recursive: true, force: true });
});
