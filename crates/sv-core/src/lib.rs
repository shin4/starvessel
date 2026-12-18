//! StarVessel v2 pure-sync Sans-I/O kernel (`loop_fsm`, `context`, `tree`, `rules`).
//!
//! Hard invariant: zero async runtimes, zero network, zero OS/FFI dependencies.

pub use sv_types::HelloHandshake;

/// Protocol version spoken by this kernel build.
pub const KERNEL_PROTO_VERSION: u32 = 1;
