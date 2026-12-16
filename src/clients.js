// Per-client registration for clients other than OpenCode.
//
// Every format below was verified against the client's official
// documentation (or an official integration guide) on 2026-12-16:
//
//   Crush    ~/.config/crush/crush.json — JSON, `providers` map with
//            type "openai-compat", base_url, api_key, models[]
//            (DeepSeek's official Crush integration guide uses this
//            exact shape; crush.json is deprecated in favour of the
//            crushrc shell format but still supported.)
//   Continue ~/.continue/config.yaml — YAML schema v1, one `models:`
//            entry per model with provider "openai", apiBase, apiKey,
//            roles and defaultCompletionOptions.contextLength.
//   Goose    ~/.config/goose/custom_providers/nagiport.json — one JSON
//            file per custom provider (engine "openai", base_url is
//            the full /chat/completions URL, api_key_env names the
//            environment variable holding the key). The key itself is
//            also written to goose's secrets.yaml, the documented
//            fallback secret store.
//            Windows: %APPDATA%\Block\goose\config\...
//   Zed      ~/.config/zed/settings.json — language_models.
//            openai_compatible.<id> with api_url and available_models.
//            Zed never reads an API key from settings.json (keychain
//            or the NAGIPORT_API_KEY environment variable only), so
//            the CLI registers the provider/models and tells the user
//            the one remaining step.
//            Windows: %APPDATA%\Zed\settings.json
//   Aider    ~/.aider.conf.yml — flat YAML keys openai-api-base /
//            openai-api-key / model / weak-model (models are named
//            "openai/<id>"), plus ~/.aider.model.metadata.json with
//            per-model token limits so Aider knows the real windows.
//
// Clients deliberately NOT supported (verified 2026-12-16):
//   Codex CLI — custom providers now speak only the OpenAI Responses
//            API (Chat Completions support was removed in 2026), and
//            the Nagiport gateway serves Chat Completions.
//   Cline / Roo Code / Kilo Code — provider settings live in VS Code
//            extension storage (globalState / SecretStorage), not in
//            a user-editable file.
//   ChatBox / Cherry Studio / Jan — provider settings live in app
//            internal storage (IndexedDB/localStorage); there is no
//            documented file-based registration.
//   LibreChat — server-side librechat.yaml on the host running the
//            server, not an end-user client config.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ConfigParseError,
  backupConfig,
  loadConfig,
  loadTextFile,
  writeConfig,
  writeTextFile,
} from './config.js';
import { backupNameFor, configHome, pathImpl } from './paths.js';
import { FREE_MODEL_ID, PROVIDER_ID, limitFor } from './models.js';

export const GOOSE_API_KEY_ENV = 'NAGIPORT_API_KEY';
export const ZED_API_KEY_ENV = 'NAGIPORT_API_KEY';

function ctx(opts = {}) {
  const platform = opts.platform ?? process.platform;
  return {
    platform,
    env: opts.env ?? process.env,
    homedir: opts.homedir ?? os.homedir(),
    impl: pathImpl(platform),
  };
}

function clone(value) {
  return structuredClone(value ?? {});
}

function ensureMap(obj, key) {
  if (obj[key] === null || typeof obj[key] !== 'object' || Array.isArray(obj[key])) {
    obj[key] = {};
  }
  return obj[key];
}

// ---------------------------------------------------------------- Crush

export function crushConfigPath(opts = {}) {
  const c = ctx(opts);
  return c.impl.join(configHome(c), 'crush', 'crush.json');
}

export function buildCrushProvider({ apiKey, models, base }) {
  return {
    type: 'openai-compat',
    base_url: base,
    api_key: apiKey,
    models: models.map((m) => {
      const entry = { id: m.id, name: m.name };
      const limit = limitFor(m.id);
      if (limit) {
        entry.context_window = limit.context;
        entry.default_max_tokens = limit.output;
      }
      return entry;
    }),
  };
}

