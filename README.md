# nagiport-setup

Nagiport API を各種クライアントで使えるようにするための、ワンコマンド導入ツールです。

```bash
npx nagiport-setup
```

Node.js 18 以上が必要です。依存パッケージはありません（Node 標準機能のみで動作します）。
Windows / macOS / Linux に対応しています。

## 対応クライアント

| クライアント | 書き込むファイル | キーの保存先 |
| --- | --- | --- |
| OpenCode | `~/.config/opencode/opencode.json` | 同ファイルの `options.apiKey` |
| Crush | `~/.config/crush/crush.json` | 同ファイルの `api_key` |
| Continue | `~/.continue/config.yaml` | 同ファイルの各モデル `apiKey` |
| Goose | `~/.config/goose/custom_providers/nagiport.json`（Windows: `%APPDATA%\Block\goose\config\custom_providers\`） | `~/.config/goose/secrets.yaml`（同フォルダ） |
| Zed | `~/.config/zed/settings.json`（Windows: `%APPDATA%\Zed\settings.json`） | ファイルには保存されません（下記参照） |
| Aider | `~/.aider.conf.yml` と `~/.aider.model.metadata.json` | `.aider.conf.yml` の `openai-api-key` |
| Hermes Agent | `~/.hermes/config.yaml`（Windows: `%LOCALAPPDATA%\hermes\config.yaml`、`HERMES_HOME` 指定時はそのフォルダ） | `~/.hermes/.env` の `NAGIPORT_API_KEY`（config.yaml には `key_env` 参照のみ） |

- 対象クライアントは `--client <id>` で指定できます（id は `opencode` / `crush` / `continue` / `goose` / `zed` / `aider` / `hermes`）。省略すると、対話端末では選択メニューが出ます。非対話環境での既定は OpenCode です。
- **Hermes Agent** は Hermes の仕様どおり、秘密情報は `.env` に置き、`config.yaml` には名前付きカスタムプロバイダ（`providers.nagiport`、`transport: chat_completions`）と `key_env: NAGIPORT_API_KEY` の参照だけを書き込みます。あわせて `model:` の既定も Nagiport の無料モデルに設定されます（`hermes model` ウィザードでカスタムエンドポイントを選んだ場合と同じ状態）。
- **Zed のみ最後に1ステップ残ります。** Zed は API キーを設定ファイルから読みません（仕様）。モデル一覧と接続先は登録されるので、Zed の Settings → AI → LLM Providers で Nagiport を選んでキーを貼るか、Zed を起動するシェルで環境変数 `NAGIPORT_API_KEY` を設定してください。
- **Goose** はキーを環境変数 `NAGIPORT_API_KEY` から読む設計のため、その名前で goose の `secrets.yaml`（goose 公式のフォールバック保存先）にも保存します。OS キーチェーンを使う環境で読み込まれない場合は、環境変数で指定してください。

### 未対応のクライアント

- **Codex CLI** — カスタムプロバイダが OpenAI Responses API 専用となり（Chat Completions 対応は 2026 年に廃止）、Nagiport ゲートウェイは Chat Completions のため接続できません。
- **Cline / Roo Code など VS Code 拡張** — プロバイダ設定が拡張機能内部のストレージ（globalState / SecretStorage）にあり、ファイルから登録する公式な方法がありません。
- **ChatBox / Cherry Studio など** — プロバイダ設定がアプリ内部ストレージにあり、ファイルベースの登録方法が提供されていません。

## このコマンドがすること

1. 選択したクライアントの設定ファイルを読みます。
2. API キーを取得します。取得方法は次の順です。
   - 設定ファイルに保存済みのキーがあれば、ゲートウェイで検証してそのまま再利用します。
   - 無ければブラウザが開き、Nagiport にログインして承認すると、新しい API キーが自動発行されます（キーは `nagiport-setup` というラベルで発行されます）。ブラウザが開けない環境では、承認ページの URL と確認コードが端末に表示されます。
   - ブラウザ連携が使えない場合（非対話環境など）は、従来どおりキーを対話入力します（入力は画面に表示されません）。
3. ゲートウェイの `/v1/models` から現在のモデル一覧を取得し（取得できない場合は内蔵の静的一覧にフォールバック）、Nagiport の定義を既存設定に**マージ**します。他のプロバイダや設定は変更しません。
4. 書き込み前に、既存ファイルのバックアップを同じフォルダに自動作成します。
   - 形式: `<ファイル名>.before-nagiport-YYYYMMDDHHMM`（例: `opencode.json.before-nagiport-202612121030`）
5. 書き込み後、そのキーで接続確認を自動実行します（モデル一覧の取得＋無料モデルへの最小リクエスト）。失敗した場合は、認証／残高・利用枠／ネットワークのどの段階の問題かと対処法を表示します。

再実行しても壊れません。Nagiport 設定が既にある場合は、キーとモデル一覧の更新として扱います。

モデルは現在の 10 モデル（DeepSeek V4.1 Flash 系、Kimi K3.1 Pro、Qwen3.8 27B Abliterated、GLM 5.3 Flash 系、MiniMax M3.1 Flash、Qwen4 35B-A3B Uncensored 無料／有料）に対応し、各クライアントの形式に合わせてコンテキスト上限も書き込まれます。

- 各モデルには、ゲートウェイの実際の上限に合わせた上限値（context = 入力＋出力の合算上限、output = 1リクエストの出力上限）も書き込まれます。これによりクライアントが上限手前でコンテキストを圧縮でき、セッションの途中で上限エラーになるのを防ぎます。
  - 無料モデル（Qwen4 Free）の context は標準の 262,144 です。有料プラン契約中は 524,288 まで上がりますが、このツールはプラン状態を判定しないため標準値を書き込みます。
- ファイルのパーミッションは、既存ファイルのものをそのまま引き継ぎます。新規作成時は `0600`（キーを含むため）で作成します。

### OpenCode の場合に書き込まれる定義

```json
{
  "provider": {
    "nagiport": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Nagiport",
      "options": {
        "baseURL": "https://api.nagiport.com/v1",
        "apiKey": "<入力したキー>"
      },
      "models": {
        "qwen4-35b-a3b-uncensored-free": {
          "name": "Qwen4 35B-A3B Uncensored (Free)",
          "limit": { "context": 262144, "output": 65536 }
        }
      }
    }
  }
}
```

## セキュリティ

- API キーの送信先は `https://api.nagiport.com` のみです。テレメトリや、それ以外の外部送信は一切ありません。
- 入力したキーは画面・ログに出力されません。
- キーはコンソール（https://app.nagiport.com）で発行できます。

## 使い方の詳細

```
npx nagiport-setup                 対話形式で設定（登録先を選択）
npx nagiport-setup --client goose  クライアントを指定して設定
npx nagiport-setup --help          使い方を表示
```

環境変数:

- `NAGIPORT_API_KEY` — 指定するとキー取得を省略します（自動化・CI 用）。
- `NAGIPORT_NO_BROWSER` — 指定するとログイン連携時にブラウザを自動で開きません（URL と確認コードが端末に表示されます）。
- `NAGIPORT_BASE_URL` — 開発・テスト用の接続先オーバーライド（通常は指定不要。指定時は接続先が画面に明示されます）。

成功すると、クライアントごとの実行例が表示されます（例: OpenCode）。

```
opencode run -m nagiport/qwen4-35b-a3b-uncensored-free "Hello"
```

## 開発

```bash
npm test   # node --test によるユニットテスト（パス解決・マージ・接続確認・各クライアント）
```
