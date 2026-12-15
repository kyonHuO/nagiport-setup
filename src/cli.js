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
import { checkConnection } from './check.js';
import { promptHidden, PromptAbortedError } from './prompt.js';

const SCHEMA_URL = 'https://opencode.ai/config.json';

function printUsage(out) {
  out.write(
    [
      'nagiport-setup — Nagiport API を OpenCode で使えるようにするセットアップツール',
      '',
      '使い方:',
      '  npx nagiport-setup        対話形式で設定します',
      '',
      'オプション:',
      '  -h, --help       この使い方を表示',
      '  -v, --version    バージョンを表示',
      '',
      '環境変数:',
      '  NAGIPORT_API_KEY  指定するとキー入力を省略します（自動化用）',
      '',
      '行うこと:',
      '  OpenCode のグローバル設定に Nagiport プロバイダを追加/更新します。',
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

export async function main(argv = [], io = {}) {
  const out = io.out ?? process.stdout;
  const errOut = io.err ?? process.stderr;
  const env = io.env ?? process.env;

  if (argv.includes('-h') || argv.includes('--help')) {
    printUsage(out);
    return 0;
  }
  if (argv.includes('-v') || argv.includes('--version')) {
    out.write('nagiport-setup 0.1.0\n');
    return 0;
  }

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

  // --- API key (hidden input; never echoed or logged) ---
  let apiKey = typeof env.NAGIPORT_API_KEY === 'string' ? env.NAGIPORT_API_KEY.trim() : '';
  if (!apiKey) {
    try {
      apiKey = await promptHidden('Nagiport API キーを入力してください（入力は表示されません）: ', io.promptIO ?? {});
    } catch (e) {
      if (e instanceof PromptAbortedError) {
        errOut.write('中止しました。設定ファイルは変更していません。\n');
        return 130;
      }
      throw e;
    }
  }
  if (!apiKey) {
    errOut.write('エラー: API キーが空です。設定ファイルは変更していません。\n');
    return 1;
  }

  // --- Model list: live from the gateway when possible ---
  let models = FALLBACK_MODELS;
  let modelSource = 'fallback';
  const fetched = await fetchModels(apiKey, { base });
  if (fetched.ok) {
    models = fetched.models;
    modelSource = 'live';
  }

  // --- Merge + backup + write ---
  const definition = buildProviderDefinition({ apiKey, models });
  let merged = mergeProvider(existing.config, definition);
  if (!existing.exists && !('$schema' in merged)) {
    merged = { $schema: SCHEMA_URL, ...merged };
  }

  if (existing.exists) {
    const backupPath = backupConfig(configPath, backupFileName());
    out.write(`バックアップを作成しました: ${backupPath}\n`);
  }
  writeConfig(configPath, merged, { existingMode: existing.mode });
  out.write(`設定を書き込みました（モデル ${models.length} 件${modelSource === 'live' ? '、ゲートウェイから取得' : '、内蔵リストを使用'}）。\n`);

  // --- Connectivity check ---
  out.write('\n接続を確認しています...\n');
  const result = await checkConnection(apiKey, { base });
  if (result.ok) {
    out.write('\n接続OK：無料モデル Qwen4 が使えます。\n\n');
    out.write('実行例:\n');
    out.write(`  opencode run -m ${PROVIDER_ID}/${FREE_MODEL_ID} "Hello"\n\n`);
    out.write(`有料モデルも同じ設定で使えます。モデル一覧は OpenCode の /models で確認できます。\n`);
    if (base !== DEFAULT_BASE_URL) {
      out.write(`（注意: 接続先が開発用オーバーライドになっています: ${base}）\n`);
    }
    return 0;
  }

  printCheckFailure(out, result);
  return 1;
}
