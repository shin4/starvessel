# StarVessel v2 Repository Guidelines

## Product Positioning & North Star

StarVessel v2 is a **100% local-first BYOK desktop Agent Harness** for **developers and technical power users** (macOS 14+ `arm64` & Windows 11 `x64`; Windows `arm64` experimental until v2.1).

- **Core Positioning**: We are **not** trying to build the strongest black-box harness, **not** trying to build the most comprehensive all-in-one platform, and **not** blindly following Pi's minimalist dogma. Our north star is twofold: **(1) make the Agent's data, context, rule, and tool flow inside the Harness transparent and easy to understand**, and **(2) help users grow together with their Harness and AI** (from smooth Day-1 use → understanding how context/loop/cache work → shaping rules and workflows into their own desk).
- **Keywords**: Transparent flow, restrained & purposeful (cut baggage, keep clarity and helpful guardrails), high-performance, user-growth-oriented (「明窗书桌」— built for users to see through and shape their Agent, **not** for compliance auditors), cleanly pluggable (anti-DSH), and high-craft Chinese-first UI/UX.
- **Canonical Design Spec**: Read `docs/blueprint.md` (and inspect `docs/architecture.html`) before making architectural changes.
- **Explicit v2.x Non-Goals**: No cloud execution, no cloud session migration/sync, no v1 PostgreSQL/enterprise compliance baggage, no 900 MB bundled runtimes, no embedded script VMs (`rquickjs`/`rhai`/`mlua`/`starlark-rust`), no Orca Electron fork, no PTY terminal scraping, no multi-Bot management.

## 5-Crate Rust Core & Decoupled Desktop Topology

Keep the v2.0 Rust workspace lean (~8k–9k LOC total) with strict dependency direction:

1. `crates/sv-types`: Sole contract source of truth (`serde` + `ts-rs` → `apps/ui/src/core/bindings.ts`). Never bind `sv-types` to `tauri-specta`.
2. `crates/sv-core`: **100% pure-sync Sans-I/O kernel** (`loop_fsm`, `context`, `tree`, `rules`). **Hard CI invariant**: `cargo tree -p sv-core` MUST NEVER include `tokio`, `reqwest`, `libc`, `windows-sys`, `keyring`, or `tauri`. Unit tests must run deterministically in <1.5s.
3. `crates/sv-llm`: 4 thin HTTP/SSE wire drivers (`openai_chat`, `openai_responses`, `anthropic_messages`, `google_genai`) + `providers.toml` compat switches + offline Golden SSE fixtures. Zero official vendor LLM SDKs. Preserve encrypted reasoning verbatim via `ThoughtBlock { summary, opaque: Option<OpaqueThought { wire, kind, payload }> }` and drop foreign `opaque` payloads on cross-provider model switches.
4. `crates/sv-runtime`: 6 built-in tools (`read`, `write`, `edit`, `grep`, `find`, `exec`), Route-A process-group (`setpgid`/`killpg`) & Windows Job Object (`KILL_ON_JOB_CLOSE`) supervision, `PathFacts` canonical/symlink checks, `.undo/` + pre/post `ignore` workspace scan, JSONL disk I/O + parallel `grep-searcher` search, and Direction-B outbound peers (`acp-client` + `codex-client`).
5. `crates/sv-daemon`: Single `sv` binary containing `EffectExecutor` (parameterized over `LlmPort` & `RuntimePort` for `tokio::time::pause()` async tests), `keyring`, `daemon.lock`, `hello` handshake, reconnect replay buffer, and native Tokio IPC (zero `interprocess` crate).
6. `apps/ui` & `apps/desktop-tauri`: Keep physically separated. **Hard CI invariant**: no file in `apps/ui/src/` except `src/core/tauri-bridge.ts` may import `@tauri-apps/*`; all UI talks exclusively through `CoreClient` (~150 LOC) so an ~700 LOC Electron escape hatch remains a clean M0 fallback.

## Non-Negotiable Safety & Correctness Invariants

