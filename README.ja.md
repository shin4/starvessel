<div align="center">

[简体中文](README.md) &nbsp;·&nbsp; [English](README.en.md) &nbsp;·&nbsp; **日本語**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <img src="docs/assets/logo-light.svg" width="96" alt="StarVessel">
</picture>

# StarVessel

### AI と Harness は、こうやって仕事をしている。

**いちばん理解しやすい Agent Harness。**<br>
毎ターンのコンテキストに何が入り、キャッシュでどれだけ節約でき、ツールとルールがどう引き継がれるのか。舷窓（Porthole）を開けばひと目でわかります。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/local-first-dark.svg">
  <img src="docs/assets/en/local-first-light.svg" width="760" alt="StarVessel は 100% あなたのマシン上で動作します。テレメトリなし、クラウドアカウントなし、クラウド同期なし。モデルへのリクエストは設定したプロバイダーに送信されます。許可したコマンドや外部 Agent も独自に通信することがあります。">
</picture>

[![CI](https://github.com/shin4/starvessel/actions/workflows/ci.yml/badge.svg)](https://github.com/shin4/starvessel/actions/workflows/ci.yml) ![Rust Core](https://img.shields.io/badge/sv--core-2.2k%20LOC%20Sans--I%2FO-111111) ![Local First](https://img.shields.io/badge/100%25-Local%20BYOK-111111)<br>
![macOS](https://img.shields.io/badge/macOS%2014%2B%20arm64-000000?logo=apple&logoColor=white) ![Windows](https://img.shields.io/badge/Windows%2011%20x64-0078D4?logo=windows&logoColor=white)

**[ターンをひとつ追ってみる](#ターンをひとつ追ってみる)** &nbsp;·&nbsp; **[デスク全景](#デスク全景)** &nbsp;·&nbsp; **[クイックスタート](#クイックスタート)** &nbsp;·&nbsp; **[全体構成](#全体構成)** &nbsp;·&nbsp; **[セキュリティとプライバシー](#セキュリティとプライバシー)** &nbsp;·&nbsp; **[ブループリント](docs/blueprint.md)** &nbsp;·&nbsp; **[インタラクティブ構成図](docs/architecture.html)**

<br>

<img src="docs/assets/hero-concept.png" width="832" alt="StarVessel のコアコンセプト：中央の折り紙の星のシャトルは AI モデルの思考を表し、外側のリングは 01 コンテキストの装填、02 ルールと確認、03 ツール結果の還流からなる Harness の透明なワークベンチ。AI は考えることを担い、Harness はすべてのステップを見える場所に並べます。">

</div>

<br>

> [!NOTE]
> UI は中国語と英語に対応しています。中国語のシステムでは中国語、それ以外のシステム言語では英語で表示され、設定でどちらかに固定することもできます（日本語 UI はまだありません）。以下のスクリーンショットは英語 UI と内蔵のデモセッションで、本文中の UI ラベルも英語 UI の表記で示しています。実際のセッションでは、ローカルデーモンが出す文言（エラー、ルールの注意喚起、確認欄の下の説明）は現時点では中国語のままです。冒頭のコンセプトアートのキャプションは中国語です。

## ターンをひとつ追ってみる

**自分の Agent を本当に理解し、使いこなすには？まずは、1 ターンがどう動くのかを見てみましょう。**

あなたがひとこと話しかけると、Harness は裏側で 4 つのことを行い、ツールの結果を持ってモデルに戻り、もう一度考えさせます。これが Agent ループです。以下の各ステップの画像は、すべて実際の UI の一部です。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/loop-dark.png">
  <img src="docs/assets/en/loop-light.png" width="420" alt="4 拍のループ：01 コンテキスト、02 思考、03 ツール（確認待ち）、04 回答。ツール結果は 01 に還流する">
</picture>
</p>

### 01 · コンテキストを装填する

大規模言語モデル自体には記憶がなく、毎ターン、コンテキストを組み立て直して送る必要があります。StarVessel はそれを **システム / ルールと記憶 / ファイルとツール / 会話** の 4 つのバケットに分けた明細として、1 本の構成バーの上に描きます。斜線は再利用されたキャッシュ、塗りつぶしはこのターンで新たに計算された部分、余白はウィンドウの残量です。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/context-dark.png">
  <img src="docs/assets/en/context-light.png" width="420" alt="コンテキスト構成バーと 4 バケット表：24.6k / 128k、キャッシュ再利用 78%、クリックしてその場で展開・ファイル表示">
</picture>
</p>

システムプレフィックスは初回の組み立て後に固定され、**Have AI remember** の内容はメッセージの末尾に追加されます。実際のキャッシュヒットはプロバイダー次第です。舷窓は直近のキャッシュ読み取り量とローカルで推定したコンテキスト量から再利用率を算出します。過去のターンを選んでも当時のキャッシュ情報は復元されません。

<details>
<summary><b>コンテキストに関する 3 つの保証</b>（プレフィックス凍結 · 末尾アンカー · ツールのペアを分断しない）</summary>

<br>

| | 保証 |
| :-- | :-- |
| **システムプレフィックスは永久凍結** | `WirePrompt::system()` は最初のターンの組み立て後に読み取り専用となり、セッション途中で先頭のバイト列を書き換えることは決してありません |
| **末尾に追加** | **Have AI remember** で内容を変更しても、既存のシステムプレフィックスはバイト単位で維持されます。 |
| **ツールのペアは決して分断しない** | アンカー位置は `Assistant(tool_calls)` と `ToolResult` の間を厳密に避け、自動圧縮 `compact()` をまたいでも保持されます |

</details>

### 02 · モデルが考える

モデルが担うのは推論だけです。完了した思考や読み取り、ルールの注意喚起は普段 1 行の要約に静かに折りたたまれており、クリックすれば詳細を確認できます。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/steps-dark.png">
  <img src="docs/assets/en/steps-light.png" width="700" alt="展開したステップ詳細：思考サマリーと、ツール呼び出し前に発動したルールによる注意喚起">
</picture>
</p>

### 03 · ツールを呼ぶ ↺ 還流

モデルがツールを呼ぼうとすると、まずルールを通り、次にあなたを通ります。確認と入力は画面下部のひとつの決定ゾーンにまとまっています。朱色は UI 全体でただひとつのこと、**あなたを待っている** ことだけを意味します。ツールの結果は「ファイルとツール」バケットに書き戻され、01 に戻って次の拍に入ります。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/decision-dark.png">
  <img src="docs/assets/en/decision-light.png" width="716" alt="下部の決定ゾーン：確認待ちの exec コマンド、信頼に関する説明、入力欄。その上には破線で描かれた外部 Agent のサブトラック">
</picture>
</p>

- **実行中の割り込みとキュー**：脱線するのをただ待ってやり直す必要はありません。<kbd>Enter</kbd> で現在のステップ完了後すぐに割り込んで軌道修正、<kbd>⌘</kbd> <kbd>Enter</kbd> で次の作業をキューに追加、<kbd>Esc</kbd> <kbd>Esc</kbd> で穏やかに緊急停止し、子プロセスツリーを片付けます。キャンセルや中断で未送信のまま残った指示は、手動で入力欄に戻せます。自動送信はされません。
- **CJK 入力メソッド（IME）への干渉ゼロ**：メイン入力欄はネイティブの `<textarea>` を堅持し（`contenteditable` は不使用）、`isComposing` + `keyCode === 229` + 50ms のデバウンスを重ねています。変換中は確認バーが自動的に 40px の軽いバーに縮退し、フォーカスを奪ったり文字を取りこぼしたりすることはありません。
- **正直な変更と取り消し**：StarVessel 自身が変更するファイルは、書き込み前に `.undo/` へ自動バックアップされ、ファイル単位の Diff とワンクリックの取り消しに対応します。`exec` コマンドや外部 Agent がディスク上で変更したファイルは、ターン終了後に「外部変更 · 取り消し不可」としてありのまま一覧表示し、`git diff` でのレビューへ案内します。何でも元に戻せるふりは決してしません。
- **外部 Agent** の検出結果は設定画面で確認できます。バックエンドは Codex と ACP への委任に対応していますが、デスクトップの入力欄からはまだ委任できません。図のサブトラックはデモデータです。

### 04 · 回答と仕上げ

成果物を渡す前に、「仕上げ前」スロットに掛けられたルールが決定的にチェックを実行します。ルールとは、普段 AI を軌道修正するときに口にするひとことを、読みやすい `.toml` 1 本として保存し、5 つの固定ライフサイクルスロットに掛けたものです。スロットは **モデルに送る前**、**ツール呼び出し前**、**ツール呼び出し後**、**同じところで行き詰まったとき**、**仕上げ前** の 5 つ。モデルに注意を促すことも、静的なコマンド（`cargo check` など）を決定的に自動実行することもできます。ファイルを削除すれば完全にアンインストールされます。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/rules-dark.png">
  <img src="docs/assets/en/rules-light.png" width="420" alt="舷窓のルールタブ：5 つの平易なタイミング表示でグローバルルールとハッシュ確認済みのプロジェクトルールを区別">
</picture>
</p>

<details>
<summary><b>決定的なルールの例</b>（<code>~/.starvessel/rules/cargo-check.toml</code>）</summary>

<br>

```toml
id = "rust-cargo-check"
name = "Rust 変更後の自動チェック"
slot = "before_stop"
enabled = true

[when]
modified_glob = "**/*.rs"
max_triggers_per_run = 2

[action]
kind = "run"                  # 厳密に静的な argv 配列のみ。シェル展開なし、デフォルトで 30 秒タイムアウト
argv = ["cargo", "check", "--quiet"]
```

</details>

## デスク全景

メインのワークベンチは静かな 2 カラムの「刻度」レイアウトを採用しています。カードも影もなく、ヘアラインだけで領域を区切ります。左にセッションと信頼境界、右側に会話と下部の決定ゾーンを置き、**舷窓（Porthole）** は普段トップバー右上の小さなカプセルに収まります。Paper Light（`#F7F6F3`）と Carbon Dark（`#0B0C0E`）の両テーマにネイティブ対応し、全体で `400`/`600` のウェイトと等幅の数字だけを使います。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/desk-dark.png">
  <img src="docs/assets/en/desk-light.png" width="832" alt="StarVessel の 2 カラムワークベンチ：1 行に折りたたまれた処理経過、正直なファイル変更カード、下部の決定ゾーン、トップバーの舷窓カプセル">
</picture>

舷窓の状態は **トップバーの待機カプセル** と **`⌘.` の 380px ドロワー** の 2 つだけです。普段は視界を邪魔せず、見たいときにだけ開きます。**Demo**（デモ）をクリックしたときだけ 4 拍のループを 1 拍ずつ再生し、終わると静かに止まります。`prefers-reduced-motion` には厳密に従います。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/lens-states-dark.png">
  <img src="docs/assets/en/lens-states-light.png" width="832" alt="舷窓の 2 つの状態：トップバーの待機カプセルと 380px の舷窓ドロワー。読み方の凡例付き">
</picture>

| キー | 動作 |
| :-- | :-- |
| <kbd>⌘</kbd> <kbd>.</kbd> | トップバーカプセル ⇄ 380px の舷窓ドロワー |
| <kbd>Enter</kbd> / <kbd>⌘</kbd> <kbd>Enter</kbd> | 実行中に割り込んで軌道修正 / 次のステップをキューに追加 |
| <kbd>Esc</kbd> <kbd>Esc</kbd> | 緊急停止して子プロセスツリーを片付ける |
| <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>F</kbd> / <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>R</kbd> | その場でフォークして別案を試す / ルールを開く |
| <kbd>⌘</kbd> <kbd>K</kbd> / <kbd>⌘</kbd> <kbd>,</kbd> | コマンドパレット / 設定 |

<sub>Windows では <kbd>⌘</kbd> を <kbd>Ctrl</kbd> に読み替えてください。</sub>

<details>
<summary><b>舷窓を開いたときの全体像</b>（会話と 380px の舷窓ドロワーを並べて確認）</summary>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/lens-dark.png">
  <img src="docs/assets/en/lens-light.png" width="832" alt="380px の舷窓ドロワーを開いた StarVessel：4 拍のループ、1 本のコンテキスト構成バー、4 バケット明細">
</picture>

| | |
| :-- | :-- |
| **4 拍のループ、クリックした行で止まる** | `01 コンテキスト · 02 思考 · 03 ツール · 04 回答` の各行をクリックするとその拍で止まり、対応するバケットが連動してハイライトされます。`‹ T02 ›` でターン切り替えも可能 |
| **1 本の構成バーとインライン展開** | ウィンドウ上限に対する 1 本のバー（斜線 = キャッシュ再利用、塗りつぶし = 新規計算、余白 = 残量）。各バケットをその場で展開し、読み込んだファイルをそのまま開けます |
| **一時メモと長期ルールの明確な分離** | **Have AI remember** はこのセッション限り、繰り返し使う約束は平易な **Rules** タブに整理。**Branches** タブは実際にフォークしたときだけ現れます |

</details>

<details>
<summary><b>O(1) フォーク：任意のターンからその場で新しい案を試す</b></summary>

<br>

任意のターンで別の方向を試したくなったら、その場で `O(1)` の **フォーク** により新しい案を分岐できます。ディスク上のファイルはそのままで、元のメインラインを汚しません。フォークを作ると、舷窓に **Branches** タブが自動で現れます。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/branches-dark.png">
  <img src="docs/assets/en/branches-light.png" width="420" alt="フォーク時に現れる Branches タブ：O(1) の因果フォークツリー">
</picture>
</p>

</details>

## StarVessel はあなたに向いていますか

多くの Agent ツールは、コンテキスト、キャッシュ、ツールループをブラックボックスの中に隠しています。順調なときは確かに楽ですが、ひとたび脱線したり、トークンを浪費したり、コードを壊したりすると、どのステップでおかしくなったのかまったくわかりません。その対極にある純粋なミニマリズムのツールは、過程を見通し、その場で軌道修正し、最後の一線を守るための手がかりまで一緒に削ぎ落としてしまいました。

StarVessel は、その仕組み全体を見える場所に出します。

- **毎ターン、実際に何が起きたのかがわかる**：コンテキストに入った 4 つのバケット、KV キャッシュの再利用量、モデルがなぜそのツールを呼んだのか、どのルールが止めたのか、あるいは自動でチェックを走らせたのか。`⌘.` で舷窓（Porthole）を開けばひと目でわかります。
- **走っている途中でいつでも舵を取れる**：`Enter` で現在のステップ終了後すぐに割り込んで軌道修正、`⌘Enter` で次のステップをキューに追加。IME の変換中は確認カードが自動的に 40px の軽いバーに縮退し、フォーカスを奪ったり文字を取りこぼしたりしません。
- **使うほど手に馴染み、習慣は数行の平文になる**：ふと口にした軌道修正のひとことを、ワンクリックで `~/.starvessel/rules/*.toml` に保存できます（モデルへの注意喚起、または静的な `cargo check` の自動実行）。ファイルを削除すれば完全にアンインストールされ、ブラックボックスなプラグイン税はありません。
- **ローカル保存** ではセッションをプレーンテキストの `.jsonl` に、API キーをシステムのキーチェーンに保存します。セッションを削除すると、添付ファイル、取り消し用バックアップ、破損した末尾の退避データも削除されます。作業フォルダーのファイルは変わりません。

**AI と Harness がどう連携して仕事をしているのか** を理解したい方、過程の透明性といつでも割り込んで軌道修正できることを重視する方、ワークベンチを少しずつ自分の手に馴染む形へ整えていくのが好きな方に向いています。無人で動く超長時間の複雑なタスクが必要な方や、過程をまったく気にせずクラウドに全面的に任せられるブラックボックスだけが欲しい方には、StarVessel は必要ありません。

**macOS 14+（`arm64`）** と **Windows 11（`x64`）** に対応しています（Windows `arm64` は実験的）。100% ローカルファーストの BYOK で、デスクトップアプリと `sv` コマンドラインを提供します。

## クイックスタート

**1 · 環境を確認し、基本テストを実行する。** Rust `stable`、Node.js `>= 22.13`、`pnpm`（`11.21.0`）が必要です。

macOS では Xcode Command Line Tools が必要です。Windows では MSVC C++ Build Tools、Windows SDK、WebView2、PowerShell 7、シェルスクリプト用の Git Bash をインストールしてください。[Tauri の前提条件](https://v2.tauri.app/start/prerequisites/)も参照してください。

```sh
cargo test --workspace
pnpm install && pnpm run typecheck:ui && pnpm run test:ui && pnpm run build:ui
bash scripts/check-invariants.sh
```

**2 · デスクトップアプリをローカルでビルドする。** お使いの環境に合うコマンドを実行してください。macOS のローカルビルドにはアドホック署名を使うため、Developer ID 証明書は不要です。

```sh
# macOS arm64（この Mac での使用に限定。dist/macos/ に .dmg を生成）
bash scripts/package-macos.sh --ad-hoc

# Windows x64（標準インストーラーと、WebView2 同梱のオフラインインストーラー）
pwsh -File scripts/package-windows.ps1
```

<sub>Windows ではスクリプトが軽量な標準インストーラーと、Evergreen Standalone WebView2 を同梱したオフラインインストーラーを生成します。GitHub Actions で **Package Windows** ワークフローを手動実行して入手することもできます。どちらも現時点では未署名（初回起動時に SmartScreen の警告が出ます）で、Windows 11 実機での検証はまだです。</sub>

> [!NOTE]
> **Windows ではどのインストーラーを選べばよいですか？** 通常は `StarVessel-<バージョン>-win-x64-setup.exe`（約 7 MB）で十分です。Windows 11 には WebView2 が標準搭載されており、見つからない場合はインストーラーがネットワーク経由で自動的に追加します。`StarVessel-<バージョン>-win-x64-offline-webview2-setup.exe`（約 290 MB）が必要なのは、そのマシンに **WebView2 がなく、インストール時に Microsoft のダウンロードサーバーにも接続できない** 場合だけです（オフラインのマシン、企業の閉域ネットワーク、WebView2 を削除・無効化した Windows イメージなど）。完全な WebView2 ランタイムを同梱しており、ネットワークに一切接続せずにインストールできます。

**3 · キーを入力し、フォルダーを開いて作業を始める。** <kbd>⌘</kbd> <kbd>,</kbd>（Windows では <kbd>Ctrl</kbd> <kbd>,</kbd>）で設定を開いて API キーを保存し（システムのキーチェーンに保存され、対象のホストにバインドされます）、ローカルのコードフォルダーを開くか、まずは純粋な会話から始めます。

初期設定は `deepseek / deepseek-flash` です。**送信ボタンの隣のモデル名**をクリックするか、コマンドパレットで「Switch model」を選びます。左側でプロバイダーを選び、右側でモデル ID を選択または入力します。候補にはローカルのプリセット、設定、会話履歴を使用し、利用権限の問い合わせは行いません。キーがない場合は「Manage keys」で登録してから選択画面に戻ります。キーを保存してもモデルは切り替わりません。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/models-dark.png">
  <img src="docs/assets/en/models-light.png" width="832" alt="送信ボタンの隣でプロバイダーとモデルを切り替える">
</picture>

選択は現在のセッションとその分岐に適用され、再起動後も保持されます。実行中と確認待ちの間は変更できません。前回のプロバイダーが異なる場合や不明な場合は、関連する履歴を送信する前に確認します。

「Use default」で既定値に戻せます。新規セッションと既定値を使うセッションの設定を変更するには、`~/.starvessel/config.toml` の最上位の項目を編集してアプリを再起動します。

```toml
active_provider = "deepseek"
active_model = "deepseek-flash"
```

入力欄と舷窓に次のリクエストの送信先が表示されます。明示的な設定は保持されます。

<details>
<summary><b>最初から最後までターミナルで動かすこともできます</b>（<code>sv run</code> · <code>sv daemon --stdio</code>）</summary>

<br>

同じ設定ディレクトリで `sv run` を使うときは、先にデスクトップアプリを終了してください。`--workspace .` で現在のフォルダーへのアクセスを許可します。省略するとチャット専用になります。`--provider` と `--model` で今回だけ設定を上書きできます。

```sh
cargo run -p sv-daemon -- run --workspace . "README.md を読んで、中心となる設計を要約して"   # フォアグラウンドの対話確認モード
cargo run -p sv-daemon -- daemon --stdio                                       # 親デスクトップシェル用の特権パイプモード
```

</details>

<details>
<summary><b>macOS 版の配布 · Developer ID 署名と Apple の公証</b></summary>

配布用の署名には、キーチェーンに有効な `Developer ID Application` 署名 ID が必要です。スクリプトが自動で検索しますが、`--identity` で指定することもできます。次のいずれかのコマンドを使います。どちらにも `--ad-hoc` は付けません。

```sh
# 署名のみ
bash scripts/package-macos.sh

# 署名後に Apple に公証を申請し、公証チケットを .dmg に添付
bash scripts/package-macos.sh --notarize
```

公証を申請する場合は、キーチェーンに保存した `notarytool` プロファイルの名前を `SV_NOTARY_PROFILE` に設定します。`APPLE_ID`、`APPLE_TEAM_ID`、`APPLE_APP_SPECIFIC_PASSWORD` の 3 つをすべて設定する方法もあります。どちらのコマンドにも `--keychain-smoke` を追加すると、署名後にキーチェーンへのアクセス権を確認できます。

</details>

## 対応モデルと外部 Agent 連携

DeepSeek · Anthropic Claude · OpenAI (Chat & Responses) · Google Gemini · Zhipu GLM · Kimi · Qwen · MiniMax · Ollama · LM Studio · ローカルのマルチプロトコルゲートウェイ（yetone/magpie · vLLM）· OpenAI / Anthropic 互換の任意のエンドポイント

上記はドライバーとプリセットの対応範囲です。現在の設定画面でキーを保存できるのは DeepSeek、Anthropic、OpenAI、Google、`local-magpie` です。プロトコルが異なる場合、互換性のない暗号化された思考データは除外されます。

<details>
<summary><b>手元のゲートウェイや推論サーバーを再利用する</b>（<code>~/.starvessel/providers.toml</code>）</summary>

<br>

ローカルの [magpie](https://github.com/yetone/magpie) の接続先を `~/.starvessel/providers.toml` に追加します。その接続先に紐づけたキーを `local-magpie` に保存し、上の手順でプロバイダーとモデルを選択します。

```toml
[providers.local-magpie]
wire = "openai_chat"
base_url = "http://127.0.0.1:3425/v1"
```

</details>

## 全体構成

責務の明確な 5 つの Rust クレートと、ごく薄い Tauri v2 シェルで構成されています。組み込みのスクリプト VM も、ブラックボックスなミドルウェアもありません。中核の `sv-core` は **純粋同期 Rust 2,200 行** 以内に固定され、CI が非同期・ネットワーク・OS への依存を静的に禁止しているため、午後ひとつで読み通せます。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/architecture-dark.svg">
  <img src="docs/assets/en/architecture-light.svg" width="832" alt="StarVessel の全体構成：React UI は CoreClient を経由して薄い Tauri v2 シェルに接続し、親子間のプライベートな --stdio パイプを通じて sv-daemon、純粋同期の心臓部 sv-core、4 プロトコルの sv-llm、ローカルランタイム sv-runtime を駆動する">
</picture>

<details>
<summary><b>5 クレートとデスクトップアプリのソース規模とハード不変条件</b>（Rust 合計 10,691 LOC）</summary>

<br>

| モジュール | 責務 | 実測規模 | CI のハード不変条件 |
| :-- | :-- | --: | :-- |
| [`crates/sv-types`](crates/sv-types) | 型コントラクトの唯一の正。`bindings.ts` をエクスポート | 894 LOC | `ts-rs` によるドリフトゼロ検証、`tauri-specta` 不使用 |
| [`crates/sv-core`](crates/sv-core) | 5 フェーズの `loop_fsm`、プレフィックスを保持する `context`、`tree`、5 スロットの `rules` | 2,197 / 2,200 LOC | **100% 純粋同期**。`tokio`/`reqwest`/OS 依存を厳禁。単体テスト 59 件を 0.00 秒で実行 |
| [`crates/sv-llm`](crates/sv-llm) | 4 本の薄い HTTP/SSE ドライバー + `ThoughtBlock` + `providers.toml` | 1,712 LOC | ベンダー SDK ゼロ、オフライン Golden SSE 回帰 7 セット |
| [`crates/sv-runtime`](crates/sv-runtime) | 6 つのツール、`PathFacts`、`.undo/`、JSONL v1、CJK 検索、`codex`/`acp` | 3,287 LOC | macOS `killpg` + Windows Job Object による孤児プロセスゼロ |
| [`crates/sv-daemon`](crates/sv-daemon) | 単一バイナリ `sv`、`EffectExecutor`、デュアルチャネル IPC、システムキーチェーン | 2,601 LOC | `interprocess` 依存ゼロ、`m0_5` セキュリティテスト（macOS 19 件、Windows 20 件） |
| [`apps/desktop-tauri`](apps/desktop-tauri) | ごく薄い Tauri v2 ホスト、`--stdio`、`sv-asset://`、厳格な CSP | 1,103 LOC | 4 ファイルで差し替え可能なシェル層 |
| [`apps/ui`](apps/ui) | 静かな 2 カラムワークベンチと 2 状態の舷窓フロントエンド | 13,173 LOC | `@tauri-apps/*` は `tauri-bridge.ts` のみに限定。Vitest 40/40 + Playwright 28/28 |

</details>

## セキュリティとプライバシー

冒頭に掲げた 100% ローカル動作とテレメトリゼロの約束に加え、StarVessel は権限の境界についても同じように率直です。

- **デュアルチャネルによる権限分離**：確認の承認、信頼モードの変更、ルールの保存、キーチェーンの読み書き、外部 Agent への委任といった特権コマンドは、親デスクトップシェルがプライベートな匿名 `--stdio` パイプ経由で送るリクエスト **のみ** 受け付けます。外部向けの UDS（`0600`）と Windows Named Pipe（保護された SDDL DACL。制限付きトークンにはカーネルが直接 `ERROR_ACCESS_DENIED` を返します）で開放されるのは、読み取り・割り込み・キャンセルだけです。
- **キーとホストの紐づけ。** 設定画面は入力と送信の際に平文のキーを扱い、保存に成功したときや画面を閉じたときに入力欄をクリアします。保存先はシステムのキーチェーンで、画面から取得できるのは設定状態とマスク済みのヒントだけです。ホストやポートを変えると再承認が必要です。`exec` と外部 Agent の子プロセスの環境からは `STARVESSEL_*` と読み込み済みのキーの値が除去されます。
- **ネットワーク通信。** プロンプト、関連コード、ツールの結果は選択したモデルプロバイダーに送信されます。`localhost` とループバック IP 以外は原則 HTTPS が必要です。信頼できる LAN のプライベート IP に限り、ユーザーの `providers.toml` の `[providers.<id>]` に `allow_insecure_lan_http = true` を指定できます。HTTP ではキーと内容が平文で送信されます。許可したコマンド、ルール、外部 Agent は独自に通信できます。
- **正直な Route A の境界（OS レベルのサンドボックスなし）**：v2.0 では macOS と Windows のどちらでも OS サンドボックスを有効にしていません。組み込みの 6 つのツールのうち、ファイル系ツール（`read`/`write`/`edit`/`grep`/`find`）は `PathFacts`（正規化パス + シンボリックリンクの再検証）によって許可されたワークスペース内に厳密に閉じ込められます。ローカルの `exec` は現在のユーザー権限で実行され、macOS の `setpgid`/`killpg` と Windows Job Object によるプロセスツリーの後片付け、クロスプラットフォームの高リスクコマンド警告、そしてデフォルトの「毎回確認する」モードを備えています。
- **プロジェクトルールの信頼には上限がある**：リポジトリに同梱された `<workspace>/.starvessel/` のルールでは、`allow`、`providers.toml` の上書き、未確認の自動 `run` がハードに禁止されています。初回の読み込み時と内容の変更時には必ずハッシュ確認が必要で、設定ディレクトリへの書き込みはどの信頼モードでも必ず確認ダイアログが表示されます。現在のデスクトップ版にはプロジェクトのハッシュを承認する画面がないため、未承認のルールは無効のままです。

## ドキュメント

以下のドキュメントは中国語で書かれています。

| | |
| :-- | :-- |
| **[プロダクトとエンジニアリングのブループリント](docs/blueprint.md)** | アーキテクチャ上の決定事項の全体、5 クレートの境界、ステートマシン、JSONL v1 仕様、段階的なロードマップ |
| **[インタラクティブ構成図](docs/architecture.html)** | ブラウザーで直接開き、割り込み・取り消し・協調・シェル切り替えをシナリオごとに順を追って確認できます |
| **[リポジトリのアーキテクチャ上のレッドライン](AGENTS.md)** | ハード不変条件、依存の方向、検証の規律 |

## 現在の進捗

- [x] **M0 – M3 をフルスタックで実装済み**：5 クレートの Rust コア、`sv run` CLI、薄い Tauri v2 シェル、プレフィックスを保持する末尾アンカー、2 カラムの「刻度」メイン画面、2 状態の舷窓ドロワー。
- [x] **両 OS の CI と Git 履歴のシークレット検査**：`main` の [e9724c9](https://github.com/shin4/starvessel/commit/e9724c9) は、`macos-latest` と `windows-latest` で Rust / Clippy / Tauri / UI 単体テスト / Playwright Chromium & WebKit がすべて通過（最新の状態はページ上部のバッジを参照）。Windows ネイティブの Named Pipe SDDL 拒否と Job Object の実測を含みます。
- [x] **macOS `arm64` の署名と公証の検証結果（[e38fdb2](https://github.com/shin4/starvessel/commit/e38fdb2) に記録）**：Developer ID 署名済みの `StarVessel.app`（21 MB）と `.dmg`（9.8 MB）が Apple の公証に合格し staple 済み。Gatekeeper では Notarized Developer ID と表示されます。Keychain ACL のスモークテストにも合格。
- [ ] **v2.0 リリースの仕上げ**：Windows 11 実機でのオフライン WebView2 インストーラーと CJK IME の検証。

## ライセンスとコントリビューション

StarVessel は [MIT ライセンス](LICENSE) のもとで公開されています。同梱の Geist / Geist Mono フォントは SIL OFL 1.1 に従い、ライセンス全文は [`apps/ui/public/licenses/`](apps/ui/public/licenses) にあります。コントリビューションの前に [CONTRIBUTING.md](CONTRIBUTING.md) をお読みください。セキュリティ上の問題は公開 Issue にせず、[SECURITY.md](SECURITY.md) の手順に従って非公開で報告してください。
