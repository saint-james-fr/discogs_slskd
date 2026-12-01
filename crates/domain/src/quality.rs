/// Audio quality, best first: `Wav < Flac` in `Ord` means WAV ranks higher. A quality floor is the worst tier
/// worth transferring.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum QualityTier {
    Wav,
    Flac,
    Alac,
    Mp3High,
    Mp3Low,
    Other,
}

impl QualityTier {
    pub const ALL: [Self; 6] = [
        Self::Wav,
        Self::Flac,
        Self::Alac,
        Self::Mp3High,
        Self::Mp3Low,
        Self::Other,
    ];

    /// Whether a source of this tier clears `floor`. No floor means anything does.
    pub fn clears(self, floor: Option<Self>) -> bool {
        floor.is_none_or(|floor| self <= floor)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_floor_admits_its_tier_and_better() {
        assert!(QualityTier::Flac.clears(Some(QualityTier::Flac)));
        assert!(QualityTier::Wav.clears(Some(QualityTier::Flac)));
        assert!(!QualityTier::Mp3High.clears(Some(QualityTier::Flac)));
        assert!(QualityTier::Other.clears(None));
    }
}
