# StarVessel v2 Repository Guidelines

## Product Positioning & North Star

StarVessel v2 is a **100% local-first BYOK desktop Agent Harness** for **developers and technical power users** (macOS 14+ `arm64` & Windows 11 `x64`; Windows `arm64` experimental until v2.1). Public tagline: **「最容易理解的 Agent Harness」— AI 和 Harness 是这么干活的。**

- **Core Positioning**: We are **not** trying to build the strongest black-box harness, **not** trying to build the most comprehensive all-in-one platform, and **not** blindly following Pi's minimalist dogma. Our north star is twofold: **(1) make the Agent's data, context, rule, and tool flow inside the Harness transparent and easy to understand**, and **(2) help users grow together with their Harness and AI** (from smooth Day-1 use → understanding how context/loop/cache work → shaping rules and workflows into their own desk).
- **Keywords**: Transparent flow, restrained & purposeful (cut baggage, keep clarity and helpful guardrails), high-performance, user-growth-oriented (built for users to see through and shape their Agent via the 「舷窗」 Porthole, **not** for compliance auditors), cleanly pluggable (anti-DSH), and high-craft Chinese-first UI/UX.
- **Local-First Privacy Pledge**: Zero telemetry, zero cloud account, zero cloud sync. StarVessel sends model requests only to the configured provider. User-authorized commands, rule processes and external agents can use the network independently. Never add analytics, crash reporting, update pings, or any other outbound call that breaks this pledge.
- **Canonical Design Spec**: Read `docs/blueprint.md` (and inspect `docs/architecture.html`) before making architectural changes.
- **Explicit v2.x Non-Goals**: No cloud execution, no cloud session migration/sync, no unattended ultra-long-horizon autonomous tasks (the user stays in the loop and can steer at any step), no v1 PostgreSQL/enterprise compliance baggage, no 900 MB bundled runtimes, no embedded script VMs (`rquickjs`/`rhai`/`mlua`/`starlark-rust`), no Orca Electron fork, no PTY terminal scraping, no multi-Bot management.

## 5-Crate Rust Core & Decoupled Desktop Topology

Keep the Rust workspace lean with strict dependency direction. Measured `src/` size is **10,249 LOC** across the 5 crates (original target ~8k–9k), plus a 1,008 LOC Tauri shell and a ~12.5k LOC React 19 / Vite UI (about 1.3k of it the zh/en dictionaries). New Rust code should replace or tighten existing code before it grows the total.

1. `crates/sv-types` (833 LOC): Sole contract source of truth (`serde` + `ts-rs` → `apps/ui/src/core/bindings.ts`). Never bind `sv-types` to `tauri-specta`. `bindings.ts` is generated — never hand-edit it; run `bash scripts/export-bindings.sh` after any contract change (CI fails on drift).
2. `crates/sv-core` (2,195 / **2,200 LOC budget**): **100% pure-sync Sans-I/O kernel** (`loop_fsm`, `context`, `tree`, `rules`). **Hard CI invariant**: `cargo tree -p sv-core` MUST NEVER include `tokio`, `reqwest`, `libc`, `windows-sys`, `keyring`, or `tauri`. Unit tests must run deterministically in <1.5s. The budget is nearly full: adding to `sv-core/src` requires removing an equal amount, and I/O or async concerns belong in `sv-runtime`/`sv-daemon`.
3. `crates/sv-llm` (1,540 LOC): 4 thin HTTP/SSE wire drivers (`openai_chat`, `openai_responses`, `anthropic_messages`, `google_genai`) + `providers.toml` compat switches + offline Golden SSE fixtures. Zero official vendor LLM SDKs. Preserve encrypted reasoning verbatim via `ThoughtBlock { summary, opaque: Option<OpaqueThought { wire, kind, payload }> }` and drop foreign `opaque` payloads on cross-provider model switches.
4. `crates/sv-runtime` (3,287 LOC): 6 built-in tools (`read`, `write`, `edit`, `grep`, `find`, `exec`), Route-A process-group (`setpgid`/`killpg`) & Windows Job Object (`KILL_ON_JOB_CLOSE`) supervision, `PathFacts` canonical/symlink checks, `.undo/` + pre/post `ignore` workspace scan, JSONL disk I/O + parallel `grep-searcher` search, and Direction-B outbound peers (`acp-client` + `codex-client`).
5. `crates/sv-daemon` (2,361 LOC): Single `sv` binary containing `EffectExecutor` (parameterized over `LlmPort` & `RuntimePort` for `tokio::time::pause()` async tests), `keyring`, `daemon.lock`, `hello` handshake, reconnect replay buffer, and native Tokio IPC (zero `interprocess` crate).
6. `apps/ui` & `apps/desktop-tauri`: Keep physically separated (`apps/desktop-tauri/src-tauri` is excluded from the Cargo workspace and has its own lockfile). **Hard CI invariant**: no file in `apps/ui/src/` except `src/core/tauri-bridge.ts` may import `@tauri-apps/*`; all UI talks exclusively through `CoreClient` so the thin-shell Electron escape hatch stays a clean fallback.

