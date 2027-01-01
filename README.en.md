<div align="center">

[简体中文](README.md) &nbsp;·&nbsp; **English** &nbsp;·&nbsp; [日本語](README.ja.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <img src="docs/assets/logo-light.svg" width="96" alt="StarVessel">
</picture>

# StarVessel

### This is how AI and a Harness get work done.

**An Agent Harness you can understand.**<br>
Open the Porthole to follow your question through the files StarVessel read, the commands it ran, and the result.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/local-first-dark.svg">
  <img src="docs/assets/en/local-first-light.svg" width="760" alt="StarVessel runs 100% on your own machine: no telemetry, no cloud account, no cloud sync. Model requests go to your chosen provider. Authorized commands and rules may also go online.">
</picture>

[![CI](https://github.com/shin4/starvessel/actions/workflows/ci.yml/badge.svg)](https://github.com/shin4/starvessel/actions/workflows/ci.yml) ![Rust Core](https://img.shields.io/badge/sv--core-2.0k%20LOC%20Sans--I%2FO-111111) ![Local First](https://img.shields.io/badge/100%25-Local%20BYOK-111111)<br>
![macOS](https://img.shields.io/badge/macOS%2014%2B%20arm64-000000?logo=apple&logoColor=white) ![Windows](https://img.shields.io/badge/Windows%2011%20x64-0078D4?logo=windows&logoColor=white) [![Featured on Product Hunt](docs/assets/product-hunt-featured.svg)](https://www.producthunt.com/products/starvessel)

**[Follow one turn](#follow-one-turn)** &nbsp;·&nbsp; **[The whole desk](#the-whole-desk)** &nbsp;·&nbsp; **[Download & quick start](#quick-start)** &nbsp;·&nbsp; **[Architecture](#architecture)** &nbsp;·&nbsp; **[Security and privacy](#security-and-privacy)** &nbsp;·&nbsp; **[Blueprint](docs/blueprint.md)** &nbsp;·&nbsp; **[Interactive architecture map](docs/architecture.html)**

<br>

<a href="https://shin4.github.io/starvessel/en/#demo">
  <img src="docs/assets/en/porthole-demo-en.webp" width="832" alt="Watch the 30-second Porthole demo. One message, two requests. Follow a test result into the next request.">
</a>

</div>

<br>

> [!NOTE]
> The interface ships in Chinese and English: Chinese systems get Chinese, every other system language gets English, and you can pin either in Settings. The screenshots below show the English UI with offline test data. In a real session, text produced by the local daemon — errors, rule reminders, and the note under a confirmation — is still in Chinese for now.

## Follow one turn

**How do you truly understand your Agent and take control of it? Start by seeing how a single turn runs.**

One message starts a turn. The Porthole draws one block for every model request in it. The bar is everything sent to the model, and the rows below say what the model, you, StarVessel, and your rules each did. Here the model asks for a test run, StarVessel runs `cargo test`, and the line on the right carries the result into request 2, where the model answers. Open any row to check the exact command, how long it ran, and what it returned.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/loop-dark.png">
  <img src="docs/assets/en/loop-light.png" width="420" alt="Turn 2 with its two model requests. In request 1 the model asks to run a command and StarVessel runs cargo test in 850 ms, with the output expanded. A line on the right carries the result into request 2, where the model replies.">
</picture>
</p>

### What went into the context?

The lower half of the Porthole always shows what the selected request held, split into **System**, **Rules & notes**, **Files & tools**, and **Conversation**. The request shown here follows a read of `tests/auth_test.rs`. Files and tools grew by about 1.9k tokens and conversation by 100, for a total increase of about 2.0k.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/context-dark.png">
  <img src="docs/assets/en/context-light.png" width="420" alt="The context of request 2: 24.6k / 128k, with 19.2k reused and about 5.4k fresh. Files &amp; tools is expanded and links to the file.">
</picture>
</p>

The same request used an estimated 24.6k tokens. The provider reported 19.2k cache reads, leaving about 5.4k fresh tokens. Hatching shows reuse, solid ink marks fresh input, and blank space shows headroom. Select another request above and this half switches to it. The groups you opened stay open, so you can compare the two. Missing cache data is flagged. After the first turn, the system prefix stays fixed and new **Have AI remember** notes go at the end of the message history.

<details>
<summary><b>Three guarantees about context</b> (frozen prefix · tail anchoring · tool pairs never split)</summary>

<br>

| | Guarantee |
| :-- | :-- |
| **System prefix frozen for good** | `WirePrompt::system()` becomes read-only after first-turn assembly; the leading bytes are never rewritten mid-session |
| **Append notes at the tail** | Editing a note with **Have AI remember** preserves the existing system prefix byte for byte. |
| **Tool pairs are never split** | The anchor position strictly avoids the gap between an `Assistant(tool_calls)` and its `ToolResult`, and survives automatic `compact()` |

</details>

### Why can one turn take several model requests?

The model can answer directly or ask StarVessel to read files and run tests first. Every batch of results takes another request. All bars in a turn share one ruler, so you can see at a glance which request grew and by how much. Open a **Model** row to see which model answered, how much it wrote, and any recorded reasoning summary. In a turn with more than six requests, settled routine ones fold to a line each, while failures and pending approvals stay in full view.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/steps-dark.png">
  <img src="docs/assets/en/steps-light.png" width="700" alt="Expanded reasoning summary and an arrow beside the test step leading to the Porthole.">
</picture>
</p>

### Check what actually ran

StarVessel checks the proposed action against your rules. When it needs your decision, the command appears next to the composer. You can run it, edit the arguments, or skip it. Vermilion means **waiting on you**.

Select ↗ beside a chat step to jump to that call, or open any **StarVessel** or **Rule** row in the Porthole to see arguments, duration, and output. Compare edited calls with the original proposal. Skips, interruptions, and uncertain results have distinct labels. Older sessions show only recorded details. **Show in chat** reveals the original step. Undo still applies to the whole turn.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/decision-dark.png">
  <img src="docs/assets/en/decision-light.png" width="716" alt="The bottom decision zone: an exec command awaiting confirmation, the trust note, and the input box">
</picture>
</p>

- **Steer during a run.** Press <kbd>Enter</kbd> to redirect the agent after the current step. Press <kbd>Esc</kbd> twice to stop and clean up the process tree. After an interruption, you can restore unsent instructions to the composer.
- **Zero interference with CJK input methods (IME)**: the main input is a native `<textarea>` (never `contenteditable`), layered with `isComposing` + `keyCode === 229` + a 50ms debounce; while you are composing in Pinyin or Wubi, the confirmation bar drops to a 40px light strip and never steals focus or swallows characters.
- **Honest changes and undo**: files StarVessel edits itself are backed up to `.undo/` before writing, with per-file diff and one-click undo; files changed on disk by `exec` commands are listed plainly after the turn as "external change · cannot be undone", pointing you to `git diff` — it never pretends it can restore everything.
- **Reopen old sessions.** Previous agent handoffs remain readable. You can restore an unsent follow-up as a draft. Opening a session never sends it.

### Which rules took effect?

Reminders and checks appear in the request where they acted. **Rules** draws every rule on the loop itself: before each prompt, around each tool call, when the agent is stuck, and before it stops, along with the last turn it took effect. Use the + beside a moment to add a global reminder or a static check such as `cargo check`. You can also save a steering message as a reminder. Edit `.toml` to set project, file, or command conditions.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/rules-dark.png">
  <img src="docs/assets/en/rules-light.png" width="420" alt="The Porthole rules tab: the loop drawn as one line, with global and hash-confirmed project rules at 5 moments and the last result of the check that runs before the agent stops">
</picture>
</p>

<details>
<summary><b>What a deterministic rule looks like</b> (<code>~/.starvessel/rules/cargo-check.toml</code>)</summary>

<br>

```toml
id = "rust-cargo-check"
name = "Check after Rust edits"
slot = "before_stop"
enabled = true

[when]
modified_glob = "**/*.rs"
max_triggers_per_run = 2

[action]
kind = "run"                  # strictly a static argv array, zero shell interpolation, 30s timeout by default
argv = ["cargo", "check", "--quiet"]
```

</details>

## The whole desk

The main workbench uses a quiet two-column 「刻度」 layout: no cards, no shadows, only hairlines to divide regions. Sessions and the trust boundary live on the left, the conversation and bottom decision zone fill the main canvas, and the **Porthole** rests as a compact pill in the top bar. Paper Light (`#F7F6F3`) and Carbon Dark (`#0B0C0E`) are both first-class themes; the whole UI uses only `400`/`600` weights and tabular monospace numerals.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/desk-dark.png">
  <img src="docs/assets/en/desk-light.png" width="832" alt="StarVessel two-column workbench: folded routine step line, honest file change cards, bottom decision zone, and top-bar Porthole pill">
</picture>

Press `⌘.` or click **Porthole** in the top bar to open the **380px drawer**. Select a turn number in chat to inspect that turn directly. Three or more consecutive successful lookups fold into one expandable row. Open a row and select **Show in chat** to jump to the original.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/lens-states-dark.png">
  <img src="docs/assets/en/lens-states-light.png" width="832" alt="The two Porthole states: the top-bar pill at rest and the 380px Porthole drawer, with a reading legend">
</picture>

| Keys | What it does |
| :-- | :-- |
| <kbd>⌘</kbd> <kbd>.</kbd> | Top-bar pill ⇄ 380px Porthole drawer |
| <kbd>Enter</kbd> / <kbd>Shift</kbd> <kbd>Enter</kbd> | Steer during a run / New line |
| <kbd>Esc</kbd> <kbd>Esc</kbd> | Stop and clean up the child process tree |
| <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>F</kbd> / <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>R</kbd> | Fork to try a new idea / open Rules |
| <kbd>⌘</kbd> <kbd>,</kbd> | Open Settings |

<sub>On Windows, replace <kbd>⌘</kbd> with <kbd>Ctrl</kbd>.</sub>

<details>
<summary><b>With the Porthole open</b> (conversation beside the 380px Porthole drawer)</summary>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/lens-dark.png">
  <img src="docs/assets/en/lens-light.png" width="832" alt="The Porthole draws the turn’s two model requests: the file that was read goes into request 2, the command awaiting approval is marked in vermilion, and the context of request 2 sits below.">
</picture>

| | |
| :-- | :-- |
| **Every round trip, drawn** | Each model request is a block that says what the model, you, StarVessel, and your rules did. The line on the right shows results going into the next request. |
| **Context and changes** | The bar and all four groups follow the selected request. Expand **Files & tools** to reveal a file in your file manager. |
| **Clear split between notes and rules** | **Have AI remember** stays scoped to this session; long-term habits live in the plain-language **Rules** tab across 5 checkpoints; **Branches** appears only once you fork |

</details>

<details>
<summary><b>O(1) fork: try a new idea in place from any turn</b></summary>

<br>

Want to probe a different direction from any turn? **Fork** a new line of thought in place in `O(1)`; files on disk stay as they are and the original mainline is left untouched. Once a session has a fork, the **Branches** tab appears on demand in the Porthole, with one line per branch and the turn it came from.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/branches-dark.png">
  <img src="docs/assets/en/branches-light.png" width="420" alt="On-demand Branches tab in the Porthole: one line per branch, with the new one starting at turn 03">
</picture>
</p>

</details>

## Is StarVessel for you?

Most Agent tools hide context, cache, and the tool loop inside a black box. That is comfortable while things go well, but once the agent drifts, burns tokens, or breaks your code, you have no idea which step went wrong. At the other extreme, purely minimalist tools throw away the handles that help you see the process, correct course, and hold the line.

StarVessel puts the whole machine out in the open:

- **See what happened in each turn.** Press `⌘.` to open the Porthole and follow every round trip between the model and StarVessel. Expand a tool, rule, or model request to check results, input changes, and cache reuse.
- **Take the wheel at any time**: press `Enter` to steer right after the current step. While a CJK IME is composing, the confirmation card drops to a 40px light strip and never steals focus or swallows characters.
- **It fits better the longer you use it — habits become a few lines of plain text**: save an offhand correction as `~/.starvessel/rules/*.toml` in one click (remind the model, or run a static `cargo check` automatically); delete the file and it is gone, with no black-box plugin tax.
- **Local storage** keeps sessions in plain-text `.jsonl` files and API keys in the system keychain. Deleting a session also removes its attachments, undo backups and recovered tail fragments. Workspace files stay intact.

If you want to understand **how AI and a Harness work together**, care about a transparent process you can steer at any moment, and enjoy shaping the workbench step by step into your own, it is for you. If you need unattended, ultra-long-horizon tasks, or just want a cloud-hosted black box that takes care of everything without showing the process, you do not need StarVessel.

Supports **macOS 14+ (`arm64`)** and **Windows 11 (`x64`)** (Windows `arm64` is experimental). 100% local-first BYOK, shipped as a desktop app and the `sv` command line. The interface is available in Chinese and English.

## Quick start

**1 · Download and install [StarVessel v2.0.0](https://github.com/shin4/starvessel/releases/tag/v2.0.0)**

| System | Installer | Installation |
| --- | --- | --- |
| macOS 14+ · Apple silicon | [DMG · 8.9 MiB](https://github.com/shin4/starvessel/releases/download/v2.0.0/StarVessel-2.0.0-macos-arm64.dmg) | Open the DMG and drag StarVessel to Applications. |
| Windows 11 x64 | [Standard · 7.1 MiB](https://github.com/shin4/starvessel/releases/download/v2.0.0/StarVessel-2.0.0-win-x64-setup.exe) | Recommended. If WebView2 is missing, the installer downloads it. |
| Windows 11 x64 | [Offline · 290.5 MiB](https://github.com/shin4/starvessel/releases/download/v2.0.0/StarVessel-2.0.0-win-x64-offline-webview2-setup.exe) | Includes the full WebView2 runtime for installation without internet access. |

Both Windows installers are unsigned. SmartScreen may display a warning on first launch. You can verify your download against [SHA256SUMS.txt](https://github.com/shin4/starvessel/releases/download/v2.0.0/SHA256SUMS.txt).

<details>
<summary><b>Build from source (optional)</b></summary>

**Check your environment and run the basic tests.** You need Rust `stable`, Node.js `>= 22.13`, and `pnpm` (`11.21.0`).

On macOS, install Xcode Command Line Tools. On Windows, install MSVC C++ Build Tools, the Windows SDK, WebView2, PowerShell 7 and Git Bash for shell scripts. See [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
cargo test --workspace
pnpm install && pnpm run typecheck:ui && pnpm run test:ui && pnpm run build:ui
bash scripts/check-invariants.sh
```

**Build the desktop app locally.** Run the command for your platform. Local macOS builds use ad hoc signing and require no Developer ID certificate.

```sh
# macOS arm64 (local use only, writes the .dmg to dist/macos/)
bash scripts/package-macos.sh --ad-hoc

# Windows x64 (standard installer and an offline all-in-one WebView2 installer)
pwsh -File scripts/package-windows.ps1
```

You can also run the **Package Windows** workflow manually in GitHub Actions to build both Windows installers.

</details>

**2 · Enter a key, open a folder, start working.** Press <kbd>⌘</kbd> <kbd>,</kbd> (<kbd>Ctrl</kbd> <kbd>,</kbd> on Windows) to open Settings and save an API key (stored in the system keychain and bound to its target host), then open a local code folder or start with a plain conversation.

Chat-only sessions cannot access local files or run commands. Choose **Open folder in a new session** above the input and select a folder. Your draft stays in the new session until you send it.

The default is `deepseek / deepseek-flash`. Click **the model next to Send**. Pick a provider on the left and select or enter a model ID on the right. Suggestions come from local presets, configuration and session history. The app does not query your account for availability. Use “Manage keys” to add a missing key and return to the picker. Saving a key does not switch models.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/models-dark.png">
  <img src="docs/assets/en/models-light.png" width="832" alt="Switching the current session’s provider and model next to Send">
</picture>

The choice persists across restarts and applies to this session and its branches. The model stays locked during a run or pending confirmation. If the previous provider differs or is unknown, the app asks before sending relevant history.

Choose “Use default” to follow the global setting again. To change the default for new sessions and those following it, edit the top-level fields in `~/.starvessel/config.toml` and restart the app.

```toml
active_provider = "deepseek"
active_model = "deepseek-flash"
```

The composer shows the destination of the next request. When you switch models mid-session, the Porthole marks the turn where it happened. Explicit choices are preserved.

<details>
<summary><b>Inspect and control a running desktop session from the terminal</b></summary>

<br>

Keep the desktop app open. Use `inspect` to find a running session and replace `SESSION_ID` with its ID. The desktop shell uses `sv daemon --stdio` as its private channel.

```sh
cargo run -p sv-daemon -- inspect
cargo run -p sv-daemon -- steer SESSION_ID "Inspect the files without editing them"
cargo run -p sv-daemon -- cancel SESSION_ID
```

</details>

<details>
<summary><b>Distribute the macOS app · Developer ID signing and Apple notarization</b></summary>

Release builds require a valid `Developer ID Application` signing identity in your keychain. The script finds it automatically, or you can specify one with `--identity`. Choose one of the following commands and omit `--ad-hoc` for both.

```sh
# Sign only
bash scripts/package-macos.sh

# Sign, submit to Apple for notarization, and staple the ticket to the .dmg
bash scripts/package-macos.sh --notarize
```

For notarization, set `SV_NOTARY_PROFILE` to the name of a `notarytool` profile stored in your keychain. Alternatively, set all three environment variables `APPLE_ID`, `APPLE_TEAM_ID`, and `APPLE_APP_SPECIFIC_PASSWORD`. Add `--keychain-smoke` to either command to verify keychain access after signing. The test uses a separate temporary entry and deletes it afterward.

</details>

## Supported models

DeepSeek · Anthropic Claude · OpenAI (Chat & Responses) · Google Gemini · Zhipu GLM · Kimi · Qwen · MiniMax · Ollama · LM Studio · local multi-protocol gateways (yetone/magpie · vLLM) · any OpenAI- or Anthropic-compatible endpoint

Settings, the empty desk and the model picker share one local provider list. It combines 11 built-in profiles with your entries in `~/.starvessel/providers.toml`. Drivers discard incompatible encrypted reasoning data across protocols.

<details>
<summary><b>Reuse a gateway or inference server already on your machine</b> (<code>~/.starvessel/providers.toml</code>)</summary>

<br>

Add your local [magpie](https://github.com/yetone/magpie) endpoint to `~/.starvessel/providers.toml`. Save a key bound to that endpoint for `local-magpie`, then select the provider and model as described above.

```toml
[providers.local-magpie]
wire = "openai_chat"
base_url = "http://127.0.0.1:3425/v1"
```

</details>

## Architecture

Five Rust crates with clear responsibilities plus a very thin Tauri v2 shell — no embedded script VM, no black-box middleware. The heart, `sv-core`, is capped at **2,200 lines of pure-sync Rust**; CI statically forbids any async, network, or OS dependency, so you can read all of it in an afternoon.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/architecture-dark.svg">
  <img src="docs/assets/en/architecture-light.svg" width="832" alt="StarVessel architecture: the React UI connects through CoreClient to the thin Tauri v2 shell, which drives sv-daemon over a private parent-child --stdio pipe, alongside the pure-sync heart sv-core, the 4-protocol sv-llm, and the local runtime sv-runtime">
</picture>

<details>
<summary><b>Source size and hard invariants of the 5 crates and the desktop app</b> (9,406 LOC of Rust in total)</summary>

<br>

| Module | Responsibility | Measured size | Hard CI invariant |
| :-- | :-- | --: | :-- |
| [`crates/sv-types`](crates/sv-types) | Sole source of truth for the type contract; exports `bindings.ts` | 1,004 LOC | `ts-rs` zero-drift check, zero `tauri-specta` |
| [`crates/sv-core`](crates/sv-core) | 5-phase `loop_fsm`, stable-prefix `context`, `tree`, 5-slot `rules` | 2,020 / 2,200 LOC | **100% pure-sync**; `tokio`/`reqwest`/OS dependencies forbidden; 57 tests |
| [`crates/sv-llm`](crates/sv-llm) | 4 thin HTTP/SSE drivers + `ThoughtBlock` + `providers.toml` | 1,698 LOC | Zero vendor SDKs, 7 offline Golden SSE regression sets |
| [`crates/sv-runtime`](crates/sv-runtime) | 6 tools, `PathFacts`, `.undo/`, JSONL v1, CJK search | 2,481 LOC | Zero orphan processes via macOS `killpg` + Windows Job Object |
| [`crates/sv-daemon`](crates/sv-daemon) | Single `sv` binary, `EffectExecutor`, dual-channel IPC, system keychain | 2,203 LOC | Zero `interprocess` dependency, `m0_5` security tests (19 on macOS, 20 on Windows) |
| [`apps/desktop-tauri`](apps/desktop-tauri) | Very thin Tauri v2 host, `--stdio`, scoped file reveal, strict CSP | 1,071 LOC | A 5-file, swappable shell |
| [`apps/ui`](apps/ui) | Quiet two-column workbench and two-state Porthole front end | 13,670 LOC | `@tauri-apps/*` confined to `tauri-bridge.ts`; Vitest 93/93 + Playwright 68/68 |

</details>

## Security and privacy

Beyond the 100% on-device, zero-telemetry pledge at the top, StarVessel is just as plain about its permission boundaries:

- **Dual-channel privilege isolation**: privileged commands — resolving confirmations, changing the trust mode, saving rules, managing keys, authorizing a workspace — are accepted **only** from the parent desktop shell over its private anonymous `--stdio` pipe. The external UDS (`0600`) and Windows Named Pipe (protected SDDL DACL; restricted tokens get `ERROR_ACCESS_DENIED` straight from the kernel) expose read, steer, and cancel only.
- **Host-bound keys.** Settings handles plaintext during entry and submission, then clears the input on successful save or close. The UI can query only status and a masked hint. Keys are stored in the system keychain. Changing the host or port requires authorization again. Child processes for `exec` and rule commands have `STARVESSEL_*` and loaded key values removed from their environment.
- **Upgrading from an earlier build.** The diagnostic panel is absent from release builds. If a previous test write replaced your DeepSeek key, enter a valid one in Settings → Models & keys. The previous value cannot be recovered by the app.
- **Network access.** Model requests send prompts, relevant code and tool results to the selected provider. HTTPS is required except for `localhost` and loopback IPs. In **Settings → Models & keys**, select any provider, edit its Base URL and click **Save settings**. **Allow unencrypted HTTP on the LAN** is available only for HTTP URLs with a private IP. Enable it only on a trusted network. HTTP sends keys and content in cleartext. The address and permission are saved together under `[providers.<id>]` in the user-level `providers.toml`. Re-enter your key if the host or port changes. Authorized commands and rules can use the network independently.
- **An honest Route A boundary (no OS-level sandbox)**: v2.0 enables no OS sandbox on either macOS or Windows. Of the 6 built-in tools, the file tools (`read`/`write`/`edit`/`grep`/`find`) are strictly confined to the authorized workspace by `PathFacts` (canonical path + symlink re-check); local `exec` runs with your current user's privileges, backed by process-tree cleanup via macOS `setpgid`/`killpg` and Windows Job Object, cross-platform high-impact command reminders, and a default "ask me every time" confirmation mode.
- **Project rules are capped in trust**: rules shipped in a repository's `<workspace>/.starvessel/` are hard-forbidden from `allow`, from overriding `providers.toml`, and from unconfirmed automatic `run`. First load or any content change must be hash-confirmed, and writes to the config directories always prompt, in every trust mode. The desktop app does not yet offer a project hash approval control. Unconfirmed project rules remain inactive.

## Documentation

The documents below are written in Chinese.

| | |
| :-- | :-- |
| **[Product and engineering blueprint](docs/blueprint.md)** | Full architecture decisions, 5-crate boundaries, state machine, JSONL v1 spec, and the phased roadmap |
| **[Interactive architecture map](docs/architecture.html)** | Open it in a browser and trace steering, undo, cancellation, and shell switching scenario by scenario |
| **[Repository architecture red lines](AGENTS.md)** | Hard invariants, dependency direction, and verification discipline |

## Status

- [x] **M0 – M3 landed across the stack**: the 5-crate Rust core, the restricted CLI (`inspect` / `steer` / `cancel`), the thin Tauri v2 shell, tail-anchored notes with a stable system prefix, the two-column 「刻度」 workbench, and the two-state Porthole drawer.
- [x] **[StarVessel v2.0.0](https://github.com/shin4/starvessel/releases/tag/v2.0.0) is available.** All six [CI checks for the release tag](https://github.com/shin4/starvessel/actions/runs/51946034921) passed.
- [x] **macOS `arm64`** builds of the app and DMG are signed with Developer ID. Apple notarized the DMG, and the ticket is stapled to it. Gatekeeper and Keychain access checks passed.
- [x] **StarVessel passed acceptance tests on Windows 11 `x64` hardware.** The tests covered offline WebView2 installation, Chinese IME input, and `sv.exe` process management.

## License and contributing

StarVessel is open source under the [MIT License](LICENSE). The bundled Geist / Geist Mono fonts are licensed under SIL OFL 1.1, with the full texts in [`apps/ui/public/licenses/`](apps/ui/public/licenses). To contribute, read [CONTRIBUTING.md](CONTRIBUTING.md) first; for security issues, please do not open a public issue — report privately as described in [SECURITY.md](SECURITY.md).
