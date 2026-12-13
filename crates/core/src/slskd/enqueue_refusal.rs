//! Phrase table for enqueue failures. Shared by the 500 and 404 paths so peer wording lives once.

/// What an enqueue refusal means for a transfer, before HTTP status is considered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EnqueueRefusal {
    /// The peer is gone; fail the transfer so the release can pick another source.
    PeerOffline,
    /// slskd already has this file queued or running for us.
    AlreadyQueued,
    /// Anything else — leave to the caller.
    Other,
}

/// Classify slskd's reason text from an enqueue attempt (body of 404/500, or a per-file failure message).
#[must_use]
pub(crate) fn classify(reason: &str) -> EnqueueRefusal {
    if PEER_OFFLINE.iter().any(|needle| reason.contains(needle)) {
        return EnqueueRefusal::PeerOffline;
    }
    if ALREADY_QUEUED.iter().any(|needle| reason.contains(needle)) {
        return EnqueueRefusal::AlreadyQueued;
    }
    EnqueueRefusal::Other
}

const PEER_OFFLINE: &[&str] = &[
    "appears to be offline",
    "Failed to connect to user",
    "Failed to establish a direct or indirect message connection",
];

const ALREADY_QUEUED: &[&str] = &["Already in progress", "already waiting in the queue"];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_phrases() {
        assert_eq!(
            classify("User bob appears to be offline"),
            EnqueueRefusal::PeerOffline
        );
        assert_eq!(
            classify(
                "Failed to connect to user peer: Failed to establish a direct or indirect message connection"
            ),
            EnqueueRefusal::PeerOffline
        );
    }

    #[test]
    fn already_queued_phrases() {
        assert_eq!(
            classify("File is Already in progress"),
            EnqueueRefusal::AlreadyQueued
        );
        assert_eq!(
            classify("Transfer is already waiting in the queue"),
            EnqueueRefusal::AlreadyQueued
        );
    }

    #[test]
    fn unrelated_stays_other() {
        assert_eq!(classify(""), EnqueueRefusal::Other);
        assert_eq!(
            classify("The Id field must be a valid GUID/UUID"),
            EnqueueRefusal::Other
        );
    }
}
