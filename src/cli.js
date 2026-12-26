import fs from 'node:fs';
import { backupFileName, resolveConfigPath } from './paths.js';
import {
  backupConfig,
  hasNagiport,
  loadConfig,
  mergeProvider,
  writeConfig,
  ConfigParseError,
} from './config.js';
import {
  CONSOLE_URL,
  DEFAULT_BASE_URL,
  FREE_MODEL_ID,
  PROVIDER_ID,
  baseUrl,
  buildProviderDefinition,
  fetchModels,
  FALLBACK_MODELS,
} from './models.js';
import { describeTarget, setupClient, successInstructions } from './clients.js';
import { checkConnection } from './check.js';
import { findExistingKey, openBrowser, pollForApiKey, requestDeviceCode } from './device.js';
import { promptHidden, promptLine, PromptAbortedError } from './prompt.js';

const SCHEMA_URL = 'https://opencode.ai/config.json';

const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
})();

export const CLIENTS = [
  { id: 'opencode', label: 'OpenCode' },
  { id: 'crush', label: 'Crush' },
  { id: 'continue', label: 'Continue (VS Code / JetBrains)' },
  { id: 'goose', label: 'Goose' },
  { id: 'zed', label: 'Zed' },
  { id: 'aider', label: 'Aider' },
  { id: 'hermes', label: 'Hermes Agent' },
];
const CLIENT_IDS = CLIENTS.map((c) => c.id);

function printUsage(out) {
  out.write(
    [
      'nagiport-setup — Nagiport API を各種クライアントで使えるようにするセットアップツール',
      '',
      '使い方:',
      '  npx nagiport-setup [--client <クライアント>]',
      '',
      '  対話形式で設定します。--client を省略すると、端末では登録先を',
      '  選べます（非対話環境では OpenCode が既定です）。',
      '',
      'クライアント:',
      ...CLIENTS.map((c) => `  ${c.id.padEnd(10)} ${c.label}`),
      '',
      'オプション:',
      '  --client <id>    登録先クライアント（上記 id のいずれか）',
      '  -h, --help       この使い方を表示',
      '  -v, --version    バージョンを表示',
      '',
      '環境変数:',
      '  NAGIPORT_API_KEY  指定するとキー入力を省略します（自動化用）',
      '  NAGIPORT_NO_BROWSER  指定するとブラウザを自動で開きません',
      '',
      'キー取得の流れ:',
      '  保存済みのキーがあれば検証して再利用します。無ければブラウザが',
      '  開き、Nagiport にログインして承認すると新しいキーが自動発行され、',
      '  設定に直接書き込まれます（環境変数の設定は不要です）。',
      '  ブラウザ連携が使えない場合はキーの手入力に切り替わります。',
      '',
      '行うこと:',
      '  選択したクライアントの設定に Nagiport を追加/更新します。',
      '  既存の設定は変更しません。書き込み前にバックアップを作成します。',
      '  API キーの送信先は api.nagiport.com のみです。',
      '',
    ].join('\n'),
  );
}

function printCheckFailure(out, result) {
  out.write('\n設定ファイルは書き込みましたが、接続確認で問題が見つかりました。\n');
  switch (result.stage) {
    case 'auth':
      out.write(
        [
          `原因: 認証エラー (HTTP ${result.status}) — API キーが拒否されました。`,
          '対処: キーが正しいか確認してください。キーはコンソールで発行・確認できます:',
          `      ${CONSOLE_URL}`,
          '      確認したら、このコマンドを再実行してキーを更新してください。',
          '',
        ].join('\n'),
      );
      break;
    case 'quota':
      out.write(
        [
          `原因: 残高・利用枠の問題 (HTTP ${result.status})。`,
          '対処: 無料モデルには1日あたりの利用枠があります。枠に達した場合は時間をおくか、',
          `      コンソールでプラン・残高を確認してください: ${CONSOLE_URL}`,
          '',
        ].join('\n'),
      );
      break;
    case 'network':
      out.write(
        [
          '原因: ネットワークエラー — api.nagiport.com に接続できませんでした。',
          '対処: インターネット接続（プロキシ設定を含む）を確認して再実行してください。',
          '',
        ].join('\n'),
      );
      break;
    default:
      out.write(
        [
          `原因: ゲートウェイから想定外の応答がありました (HTTP ${result.status ?? '不明'})。`,
          '対処: しばらく待って再実行してください。続く場合はコンソールのお知らせを確認してください:',
          `      ${CONSOLE_URL}`,
          '',
        ].join('\n'),
      );
  }
}

