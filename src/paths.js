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
export function resolveConfigPath({
  platform = process.platform,
  env = process.env,
  homedir = os.homedir(),
} = {}) {
  const impl = platform === 'win32' ? path.win32 : path.posix;
  const xdg = env.XDG_CONFIG_HOME;
  const configBase =
    typeof xdg === 'string' && xdg.trim() !== '' ? xdg : impl.join(homedir, '.config');
  return impl.join(configBase, 'opencode', 'opencode.json');
}

// Backup file name placed next to the config file,
// e.g. "opencode.json.before-nagiport-202612121030".
export function backupFileName(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const stamp =
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `${p(date.getHours())}${p(date.getMinutes())}`;
  return `opencode.json.before-nagiport-${stamp}`;
}