- **Caller-Isolated Dual-Channel IPC**: Privileged commands (`resolveConfirm`, `setTrustMode`, `saveRule`, `keychain.set/delete`, `delegatePeer`, `createSession(workspace)`) are accepted **only** on the parent desktop shell's private `--stdio` pipe. External UDS (`0600`) and Windows Named Pipe (native Tokio `first_pipe_instance` + `reject_remote_clients` + protected SDDL DACL) connections are restricted to read / `steer` / `cancel`. Never listen on `127.0.0.1` TCP by default.
- **No Plaintext Secrets in WebView or Child Envs**: `CoreClient` never exposes `keychain.get()` — only `status(provider)` (`{ configured, hint }`), `set(provider, apiKey, allowedHost)`, and `delete`. Bind each key to its `base_url` host (changing host requires re-confirmation). Always scrub `STARVESSEL_*` and loaded BYOK key values from `exec`/peer child environments (extra wildcard env scrubbing is opt-in, default OFF).
- **Config & Rule Trust Boundary**: Project `<workspace>/.starvessel/` is capped at `hint` / `ask` / `skip` (hard-forbids `allow`, `providers.toml` overrides, and unconfirmed `run`); first-seen or changed project rules require hash-confirmed opt-in (`trusted-projects.toml`). Built-in writes to `~/.starvessel/` or `.starvessel/` always ask in every `TrustMode`. User `allow` rules never override built-in high-impact command reminders (Unix + Windows).
- **Honest Route A (`3B`)**: Zero OS sandbox in v2.0 on both macOS and Windows. Built-in file tools are bounded to the authorized workspace via `PathFacts` (resolved before `sv-core` and re-verified on open); `exec` runs at user privileges — state this honestly in UI and docs. Windows shell probe order: `pwsh → powershell.exe → cmd.exe`.
- **Honest Undo/Fork & Robust JSONL v1**: Session files start with `"v": 1`, use random 8-hex IDs, store relative workspace paths, keep `context_summary` out of the causal `parent` chain, save truncated tails to `.corrupt`, re-parent orphans, and synthesize `interrupted`/`uncertain` results for unpaired `tool_call` entries on load (`sv-core::tree` is the sole pure parser). Pre/post `ignore` scans honestly separate StarVessel `.undo/` files from external `exec`/peer changes.
- **Frozen Tier-1 Rule Contract**: Deterministic `kind = "run"` is strictly limited to static `argv` arrays (30s timeout, `max_triggers_per_run = 2`, zero shell interpolation or workflow DSL). Respect the frozen `5 Slot × Action` matrix in `docs/blueprint.md`.
- **WebView Security Baseline**: Strict CSP blocking remote images/network (click-to-load placeholder), `sv-asset://` scoped strictly to authorized workspace + current session `.blobs/`, `openExternal` restricted to `http:`/`https:` (local files use `revealPath`), raw HTML disabled in Markdown.

## Engineering & Verification Discipline

- **M0 Dual-OS Gate First**: Do not begin M1 feature work until `M0-1` through `M0-5` pass on **real macOS 14+ (`arm64`) and Windows 11 (`x64`) hardware** (including real CJK IME tests, macOS Developer ID signing/Keychain identity, and all 4 automated `M0-5` security tests). Playwright WebKit is CI regression only and never replaces real macOS `WKWebView` smoke testing.
- **UI/UX Craft**: Avant-Garde Swiss Editorial Paper Light (`#F7F6F3` / `#FFFFFF`) & Carbon Dark (`#0B0C0E` / `#101216`) parity with Signal Vermilion (`#EA4B1E` / `#FF5B2E`) accent, `400`/`600` CJK typography (never end monospace stack with bare `monospace`), native `<textarea>` (never `contenteditable`), IME-safe 40px confirmation bar, `tabular-nums`, zero "AI slop". All user-facing strings are concise, clear Chinese.
- **Keep `docs/blueprint.md` and `docs/architecture.html` synchronized** whenever a contract, crate boundary, or invariant changes.
- **No Unsolicited Claude Model Switching**: Never proactively select or switch agents, swarm workers, or subagents to Claude models (even when other models report low quota). Always keep the active non-Claude model and pause to ask the user before switching model families.