function parseArgs(argv) {
  const args = { help: false, version: false, client: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') args.help = true;
    else if (a === '-v' || a === '--version') args.version = true;
    else if (a === '--client') {
      args.client = i + 1 < argv.length ? argv[++i] : '';
    } else if (a.startsWith('--client=')) {
      args.client = a.slice('--client='.length);
    }
    // Unknown arguments are ignored, as before.
  }
  return args;
}

// Ask which client to register into. Only used interactively (TTY);
// non-interactive runs default to OpenCode unless --client was given.
async function chooseClient(io, out) {
  const promptIO = io.promptIO ?? {};
  const input = promptIO.input ?? process.stdin;
  if (!input.isTTY) return 'opencode';
  out.write('登録先のクライアントを選んでください:\n');
  CLIENTS.forEach((c, i) => {
    out.write(`  ${i + 1}) ${c.label}${i === 0 ? '（既定）' : ''}\n`);
  });
  const answer = await promptLine('番号を入力してください [1]: ', promptIO);
  if (answer === '') return 'opencode';
  const byNumber = CLIENTS[Number.parseInt(answer, 10) - 1];
  if (byNumber && String(Number.parseInt(answer, 10)) === answer) return byNumber.id;
  const byId = CLIENTS.find((c) => c.id === answer.toLowerCase());
  if (byId) return byId.id;
  return null;
}

// Browser device flow: ask the gateway for a code pair, send the
// user to the approval page, and poll until a fresh key is issued.
// Returns { apiKey, source: 'device' } on success, {} to fall back
// to manual entry.
async function tryDeviceFlow(io, env, base, out) {
  const started = await requestDeviceCode({ base });
  if (!started.ok) {
    out.write('ブラウザ連携を開始できませんでした。API キーの手入力に切り替えます。\n\n');
    return {};
  }
  out.write('ブラウザで Nagiport にログインして、この接続を承認してください。\n');
  out.write(`  承認ページ: ${started.verificationUrlComplete}\n`);
  out.write(`  確認コード: ${started.userCode}\n`);
  if (typeof env.NAGIPORT_NO_BROWSER === 'string' && env.NAGIPORT_NO_BROWSER !== '') {
    out.write('（NAGIPORT_NO_BROWSER が設定されているため、ブラウザは自動で開きません）\n');
  } else if (openBrowser(started.verificationUrlComplete)) {
    out.write('ブラウザを開きました。\n');
  } else {
    out.write('ブラウザを自動で開けませんでした。上の URL を開いてください。\n');
  }
  out.write('承認を待っています...（中止する場合は Ctrl+C）\n');
  const polled = await pollForApiKey({
    base,
    deviceCode: started.deviceCode,
    intervalSec: started.interval,
    expiresInSec: started.expiresIn,
  });
  if (polled.ok) {
    out.write('承認されました。新しい API キーを発行しました。\n\n');
    return { apiKey: polled.apiKey, source: 'device' };
  }
  if (polled.reason === 'denied') {
    out.write('承認されませんでした。API キーの手入力に切り替えます。\n\n');
  } else if (polled.reason === 'expired' || polled.reason === 'timeout') {
    out.write('承認の制限時間を過ぎました。API キーの手入力に切り替えます。\n\n');
  } else {
    out.write('ブラウザ連携を完了できませんでした。API キーの手入力に切り替えます。\n\n');
  }
  return {};
}

