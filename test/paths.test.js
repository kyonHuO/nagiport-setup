import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupFileName, resolveConfigPath } from '../src/paths.js';

test('linux: ~/.config/opencode/opencode.json', () => {
  const p = resolveConfigPath({ platform: 'linux', env: {}, homedir: '/home/alice' });
  assert.equal(p, '/home/alice/.config/opencode/opencode.json');
});

test('macOS (darwin): ~/.config/opencode/opencode.json', () => {
  const p = resolveConfigPath({ platform: 'darwin', env: {}, homedir: '/Users/alice' });
  assert.equal(p, '/Users/alice/.config/opencode/opencode.json');
});

test('windows: %USERPROFILE%\\.config\\opencode\\opencode.json with backslashes', () => {
  const p = resolveConfigPath({ platform: 'win32', env: {}, homedir: 'C:\\Users\\alice' });
  assert.equal(p, 'C:\\Users\\alice\\.config\\opencode\\opencode.json');
});

test('XDG_CONFIG_HOME takes precedence on linux', () => {
  const p = resolveConfigPath({
    platform: 'linux',
    env: { XDG_CONFIG_HOME: '/xdg/cfg' },
    homedir: '/home/alice',
  });
  assert.equal(p, '/xdg/cfg/opencode/opencode.json');
});

test('XDG_CONFIG_HOME takes precedence on windows', () => {
  const p = resolveConfigPath({
    platform: 'win32',
    env: { XDG_CONFIG_HOME: 'D:\\cfg' },
    homedir: 'C:\\Users\\alice',
  });
  assert.equal(p, 'D:\\cfg\\opencode\\opencode.json');
});

test('empty XDG_CONFIG_HOME is ignored', () => {
  const p = resolveConfigPath({
    platform: 'linux',
    env: { XDG_CONFIG_HOME: '   ' },
    homedir: '/home/alice',
  });
  assert.equal(p, '/home/alice/.config/opencode/opencode.json');
});

test('backup file name format', () => {
  const name = backupFileName(new Date(2026, 11, 12, 10, 30, 0));
  assert.equal(name, 'opencode.json.before-nagiport-202612121030');
  assert.match(backupFileName(), /^opencode\.json\.before-nagiport-\d{12}$/);
});
