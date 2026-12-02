//! Wire-level core for `tazzina`, a desktop client of the grappa IRC bouncer.
//!
//! Nothing here knows about a GUI: the crate is the part that a Tauri shell (or
//! a test, or a future CLI) drives. grappa's contract for third-party clients
//! is `docs/CLIENT_PROTOCOL.md` in the bouncer's tree; the two rules that shape
//! every type in this crate are:
//!
//! - the wire is **additive-only**, so decoding is permissive: an unknown
//!   `kind` or an unknown field is data, never an error;
//! - **REST for resources, Channels for events**, so reads are plain HTTP and
//!   everything live arrives on a Phoenix socket.

pub mod command;
pub mod digest;
pub mod e2e;
pub mod e2e_engine;
pub mod e2e_store;
pub mod event;
pub mod isupport;
pub mod live;
pub mod mirc;
pub mod mode;
pub mod phoenix;
pub mod prefs;
pub mod proto;
pub mod rest;
pub mod state;
pub mod thread;
pub mod userhost;
pub mod watchlist;
pub mod window;
pub mod wire;
pub mod ws;