export function setupCrush({ apiKey, models, base, ...opts }) {
  const filePath = crushConfigPath(opts);
  const existing = loadConfig(filePath);
  const updating = Boolean(existing.config?.providers?.[PROVIDER_ID]);
  const merged = clone(existing.config);
  if (!existing.exists && !('$schema' in merged)) {
    merged.$schema = 'https://charm.land/crush.json';
  }
  ensureMap(merged, 'providers')[PROVIDER_ID] = buildCrushProvider({ apiKey, models, base });
  let backup = null;
  if (existing.exists) backup = backupConfig(filePath, backupNameFor('crush.json'));
  writeConfig(filePath, merged, { existingMode: existing.mode });
  return { files: [{ path: filePath, backup }], updating };
}

// ------------------------------------------------------------- Continue

export function continueConfigPath(opts = {}) {
  const c = ctx(opts);
  return c.impl.join(c.homedir, '.continue', 'config.yaml');
}

// One YAML block per model. Values that are ours to choose are emitted
// as YAML double-quoted scalars via JSON.stringify where they could
// contain characters a plain scalar cannot hold (names, the API key).
export function buildContinueEntries({ apiKey, models, base }, indent = 2) {
  const pad = ' '.repeat(indent);
  const lines = [];
  for (const m of models) {
    lines.push(`${pad}- name: ${JSON.stringify(`Nagiport ${m.name}`)}`);
    lines.push(`${pad}  provider: openai`);
    lines.push(`${pad}  model: ${m.id}`);
    lines.push(`${pad}  apiBase: ${base}`);
    lines.push(`${pad}  apiKey: ${JSON.stringify(apiKey)}`);
    lines.push(`${pad}  roles: [chat, edit, apply]`);
    lines.push(`${pad}  capabilities: [tool_use]`);
    const limit = limitFor(m.id);
    if (limit) {
      lines.push(`${pad}  defaultCompletionOptions:`);
      lines.push(`${pad}    contextLength: ${limit.context}`);
      lines.push(`${pad}    maxTokens: ${limit.output}`);
    }
  }
  return lines;
}

const TOP_LEVEL_KEY = /^[A-Za-z0-9_"'][^:\s]*\s*:/;

// Merge Nagiport model entries into the `models:` section of an
// existing Continue config.yaml, as text. Entries previously written
// by this tool (recognised by our apiBase) are replaced, everything
// else — other models, other sections, comments — is preserved.
// Throws ConfigParseError for layouts we cannot edit safely.
export function mergeContinueYaml(text, { apiKey, models, base }) {
  const lines = String(text ?? '')
    .split('\n')
    .map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));

  if (lines.every((l) => l.trim() === '')) {
    return ['name: Local Config', 'version: 1.0.0', 'schema: v1', 'models:', ...buildContinueEntries({ apiKey, models, base }), ''].join('\n');
  }

  const modelsIdx = lines.findIndex((l) => /^models\s*:/.test(l));
  if (modelsIdx === -1) {
    const out = [...lines];
    while (out.length && out[out.length - 1].trim() === '') out.pop();
    out.push('models:', ...buildContinueEntries({ apiKey, models, base }), '');
    return out.join('\n');
  }

  const inline = lines[modelsIdx].replace(/^models\s*:\s*/, '');
  if (inline !== '' && inline !== '[]' && !inline.startsWith('#')) {
    throw new ConfigParseError(
      'Continue の config.yaml の models が想定外の形式（1行形式）のため、自動編集できませんでした。手動で追記するか、ファイルを確認してください',
    );
  }

  // The models block runs until the next top-level key (or EOF).
  let blockEnd = lines.length;
  for (let i = modelsIdx + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '' || /^\s/.test(l) || l.startsWith('#')) continue;
    if (TOP_LEVEL_KEY.test(l)) {
      blockEnd = i;
      break;
    }
    blockEnd = i;
    break;
  }
  const block = inline === '[]' ? [] : lines.slice(modelsIdx + 1, blockEnd);

  // Split the block into a preamble (comments / blanks before the
  // first list item) and list entries.
  const entryStart = /^(\s*)-(\s|$)/;
  let indent = 2;
  const entries = [];
  let preamble = block;
  const firstEntry = block.findIndex((l) => entryStart.test(l));
  if (firstEntry !== -1) {
    preamble = block.slice(0, firstEntry);
    indent = block[firstEntry].match(entryStart)[1].length;
    let current = null;
    for (let i = firstEntry; i < block.length; i++) {
      const l = block[i];
      const m = l.match(entryStart);
      if (m && m[1].length === indent) {
        if (current) entries.push(current);
        current = [l];
      } else if (current) {
        current.push(l);
      }
    }
    if (current) entries.push(current);
  }

  const kept = entries.filter((e) => !e.join('\n').includes(base));
  const keptLines = kept.flatMap((e) => e);
  const newBlock = [...preamble, ...keptLines, ...buildContinueEntries({ apiKey, models, base }, indent)];

  const out = [
    ...lines.slice(0, modelsIdx),
    'models:',
    ...newBlock,
    ...lines.slice(blockEnd),
  ];
  return out.join('\n');
}

