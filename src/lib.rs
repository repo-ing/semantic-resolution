use serde::Serialize;
use sha2::{Digest, Sha256};

#[derive(Serialize, Debug)]
pub struct Block {
    pub hash: String,
    pub start: usize,
    pub end: usize,
}

#[derive(Serialize)]
pub struct Document<'a> {
    pub id: String,
    pub source: &'a str,
    pub blocks: Vec<Block>,
}

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Each nonblank line is split at whitespace following sentence punctuation,
/// or at whitespace after 512 bytes. A 1024-byte scalar-safe limit bounds long tokens.
pub fn ingest(source: &str) -> Document<'_> {
    let mut blocks = Vec::new();
    let mut start = 0;
    let mut punctuation = false;
    let mut emit = |a: usize, b: usize| {
        let raw = &source[a..b];
        let text = raw.trim();
        if !text.is_empty() {
            let offset = a + raw.len() - raw.trim_start().len();
            blocks.push(Block {
                hash: hash(text.as_bytes()),
                start: offset,
                end: offset + text.len(),
            });
        }
    };
    for (i, c) in source.char_indices() {
        if c == '\n'
            || ((punctuation || i - start >= 512) && c.is_whitespace())
            || i - start >= 1024
        {
            emit(start, i);
            start = i;
        }
        punctuation = matches!(c, '.' | '?' | '!' | '。' | '！' | '？');
    }
    emit(start, source.len());
    Document {
        id: hash(source.as_bytes()),
        source,
        blocks,
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn manifest(bytes: &[u8]) -> Result<String, String> {
    let source = std::str::from_utf8(bytes).map_err(|err| err.to_string())?;
    serde_json::to_string(&ingest(source)).map_err(|err| err.to_string())
}
