use thiserror::Error;

pub type Result<T> = std::result::Result<T, Error>;

/// Display strings are shown to the user verbatim, so keep them as sentences,
/// not Debug dumps.
#[derive(Debug, Error)]
pub enum Error {
    #[error("upstream connection error: {0}")]
    Upstream(#[from] reqwest::Error),

    #[error("database error: {0}")]
    Db(#[from] rusqlite::Error),

    #[error("invalid configuration: {0}")]
    Config(String),

    #[error("{0}")]
    Other(#[from] anyhow::Error),
}