// Acquire the API key, in order:
//   1. NAGIPORT_API_KEY env (automation),
//   2. a key already stored in the client's config, validated
//      against the gateway and reused when it still works,
//   3. browser device flow (interactive terminals only) — the
//      server issues a fresh key on approval,
//   4. hidden manual prompt (fallback, e.g. headless shells).
// Returns { apiKey, source } or { exitCode }.
async function acquireKey(io, env, errOut, { clientId, base }) {
  const out = io.out ?? process.stdout;
  const envKey = typeof env.NAGIPORT_API_KEY === 'string' ? env.NAGIPORT_API_KEY.trim() : '';
  if (envKey) {
    return { apiKey: envKey, source: 'env' };
  }

  const existingKey = findExistingKey(clientId, { env });
  if (existingKey) {
    const validated = await fetchModels(existingKey, { base });
    if (validated.ok) {
      out.write('保存済みの API キーが見つかりました。そのまま使います。\n\n');
      return { apiKey: existingKey, source: 'existing' };
    }
    out.write('保存済みの API キーが使えなくなっているため、新しく取得します。\n\n');
  }

  const input = (io.promptIO ?? {}).input ?? process.stdin;
  if (input.isTTY) {
    const viaDevice = await tryDeviceFlow(io, env, base, out);
    if (viaDevice.apiKey) return viaDevice;
  }

  let apiKey;
  try {
    apiKey = await promptHidden('Nagiport API キーを入力してください（入力は表示されません）: ', io.promptIO ?? {});
  } catch (e) {
    if (e instanceof PromptAbortedError) {
      errOut.write('中止しました。設定ファイルは変更していません。\n');
      return { exitCode: 130 };
    }
    throw e;
  }
  if (!apiKey) {
    errOut.write('エラー: API キーが空です。設定ファイルは変更していません。\n');
    return { exitCode: 1 };
  }
  return { apiKey, source: 'manual' };
}

async function fetchModelList(apiKey, base) {
  const fetched = await fetchModels(apiKey, { base });
  if (fetched.ok) return { models: fetched.models, source: 'live' };
  return { models: FALLBACK_MODELS, source: 'fallback' };
}

async function runConnectionCheck(out, apiKey, base) {
  out.write('\n接続を確認しています...\n');
  const result = await checkConnection(apiKey, { base });
  if (!result.ok) {
    printCheckFailure(out, result);
    return 1;
  }
  return 0;
}

async function runOpenCode(io, out, errOut, env) {
  const configPath = resolveConfigPath({ env });
  const base = baseUrl(env);

  out.write('Nagiport セットアップ\n');
  out.write(`設定先: ${configPath}\n`);
  out.write(`接続先: ${base}\n\n`);

  let existing;
  try {
    existing = loadConfig(configPath);
  } catch (e) {
    if (e instanceof ConfigParseError) {
      errOut.write(`エラー: ${e.message}\nファイルは変更していません。内容を修正してから再実行してください。\n`);
      return 1;
    }
    throw e;
  }

  const updating = existing.exists && hasNagiport(existing.config);
  if (updating) {
    out.write('既存の Nagiport 設定が見つかりました。API キーとモデル一覧を更新します。\n\n');
  }

  const key = await acquireKey(io, env, errOut, { clientId: 'opencode', base });
  if (!key.apiKey) return key.exitCode;

  const { models, source } = await fetchModelList(key.apiKey, base);

  const definition = buildProviderDefinition({ apiKey: key.apiKey, models });
  let merged = mergeProvider(existing.config, definition);
  if (!existing.exists && !('$schema' in merged)) {
    merged = { $schema: SCHEMA_URL, ...merged };
  }

  if (existing.exists) {
    const backupPath = backupConfig(configPath, backupFileName());
    out.write(`バックアップを作成しました: ${backupPath}\n`);
  }
  writeConfig(configPath, merged, { existingMode: existing.mode });
  out.write(`設定を書き込みました（モデル ${models.length} 件${source === 'live' ? '、ゲートウェイから取得' : '、内蔵リストを使用'}）。\n`);

  const checkCode = await runConnectionCheck(out, key.apiKey, base);
  if (checkCode !== 0) return checkCode;

  out.write('\n接続OK：無料モデル Qwen4 が使えます。\n\n');
  out.write('実行例:\n');
  out.write(`  opencode run -m ${PROVIDER_ID}/${FREE_MODEL_ID} "Hello"\n\n`);
  out.write(`有料モデルも同じ設定で使えます。モデル一覧は OpenCode の /models で確認できます。\n`);
  if (base !== DEFAULT_BASE_URL) {
    out.write(`（注意: 接続先が開発用オーバーライドになっています: ${base}）\n`);
  }
  return 0;
}

