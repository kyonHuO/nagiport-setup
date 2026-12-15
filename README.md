# nagiport-setup

Nagiport API を [OpenCode](https://opencode.ai) で使えるようにするための、ワンコマンド導入ツールです。

```bash
npx nagiport-setup
```

Node.js 18 以上が必要です。依存パッケージはありません（Node 標準機能のみで動作します）。
Windows / macOS / Linux に対応しています。

## このコマンドがすること

1. OpenCode のグローバル設定ファイルを読みます。
   - macOS / Linux: `~/.config/opencode/opencode.json`
   - Windows: `%USERPROFILE%\.config\opencode\opencode.json`
   - `XDG_CONFIG_HOME` が設定されている場合はそちらを優先します。
2. API キーを対話入力します（入力は画面に表示されません）。
3. ゲートウェイの `/v1/models` から現在のモデル一覧を取得し（取得できない場合は内蔵の静的一覧にフォールバック）、Nagiport プロバイダ定義を既存設定に**マージ**します。他のプロバイダや設定は変更しません。
4. 書き込み前に、既存ファイルのバックアップを同じフォルダに自動作成します。
   - 形式: `opencode.json.before-nagiport-YYYYMMDDHHMM`（例: `opencode.json.before-nagiport-202612121030`）
5. 書き込み後、そのキーで接続確認を自動実行します（モデル一覧の取得＋無料モデルへの最小リクエスト）。失敗した場合は、認証／残高・利用枠／ネットワークのどの段階の問題かと対処法を表示します。

再実行しても壊れません。Nagiport 設定が既にある場合は、キーとモデル一覧の更新として扱います。

## 変更するファイル

- 変更するのは上記の `opencode.json` 1ファイルだけです（と、そのバックアップ）。
- プロバイダ定義は次の形で追加されます。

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

- 各モデルには、ゲートウェイの実際の上限に合わせた `limit`（context = 入力＋出力の合算上限、output = 1リクエストの出力上限）も書き込まれます。これにより OpenCode が上限手前でコンテキストを圧縮でき、セッションの途中で上限エラーになるのを防ぎます。
  - 無料モデル（Qwen4 Free）の context は標準の 262,144 です。有料プラン契約中は 524,288 まで上がりますが、このツールはプラン状態を判定しないため標準値を書き込みます。

- API キーは OpenCode の標準形式どおり、プロバイダの `options.apiKey` に保存されます。
- ファイルのパーミッションは、既存ファイルのものをそのまま引き継ぎます。新規作成時は `0600`（キーを含むため）で作成します。

## セキュリティ

- API キーの送信先は `https://api.nagiport.com` のみです。テレメトリや、それ以外の外部送信は一切ありません。
- 入力したキーは画面・ログに出力されません。
- キーはコンソール（https://app.nagiport.com）で発行できます。

## 使い方の詳細

```
npx nagiport-setup          対話形式で設定
npx nagiport-setup --help   使い方を表示
```

環境変数:

- `NAGIPORT_API_KEY` — 指定するとキー入力を省略します（自動化・CI 用）。
- `NAGIPORT_BASE_URL` — 開発・テスト用の接続先オーバーライド（通常は指定不要。指定時は接続先が画面に明示されます）。

成功すると、無料モデルの実行例が表示されます。

```
opencode run -m nagiport/qwen4-35b-a3b-uncensored-free "Hello"
```

## 開発

```bash
npm test   # node --test によるユニットテスト（パス解決・マージ・接続確認）
```
