<div align="center">

[简体中文](README.md) &nbsp;·&nbsp; [English](README.en.md) &nbsp;·&nbsp; **日本語**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <img src="docs/assets/logo-light.svg" width="96" alt="StarVessel">
</picture>

# StarVessel

### AI と Harness は、こうやって仕事をしている。

**仕組みがわかる Agent Harness。**<br>
舷窓（Porthole）を開くと、送った質問から、星舟が読んだファイル、実行したコマンド、その結果まで順にたどれます。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/local-first-dark.svg">
  <img src="docs/assets/en/local-first-light.svg" width="760" alt="StarVessel は 100% あなたのマシン上で動作します。テレメトリなし、クラウドアカウントなし、クラウド同期なし。モデルへのリクエストは設定したプロバイダーに送信されます。許可したコマンドやルール も独自に通信することがあります。">
</picture>

[![CI](https://github.com/shin4/starvessel/actions/workflows/ci.yml/badge.svg)](https://github.com/shin4/starvessel/actions/workflows/ci.yml) ![Rust Core](https://img.shields.io/badge/sv--core-2.0k%20LOC%20Sans--I%2FO-111111) ![Local First](https://img.shields.io/badge/100%25-Local%20BYOK-111111)<br>
![macOS](https://img.shields.io/badge/macOS%2014%2B%20arm64-000000?logo=apple&logoColor=white) ![Windows](https://img.shields.io/badge/Windows%2011%20x64-0078D4?logo=windows&logoColor=white) [![Product Hunt の注目プロダクトに選出](docs/assets/product-hunt-featured.svg)](https://www.producthunt.com/products/starvessel)

**[ターンをひとつ追ってみる](#ターンをひとつ追ってみる)** &nbsp;·&nbsp; **[デスク全景](#デスク全景)** &nbsp;·&nbsp; **[ダウンロードとクイックスタート](#クイックスタート)** &nbsp;·&nbsp; **[全体構成](#全体構成)** &nbsp;·&nbsp; **[セキュリティとプライバシー](#セキュリティとプライバシー)** &nbsp;·&nbsp; **[ブループリント](docs/blueprint.md)** &nbsp;·&nbsp; **[インタラクティブ構成図](docs/architecture.html)**

<br>

<a href="https://shin4.github.io/starvessel/en/#demo">
  <img src="docs/assets/en/porthole-demo-en.webp" width="832" alt="舷窓のデモを見る（英語・30秒）。ひとつのメッセージから始まる2回のリクエストを追います。">
</a><br>
<a href="https://shin4.github.io/starvessel/en/#demo">舷窓のデモを見る（英語・30秒）</a>

</div>

<br>

> [!NOTE]
> UI は中国語と英語に対応しています。中国語のシステムでは中国語、それ以外のシステム言語では英語で表示され、設定でどちらかに固定することもできます（日本語 UI はまだありません）。以下のスクリーンショットは英語 UI とオフラインのテストデータで、本文中の UI ラベルも英語 UI の表記で示しています。実際のセッションでは、ローカルデーモンが出す文言（エラー、ルールの注意喚起、確認欄の下の説明）は現時点では中国語のままです。

## ターンをひとつ追ってみる

**自分の Agent を本当に理解し、使いこなすには？まずは、1 ターンがどう動くのかを見てみましょう。**

メッセージを送ると 1 ターンが始まります。舷窓は、その中のモデルへのリクエストを 1 回につき 1 区画で描きます。バーはモデルに送った内容の全体で、その下にモデル、あなた、星舟、ルールがそれぞれ何をしたかが並びます。下図では、モデルがテストの実行を求め、星舟が `cargo test` を実行し、右側の線がその結果をリクエスト 2 に運び、モデルが回答しています。どの行も、開くと実際のコマンド、所要時間、出力を確認できます。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/loop-dark.png">
  <img src="docs/assets/en/loop-light.png" width="420" alt="2 ターン目の 2 回のモデルリクエスト。リクエスト 1 でモデルがコマンドの実行を求め、星舟が cargo test を 850 ms で実行し、出力が展開されています。右側の線が結果をリクエスト 2 に運び、モデルが回答します。">
</picture>
</p>

### コンテキストに含まれるもの

舷窓の下半分には、選択中のリクエストの内容が **システム**、**ルールとメモ**、**ファイルとツール**、**会話** に分けて常に表示されます。下図は `tests/auth_test.rs` を読んだ直後のリクエストです。ファイルとツールが約 1.9k トークン、会話が 100 トークン増え、合計で約 2.0k トークン増えました。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/context-dark.png">
  <img src="docs/assets/en/context-light.png" width="420" alt="リクエスト 2 のコンテキスト：24.6k / 128k、再利用 19.2k、新規計算は約 5.4k。Files &amp; tools が展開され、ファイルの場所を開けます。">
</picture>
</p>

同じリクエストの入力は推定 24.6k トークンです。プロバイダーが報告したキャッシュ再利用分は約 19.2k、新たに計算した分は推定 5.4k です。バーの斜線は再利用分、塗りつぶしは新規計算分、空白は残りの容量です。上で別のリクエストを選ぶと、開いた分類はそのままで内容だけが切り替わるため、見比べられます。キャッシュの報告がない場合はその旨を示します。初回の組み立て後はシステムの先頭部分を固定し、**Have AI remember** で追加した内容は履歴の末尾に追記します。

<details>
<summary><b>コンテキストに関する 3 つの保証</b>（プレフィックス凍結 · 末尾アンカー · ツールのペアを分断しない）</summary>

<br>

| | 保証 |
| :-- | :-- |
| **システムプレフィックスは永久凍結** | `WirePrompt::system()` は最初のターンの組み立て後に読み取り専用となり、セッション途中で先頭のバイト列を書き換えることは決してありません |
| **末尾に追加** | **Have AI remember** で内容を変更しても、既存のシステムプレフィックスはバイト単位で維持されます。 |
| **ツールのペアは決して分断しない** | アンカー位置は `Assistant(tool_calls)` と `ToolResult` の間を厳密に避け、自動圧縮 `compact()` をまたいでも保持されます |

</details>

### 1 ターンでモデルに何度もリクエストする理由

モデルは直接回答することも、先に星舟にファイルの読み取りやテストの実行を頼むこともできます。結果がそろうたびに、モデルへもう一度リクエストします。同じターンのバーは 1 本の目盛りを共有するので、どのリクエストでどれだけ増えたかがひと目で分かります。**Model** の行を開くと、使われたモデル、出力量、記録された推論の要約を確認できます。リクエストが 6 回を超えたターンでは、完了した定型のリクエストが 1 行ずつに折りたたまれ、失敗と承認待ちの操作はそのまま表示されます。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/steps-dark.png">
  <img src="docs/assets/en/steps-light.png" width="700" alt="展開した推論の要約と、テストの手順から Porthole を開く矢印。">
</picture>
</p>

### 実際の操作を確かめる

星舟がルールに沿ってモデルの提案を確認します。判断が必要なときは入力欄のそばにコマンドが表示され、実行、引数の編集、スキップを選べます。朱色は **あなたの判断待ち** を表します。

チャットの手順の横にある ↗ から該当する呼び出しに移動できます。舷窓の **StarVessel** や **Rule** の行を開くと、引数、所要時間、出力が表示されます。引数を変更した場合は元の提案と比較できます。スキップ、中断、結果が不明な操作は区別して表示し、古いセッションでは記録された情報だけを表示します。**Show in chat** で元の手順が開きます。取り消しはターン単位です。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/decision-dark.png">
  <img src="docs/assets/en/decision-light.png" width="716" alt="下部の決定ゾーン：確認待ちの exec コマンド、信頼に関する説明、入力欄">
</picture>
</p>

- **実行中の割り込み**。<kbd>Enter</kbd> で現在のステップの直後に指示を加え、<kbd>Esc</kbd> を 2 回押すと実行を停止して子プロセスツリーを終了します。中断後は未送信の指示を手動で入力欄に戻せます。
- **CJK 入力メソッド（IME）への干渉ゼロ**：メイン入力欄はネイティブの `<textarea>` を堅持し（`contenteditable` は不使用）、`isComposing` + `keyCode === 229` + 50ms のデバウンスを重ねています。変換中は確認バーが自動的に 40px の軽いバーに縮退し、フォーカスを奪ったり文字を取りこぼしたりすることはありません。
- **正直な変更と取り消し**：StarVessel 自身が変更するファイルは、書き込み前に `.undo/` へ自動バックアップされ、ファイル単位の Diff とワンクリックの取り消しに対応します。`exec` コマンド がディスク上で変更したファイルは、ターン終了後に「外部変更 · 取り消し不可」としてありのまま一覧表示し、`git diff` でのレビューへ案内します。何でも元に戻せるふりは決してしません。
- **以前のセッションを開く**。過去の外部エージェントへの委任記録を閲覧できます。未送信の追加指示は下書きとして手動で復元でき、セッションを開いても自動送信されません。

### 適用されたルールを確認する

適用された注意事項や実行したチェックは、それが働いたリクエストの中に並びます。**Rules** はルールをループの図の上に示します。モデルに送る前、ツール呼び出しの前後、行き詰まったとき、終了前にどのルールがあり、最後にどのターンで働いたかが分かります。各時点の横の + から、全体に適用する注意事項や終了前の静的チェック（例 `cargo check`）を追加できます。途中の指示を注意事項として保存することもできます。プロジェクト、ファイル、コマンドの条件は `.toml` で指定します。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/rules-dark.png">
  <img src="docs/assets/en/rules-light.png" width="420" alt="舷窓のルールタブ：ループを 1 本の線で描き、5 つの時点にグローバルルールとハッシュ確認済みのプロジェクトルールを配置。終了前のチェックには前回の結果が付きます">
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

`⌘.` または上部の **Porthole** で右側に **幅 380px のドロワー** が開きます。チャットのターン番号を押すと、そのターンを直接確認できます。読み取りや検索が連続して 3 回以上成功した場合は 1 行にまとめられ、クリックで展開できます。行を開いて **Show in chat** を押すと、チャットの元の位置に移動します。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/lens-states-dark.png">
  <img src="docs/assets/en/lens-states-light.png" width="832" alt="舷窓の 2 つの状態：トップバーの待機カプセルと 380px の舷窓ドロワー。読み方の凡例付き">
</picture>

| キー | 動作 |
| :-- | :-- |
| <kbd>⌘</kbd> <kbd>.</kbd> | トップバーカプセル ⇄ 380px の舷窓ドロワー |
| <kbd>Enter</kbd> / <kbd>Shift</kbd> <kbd>Enter</kbd> | 実行中に割り込む / 改行 |
| <kbd>Esc</kbd> <kbd>Esc</kbd> | 緊急停止して子プロセスツリーを片付ける |
| <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>F</kbd> / <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>R</kbd> | その場でフォークして別案を試す / ルールを開く |
| <kbd>⌘</kbd> <kbd>,</kbd> | 設定を開く |

<sub>Windows では <kbd>⌘</kbd> を <kbd>Ctrl</kbd> に読み替えてください。</sub>

<details>
<summary><b>舷窓を開いたときの全体像</b>（会話と 380px の舷窓ドロワーを並べて確認）</summary>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/lens-dark.png">
  <img src="docs/assets/en/lens-light.png" width="832" alt="舷窓に描かれた今回のターンの 2 回のリクエスト。読み取ったファイルがリクエスト 2 に入り、承認待ちのコマンドは朱色で示され、下にリクエスト 2 のコンテキストが並びます。">
</picture>

| | |
| :-- | :-- |
| **往復をすべて図に** | モデルへのリクエストごとに 1 区画を描き、モデル、あなた、星舟、ルールが何をしたかを示します。右側の線は、結果が次のリクエストに入ったことを表します。 |
| **コンテキストと増減** | 選択したリクエストに合わせてバーと 4 分類の内訳が切り替わります。**Files & tools** を開くとファイルの場所を確認できます。 |
| **一時メモと長期ルールの明確な分離** | **Have AI remember** はこのセッション限り、繰り返し使う約束は平易な **Rules** タブに整理。**Branches** タブは実際にフォークしたときだけ現れます |

</details>

<details>
<summary><b>O(1) フォーク：任意のターンからその場で新しい案を試す</b></summary>

<br>

任意のターンで別の方向を試したくなったら、その場で `O(1)` の **フォーク** により新しい案を分岐できます。ディスク上のファイルはそのままで、元のメインラインを汚しません。フォークを作ると、舷窓に **Branches** タブが自動で現れ、分岐ごとに 1 本の線と、分かれ元のターンが示されます。

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/branches-dark.png">
  <img src="docs/assets/en/branches-light.png" width="420" alt="フォーク時に現れる Branches タブ：分岐ごとに 1 本の線。新しい分岐はターン 03 から始まります">
</picture>
</p>

</details>

## StarVessel はあなたに向いていますか

多くの Agent ツールは、コンテキスト、キャッシュ、ツールループをブラックボックスの中に隠しています。順調なときは確かに楽ですが、ひとたび脱線したり、トークンを浪費したり、コードを壊したりすると、どのステップでおかしくなったのかまったくわかりません。その対極にある純粋なミニマリズムのツールは、過程を見通し、その場で軌道修正し、最後の一線を守るための手がかりまで一緒に削ぎ落としてしまいました。

StarVessel は、その仕組み全体を見える場所に出します。

- **ターンごとに何が起きたかを確認する**。`⌘.` で舷窓を開くと、モデルと星舟の往復を順にたどれます。ツール、ルール、個別のリクエストを開くと、実行結果、入力の変化、キャッシュの再利用量を確認できます。
- **走っている途中でいつでも舵を取れる**：`Enter` で現在のステップ終了後すぐに割り込み、軌道を修正できます。IME の変換中は確認カードが自動的に 40px の軽いバーに縮退し、フォーカスを奪ったり文字を取りこぼしたりしません。
- **使うほど手に馴染み、習慣は数行の平文になる**：ふと口にした軌道修正のひとことを、ワンクリックで `~/.starvessel/rules/*.toml` に保存できます（モデルへの注意喚起、または静的な `cargo check` の自動実行）。ファイルを削除すれば完全にアンインストールされ、ブラックボックスなプラグイン税はありません。
- **ローカル保存** ではセッションをプレーンテキストの `.jsonl` に、API キーをシステムのキーチェーンに保存します。セッションを削除すると、添付ファイル、取り消し用バックアップ、破損した末尾の退避データも削除されます。作業フォルダーのファイルは変わりません。

**AI と Harness がどう連携して仕事をしているのか** を理解したい方、過程の透明性といつでも割り込んで軌道修正できることを重視する方、ワークベンチを少しずつ自分の手に馴染む形へ整えていくのが好きな方に向いています。無人で動く超長時間の複雑なタスクが必要な方や、過程をまったく気にせずクラウドに全面的に任せられるブラックボックスだけが欲しい方には、StarVessel は必要ありません。

**macOS 14+（`arm64`）** と **Windows 11（`x64`）** に対応しています（Windows `arm64` は実験的）。100% ローカルファーストの BYOK で、デスクトップアプリと `sv` コマンドラインを提供します。

## クイックスタート

**1 · [StarVessel v2.0.0](https://github.com/shin4/starvessel/releases/tag/v2.0.0) をダウンロードしてインストールする**

| 対応環境 | インストーラー | インストール方法 |
| --- | --- | --- |
| macOS 14 以降 · Apple シリコン | [DMG · 8.9 MiB](https://github.com/shin4/starvessel/releases/download/v2.0.0/StarVessel-2.0.0-macos-arm64.dmg) | DMG を開き、StarVessel を「アプリケーション」にドラッグします。 |
| Windows 11 x64 | [標準版 · 7.1 MiB](https://github.com/shin4/starvessel/releases/download/v2.0.0/StarVessel-2.0.0-win-x64-setup.exe) | 通常はこちらを選んでください。WebView2 がない場合は、インストール時に自動でダウンロードします。 |
| Windows 11 x64 | [オフライン版 · 290.5 MiB](https://github.com/shin4/starvessel/releases/download/v2.0.0/StarVessel-2.0.0-win-x64-offline-webview2-setup.exe) | WebView2 ランタイムを同梱しているため、インターネットに接続せずにインストールできます。 |

Windows 版のインストーラーはどちらも未署名です。初回起動時に SmartScreen の警告が表示されることがあります。ダウンロードしたファイルは [SHA256SUMS.txt](https://github.com/shin4/starvessel/releases/download/v2.0.0/SHA256SUMS.txt) で検証できます。

<details>
<summary><b>ソースからビルドする（任意）</b></summary>

**環境を確認し、基本テストを実行する。** Rust `stable`、Node.js `>= 22.13`、`pnpm`（`11.21.0`）が必要です。

macOS では Xcode Command Line Tools が必要です。Windows では MSVC C++ Build Tools、Windows SDK、WebView2、PowerShell 7、シェルスクリプト用の Git Bash をインストールしてください。[Tauri の前提条件](https://v2.tauri.app/start/prerequisites/)も参照してください。

```sh
cargo test --workspace
pnpm install && pnpm run typecheck:ui && pnpm run test:ui && pnpm run build:ui
bash scripts/check-invariants.sh
```

**デスクトップアプリをローカルでビルドする。** お使いの環境に合うコマンドを実行してください。macOS のローカルビルドにはアドホック署名を使うため、Developer ID 証明書は不要です。

```sh
# macOS arm64（この Mac での使用に限定。dist/macos/ に .dmg を生成）
bash scripts/package-macos.sh --ad-hoc

# Windows x64（標準インストーラーと、WebView2 同梱のオフラインインストーラー）
pwsh -File scripts/package-windows.ps1
```

GitHub Actions で **Package Windows** ワークフローを手動で実行して、Windows 用の両インストーラーを作成することもできます。

</details>

**2 · キーを入力し、フォルダーを開いて作業を始める。** <kbd>⌘</kbd> <kbd>,</kbd>（Windows では <kbd>Ctrl</kbd> <kbd>,</kbd>）で設定を開いて API キーを保存し（システムのキーチェーンに保存され、対象のホストにバインドされます）、ローカルのコードフォルダーを開くか、まずは純粋な会話から始めます。

チャットのみのセッションでは、ローカルファイルへのアクセスやコマンドの実行はできません。入力欄の上にある「Open folder in a new session」からフォルダーを選ぶと、新しいセッションに下書きが引き継がれます。自動送信はされません。

初期設定は `deepseek / deepseek-flash` です。**送信ボタンの隣のモデル名**をクリックします。左側でプロバイダーを選び、右側でモデル ID を選択または入力します。候補にはローカルのプリセット、設定、会話履歴を使用し、利用権限の問い合わせは行いません。キーがない場合は「Manage keys」で登録してから選択画面に戻ります。キーを保存してもモデルは切り替わりません。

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

入力欄に次のリクエストの送信先が表示されます。途中でモデルを切り替えると、舷窓ではそのターンの先頭に示されます。明示的な設定は保持されます。

<details>
<summary><b>ターミナルから実行中のデスクトップセッションを確認・操作する</b></summary>

<br>

デスクトップアプリを起動したまま `inspect` でセッションを確認し、`SESSION_ID` を実行中のセッション ID に置き換えてください。`sv daemon --stdio` はデスクトップシェル専用の通信経路です。

```sh
cargo run -p sv-daemon -- inspect
cargo run -p sv-daemon -- steer SESSION_ID "ファイルを編集せずに確認してください"
cargo run -p sv-daemon -- cancel SESSION_ID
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

公証を申請する場合は、キーチェーンに保存した `notarytool` プロファイルの名前を `SV_NOTARY_PROFILE` に設定します。`APPLE_ID`、`APPLE_TEAM_ID`、`APPLE_APP_SPECIFIC_PASSWORD` の 3 つをすべて設定する方法もあります。どちらのコマンドにも `--keychain-smoke` を追加すると、署名後にキーチェーンへのアクセス権を確認できます。 テスト専用の一時項目を作成し、終了時に削除します。

</details>

## 対応モデル

DeepSeek · Anthropic Claude · OpenAI (Chat & Responses) · Google Gemini · Zhipu GLM · Kimi · Qwen · MiniMax · Ollama · LM Studio · ローカルのマルチプロトコルゲートウェイ（yetone/magpie · vLLM）· OpenAI / Anthropic 互換の任意のエンドポイント

設定、初期画面、モデル選択画面は共通のローカル一覧を使います。11 件の組み込みプリセットと `~/.starvessel/providers.toml` のユーザー設定が反映されます。プロトコルが異なる場合、互換性のない暗号化された思考データは除外されます。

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
<summary><b>5 クレートとデスクトップアプリのソース規模とハード不変条件</b>（Rust 合計 9,406 LOC）</summary>

<br>

| モジュール | 責務 | 実測規模 | CI のハード不変条件 |
| :-- | :-- | --: | :-- |
| [`crates/sv-types`](crates/sv-types) | 型コントラクトの唯一の正。`bindings.ts` をエクスポート | 1,004 LOC | `ts-rs` によるドリフトゼロ検証、`tauri-specta` 不使用 |
| [`crates/sv-core`](crates/sv-core) | 5 フェーズの `loop_fsm`、プレフィックスを保持する `context`、`tree`、5 スロットの `rules` | 2,020 / 2,200 LOC | **100% 純粋同期**。`tokio`/`reqwest`/OS 依存を厳禁。テスト 57 件 |
| [`crates/sv-llm`](crates/sv-llm) | 4 本の薄い HTTP/SSE ドライバー + `ThoughtBlock` + `providers.toml` | 1,698 LOC | ベンダー SDK ゼロ、オフライン Golden SSE 回帰 7 セット |
| [`crates/sv-runtime`](crates/sv-runtime) | 6 つのツール、`PathFacts`、`.undo/`、JSONL v1、CJK 検索 | 2,481 LOC | macOS `killpg` + Windows Job Object による孤児プロセスゼロ |
| [`crates/sv-daemon`](crates/sv-daemon) | 単一バイナリ `sv`、`EffectExecutor`、デュアルチャネル IPC、システムキーチェーン | 2,203 LOC | `interprocess` 依存ゼロ、`m0_5` セキュリティテスト（macOS 19 件、Windows 20 件） |
| [`apps/desktop-tauri`](apps/desktop-tauri) | ごく薄い Tauri v2 ホスト、`--stdio`、許可範囲内のファイル表示、厳格な CSP | 1,071 LOC | 5 ファイルで差し替え可能なシェル層 |
| [`apps/ui`](apps/ui) | 静かな 2 カラムワークベンチと 2 状態の舷窓フロントエンド | 13,670 LOC | `@tauri-apps/*` は `tauri-bridge.ts` のみに限定。Vitest 93/93 + Playwright 68/68 |

</details>

## セキュリティとプライバシー

冒頭に掲げた 100% ローカル動作とテレメトリゼロの約束に加え、StarVessel は権限の境界についても同じように率直です。

- **デュアルチャネルによる権限分離**：確認の承認、信頼モードの変更、ルールの保存、キーの管理、ワークスペースの許可といった特権コマンドは、親デスクトップシェルがプライベートな匿名 `--stdio` パイプ経由で送るリクエスト **のみ** 受け付けます。外部向けの UDS（`0600`）と Windows Named Pipe（保護された SDDL DACL。制限付きトークンにはカーネルが直接 `ERROR_ACCESS_DENIED` を返します）で開放されるのは、読み取り・割り込み・キャンセルだけです。
- **キーとホストの紐づけ。** 設定画面は入力と送信の際に平文のキーを扱い、保存に成功したときや画面を閉じたときに入力欄をクリアします。保存先はシステムのキーチェーンで、画面から取得できるのは設定状態とマスク済みのヒントだけです。ホストやポートを変えると再承認が必要です。`exec` とルール の子プロセスの環境からは `STARVESSEL_*` と読み込み済みのキーの値が除去されます。
- **旧版からの移行**。製品版には技術検証画面は含まれません。旧版のテスト書き込みで DeepSeek キーが上書きされた場合は、Settings → Models & keys で有効なキーを再入力してください。アプリから以前の値を復元することはできません。
- **ネットワーク通信。** プロンプト、関連コード、ツールの結果は選択したモデルプロバイダーに送信されます。`localhost` とループバック IP 以外は原則 HTTPS が必要です。「Settings → Models & keys」で任意のプロバイダーを選び、Base URL を編集して「Save settings」を押します。「Allow unencrypted HTTP on the LAN」はプライベート IP の HTTP 接続でのみ選択できます。キーと内容が平文で送信されるため、信頼できる LAN でのみ有効にしてください。接続先と許可設定はユーザーの `providers.toml` の `[providers.<id>]` にまとめて保存されます。ホストまたはポートを変更した場合はキーを再入力してください。許可したコマンドとルール は独自に通信できます。
- **正直な Route A の境界（OS レベルのサンドボックスなし）**：v2.0 では macOS と Windows のどちらでも OS サンドボックスを有効にしていません。組み込みの 6 つのツールのうち、ファイル系ツール（`read`/`write`/`edit`/`grep`/`find`）は `PathFacts`（正規化パス + シンボリックリンクの再検証）によって許可されたワークスペース内に厳密に閉じ込められます。ローカルの `exec` は現在のユーザー権限で実行され、macOS の `setpgid`/`killpg` と Windows Job Object によるプロセスツリーの後片付け、クロスプラットフォームの高リスクコマンド警告、そしてデフォルトの「毎回確認する」モードを備えています。
- **プロジェクトルールの信頼には上限がある**：リポジトリに同梱された `<workspace>/.starvessel/` のルールでは、`allow`、`providers.toml` の上書き、未確認の自動 `run` がハードに禁止されています。初回の読み込み時と内容の変更時には必ずハッシュ確認が必要で、設定ディレクトリへの書き込みはどの信頼モードでも必ず確認ダイアログが表示されます。現在のデスクトップ版にはプロジェクトのハッシュを承認する画面がないため、未承認のルールは無効のままです。

## ドキュメント

以下のドキュメントは中国語で書かれています。

| | |
| :-- | :-- |
| **[プロダクトとエンジニアリングのブループリント](docs/blueprint.md)** | アーキテクチャ上の決定事項の全体、5 クレートの境界、ステートマシン、JSONL v1 仕様、段階的なロードマップ |
| **[インタラクティブ構成図](docs/architecture.html)** | ブラウザーで直接開き、割り込み・取り消し・停止・シェル切り替えをシナリオごとに順を追って確認できます |
| **[リポジトリのアーキテクチャ上のレッドライン](AGENTS.md)** | ハード不変条件、依存の方向、検証の規律 |

## 現在の進捗

- [x] **M0 – M3 をフルスタックで実装済み**：5 クレートの Rust コア、制限付き CLI（`inspect` / `steer` / `cancel`）、薄い Tauri v2 シェル、プレフィックスを保持する末尾アンカー、2 カラムの「刻度」メイン画面、2 状態の舷窓ドロワー。
- [x] **[v2.0.0 正式版](https://github.com/shin4/starvessel/releases/tag/v2.0.0) を公開しました。** [リリースタグの CI](https://github.com/shin4/starvessel/actions/runs/51946034921) は全 6 項目に合格しました。
- [x] **macOS `arm64`** 版のアプリと DMG は Developer ID で署名済みです。DMG は Apple の公証を受け、公証チケットを添付済みです。Gatekeeper の検証とキーチェーンへのアクセステストにも合格しました。
- [x] **Windows 11 `x64` の実機検証に合格しました。** WebView2 のオフラインインストール、中国語 IME での入力、`sv.exe` のプロセス管理を確認しました。

## ライセンスとコントリビューション

StarVessel は [MIT ライセンス](LICENSE) のもとで公開されています。同梱の Geist / Geist Mono フォントは SIL OFL 1.1 に従い、ライセンス全文は [`apps/ui/public/licenses/`](apps/ui/public/licenses) にあります。コントリビューションの前に [CONTRIBUTING.md](CONTRIBUTING.md) をお読みください。セキュリティ上の問題は公開 Issue にせず、[SECURITY.md](SECURITY.md) の手順に従って非公開で報告してください。
