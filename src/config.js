import fs from 'node:fs';
import path from 'node:path';
import { PROVIDER_ID } from './models.js';

export class ConfigParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigParseError';
  }
}

// OpenCode accepts JSON and JSONC (comments / trailing commas).
// Parse strictly first, then with a small JSONC-tolerant pass.
export function parseConfigText(text) {
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(stripJsonc(text));
    } catch (err) {
      throw new ConfigParseError(`設定ファイルの JSON を解釈できませんでした: ${err.message}`);
    }
  }
}

// Remove // and /* */ comments (string-aware) and trailing commas.
export function stripJsonc(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      if (i < text.length) out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++; // skip closing '/'
      continue;
    }
    out += ch;
  }
  // Trailing commas before } or ]
  return out.replace(/,(\s*[}\]])/g, '$1');
}

// Read the existing config file, if any.
// Returns { exists, config, mode } where mode is the file's permission
// bits (null when the file does not exist).
export function loadConfig(configPath) {
  if (!fs.existsSync(configPath)) {
    return { exists: false, config: {}, mode: null };
  }
  const text = fs.readFileSync(configPath, 'utf8');
  const config = parseConfigText(text);
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new ConfigParseError('設定ファイルの最上位は JSON オブジェクトである必要があります');
  }
  const mode = fs.statSync(configPath).mode & 0o777;
  return { exists: true, config, mode };
}

export function hasNagiport(config) {
  return Boolean(
    config &&
      typeof config === 'object' &&
      config.provider &&
      typeof config.provider === 'object' &&
      config.provider[PROVIDER_ID],
  );
}

// Merge the Nagiport provider definition into a config object.
// Everything else — other providers, every other setting — is returned
// untouched. The input object is not mutated.
export function mergeProvider(config, providerDefinition) {
  const next = structuredClone(config ?? {});
  if (next.provider === null || typeof next.provider !== 'object' || Array.isArray(next.provider)) {
    next.provider = {};
  }
  next.provider[PROVIDER_ID] = providerDefinition;
  return next;
}

// Write the config back. An existing file keeps its exact permission
// bits; a newly created file gets 0600 because it contains an API key.
export function writeConfig(configPath, config, { existingMode = null } = {}) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const text = `${JSON.stringify(config, null, 2)}\n`;
  fs.writeFileSync(configPath, text, 'utf8');
  const mode = existingMode ?? 0o600;
  try {
    fs.chmodSync(configPath, mode);
  } catch {
    // chmod is not meaningful on every platform (e.g. Windows); ignore.
  }
  return mode;
}

// Copy the current config file to its backup path. Returns the path.
export function backupConfig(configPath, backupName) {
  const dest = path.join(path.dirname(configPath), backupName);
  fs.copyFileSync(configPath, dest);
  return dest;
}

// Read a text file (for formats that are edited as text, e.g. YAML).
// Returns { exists, text, mode }.
export function loadTextFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return { exists: false, text: '', mode: null };
  }
  const text = fs.readFileSync(filePath, 'utf8');
  const mode = fs.statSync(filePath).mode & 0o777;
  return { exists: true, text, mode };
}

// Write a text file with the same permission policy as writeConfig:
// an existing file keeps its mode, a new file gets 0600.
export function writeTextFile(filePath, text, { existingMode = null } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text, 'utf8');
  const mode = existingMode ?? 0o600;
  try {
    fs.chmodSync(filePath, mode);
  } catch {
    // chmod is not meaningful on every platform (e.g. Windows); ignore.
  }
  return mode;
}
