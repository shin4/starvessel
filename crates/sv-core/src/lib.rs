//! StarVessel v2 pure-sync Sans-I/O kernel (`loop_fsm`, `context`, `tree`, `rules`).
//!
//! Hard invariant: zero async runtimes, zero network, zero OS/FFI dependencies.

pub mod context;
pub mod loop_fsm;
pub mod rules;
pub mod tree;

pub use sv_types::{HelloHandshake, PROTO_VERSION as KERNEL_PROTO_VERSION};
