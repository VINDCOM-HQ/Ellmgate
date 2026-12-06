use sha2::{Digest, Sha256};

use crate::category::normalise_category_id;
use crate::error::PackError;
use crate::host::{is_equal_or_under, lenient_lookup_host, lookup_suffixes};

pub const MAGIC: &[u8; 4] = b"EGCP";
pub const FORMAT_VERSION: u16 = 1;
pub const ENTRY_SIZE: usize = 13;
pub const MAX_CATEGORIES: usize = 32;
pub const FLAG_EXACT: u8 = 1;
pub const MAX_PACK_BYTES: usize = 64 * 1024 * 1024;

const HEADER_SIZE: usize = 10;
const MAX_CATEGORY_ID_LENGTH: usize = 32;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub struct CategorySet(u32);

impl CategorySet {
    pub const EMPTY: Self = Self(0);

    pub fn from_bits(bits: u32) -> Self {
        Self(bits)
    }

    pub fn bits(self) -> u32 {
        self.0
    }

    pub fn is_empty(self) -> bool {
        self.0 == 0
    }

    pub fn contains(self, index: usize) -> bool {
        index < MAX_CATEGORIES && (self.0 >> index) & 1 == 1
    }

    pub fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    pub fn intersection(self, other: Self) -> Self {
        Self(self.0 & other.0)
    }

    pub fn indices(self) -> impl Iterator<Item = usize> {
        (0..MAX_CATEGORIES).filter(move |index| self.contains(*index))
    }
}

#[derive(Debug, Clone)]
pub struct Pack {
    category_ids: Vec<String>,
    entries: Vec<u8>,
    entry_count: usize,
}

