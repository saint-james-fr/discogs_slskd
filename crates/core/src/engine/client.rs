//! The slskd that jobs talk to. The supervisor points it at the bundled slskd or the user's own, and at nothing
//! while neither answers.

use std::sync::{Arc, PoisonError, RwLock};

use domain::search::PeerAnswer;
use reqwest::Url;

use crate::slskd::{
    HttpSlskd, SearchId, SearchProgress, SearchRequest, ServerStatus, Slskd, SlskdApiKey,
    SlskdError,
};

/// Builds a client for an slskd at an address: `HttpConnect` in the app, a fake in tests.
pub trait Connect: Send + Sync + 'static {
    type Client: Slskd;

    fn connect(&self, base: &Url, api_key: &SlskdApiKey) -> Result<Self::Client, SlskdError>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct HttpConnect;

impl Connect for HttpConnect {
    type Client = HttpSlskd;

    fn connect(&self, base: &Url, api_key: &SlskdApiKey) -> Result<HttpSlskd, SlskdError> {
        HttpSlskd::new(base.clone(), api_key)
    }
}

#[derive(Debug)]
pub struct EngineSlskd<S> {
    current: RwLock<Option<Arc<S>>>,
}

impl<S> Default for EngineSlskd<S> {
    fn default() -> Self {
        Self {
            current: RwLock::new(None),
        }
    }
}

impl<S: Slskd> EngineSlskd<S> {
    pub(crate) fn set(&self, slskd: S) {
        *self.current.write().unwrap_or_else(PoisonError::into_inner) = Some(Arc::new(slskd));
    }

    pub(crate) fn clear(&self) {
        *self.current.write().unwrap_or_else(PoisonError::into_inner) = None;
    }

    fn current(&self) -> Result<Arc<S>, SlskdError> {
        self.current
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
            .ok_or_else(|| SlskdError::Unreachable("Soulseek is not running".to_owned()))
    }
}

impl<S: Slskd> Slskd for EngineSlskd<S> {
    async fn server(&self) -> Result<ServerStatus, SlskdError> {
        self.current()?.server().await
    }

    async fn start_search(&self, request: &SearchRequest) -> Result<(), SlskdError> {
        self.current()?.start_search(request).await
    }

    async fn search(&self, id: &SearchId) -> Result<SearchProgress, SlskdError> {
        self.current()?.search(id).await
    }

    async fn stop_search(&self, id: &SearchId) -> Result<(), SlskdError> {
        self.current()?.stop_search(id).await
    }

    async fn responses(&self, id: &SearchId) -> Result<Vec<PeerAnswer>, SlskdError> {
        self.current()?.responses(id).await
    }

    async fn delete_search(&self, id: &SearchId) -> Result<(), SlskdError> {
        self.current()?.delete_search(id).await
    }

    async fn request_download(
        &self,
        transfer: &domain::TransferId,
        peer: &domain::PeerName,
        remote_path: &str,
        size: u64,
    ) -> Result<domain::TransferState, SlskdError> {
        self.current()?
            .request_download(transfer, peer, remote_path, size)
            .await
    }

    async fn poll_transfer(
        &self,
        transfer: &domain::TransferId,
    ) -> Result<Option<domain::TransferState>, SlskdError> {
        self.current()?.poll_transfer(transfer).await
    }

    async fn cancel_transfer(&self, transfer: &domain::TransferId) -> Result<(), SlskdError> {
        self.current()?.cancel_transfer(transfer).await
    }
}
