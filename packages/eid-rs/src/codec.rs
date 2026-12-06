use crate::error::EidError;

pub const ALPHABET: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";
pub const TAG_LEN: usize = 2;
pub const SEPARATOR: u8 = b'_';
pub const BODY_LEN: usize = 26;
pub const ID_LEN: usize = TAG_LEN + 1 + BODY_LEN;
pub const MAX_TIME_MS: u64 = (1 << TIME_BITS) - 1;
pub const MAX_SEQUENCE: u16 = (1 << SEQUENCE_BITS) - 1;
pub const MAX_RANDOM: u128 = (1 << RANDOM_BITS) - 1;

pub(crate) const RANDOM_BYTES: usize = 9;

const TIME_BITS: u32 = 50;
const SEQUENCE_BITS: u32 = 15;
const RANDOM_BITS: u32 = 65;
const SYMBOL_BITS: usize = 5;
const SYMBOL_MASK: u128 = 0b1_1111;
const TIME_SYMBOLS: usize = 10;
const TAIL_SYMBOLS: usize = BODY_LEN - TIME_SYMBOLS;

pub(crate) fn encode_body(time_ms: u64, sequence: u16, random: u128) -> String {
    let time = u128::from(time_ms & MAX_TIME_MS);
    let tail = (u128::from(sequence & MAX_SEQUENCE) << RANDOM_BITS) | (random & MAX_RANDOM);
    symbols(time, TIME_SYMBOLS)
        .chain(symbols(tail, TAIL_SYMBOLS))
        .collect()
}

fn symbols(value: u128, count: usize) -> impl Iterator<Item = char> {
    (0..count).rev().map(move |slot| {
        let index = (value >> (slot * SYMBOL_BITS)) & SYMBOL_MASK;
        let symbol = usize::try_from(index).map_or(b'0', |position| ALPHABET[position]);
        char::from(symbol)
    })
}

fn symbol_value(byte: u8) -> Result<u128, EidError> {
    ALPHABET
        .iter()
        .zip(0u128..)
        .find(|(candidate, _)| **candidate == byte)
        .map(|(_, value)| value)
        .ok_or(EidError::InvalidCharacter)
}

fn fold_symbols(bytes: &[u8]) -> Result<u128, EidError> {
    bytes.iter().try_fold(0u128, |acc, byte| {
        symbol_value(*byte).map(|value| (acc << SYMBOL_BITS) | value)
    })
}

pub(crate) fn decode_body(body: &[u8]) -> Result<(u64, u16, u128), EidError> {
    if body.len() != BODY_LEN {
        return Err(EidError::Length);
    }
    let (time_part, tail_part) = body.split_at(TIME_SYMBOLS);
    let time = u64::try_from(fold_symbols(time_part)?).map_err(|_| EidError::TimeOutOfRange)?;
    let tail = fold_symbols(tail_part)?;
    let sequence = u16::try_from(tail >> RANDOM_BITS).map_err(|_| EidError::SequenceOutOfRange)?;
    Ok((time, sequence, tail & MAX_RANDOM))
}

pub(crate) fn random_from_bytes(bytes: &[u8; RANDOM_BYTES]) -> u128 {
    bytes
        .iter()
        .fold(0u128, |acc, byte| (acc << 8) | u128::from(*byte))
        & MAX_RANDOM
}
