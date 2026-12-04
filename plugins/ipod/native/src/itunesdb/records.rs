//! Bounds-checked reading of iTunesDB records. Every read returns an error instead of panicking: the database comes
//! from a device, so a damaged or truncated file is reported, never allowed to crash the app.
use super::DbError;

/// The smallest record header: a four-letter tag, the header length, and one more 32-bit field.
pub const MIN_HEADER_LEN: usize = 12;

/// A record header. `third` is the total length (header and children) for most records, and the number of children
/// for the list records (`mhlt`, `mhlp`).
pub struct Header {
    pub header_len: usize,
    pub third: u32,
}

pub struct Bytes<'a> {
    data: &'a [u8],
}

impl<'a> Bytes<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Bytes { data }
    }

    pub fn len(&self) -> usize {
        self.data.len()
    }

    pub fn slice(&self, offset: usize, len: usize) -> Result<&'a [u8], DbError> {
        let end = offset.checked_add(len).ok_or_else(|| DbError::at(offset, "length overflows"))?;
        self.data.get(offset..end).ok_or_else(|| DbError::at(offset, "the database ends early"))
    }

    pub fn u8_at(&self, offset: usize) -> Result<u8, DbError> {
        Ok(self.slice(offset, 1)?[0])
    }

    pub fn u16_at(&self, offset: usize) -> Result<u16, DbError> {
        let b = self.slice(offset, 2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    pub fn u32_at(&self, offset: usize) -> Result<u32, DbError> {
        let b = self.slice(offset, 4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    pub fn u64_at(&self, offset: usize) -> Result<u64, DbError> {
        let b = self.slice(offset, 8)?;
        let mut a = [0u8; 8];
        a.copy_from_slice(b);
        Ok(u64::from_le_bytes(a))
    }

    /// Reads the header of the record at `offset`, which must carry `tag`. The header must fit in the file.
    pub fn header(&self, offset: usize, tag: &[u8; 4]) -> Result<Header, DbError> {
        let found = self.slice(offset, 4)?;
        if found != tag {
            let shown = String::from_utf8_lossy(found);
            return Err(DbError::at(offset, &format!("expected {}, found {shown:?}", String::from_utf8_lossy(tag))));
        }
        let header_len = self.u32_at(offset + 4)? as usize;
        if header_len < MIN_HEADER_LEN {
            return Err(DbError::at(offset, "header shorter than 12 bytes"));
        }
        self.slice(offset, header_len)?;
        let third = self.u32_at(offset + 8)?;
        Ok(Header { header_len, third })
    }

    /// The end of a record whose third header field is its total length, checked to lie inside `limit`.
    pub fn record_end(&self, offset: usize, header: &Header, limit: usize) -> Result<usize, DbError> {
        let total = header.third as usize;
        if total < header.header_len {
            return Err(DbError::at(offset, "total length shorter than its header"));
        }
        let end = offset.checked_add(total).ok_or_else(|| DbError::at(offset, "length overflows"))?;
        if end > limit || end > self.len() {
            return Err(DbError::at(offset, "record runs past its container"));
        }
        Ok(end)
    }
}

/// A header field that older database versions may not have: `None` when the record's header is too short for it.
pub fn optional_u32(bytes: &Bytes, record: usize, header_len: usize, field: usize) -> Result<Option<u32>, DbError> {
    if field + 4 > header_len {
        return Ok(None);
    }
    bytes.u32_at(record + field).map(Some)
}

pub fn optional_u8(bytes: &Bytes, record: usize, header_len: usize, field: usize) -> Result<Option<u8>, DbError> {
    if field + 1 > header_len {
        return Ok(None);
    }
    bytes.u8_at(record + field).map(Some)
}

pub fn optional_u16(bytes: &Bytes, record: usize, header_len: usize, field: usize) -> Result<Option<u16>, DbError> {
    if field + 2 > header_len {
        return Ok(None);
    }
    bytes.u16_at(record + field).map(Some)
}

pub fn optional_u64(bytes: &Bytes, record: usize, header_len: usize, field: usize) -> Result<Option<u64>, DbError> {
    if field + 8 > header_len {
        return Ok(None);
    }
    bytes.u64_at(record + field).map(Some)
}

/// String data objects (`mhod`) of the types that carry text. Their body: encoding (1 = UTF-16LE, 2 = UTF-8), the
/// string's length in bytes, two unknown fields, then the string.
pub fn read_string_mhod(bytes: &Bytes, offset: usize, header_len: usize, end: usize) -> Result<String, DbError> {
    const UTF8: u32 = 2;
    let body = offset + header_len;
    let encoding = bytes.u32_at(body)?;
    let len = bytes.u32_at(body + 4)? as usize;
    let start = body + 16;
    if start + len > end {
        return Err(DbError::at(offset, "string runs past its record"));
    }
    let raw = bytes.slice(start, len)?;
    if encoding == UTF8 {
        return Ok(String::from_utf8_lossy(raw).into_owned());
    }
    let units: Vec<u16> = raw.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    Ok(String::from_utf16_lossy(&units))
}
