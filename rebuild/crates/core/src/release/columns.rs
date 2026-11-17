//! Text columns for the domain enums. The strings match the `CHECK` lists in `0001_init.sql`.

use domain::{FailureReason, NeedsYou, Scope};

use crate::store::StoreError;

macro_rules! text_column {
    ($to:ident, $from:ident, $column:literal, $ty:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        pub(super) const fn $to(value: $ty) -> &'static str {
            match value {
                $($ty::$variant => $text),+
            }
        }

        pub(super) fn $from(text: &str) -> Result<$ty, StoreError> {
            match text {
                $($text => Ok($ty::$variant),)+
                other => Err(StoreError::Corrupt { column: $column, value: other.to_owned() }),
            }
        }
    };
}

text_column!(scope_to_sql, scope_from_sql, "releases.scope", Scope {
    Collection => "collection",
    Wantlist => "wantlist",
    Other => "other",
});

text_column!(needs_you_to_sql, needs_you_from_sql, "tracks.needs_you", NeedsYou {
    OnlyBelowFloor => "only_below_floor",
    NotFoundYet => "not_found_yet",
});

text_column!(failure_to_sql, failure_from_sql, "transfers.failure", FailureReason {
    PeerOffline => "peer_offline",
    PeerRefused => "peer_refused",
    PeerRefusedNonSharer => "peer_refused_non_sharer",
    QueueTimeout => "queue_timeout",
    Stalled => "stalled",
    TransferLost => "transfer_lost",
    SizeCheckFailed => "size_check_failed",
    LibraryWrite => "library_write",
    EngineUnreachable => "engine_unreachable",
});

pub(super) fn to_i64<T: TryInto<i64>>(value: T, column: &'static str) -> Result<i64, StoreError> {
    value
        .try_into()
        .map_err(|_| StoreError::OutOfRange { column })
}

pub(super) fn from_i64<T: TryFrom<i64>>(value: i64, column: &'static str) -> Result<T, StoreError> {
    T::try_from(value).map_err(|_| StoreError::Corrupt {
        column,
        value: value.to_string(),
    })
}