export function setupContinue({ apiKey, models, base, ...opts }) {
  const filePath = continueConfigPath(opts);
  const existing = loadTextFile(filePath);
  const updating = existing.exists && existing.text.includes(base);
  const merged = mergeContinueYaml(existing.text, { apiKey, models, base });
  let backup = null;
  if (existing.exists) backup = backupConfig(filePath, backupNameFor('config.yaml'));
  writeTextFile(filePath, merged, { existingMode: existing.mode });
  return { files: [{ path: filePath, backup }], updating };
}

// ---------------------------------------------------------------- Goose

export function gooseConfigDir(opts = {}) {
  const c = ctx(opts);
  if (c.platform === 'win32') {
    const appData =
      typeof c.env.APPDATA === 'string' && c.env.APPDATA.trim() !== ''
        ? c.env.APPDATA
        : c.impl.join(c.homedir, 'AppData', 'Roaming');
    return c.impl.join(appData, 'Block', 'goose', 'config');
  }
  return c.impl.join(configHome(c), 'goose');
}

export function gooseProviderPath(opts = {}) {
  const c = ctx(opts);
  return c.impl.join(gooseConfigDir(c), 'custom_providers', 'nagiport.json');
}

export function gooseSecretsPath(opts = {}) {
  const c = ctx(opts);
  return c.impl.join(gooseConfigDir(c), 'secrets.yaml');
}

export function buildGooseProvider({ models, base }) {
  return {
    name: PROVIDER_ID,
    engine: 'openai',
    display_name: 'Nagiport',
    description: 'Nagiport API (OpenAI-compatible)',
    api_key_env: GOOSE_API_KEY_ENV,
    base_url: `${base}/chat/completions`,
    models: models.map((m) => {
      const entry = { name: m.id };
      const limit = limitFor(m.id);
      if (limit) entry.context_limit = limit.context;
      return entry;
    }),
    supports_streaming: true,
    requires_auth: true,
  };
}

// secrets.yaml is a flat `KEY: value` YAML mapping. Replace our key's
// line when present, append it otherwise; other keys are untouched.
export function mergeSecretsYaml(text, apiKey) {
  const line = `${GOOSE_API_KEY_ENV}: ${JSON.stringify(apiKey)}`;
  const lines = String(text ?? '')
    .split('\n')
    .map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  const idx = lines.findIndex((l) => new RegExp(`^${GOOSE_API_KEY_ENV}\\s*:`).test(l));
  if (idx !== -1) {
    lines[idx] = line;
    return lines.join('\n');
  }
  const out = [...lines];
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  out.push(line, '');
  return out.join('\n');
}