async function runGenericClient(clientId, io, out, errOut, env) {
  const client = CLIENTS.find((c) => c.id === clientId);
  const base = baseUrl(env);
  const target = describeTarget(clientId, { env });

  out.write('Nagiport セットアップ\n');
  out.write(`登録先: ${client.label}\n`);
  out.write(`設定先: ${target}\n`);
  out.write(`接続先: ${base}\n\n`);

  const key = await acquireKey(io, env, errOut, { clientId, base });
  if (!key.apiKey) return key.exitCode;

  const { models, source } = await fetchModelList(key.apiKey, base);

  let result;
  try {
    result = setupClient(clientId, { apiKey: key.apiKey, models, base, env });
  } catch (e) {
    if (e instanceof ConfigParseError) {
      errOut.write(`エラー: ${e.message}\nファイルは変更していません。内容を修正してから再実行してください。\n`);
      return 1;
    }
    throw e;
  }

  if (result.updating) {
    out.write('既存の Nagiport 設定を更新しました。\n');
  }
  for (const f of result.files) {
    if (f.backup) out.write(`バックアップを作成しました: ${f.backup}\n`);
  }
  out.write(`設定を書き込みました（モデル ${models.length} 件${source === 'live' ? '、ゲートウェイから取得' : '、内蔵リストを使用'}）。\n`);

  const checkCode = await runConnectionCheck(out, key.apiKey, base);
  if (checkCode !== 0) return checkCode;

  out.write('\n接続OK：無料モデル Qwen4 が使えます。\n\n');
  if (clientId === 'zed' && key.source === 'device') {
    // Zed never stores the key in its settings (env var / keychain
    // only), so the freshly issued key has to be shown once here —
    // it is not recoverable later.
    out.write('発行した API キー（Zed は設定にキーを保存しないため、この値を控えてください）:\n');
    out.write(`  ${key.apiKey}\n\n`);
  }
  for (const line of successInstructions(clientId)) {
    out.write(`${line}\n`);
  }
  if (base !== DEFAULT_BASE_URL) {
    out.write(`（注意: 接続先が開発用オーバーライドになっています: ${base}）\n`);
  }
  return 0;
}

export async function main(argv = [], io = {}) {
  const out = io.out ?? process.stdout;
  const errOut = io.err ?? process.stderr;
  const env = io.env ?? process.env;

  const args = parseArgs(argv);
  if (args.help) {
    printUsage(out);
    return 0;
  }
  if (args.version) {
    out.write(`nagiport-setup ${VERSION}\n`);
    return 0;
  }

  let clientId = args.client;
  if (clientId != null && !CLIENT_IDS.includes(clientId)) {
    errOut.write(
      `エラー: 未知のクライアント "${clientId}" です。指定できるのは ${CLIENT_IDS.join(', ')} です。\n`,
    );
    return 1;
  }
  if (clientId == null) {
    clientId = await chooseClient(io, out);
    if (clientId == null) {
      errOut.write('エラー: クライアントの選択が解釈できませんでした。--client で指定して再実行してください。\n');
      return 1;
    }
  }

  if (clientId === 'opencode') {
    return runOpenCode(io, out, errOut, env);
  }
  return runGenericClient(clientId, io, out, errOut, env);
}
