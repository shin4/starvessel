# StarVessel v2 Frontend (`apps/ui`)

「星舟 · 舷窗（Porthole）」桌面前端界面层，严格通过 `src/core/client.ts`（`CoreClient`）与桌面宿主隔离。

## Desktop WebView Baseline Policy

- **Target Runtimes**: macOS 14+ `WKWebView` (Safari 17.4+) & Windows 11 `WebView2` (Evergreen Chromium 125+), plus Playwright Chromium & WebKit for CI regression.
- **Native Feature Policy**: Use Baseline Widely Available and Safari 17.4+ / Chromium 125+ native platform APIs directly (`color-scheme`, `:has()`, native `<dialog>`, `popover`, Container Queries, CSS Subgrid, `overscroll-behavior`) with zero external polyfill packages.
- **Progressive Enhancement Fallbacks**:
  - `light-dark()` (Safari 17.5+): paired with `@media (prefers-color-scheme: dark)` and `:root[data-theme="light"|"dark"]` fallbacks.
  - `scrollbar-color` / `scrollbar-width` (Safari 26.2+): paired with `@supports not (scrollbar-color: auto)` legacy WebKit scrollbar rules (never animated, avoiding WebKit bug 311752).
  - `field-sizing: content` (Safari 26.2+): paired with zero-dependency CSS Grid mirror fallback for `<textarea>` auto-growth.
  - `content-visibility: auto` (Safari 26+): applied only to settled/below-the-fold blocks with `contain-intrinsic-size` as safe progressive enhancement.
  - `<dialog closedby="any">`: paired with pointerdown/pointerup outside-click fallback when `'closedBy' in HTMLDialogElement.prototype` is false.
- **Playwright WebKit vs Native `WKWebView`**: Playwright WebKit runs CI regression against the Fixture `CoreClient`, but never replaces real macOS `WKWebView` smoke testing for CJK IME candidate windows, Flexbox height edge cases, native scrollbars, and Keychain ACLs.

## Hard Architectural Invariants

1. **Zero `@tauri-apps/*` leakage**: Only `src/core/tauri-bridge.ts` may import `@tauri-apps/*`.
2. **Zero `keychain.get()`**: Settings handles new keys during entry and submission, then clears the input on successful save or close. Stored keys are never returned to WebView JS.
3. **Zero raw HTML in Markdown**: All Markdown rendering uses safe React elements (no `dangerouslySetInnerHTML`), remote images stay blocked in the WebView and can be opened explicitly in the external browser, external links are restricted to `http:`/`https:`, and local image references can be revealed on demand only inside the authorized workspace or current session blobs.
4. **Native `<textarea>` & CJK IME safety**: Combines `isComposing`, `keyCode === 229`, and `50ms` `event.timeStamp` debounce after `compositionend`; downgrades confirmation cards to a non-focus-stealing 40px warm amber bar while composing.
5. **Typography**: Weights `400` and `600` only; `tabular-nums` for numbers; monospace stack never ends with bare `monospace`.
6. **Development fixtures only**. The browser development server can display the offline diagnostics at `?spike=1`. The panel never writes credentials. The desktop app uses the real bridge, and the production build rejects diagnostic and fixture modules.
