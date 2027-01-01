#!/usr/bin/env python3
"""Exhaustively check StarVessel dual-channel command privilege.

Every Command variant is classified. External IPC may run only the public
nine. Privileged commands stay on the parent desktop stdio pipe.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
TYPES = ROOT / "crates/sv-types/src/lib.rs"
EXECUTOR = ROOT / "crates/sv-daemon/src/executor.rs"
IPC = ROOT / "crates/sv-daemon/src/ipc.rs"
DESKTOP = ROOT / "apps/desktop-tauri/src-tauri/src/lib.rs"

PUBLIC = {
    "Hello",
    "ListSessions",
    "OpenSession",
    "SearchSessions",
    "ListRules",
    "Subscribe",
    "Unsubscribe",
    "Steer",
    "CancelRun",
}

PRIVILEGED_MUST = {
    "CreateSession",
    "ForkSession",
    "UndoTurn",
    "DeleteSession",
    "ListModelOptions",
    "SetSessionModel",
    "SendMessage",
    "SetNotes",
    "ResolveConfirm",
    "SetTrustMode",
    "SaveRule",
    "KeychainStatus",
    "KeychainSet",
    "KeychainDelete",
}

DESKTOP_FORBIDDEN = {
    "hello",
    "keychain_status",
    "keychain_set",
    "keychain_delete",
    "keychain_get",
    "follow_up",
    "list_peers",
    "delegate_peer",
}


def fail(message: str) -> None:
    print(f"FAIL: {message}", file=sys.stderr)
    raise SystemExit(1)


def read(path: Path) -> str:
    if not path.is_file():
        fail(f"missing covered file {path.relative_to(ROOT)}")
    return path.read_text(encoding="utf-8")


def command_variants(source: str) -> list[str]:
    match = re.search(r"pub enum Command \{(.+?)\n    \}", source, re.S)
    if not match:
        fail("could not find pub enum Command in crates/sv-types/src/lib.rs")
    variants = re.findall(r"^\s{8}([A-Z][A-Za-z0-9]+)\b", match.group(1), re.M)
    if not variants:
        fail("Command enum parsed as empty")
    if len(variants) != len(set(variants)):
        fail(f"duplicate Command variants: {variants}")
    return variants


def allowlist(source: str) -> set[str]:
    match = re.search(
        r"pub fn is_allowed_on_external_ipc\(&self\) -> bool \{\s*matches!\(\s*self,\s*(.*?)\s*\)\s*\}",
        source,
        re.S,
    )
    if not match:
        fail("could not find Command::is_allowed_on_external_ipc")
    arms = set(re.findall(r"Self::([A-Z][A-Za-z0-9]+)", match.group(1)))
    if not arms:
        fail("external IPC allowlist parsed as empty")
    return arms


def main() -> None:
    types = read(TYPES)
    executor = read(EXECUTOR)
    ipc = read(IPC)
    desktop = read(DESKTOP)

    variants = command_variants(types)
    allowed = allowlist(types)
    unknown = allowed - set(variants)
    if unknown:
        fail(f"allowlist names unknown Command variants: {sorted(unknown)}")

    missing_public = PUBLIC - allowed
    extra_public = allowed - PUBLIC
    if missing_public or extra_public:
        fail(
            "external IPC allowlist drifted from the nine public commands: "
            f"missing={sorted(missing_public)} extra={sorted(extra_public)}"
        )

    unclassified = [name for name in variants if name not in allowed and name not in PRIVILEGED_MUST]
    # A new variant is privileged by default only if it is absent from the allowlist.
    # The checker still requires every current variant to be named in this skill's tables
    # so a silent addition cannot hide.
    known = PUBLIC | PRIVILEGED_MUST
    unnamed = [name for name in variants if name not in known]
    if unnamed:
        fail(
            "new Command variant is not in the skill coverage tables: "
            f"{unnamed}. Classify it as public or privileged, then update this checker."
        )
    if unclassified:
        fail(f"unclassified variants: {unclassified}")

    leaked = sorted(PRIVILEGED_MUST & allowed)
    if leaked:
        fail(f"privileged commands admitted on external IPC: {leaked}")

    if "pub fn is_privileged(&self) -> bool {\n        !self.is_allowed_on_external_ipc()\n    }" not in types:
        fail("Command::is_privileged is no longer the complement of is_allowed_on_external_ipc")

    gate = "if channel == ChannelPrivilege::ExternalIpc && !command.is_allowed_on_external_ipc()"
    if gate not in executor:
        fail("EffectExecutor::dispatch no longer rejects privileged commands on ExternalIpc")

    if "connection(client, ExternalIpc, r, w)" not in ipc:
        fail("ExternalServer no longer assigns ChannelPrivilege::ExternalIpc")
    if "connection(executor.clone(), PrivilegedStdio, reader, writer)" not in ipc:
        fail("serve_stdio no longer assigns ChannelPrivilege::PrivilegedStdio")

    ui = re.search(r"fn is_ui_command\(kind: Option<&str>\) -> bool \{\s*matches!\(\s*kind,\s*Some\((.*?)\)\s*\)\s*\}", desktop, re.S)
    if not ui:
        fail("could not find desktop is_ui_command")
    ui_kinds = set(re.findall(r'"([a-z0-9_]+)"', ui.group(1)))
    leaked_ui = sorted(DESKTOP_FORBIDDEN & ui_kinds)
    if leaked_ui:
        fail(f"desktop sv_rpc forwards forbidden kinds: {leaked_ui}")

    print(f"PASS: {len(variants)} Command variants classified")
    print(f"PASS: external IPC allowlist is exactly {len(PUBLIC)} public commands")
    print(f"PASS: {len(PRIVILEGED_MUST)} privileged commands stay off external IPC")
    print("PASS: dispatch, stdio/external channel assignment, and desktop sv_rpc gates hold")


if __name__ == "__main__":
    main()
