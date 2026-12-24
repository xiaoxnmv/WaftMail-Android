//! Keep the same Entry contract used for mailbox, model, translation and WebDAV secrets.
use crate::android::call;
use sha2::{Digest, Sha256};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("尚未保存此凭据")]
    NoEntry,
    #[error("无法访问 Android 安全凭据存储")]
    Unavailable,
}

pub struct Entry(String);

impl Entry {
    pub fn new(service: &str, id: &str) -> Result<Self, Error> {
        if id.is_empty() {
            return Err(Error::Unavailable);
        }
        Ok(Self(format!(
            "{:x}",
            Sha256::digest(format!("{service}\0{id}").as_bytes())
        )))
    }

    pub fn get_secret(&self) -> Result<Vec<u8>, Error> {
        call("loadCredential", &self.0, &[])
            .map_err(|_| Error::Unavailable)?
            .ok_or(Error::NoEntry)
    }

    pub fn set_secret(&self, value: &[u8]) -> Result<(), Error> {
        call("saveCredential", &self.0, value)
            .map(|_| ())
            .map_err(|_| Error::Unavailable)
    }

    pub fn get_password(&self) -> Result<String, Error> {
        String::from_utf8(self.get_secret()?).map_err(|_| Error::Unavailable)
    }

    pub fn set_password(&self, value: &str) -> Result<(), Error> {
        self.set_secret(value.as_bytes())
    }

    pub fn delete_credential(&self) -> Result<(), Error> {
        call("removeCredential", &self.0, &[])
            .map(|_| ())
            .map_err(|_| Error::Unavailable)
    }
}