export function setupGoose({ apiKey, models, base, ...opts }) {
  const providerPath = gooseProviderPath(opts);
  const providerExisted = fs.existsSync(providerPath);
  let providerBackup = null;
  if (providerExisted) {
    providerBackup = backupConfig(providerPath, backupNameFor('nagiport.json'));
  }
  writeTextFile(providerPath, `${JSON.stringify(buildGooseProvider({ models, base }), null, 2)}\n`, {
    existingMode: providerExisted ? loadTextFile(providerPath).mode : null,
  });

  const secretsPath = gooseSecretsPath(opts);
  const secrets = loadTextFile(secretsPath);
  const updating = secrets.exists && secrets.text.includes(GOOSE_API_KEY_ENV);
  let secretsBackup = null;
  if (secrets.exists) {
    secretsBackup = backupConfig(secretsPath, backupNameFor('secrets.yaml'));
  }
  writeTextFile(secretsPath, mergeSecretsYaml(secrets.text, apiKey), {
    existingMode: secrets.mode,
  });

  return {
    files: [
      { path: providerPath, backup: providerBackup },
      { path: secretsPath, backup: secretsBackup },
    ],
    updating,
  };
}

// ------------------------------------------------------------------ Zed

export function zedSettingsPath(opts = {}) {
  const c = ctx(opts);
  if (c.platform === 'win32') {
    const appData =
      typeof c.env.APPDATA === 'string' && c.env.APPDATA.trim() !== ''
        ? c.env.APPDATA
        : c.impl.join(c.homedir, 'AppData', 'Roaming');
    return c.impl.join(appData, 'Zed', 'settings.json');
  }
  return c.impl.join(configHome(c), 'zed', 'settings.json');
}

export function buildZedProvider({ models, base }) {
  return {
    api_url: base,
    available_models: models.map((m) => {
      const entry = { name: m.id, display_name: m.name };
      const limit = limitFor(m.id);
      if (limit) {
        entry.max_tokens = limit.context;
        entry.max_output_tokens = limit.output;
      }
      return entry;
    }),
  };
}

export function setupZed({ models, base, ...opts }) {
  const filePath = zedSettingsPath(opts);
  const existing = loadConfig(filePath);
  const updating = Boolean(
    existing.config?.language_models?.openai_compatible?.[PROVIDER_ID],
  );
  const merged = clone(existing.config);
  const languageModels = ensureMap(merged, 'language_models');
  ensureMap(languageModels, 'openai_compatible')[PROVIDER_ID] = buildZedProvider({ models, base });
  let backup = null;
  if (existing.exists) backup = backupConfig(filePath, backupNameFor('settings.json'));
  writeConfig(filePath, merged, { existingMode: existing.mode });
  return { files: [{ path: filePath, backup }], updating };
}

// ---------------------------------------------------------------- Aider

export function aiderConfPath(opts = {}) {
  const c = ctx(opts);
  return c.impl.join(c.homedir, '.aider.conf.yml');
}

export function aiderMetadataPath(opts = {}) {
  const c = ctx(opts);
  return c.impl.join(c.homedir, '.aider.model.metadata.json');
}

// .aider.conf.yml is a flat YAML mapping. Replace our four keys in
// place when present, append the missing ones; all other lines —
// including comments and unrelated settings — are preserved.
export function mergeAiderConf(text, { apiKey, base }) {
  const wanted = [
    ['openai-api-base', base],
    ['openai-api-key', JSON.stringify(apiKey)],
    ['model', `openai/${FREE_MODEL_ID}`],
    ['weak-model', `openai/${FREE_MODEL_ID}`],
  ];
  const lines = String(text ?? '')
    .split('\n')
    .map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  const blank = lines.every((l) => l.trim() === '');
  const missing = [];
  for (const [key, value] of wanted) {
    const re = new RegExp(`^${key}\\s*:`);
    const idx = lines.findIndex((l) => re.test(l));
    if (idx !== -1) lines[idx] = `${key}: ${value}`;
    else missing.push(`${key}: ${value}`);
  }
  if (blank) {
    return ['# Nagiport (added by nagiport-setup)', ...wanted.map(([k, v]) => `${k}: ${v}`), ''].join('\n');
  }
  const out = [...lines];
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  out.push(...missing, '');
  return out.join('\n');
}