## Non-Negotiable Safety & Correctness Invariants

- **Caller-Isolated Dual-Channel IPC**: Privileged commands (`resolveConfirm`, `setTrustMode`, `saveRule`, `keychain.set/delete`, `delegatePeer`, `createSession(workspace)`) are accepted **only** on the parent desktop shell's private `--stdio` pipe. External UDS (`0600`) and Windows Named Pipe (native Tokio `first_pipe_instance` + `reject_remote_clients` + protected SDDL DACL) connections are restricted to read / `steer` / `cancel`. Never listen on `127.0.0.1` TCP by default.
- **No stored-key readback or secret inheritance**. Settings handles new plaintext input only during entry and submission and clears it on successful save or close. `CoreClient` never exposes `keychain.get()` — only `status(provider)` (`{ configured, hint }`), `set(provider, apiKey, allowedHost)`, and `delete`. Bind each key to its `base_url` host and port. Require HTTPS outside localhost and loopback, except for private IP literals explicitly authorized with `allow_insecure_lan_http` per provider. Always scrub `STARVESSEL_*` and loaded BYOK key values from `exec`/peer child environments (extra wildcard env scrubbing is opt-in, default OFF).
- **Config & Rule Trust Boundary**: Project `<workspace>/.starvessel/` is capped at `hint` / `ask` / `skip` (hard-forbids `allow`, `providers.toml` overrides, and unconfirmed `run`); first-seen or changed project rules require hash-confirmed opt-in (`trusted-projects.toml`). Built-in writes to `~/.starvessel/` or `.starvessel/` always ask in every `TrustMode`. User `allow` rules never override built-in high-impact command reminders (Unix + Windows).
- **Honest Route A (`3B`)**: Zero OS sandbox in v2.0 on both macOS and Windows. Built-in file tools are bounded to the authorized workspace via `PathFacts` (resolved before `sv-core` and re-verified on open); `exec` runs at user privileges — state this honestly in UI and docs. Windows shell probe order: `pwsh → powershell.exe → cmd.exe`.
- **Honest Undo/Fork & Robust JSONL v1**: Session files start with `"v": 1`, use random 8-hex IDs, store relative workspace paths, keep `context_summary` out of the causal `parent` chain, save truncated tails to `.corrupt`, re-parent orphans, and synthesize `interrupted`/`uncertain` results for unpaired `tool_call` entries on load (`sv-core::tree` is the sole pure parser). Deleting a session clears its blobs, undo backups and corrupt tail and invalidates the index. Pre/post `ignore` scans honestly separate StarVessel `.undo/` files from external `exec`/peer changes.
- **Zero-Cache-Busting Context**: `WirePrompt::system()` is frozen after first-turn assembly — never rewrite prefix bytes mid-session. Mid-session 「让 AI 记住」 notes and rule changes are tail-anchored at a monotonic projection index, never between an `Assistant(tool_calls)` and its `ToolResult`, and must survive `compact()`.
- **Frozen Tier-1 Rule Contract**: Deterministic `kind = "run"` is strictly limited to static `argv` arrays (30s timeout, `max_triggers_per_run = 2`, zero shell interpolation or workflow DSL). Respect the frozen `5 Slot × Action` matrix in `docs/blueprint.md`.
- **WebView Security Baseline**: Strict CSP blocking remote images/network (remote image links open only on request in the external browser), `sv-asset://` scoped strictly to authorized workspace + current session `.blobs/`, `openExternal` restricted to `http:`/`https:` (local files use `revealPath`), raw HTML disabled in Markdown.

## Build, Test & Verification Commands

Toolchain: Rust `stable` (with `clippy`, `rustfmt`), Node.js `>= 22.13`, `pnpm@11.21.0`. Run what CI runs (`.github/workflows/ci.yml`, `macos-latest` + `windows-latest`) before claiming a change is done:

```sh
# Rust workspace (5 crates)
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo test --workspace m0_5 -- --nocapture      # M0-5 security gate, permanently in CI

# Architecture & contract invariants (sv-core deps, @tauri-apps isolation, bindings drift, LOC report)
bash scripts/check-invariants.sh
bash scripts/export-bindings.sh                 # regenerate apps/ui/src/core/bindings.ts

# UI
pnpm install --frozen-lockfile
pnpm run typecheck:ui && pnpm run test:ui && pnpm run build:ui
pnpm --filter @starvessel/ui exec playwright install chromium webkit
pnpm run test:e2e                               # Playwright Chromium + WebKit

# Tauri shell (outside the Cargo workspace; needs a built UI bundle)
cargo build --locked -p sv-daemon --bin sv
pnpm run check:desktop && SV_REQUIRE_REAL_DAEMON=1 pnpm run test:desktop

# Packaging
bash scripts/package-macos.sh --ad-hoc          # local build, omit --ad-hoc for Developer ID signing
pwsh -File scripts/package-windows.ps1          # standard + offline WebView2 installers
```

