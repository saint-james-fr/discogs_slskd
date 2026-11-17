/// A pair of functions mapping a fieldless enum to its text column and back. The strings must match the
/// column's `CHECK` list.
macro_rules! text_column {
    ($to:ident, $from:ident, $column:literal, $ty:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        pub(crate) const fn $to(value: $ty) -> &'static str {
            match value {
                $($ty::$variant => $text),+
            }
        }

        pub(crate) fn $from(text: &str) -> Result<$ty, $crate::store::StoreError> {
            match text {
                $($text => Ok($ty::$variant),)+
                other => Err($crate::store::StoreError::Corrupt { column: $column, value: other.to_owned() }),
            }
        }
    };
}

pub(crate) use text_column;
