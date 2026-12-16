import os from 'node:os';
import path from 'node:path';

// Resolve the path of the global OpenCode config file.
//
// OpenCode reads its global config from:
//   macOS / Linux : ~/.config/opencode/opencode.json
//   Windows       : %USERPROFILE%\.config\opencode\opencode.json
// On every platform an explicitly set XDG_CONFIG_HOME takes precedence
// (OpenCode follows the XDG base directory spec there too).
//
// This is a pure function of (platform, env, homedir) so the per-OS
// behaviour can be unit-tested without touching the real filesystem.
export function pathImpl(platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

// The per-user config home shared by several tools:
// XDG_CONFIG_HOME when set, else ~/.config (also on Windows, where
// OpenCode / Crush / Zed follow the same layout under %USERPROFILE%).
export function configHome({
  platform = process.platform,
  env = process.env,
  homedir = os.homedir(),
} = {}) {
  const impl = pathImpl(platform);
  const xdg = env.XDG_CONFIG_HOME;
  return typeof xdg === 'string' && xdg.trim() !== '' ? xdg : impl.join(homedir, '.config');
}

export function resolveConfigPath(opts = {}) {
  const impl = pathImpl(opts.platform ?? process.platform);
  return impl.join(configHome(opts), 'opencode', 'opencode.json');
}

// Backup file name placed next to a config file,
// e.g. "opencode.json.before-nagiport-202612121030".
export function backupNameFor(fileName, date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const stamp =
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `${p(date.getHours())}${p(date.getMinutes())}`;
  return `${fileName}.before-nagiport-${stamp}`;
}

export function backupFileName(date = new Date()) {
  return backupNameFor('opencode.json', date);
}