// .aider.model.metadata.json follows the LiteLLM model-info shape.
// Aider budgets input tokens separately, and the gateway ceiling is
// a combined input+output cap, so max_input_tokens reserves room for
// the model's output.
export function buildAiderMetadata(models) {
  const out = {};
  for (const m of models) {
    const limit = limitFor(m.id);
    if (!limit) continue;
    out[`openai/${m.id}`] = {
      max_input_tokens: limit.context - limit.output,
      max_output_tokens: limit.output,
      litellm_provider: 'openai',
      mode: 'chat',
    };
  }
  return out;
}

export function setupAider({ apiKey, models, base, ...opts }) {
  const confPath = aiderConfPath(opts);
  const conf = loadTextFile(confPath);
  const updating = conf.exists && conf.text.includes(base);
  // Load (and parse) the metadata file before writing anything, so a
  // broken metadata file aborts the whole setup untouched.
  const metaPath = aiderMetadataPath(opts);
  const meta = loadConfig(metaPath);
  const mergedMeta = { ...clone(meta.config), ...buildAiderMetadata(models) };

  let confBackup = null;
  if (conf.exists) confBackup = backupConfig(confPath, backupNameFor('.aider.conf.yml'));
  writeTextFile(confPath, mergeAiderConf(conf.text, { apiKey, base }), {
    existingMode: conf.mode,
  });

  let metaBackup = null;
  if (meta.exists) metaBackup = backupConfig(metaPath, backupNameFor('.aider.model.metadata.json'));
  writeConfig(metaPath, mergedMeta, { existingMode: meta.mode });

  return {
    files: [
      { path: confPath, backup: confBackup },
      { path: metaPath, backup: metaBackup },
    ],
    updating,
  };
}

// -------------------------------------------------------------- Registry

// Human-facing "how to use it" lines printed after a successful
// connection check, per client. The API key is never printed.
export function successInstructions(clientId) {
  switch (clientId) {
    case 'crush':
      return [
        '実行例:',
        '  crush を起動し、Ctrl+L（モデル選択）で Nagiport のモデルを選んでください。',
      ];
    case 'continue':
      return [
        '実行例:',
        '  VS Code / JetBrains で Continue を開き、モデル選択で Nagiport のモデルを選んでください。',
        '  （設定ファイルを開いている場合は再読み込みしてください）',
      ];
    case 'goose':
      return [
        '実行例:',
        `  goose session --provider nagiport --model ${FREE_MODEL_ID}`,
        '',
        'API キーは goose の secrets.yaml に保存しました。OS のキーチェーンを',
        '使う環境でキーが読み込まれない場合は、環境変数での指定も可能です:',
        `  export ${GOOSE_API_KEY_ENV}=<コンソールで発行したキー>`,
      ];
    case 'zed':
      return [
        'あと1ステップだけ必要です（Zed の仕様で、キーは設定ファイルに保存されません）:',
        '  方法A: Zed の Settings → AI → LLM Providers で Nagiport を選び、API キーを貼る',
        `  方法B: Zed を起動するシェルで環境変数を設定する: export ${ZED_API_KEY_ENV}=<キー>`,
        'モデル一覧は settings.json に登録済みです。',
      ];
    case 'aider':
      return [
        '実行例:',
        '  aider   （デフォルトモデルとして無料モデルが設定されています）',
        `  他のモデルへは /model openai/<モデルID> で切り替えできます。`,
      ];
    default:
      return [];
  }
}

export function setupClient(clientId, args) {
  switch (clientId) {
    case 'crush':
      return setupCrush(args);
    case 'continue':
      return setupContinue(args);
    case 'goose':
      return setupGoose(args);
    case 'zed':
      return setupZed(args);
    case 'aider':
      return setupAider(args);
    default:
      throw new Error(`unknown client: ${clientId}`);
  }
}

export function describeTarget(clientId, opts = {}) {
  switch (clientId) {
    case 'crush':
      return crushConfigPath(opts);
    case 'continue':
      return continueConfigPath(opts);
    case 'goose':
      return gooseProviderPath(opts);
    case 'zed':
      return zedSettingsPath(opts);
    case 'aider':
      return aiderConfPath(opts);
    default:
      return '';
  }
}