## Engineering & Verification Discipline

- **Current Milestone**: M0–M3 are landed and dual-OS CI is green; macOS `arm64` Developer ID signing, Apple notarization (stapled DMG) and Keychain ACL smoke pass. Remaining v2.0 release work is **Windows 11 real-hardware verification** (offline WebView2 installer, CJK IME). Keep work scoped to release hardening (the English UI dictionary is part of it); v2.1 features (MCP client, office capability packs, `gix` multi-file diff, localized Rust-side messages) stay out of v2.0.
- **Real Hardware Beats Emulation**: Claims about IME behavior, signing/Keychain identity, `WKWebView`/`WebView2` rendering, or installers must come from real macOS 14+ (`arm64`) / Windows 11 (`x64`) hardware. Playwright WebKit is CI regression only and never replaces real macOS `WKWebView` smoke testing. The `M0-5` security tests must never be removed, skipped, or weakened.
- **UI/UX Craft**: 「刻度」 Swiss Editorial — 1px hairlines instead of cards, zero shadows, 2px radius, mono numerals. Paper Light (`#F7F6F3` canvas / `#EEEDE8` surface) & Carbon Dark (`#0B0C0E` / `#15171B`) parity. Signal Vermilion (`#EA4B1E` / `#FF5B2E`) means exactly one thing — "waiting on you" (running state uses ink); external peers are drawn with dashed rules, never a second accent colour. `400`/`600` CJK typography (never end monospace stack with bare `monospace`; the Latin subsets of Geist / Geist Mono are bundled via `apps/ui/src/styles/fonts.css` under OFL 1.1 with the license texts in `apps/ui/public/licenses/`; fonts are never fetched from the network), native `<textarea>` (never `contenteditable`), confirmation and input share one decision zone with an IME-safe 40px confirmation bar, `tabular-nums`, zero "AI slop". The desk stays quiet in a two-column layout by default (`224px` session rail | main conversation); settled routine process steps (thinking, passing reads/hooks) fold into a single disclosure line while file change cards, failures, external peer sub-tracks, and pending confirmations stay directly visible. The 「舷窗」 (Porthole) rests as a micro-bar pill in the top bar (hatch = reused cache, solid = computed this turn, blank = headroom) and opens a single 380px right drawer on `⌘.` (`Inspect` | `Rules` by default, with `Branches` appearing on demand once forked), remaining static until the user asks for the demo; settings is a full page on `⌘,`; all motion honors `prefers-reduced-motion`. Keep the vessel metaphor strictly restrained to 「星舟」 + 「舷窗」 (`StarVessel` + `Porthole`) — no other sci-fi jargon, and never leak internal Rust snake_case rule enums into the UI. User-facing strings never live inline in components: they come from the typed dictionary in `apps/ui/src/i18n/`, where Chinese (`zh/`) is the source of truth and English (`en/`) must match its shape (type-checked, plus a test that no Chinese is left in it). Chinese systems get Chinese, every other system language gets English, and the user can pin either in settings; add or change a string in both locales together. Strings are concise and clear in both languages; the note feature is named 「让 AI 记住」 (not 备忘), "Have AI remember" in English. Rust-side messages (daemon errors, `sv --help`, rule reminders) stay Chinese in v2.0 and move to error codes translated by the UI in v2.1.
- **Brand Mark**: The golden-ratio A2 Phi logo has one source of truth — `apps/ui/src/components/StarVesselMark.tsx` in the UI, `docs/assets/logo-{light,dark}.svg` in docs, and `apps/desktop-tauri/src-tauri/icons/` for app icons. Reuse these; never redraw or inline ad-hoc variants.
- **Keep Docs Synchronized**: Update `docs/blueprint.md` and `docs/architecture.html` whenever a contract, crate boundary, or invariant changes. `README.md` quotes measured LOC, test counts, and package sizes and ships paired light/dark screenshots in `docs/assets/` — refresh them when the numbers or visible UI change. `README.en.md` and `README.ja.md` mirror `README.md` section by section; change all three together. They use the English figures in `docs/assets/en/`: retake screenshots for either language with `pnpm --filter @starvessel/ui run shots:readme --locale en|zh` (the fixture demo session is bilingual), and keep the translated `architecture-*.svg` / `local-first-*.svg` there in step with the Chinese ones.
- **Repo Hygiene**: Never commit API keys or local scratch files (`.env*`, `.starvessel/`, and `已粘贴 *.md` are gitignored). Tests and fixtures use RFC 5737 documentation IPs (`192.0.2.0/24`), never real private LAN addresses.
- **No Unsolicited Claude Model Switching**: Never proactively select or switch agents, swarm workers, or subagents to Claude models (even when other models report low quota). Always keep the active non-Claude model and pause to ask the user before switching model families.
