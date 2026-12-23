<div align="center">

[简体中文](README.md) &nbsp;·&nbsp; **English** &nbsp;·&nbsp; [日本語](README.ja.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <img src="docs/assets/logo-light.svg" width="96" alt="StarVessel">
</picture>

# StarVessel

### This is how AI and a Harness get work done.

**The easiest Agent Harness to understand.**<br>
What went into the context this turn, how much the cache saved, how tools and rules hand off to each other — open the Porthole and see it at a glance.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/local-first-dark.svg">
  <img src="docs/assets/en/local-first-light.svg" width="760" alt="StarVessel runs 100% on your own machine: no telemetry, no cloud account, no cloud sync. Model requests go to your chosen provider. Authorized commands and external agents may also go online.">
</picture>

[![CI](https://github.com/shin4/starvessel/actions/workflows/ci.yml/badge.svg)](https://github.com/shin4/starvessel/actions/workflows/ci.yml) ![Rust Core](https://img.shields.io/badge/sv--core-2.2k%20LOC%20Sans--I%2FO-111111) ![Local First](https://img.shields.io/badge/100%25-Local%20BYOK-111111)<br>
![macOS](https://img.shields.io/badge/macOS%2014%2B%20arm64-000000?logo=apple&logoColor=white) ![Windows](https://img.shields.io/badge/Windows%2011%20x64-0078D4?logo=windows&logoColor=white)

**[Follow one turn](#follow-one-turn)** &nbsp;·&nbsp; **[The whole desk](#the-whole-desk)** &nbsp;·&nbsp; **[Quick start](#quick-start)** &nbsp;·&nbsp; **[Architecture](#architecture)** &nbsp;·&nbsp; **[Security and privacy](#security-and-privacy)** &nbsp;·&nbsp; **[Blueprint](docs/blueprint.md)** &nbsp;·&nbsp; **[Interactive architecture map](docs/architecture.html)**

<br>

<img src="docs/assets/hero-concept.png" width="832" alt="The core idea of StarVessel: the origami star shuttle at the centre is the AI model thinking; the ring around it is the Harness as a transparent workbench — 01 assembling context, 02 rules and confirmation, 03 tool results flowing back. The AI does the thinking, the Harness lays every step out in the open.">

</div>

<br>

> [!NOTE]
> The interface ships in Chinese and English: Chinese systems get Chinese, every other system language gets English, and you can pin either in Settings. The screenshots below show the English UI with its built-in demo session. In a real session, text produced by the local daemon — errors, rule reminders, and the note under a confirmation — is still in Chinese for now. The concept art above was drawn with Chinese captions.

## Follow one turn

**How do you truly understand your Agent and take control of it? Start by seeing how a single turn runs.**

You say one sentence; behind the scenes the Harness does four things, then goes back to the model with the tool results for another round of thinking. That is the Agent loop. Every picture below is a real piece of the interface.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/loop-dark.png">
  <img src="docs/assets/en/loop-light.png" width="420" alt="The four-beat loop: 01 Context, 02 Thinking, 03 Tool (awaiting confirmation), 04 Answer, with tool results flowing back to 01">
</picture>
</p>

### 01 · Assemble the context

A large language model has no memory of its own; every turn, the context has to be assembled again and sent over. StarVessel splits it into four open ledgers — **System / Rules & notes / Files & tools / Conversation** — and draws them on a single bar: hatching is reused cache, solid is computed this turn, and blank is headroom left in the window.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/context-dark.png">
  <img src="docs/assets/en/context-light.png" width="420" alt="The single context bar and four-bucket ledger: 24.6k / 128k, 78% cache reuse, expandable inline with file reveal links">
</picture>
</p>

StarVessel freezes the system prefix after the first turn and appends **Have AI remember** notes to the message history. The provider determines actual cache hits. The Porthole estimates reuse from the latest reported cache read and the local context estimate. Selecting a past turn does not restore its cache snapshot.

<details>
<summary><b>Three guarantees about context</b> (frozen prefix · tail anchoring · tool pairs never split)</summary>

<br>

| | Guarantee |
| :-- | :-- |
| **System prefix frozen for good** | `WirePrompt::system()` becomes read-only after first-turn assembly; the leading bytes are never rewritten mid-session |
| **Append notes at the tail** | Editing a note with **Have AI remember** preserves the existing system prefix byte for byte. |
| **Tool pairs are never split** | The anchor position strictly avoids the gap between an `Assistant(tool_calls)` and its `ToolResult`, and survives automatic `compact()` |

</details>

### 02 · The model thinks

The model only does the reasoning. Completed thinking, read-only lookups, and rule reminders fold quietly into a single summary line — click to reveal every step.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/steps-dark.png">
  <img src="docs/assets/en/steps-light.png" width="700" alt="Expanded step details: a thinking summary and a rule reminder triggered before a tool call">
</picture>
</p>

### 03 · Call a tool ↺ flow back

When the model wants to call a tool, the call passes the rules first, then you. Confirmation and input share one decision zone at the bottom; vermilion means exactly one thing across the whole interface: **waiting on you**. The tool result is written back to the "Files & tools" bucket, and the loop returns to 01 for the next beat.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/decision-dark.png">
  <img src="docs/assets/en/decision-light.png" width="716" alt="The bottom decision zone: an exec command awaiting confirmation, the trust note, and the input box, with an external Agent sub-track drawn in dashed rules above">
</picture>
</p>

- **Steer and queue while it runs**: no need to watch it drift and start over — press <kbd>Enter</kbd> to steer as soon as the current step finishes, <kbd>⌘</kbd> <kbd>Enter</kbd> to queue the next step, and <kbd>Esc</kbd> <kbd>Esc</kbd> to stop gracefully and clean up the child process tree. If you cancel or the run is interrupted, you can put unsent instructions back in the composer. They are never sent automatically.
- **Zero interference with CJK input methods (IME)**: the main input is a native `<textarea>` (never `contenteditable`), layered with `isComposing` + `keyCode === 229` + a 50ms debounce; while you are composing in Pinyin or Wubi, the confirmation bar drops to a 40px light strip and never steals focus or swallows characters.
- **Honest changes and undo**: files StarVessel edits itself are backed up to `.undo/` before writing, with per-file diff and one-click undo; files changed on disk by `exec` commands or external Agents are listed plainly after the turn as "external change · cannot be undone", pointing you to `git diff` — it never pretends it can restore everything.
- **External agents** detected on your machine appear in Settings. The backend supports Codex and ACP delegation. The desktop composer does not yet initiate handoffs. The sub-track shown here uses demo data.

### 04 · Answer and wrap up

Before delivery, the rules on the "before stop" slot run their checks deterministically. A rule is the thing you would normally say to correct the AI, saved as one readable `.toml` and attached to one of 5 fixed lifecycle slots: **before sending to the model**, **before a tool call**, **after a tool call**, **when stuck in a loop**, and **before stop**. It can give the model a reminder, or deterministically run a static command (such as `cargo check`). Delete the file and it is fully uninstalled.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/rules-dark.png">
  <img src="docs/assets/en/rules-light.png" width="420" alt="The Porthole rules tab: 5 plain-language checkpoints separating global rules from hash-confirmed project rules, with reminders and static commands kept distinct">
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

The Porthole has just two states: a **top-bar pill at rest** and a **380px drawer on `⌘.`**. It stays out of your way until you want to look, and steps through the 4-beat loop only when you click **Demo**, then settles still, strictly honoring `prefers-reduced-motion`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/lens-states-dark.png">
  <img src="docs/assets/en/lens-states-light.png" width="832" alt="The two Porthole states: the top-bar pill at rest and the 380px Porthole drawer, with a reading legend">
</picture>

| Keys | What it does |
| :-- | :-- |
| <kbd>⌘</kbd> <kbd>.</kbd> | Top-bar pill ⇄ 380px Porthole drawer |
| <kbd>Enter</kbd> / <kbd>⌘</kbd> <kbd>Enter</kbd> | Steer while running / queue the next step |
| <kbd>Esc</kbd> <kbd>Esc</kbd> | Stop and clean up the child process tree |
| <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>F</kbd> / <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>R</kbd> | Fork to try a new idea / open Rules |
| <kbd>⌘</kbd> <kbd>K</kbd> / <kbd>⌘</kbd> <kbd>,</kbd> | Command palette / Settings |

<sub>On Windows, replace <kbd>⌘</kbd> with <kbd>Ctrl</kbd>.</sub>

<details>
<summary><b>With the Porthole open</b> (conversation beside the 380px Porthole drawer)</summary>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/lens-dark.png">
  <img src="docs/assets/en/lens-light.png" width="832" alt="StarVessel with the 380px Porthole drawer open: 4-beat loop, single context bar, and four-bucket ledger">
</picture>

| | |
| :-- | :-- |
| **4-beat loop, click any row to freeze** | Click any of `01 Context · 02 Thinking · 03 Tool · 04 Answer` to freeze on that beat and cross-highlight its context bucket; step across turns with `‹ T02 ›` |
| **One bar and inline bucket drill-down** | One context bar against the window limit (hatch = reused cache, solid = fresh, blank = headroom); expand any bucket inline to inspect contents or reveal read files |
| **Clear split between notes and rules** | **Have AI remember** stays scoped to this session; long-term habits live in the plain-language **Rules** tab across 5 checkpoints; **Branches** appears only once you fork |

</details>

<details>
<summary><b>O(1) fork: try a new idea in place from any turn</b></summary>

<br>

Want to probe a different direction from any turn? **Fork** a new line of thought in place in `O(1)`; files on disk stay as they are and the original mainline is left untouched. Once a session has a fork, the **Branches** tab appears on demand in the Porthole.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/en/branches-dark.png">
  <img src="docs/assets/en/branches-light.png" width="420" alt="On-demand Branches tab in the Porthole: O(1) causal fork tree for trying a new idea in place">
</picture>
</p>

</details>

## Is StarVessel for you?

Most Agent tools hide context, cache, and the tool loop inside a black box. That is comfortable while things go well, but once the agent drifts, burns tokens, or breaks your code, you have no idea which step went wrong. At the other extreme, purely minimalist tools throw away the handles that help you see the process, correct course, and hold the line.

StarVessel puts the whole machine out in the open:

- **See what actually happened each turn**: which 4 buckets went into the context, how much KV cache was reused, why the model called this tool, which rule stepped in or ran a check — press `⌘.` to open the Porthole and it is all there.
- **Take the wheel at any time**: press `Enter` to steer right after the current step, `⌘Enter` to queue the next one; while a CJK IME is composing, the confirmation card drops to a 40px light strip and never steals focus or swallows characters.
- **It fits better the longer you use it — habits become a few lines of plain text**: save an offhand correction as `~/.starvessel/rules/*.toml` in one click (remind the model, or run a static `cargo check` automatically); delete the file and it is gone, with no black-box plugin tax.
- **Local storage** keeps sessions in plain-text `.jsonl` files and API keys in the system keychain. Deleting a session also removes its attachments, undo backups and recovered tail fragments. Workspace files stay intact.

If you want to understand **how AI and a Harness work together**, care about a transparent process you can steer at any moment, and enjoy shaping the workbench step by step into your own, it is for you. If you need unattended, ultra-long-horizon tasks, or just want a cloud-hosted black box that takes care of everything without showing the process, you do not need StarVessel.

Supports **macOS 14+ (`arm64`)** and **Windows 11 (`x64`)** (Windows `arm64` is experimental). 100% local-first BYOK, shipped as a desktop app and the `sv` command line. The interface is available in Chinese and English.

## Quick start

**1 · Check your environment and run the basic tests.** You need Rust `stable`, Node.js `>= 22.13`, and `pnpm` (`11.21.0`):

On macOS, install Xcode Command Line Tools. On Windows, install MSVC C++ Build Tools, the Windows SDK, WebView2, PowerShell 7 and Git Bash for shell scripts. See [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
cargo test --workspace
pnpm install && pnpm run typecheck:ui && pnpm run test:ui && pnpm run build:ui
bash scripts/check-invariants.sh
```

**2 · Build the desktop app locally.** Run the command for your platform. Local macOS builds use ad hoc signing and require no Developer ID certificate.

```sh
# macOS arm64 (local use only, writes the .dmg to dist/macos/)
bash scripts/package-macos.sh --ad-hoc

# Windows x64 (standard installer and an offline all-in-one WebView2 installer)
pwsh -File scripts/package-windows.ps1
```

<sub>On Windows the script builds a lightweight standard installer and an offline installer that bundles the Evergreen Standalone WebView2. You can also run the **Package Windows** workflow by hand in GitHub Actions to get them. Both are unsigned for now (SmartScreen warns on first run) and have not yet been verified on real Windows 11 hardware.</sub>

> [!NOTE]
> **Which Windows installer should I download?** Usually `StarVessel-<version>-win-x64-setup.exe` (about 7 MB): Windows 11 ships with WebView2, and if it is missing the installer fetches it over the network. You only need `StarVessel-<version>-win-x64-offline-webview2-setup.exe` (about 290 MB) when the machine **has no WebView2 and cannot reach Microsoft's download servers during installation** (an offline machine, a corporate intranet, or a trimmed Windows image with WebView2 removed or disabled). It bundles the full WebView2 runtime and installs without any network access.

**3 · Enter a key, open a folder, start working.** Press <kbd>⌘</kbd> <kbd>,</kbd> (<kbd>Ctrl</kbd> <kbd>,</kbd> on Windows) to open Settings and save an API key (stored in the system keychain and bound to its target host), then open a local code folder or start with a plain conversation.

The default is `deepseek / deepseek-flash`. Click **the model next to Send** or choose “Switch model” in the command palette. Pick a provider on the left and select or enter a model ID on the right. Suggestions come from local presets, configuration and session history. The app does not query your account for availability. Use “Manage keys” to add a missing key and return to the picker. Saving a key does not switch models.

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

The composer and Porthole show the destination of the next request. Explicit choices are preserved.

<details>
<summary><b>Or stay in the terminal the whole time</b> (<code>sv run</code> · <code>sv daemon --stdio</code>)</summary>

<br>

Quit the desktop app before using `sv run` with the same settings directory. `--workspace .` grants access to the current folder. Omit it for chat only. Use `--provider` and `--model` to override the defaults for one run.

```sh
cargo run -p sv-daemon -- run --workspace . "Read README.md and summarize the core design"   # foreground mode with interactive confirmation
cargo run -p sv-daemon -- daemon --stdio                                       # privileged pipe mode for the parent desktop shell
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

For notarization, set `SV_NOTARY_PROFILE` to the name of a `notarytool` profile stored in your keychain. Alternatively, set all three environment variables `APPLE_ID`, `APPLE_TEAM_ID`, and `APPLE_APP_SPECIFIC_PASSWORD`. Add `--keychain-smoke` to either command to verify keychain access after signing.

</details>

## Supported models and external agents

DeepSeek · Anthropic Claude · OpenAI (Chat & Responses) · Google Gemini · Zhipu GLM · Kimi · Qwen · MiniMax · Ollama · LM Studio · local multi-protocol gateways (yetone/magpie · vLLM) · any OpenAI- or Anthropic-compatible endpoint

This list covers drivers and provider profiles. Desktop Settings currently accepts keys for DeepSeek, Anthropic, OpenAI, Google and `local-magpie`. Drivers discard incompatible encrypted reasoning data across protocols.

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
<summary><b>Source size and hard invariants of the 5 crates and the desktop app</b> (10,732 LOC of Rust in total)</summary>

<br>

| Module | Responsibility | Measured size | Hard CI invariant |
| :-- | :-- | --: | :-- |
| [`crates/sv-types`](crates/sv-types) | Sole source of truth for the type contract; exports `bindings.ts` | 895 LOC | `ts-rs` zero-drift check, zero `tauri-specta` |
| [`crates/sv-core`](crates/sv-core) | 5-phase `loop_fsm`, stable-prefix `context`, `tree`, 5-slot `rules` | 2,200 / 2,200 LOC | **100% pure-sync**; `tokio`/`reqwest`/OS dependencies forbidden; 59 unit tests in 0.00s |
| [`crates/sv-llm`](crates/sv-llm) | 4 thin HTTP/SSE drivers + `ThoughtBlock` + `providers.toml` | 1,712 LOC | Zero vendor SDKs, 7 offline Golden SSE regression sets |
| [`crates/sv-runtime`](crates/sv-runtime) | 6 tools, `PathFacts`, `.undo/`, JSONL v1, CJK search, `codex`/`acp` | 3,306 LOC | Zero orphan processes via macOS `killpg` + Windows Job Object |
| [`crates/sv-daemon`](crates/sv-daemon) | Single `sv` binary, `EffectExecutor`, dual-channel IPC, system keychain | 2,619 LOC | Zero `interprocess` dependency, `m0_5` security tests (19 on macOS, 20 on Windows) |
| [`apps/desktop-tauri`](apps/desktop-tauri) | Very thin Tauri v2 host, `--stdio`, `sv-asset://`, strict CSP | 1,103 LOC | A 4-file, swappable shell |
| [`apps/ui`](apps/ui) | Quiet two-column workbench and two-state Porthole front end | 13,218 LOC | `@tauri-apps/*` confined to `tauri-bridge.ts`; Vitest 41/41 + Playwright 28/28 |

</details>

## Security and privacy

Beyond the 100% on-device, zero-telemetry pledge at the top, StarVessel is just as plain about its permission boundaries:

- **Dual-channel privilege isolation**: privileged commands — resolving confirmations, changing the trust mode, saving rules, reading or writing the keychain, delegating to external Agents — are accepted **only** from the parent desktop shell over its private anonymous `--stdio` pipe. The external UDS (`0600`) and Windows Named Pipe (protected SDDL DACL; restricted tokens get `ERROR_ACCESS_DENIED` straight from the kernel) expose read, steer, and cancel only.
- **Host-bound keys.** Settings handles plaintext during entry and submission, then clears the input on successful save or close. The UI can query only status and a masked hint. Keys are stored in the system keychain. Changing the host or port requires authorization again. Child processes for `exec` and external agents have `STARVESSEL_*` and loaded key values removed from their environment.
- **Network access.** Model requests send prompts, relevant code and tool results to the selected provider. HTTPS is required except for `localhost` and loopback IPs. For a private IP on a trusted LAN, you can set `allow_insecure_lan_http = true` under `[providers.<id>]` in your user-level `providers.toml`. HTTP sends keys and content in cleartext. Authorized commands, rules and external agents can use the network independently.
- **An honest Route A boundary (no OS-level sandbox)**: v2.0 enables no OS sandbox on either macOS or Windows. Of the 6 built-in tools, the file tools (`read`/`write`/`edit`/`grep`/`find`) are strictly confined to the authorized workspace by `PathFacts` (canonical path + symlink re-check); local `exec` runs with your current user's privileges, backed by process-tree cleanup via macOS `setpgid`/`killpg` and Windows Job Object, cross-platform high-impact command reminders, and a default "ask me every time" confirmation mode.
- **Project rules are capped in trust**: rules shipped in a repository's `<workspace>/.starvessel/` are hard-forbidden from `allow`, from overriding `providers.toml`, and from unconfirmed automatic `run`. First load or any content change must be hash-confirmed, and writes to the config directories always prompt, in every trust mode. The desktop app does not yet offer a project hash approval control. Unconfirmed project rules remain inactive.

## Documentation

The documents below are written in Chinese.

| | |
| :-- | :-- |
| **[Product and engineering blueprint](docs/blueprint.md)** | Full architecture decisions, 5-crate boundaries, state machine, JSONL v1 spec, and the phased roadmap |
| **[Interactive architecture map](docs/architecture.html)** | Open it in a browser and trace steering, undo, collaboration, and shell switching scenario by scenario |
| **[Repository architecture red lines](AGENTS.md)** | Hard invariants, dependency direction, and verification discipline |

## Status

- [x] **M0 – M3 landed across the stack**: the 5-crate Rust core, the `sv run` CLI, the thin Tauri v2 shell, tail-anchored notes with a stable system prefix, the two-column 「刻度」 workbench, and the two-state Porthole drawer.
- [x] **Dual-OS CI and Git history secret scanning**: [e9724c9](https://github.com/shin4/starvessel/commit/e9724c9) on `main` passed Rust / Clippy / Tauri / UI unit tests / Playwright Chromium & WebKit in full on `macos-latest` and `windows-latest` (see the badge at the top for the latest status), including real Windows Named Pipe SDDL denial and Job Object tests.
- [x] **macOS `arm64` signing and notarization results recorded in [e38fdb2](https://github.com/shin4/starvessel/commit/e38fdb2)**: Developer ID–signed `StarVessel.app` (21 MB) and `.dmg` (9.8 MB), notarized by Apple and stapled, so Gatekeeper reports Notarized Developer ID; the Keychain ACL smoke test passes.
- [ ] **v2.0 release wrap-up**: real-hardware verification on Windows 11 of the offline WebView2 installer and CJK IME.

## License and contributing

StarVessel is open source under the [MIT License](LICENSE). The bundled Geist / Geist Mono fonts are licensed under SIL OFL 1.1, with the full texts in [`apps/ui/public/licenses/`](apps/ui/public/licenses). To contribute, read [CONTRIBUTING.md](CONTRIBUTING.md) first; for security issues, please do not open a public issue — report privately as described in [SECURITY.md](SECURITY.md).