pub fn domain_hash(domain: &str) -> u64 {
    let digest = Sha256::digest(domain.as_bytes());
    let mut prefix = [0_u8; 8];
    prefix.copy_from_slice(&digest[..8]);
    u64::from_be_bytes(prefix)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn read_u16(bytes: &[u8], offset: usize, part: &'static str) -> Result<u16, PackError> {
    bytes
        .get(offset..offset + 2)
        .and_then(|slice| <[u8; 2]>::try_from(slice).ok())
        .map(u16::from_le_bytes)
        .ok_or(PackError::Truncated(part))
}

fn read_u32(bytes: &[u8], offset: usize, part: &'static str) -> Result<u32, PackError> {
    bytes
        .get(offset..offset + 4)
        .and_then(|slice| <[u8; 4]>::try_from(slice).ok())
        .map(u32::from_le_bytes)
        .ok_or(PackError::Truncated(part))
}

fn is_valid_category_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= MAX_CATEGORY_ID_LENGTH
        && bytes
            .first()
            .is_some_and(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-')
}

fn allowed_mask(category_count: usize) -> u32 {
    if category_count >= MAX_CATEGORIES {
        u32::MAX
    } else {
        (1_u32 << category_count) - 1
    }
}

fn parse_categories(bytes: &[u8], count: usize) -> Result<(Vec<String>, usize), PackError> {
    let mut ids: Vec<String> = Vec::with_capacity(count);
    let mut offset = HEADER_SIZE;
    for _ in 0..count {
        let length = usize::from(
            *bytes
                .get(offset)
                .ok_or(PackError::Truncated("category table"))?,
        );
        let raw = bytes
            .get(offset + 1..offset + 1 + length)
            .ok_or(PackError::Truncated("category id"))?;
        let id = std::str::from_utf8(raw).map_err(|_| PackError::InvalidCategoryId)?;
        if !is_valid_category_id(id) {
            return Err(PackError::InvalidCategoryId);
        }
        if ids.iter().any(|existing| existing == id) {
            return Err(PackError::DuplicateCategoryId);
        }
        ids.push(id.to_string());
        offset += 1 + length;
    }
    Ok((ids, offset))
}

impl Pack {
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, PackError> {
        if bytes.len() > MAX_PACK_BYTES {
            return Err(PackError::TooLarge(bytes.len()));
        }
        if bytes.len() < HEADER_SIZE + 4 {
            return Err(PackError::Truncated("header"));
        }
        if bytes.get(..4) != Some(MAGIC.as_slice()) {
            return Err(PackError::BadMagic);
        }
        let version = read_u16(bytes, 4, "header")?;
        if version != FORMAT_VERSION {
            return Err(PackError::UnsupportedVersion(version));
        }
        if read_u16(bytes, 6, "header")? != 0 {
            return Err(PackError::ReservedNotZero);
        }
        let declared = read_u16(bytes, 8, "header")?;
        let category_count = usize::from(declared);
        if category_count == 0 || category_count > MAX_CATEGORIES {
            return Err(PackError::InvalidCategoryCount(declared));
        }
        let (category_ids, offset) = parse_categories(bytes, category_count)?;
        let entry_count = usize::try_from(read_u32(bytes, offset, "entry count")?)
            .map_err(|_| PackError::EntryTableLength)?;
        let entries = bytes
            .get(offset + 4..)
            .ok_or(PackError::Truncated("entry count"))?;
        if Some(entries.len()) != entry_count.checked_mul(ENTRY_SIZE) {
            return Err(PackError::EntryTableLength);
        }
        let mask = allowed_mask(category_count);
        let mut previous: Option<u64> = None;
        for (index, chunk) in entries.as_chunks::<ENTRY_SIZE>().0.iter().enumerate() {
            let (hash, categories, flags) = decode_entry(chunk);
            if previous.is_some_and(|value| value >= hash) {
                return Err(PackError::NotSortedOrUnique(index));
            }
            if categories == 0 || categories & !mask != 0 {
                return Err(PackError::InvalidCategoryMask(index));
            }
            if flags & !FLAG_EXACT != 0 {
                return Err(PackError::UnknownFlags(index));
            }
            previous = Some(hash);
        }
        Ok(Self {
            category_ids,
            entries: entries.to_vec(),
            entry_count,
        })
    }

    pub fn category_ids(&self) -> &[String] {
        &self.category_ids
    }

    pub fn entry_count(&self) -> usize {
        self.entry_count
    }

    pub fn category_index(&self, id: &str) -> Option<usize> {
        self.category_ids
            .iter()
            .position(|candidate| candidate == id)
    }

    pub fn category_set<I, S>(&self, ids: I) -> CategorySet
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        ids.into_iter()
            .filter_map(|id| {
                let raw = id.as_ref();
                let canonical = normalise_category_id(raw).unwrap_or(raw);
                self.category_index(canonical)
            })
            .fold(CategorySet::EMPTY, |set, index| {
                set.union(CategorySet(1_u32 << index))
            })
    }

    pub fn category_ids_of(&self, set: CategorySet) -> Vec<&str> {
        set.indices()
            .filter_map(|index| self.category_ids.get(index).map(String::as_str))
            .collect()
    }

    fn entry_at(&self, index: usize) -> Option<(u64, u32, u8)> {
        let start = index.checked_mul(ENTRY_SIZE)?;
        self.entries
            .get(start..start + ENTRY_SIZE)
            .map(decode_entry)
    }

    fn find(&self, hash: u64) -> Option<(u32, u8)> {
        let mut low = 0_usize;
        let mut high = self.entry_count;
        while low < high {
            let middle = low + (high - low) / 2;
            let (value, categories, flags) = self.entry_at(middle)?;
            match value.cmp(&hash) {
                std::cmp::Ordering::Equal => return Some((categories, flags)),
                std::cmp::Ordering::Less => low = middle + 1,
                std::cmp::Ordering::Greater => high = middle,
            }
        }
        None
    }

    pub fn contains_hash(&self, hash: u64) -> bool {
        self.find(hash).is_some()
    }

    pub fn lookup(&self, host: &str) -> CategorySet {
        self.lookup_filtered(host, |_| true)
    }

    pub fn lookup_strictly_under(&self, host: &str, domain: &str) -> CategorySet {
        self.lookup_filtered(host, |suffix| {
            suffix != domain && is_equal_or_under(suffix, domain)
        })
    }

    fn lookup_filtered(&self, host: &str, include: impl Fn(&str) -> bool) -> CategorySet {
        let Some(normalised) = lenient_lookup_host(host) else {
            return CategorySet::EMPTY;
        };
        lookup_suffixes(&normalised)
            .filter(|suffix| include(suffix))
            .filter_map(|suffix| {
                let (categories, flags) = self.find(domain_hash(suffix))?;
                let exact = flags & FLAG_EXACT != 0;
                (!exact || suffix == normalised).then_some(CategorySet(categories))
            })
            .fold(CategorySet::EMPTY, CategorySet::union)
    }

    pub fn lookup_ids(&self, host: &str) -> Vec<&str> {
        self.category_ids_of(self.lookup(host))
    }
}

fn decode_entry(chunk: &[u8]) -> (u64, u32, u8) {
    let mut hash = [0_u8; 8];
    let mut categories = [0_u8; 4];
    hash.copy_from_slice(&chunk[..8]);
    categories.copy_from_slice(&chunk[8..12]);
    (
        u64::from_le_bytes(hash),
        u32::from_le_bytes(categories),
        chunk[12],
    )
}
