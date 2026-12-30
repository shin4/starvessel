---
name: verify-ipc-privilege
description: Check StarVessel's dual-channel IPC privilege boundary. Use when a change touches Command, is_allowed_on_external_ipc, EffectExecutor::dispatch, serve_stdio, ExternalServer, or desktop sv_rpc / is_ui_command.
---

# Verify IPC privilege

External clients on the Unix socket or Windows named pipe must never approve a tool, change trust, save a rule, touch the keychain, or create a session. Those commands stay on the parent desktop `--stdio` pipe. A break lets any local process drive the harness.

This check covers every current `Command` variant. It does not model OS pipe permissions, Windows SDDL, or keychain ACLs.

## When a change touches this

Re-run the check if the diff touches any of:

- `crates/sv-types/src/lib.rs` — `Command`, `is_allowed_on_external_ipc`, `is_privileged`
- `crates/sv-daemon/src/executor.rs` — `EffectExecutor::dispatch`
- `crates/sv-daemon/src/ipc.rs` — `ExternalServer::serve`, `serve_stdio`, `connection`
- `apps/desktop-tauri/src-tauri/src/lib.rs` — `is_ui_command`, `sv_rpc`

Covered functions:

- `Command::is_allowed_on_external_ipc` admits only Hello, ListSessions, OpenSession, SearchSessions, ListRules, Subscribe, Unsubscribe, Steer, CancelRun
- `Command::is_privileged` is the complement of that allowlist
- `EffectExecutor::dispatch` returns `PermissionDenied` when `channel == ExternalIpc` and the command is not allowed
- `ExternalServer::serve` calls `connection(..., ExternalIpc, ...)`
- `serve_stdio` calls `connection(..., PrivilegedStdio, ...)`
- desktop `is_ui_command` does not forward hello or any keychain kind

Last confirmed to describe the code at commit `e2970368decf3da30286a964a84f34eb51748141`. If those files changed after that commit, treat the check as stale until you re-read the functions and move this commit forward only after the check still describes them.

## Run

From the repository root:

```sh
bash .cursor/skills/verify-ipc-privilege/scripts/check.sh
```

The script classifies every `Command` variant, then runs the existing `sv-types` privilege tests and `m0_5_1_external_ipc_rejects_privileged_commands`.

## Read the result

- `PASS` means the current variants, allowlist, dispatch gate, channel assignment, and desktop forwarder still match the promise.
- `FAIL: external IPC allowlist drifted` or `privileged commands admitted` is a product bug unless the public CLI contract changed on purpose. Cite the README/`sv --help` surface (`inspect` / `steer` / `cancel`) before widening the allowlist.
- `FAIL: new Command variant is not in the skill coverage tables` means the enum grew. Decide whether the new command is public or privileged, update `PUBLIC` or `PRIVILEGED_MUST` in `scripts/check_ipc_privilege.py`, and re-run.
- A cargo test failure after the Python check passed means the live daemon path disagrees with the source classification. Treat that as a product bug.
- A parse failure is a modeling error: the source shape changed. Update the parser to the new code, do not weaken the property.

## Update after an intended change

1. Re-read the covered functions.
2. Update the checker tables and this skill so they describe the new code.
3. Re-run `check.sh`.
4. Move the sync commit forward only after that run passes and the skill still names the current functions.
