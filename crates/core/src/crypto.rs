//! The rustls crypto provider: process-global, set once at process start before any reqwest client exists.
//!
//! It must never be installed lazily from inside a client's constructor. Two threads racing to install it (or one
//! building a client while the other installs) leave the loser's client with no provider, and every request from it
//! comes back as a transport error.

use std::sync::Once;

static INSTALL: Once = Once::new();

/// Call once at process start, before any `Client::builder()` runs.
pub fn install_crypto_provider() {
    // Fails only if a provider is already installed, which is just as good.
    INSTALL.call_once(|| {
        #[expect(
            deprecated,
            reason = "ring is the chosen provider here; aws-lc-rs (PQ) is a separate crypto migration"
        )]
        let provider = rustls::crypto::ring::default_provider();
        drop(provider.install_default());
    });
}
