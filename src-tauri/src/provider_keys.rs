//! Provider API keys in Windows Credential Manager (D5).
//!
//! Keys are stored per provider id under the service [`SERVICE`]. Settings submits a key once
//! and cannot read it back; the engine receives keys over the private pipe. The OS credential
//! store sits behind [`SecretBackend`] so tests use an in-memory fake.
//!
//! Keys written before the uraura -> usagii rename live under [`LEGACY_SERVICE`]. The vault
//! reads them through on a miss, re-stores them under [`SERVICE`], and only then deletes the
//! legacy credential, so upgrading never orphans a stored key.

use std::sync::Mutex;

use crate::native_key_prompt::is_valid_provider_id;

/// Credential Manager service name shared by every provider key.
pub const SERVICE: &str = "app.usagii.desktop";
/// Service name used before the uraura -> usagii rename; read (and migrated) on a miss.
pub const LEGACY_SERVICE: &str = "app.uraura.desktop";
/// Credential entry that lists the provider ids holding a key (Credential Manager cannot be
/// enumerated by service through the `keyring` crate, so the vault keeps its own index).
const INDEX_USER: &str = "provider-index";
/// Credential entry (next to [`INDEX_USER`], same comma-separated format) listing provider ids
/// whose key was removed while the matching [`LEGACY_SERVICE`] credential could not be
/// deleted. Legacy entries for these ids are ignored so a removed key cannot be re-migrated;
/// a later successful [`ProviderKeyVault::set`] clears the id again.
const LEGACY_REMOVED_USER: &str = "legacy-removed";
const MAX_KEY_BYTES: usize = 512;

fn is_vault_provider_id(id: &str) -> bool {
    id != INDEX_USER && id != LEGACY_REMOVED_USER && is_valid_provider_id(id)
}

/// Stable, secret-free failure codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VaultError {
    InvalidProvider,
    InvalidKey,
    Backend,
}

impl VaultError {
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidProvider => "invalid_provider",
            Self::InvalidKey => "invalid_key",
            Self::Backend => "credential_store_failed",
        }
    }
}

/// One credential slot per `user` under [`SERVICE`].
pub trait SecretBackend: Send + Sync {
    fn get(&self, user: &str) -> Result<Option<String>, VaultError>;
    fn set(&self, user: &str, secret: &str) -> Result<(), VaultError>;
    /// Returns whether a credential existed.
    fn delete(&self, user: &str) -> Result<bool, VaultError>;
}

/// Provider-id keyed key vault with an id index over any [`SecretBackend`].
pub struct ProviderKeyVault<B: SecretBackend> {
    backend: B,
    /// Pre-rename credential store, consulted on a miss and migrated into `backend`.
    legacy: Option<Box<dyn SecretBackend>>,
    lock: Mutex<()>,
}

fn split_index(raw: &str) -> impl Iterator<Item = &str> {
    raw.split(',').filter(|id| is_vault_provider_id(id))
}

/// Stores `ids` comma-separated under `user`, deleting the entry when the list is empty.
fn write_id_list(
    backend: &impl SecretBackend,
    user: &str,
    ids: &[String],
) -> Result<(), VaultError> {
    if ids.is_empty() {
        backend.delete(user)?;
        Ok(())
    } else {
        backend.set(user, &ids.join(","))
    }
}

/// Overwrites a secret string's bytes before it is dropped.
fn zero(text: String) {
    let mut bytes = text.into_bytes();
    for byte in bytes.iter_mut() {
        *byte = 0;
    }
}

impl<B: SecretBackend> ProviderKeyVault<B> {
    pub fn new(backend: B) -> Self {
        Self {
            backend,
            legacy: None,
            lock: Mutex::new(()),
        }
    }

    /// A vault that also reads through to (and migrates from) a pre-rename `legacy` store.
    pub fn with_legacy(backend: B, legacy: impl SecretBackend + 'static) -> Self {
        Self {
            backend,
            legacy: Some(Box::new(legacy)),
            lock: Mutex::new(()),
        }
    }

    /// Reads `legacy` without failing the caller: an unreadable legacy store counts as empty.
    fn legacy_get(&self, user: &str) -> Option<String> {
        let legacy = self.legacy.as_ref()?;
        match legacy.get(user) {
            Ok(found) => found,
            Err(err) => {
                eprintln!("usagii: legacy credential read failed ({})", err.code());
                None
            }
        }
    }

    /// Deletes a migrated legacy credential; failures are logged and otherwise ignored.
    fn legacy_forget_migrated(&self, user: &str) {
        if let Some(legacy) = &self.legacy {
            if let Err(err) = legacy.delete(user) {
                eprintln!(
                    "usagii: could not delete migrated legacy credential ({})",
                    err.code()
                );
            }
        }
    }

    /// Reads `user` from the current store, migrating it from the legacy store on a miss.
    /// The legacy entry is deleted only after it was re-stored under the current service.
    fn fetch(&self, user: &str) -> Result<Option<String>, VaultError> {
        if let Some(found) = self.backend.get(user)? {
            return Ok(Some(found));
        }
        if self.legacy.is_none() || self.is_legacy_removed(user)? {
            return Ok(None);
        }
        let Some(secret) = self.legacy_get(user) else {
            return Ok(None);
        };
        match self.backend.set(user, &secret) {
            Ok(()) => self.legacy_forget_migrated(user),
            Err(err) => eprintln!(
                "usagii: could not migrate legacy credential ({}); keeping it",
                err.code()
            ),
        }
        Ok(Some(secret))
    }

    /// The id index, with any legacy index merged in (and migrated) so legacy keys stay listed.
    fn read_index(&self) -> Result<Vec<String>, VaultError> {
        let raw = self.backend.get(INDEX_USER)?.unwrap_or_default();
        let mut ids: Vec<String> = split_index(&raw).map(str::to_owned).collect();
        if let Some(legacy_raw) = self.legacy_get(INDEX_USER) {
            let removed = self.legacy_removed()?;
            for id in split_index(&legacy_raw) {
                if !removed.iter().any(|gone| gone == id) && !ids.iter().any(|known| known == id) {
                    ids.push(id.to_owned());
                }
            }
            match self.write_index(&ids) {
                Ok(()) => self.legacy_forget_migrated(INDEX_USER),
                Err(err) => eprintln!(
                    "usagii: could not migrate legacy key index ({}); keeping it",
                    err.code()
                ),
            }
        }
        Ok(ids)
    }

    fn write_index(&self, ids: &[String]) -> Result<(), VaultError> {
        write_id_list(&self.backend, INDEX_USER, ids)
    }

    /// Provider ids tombstoned in [`LEGACY_REMOVED_USER`].
    fn legacy_removed(&self) -> Result<Vec<String>, VaultError> {
        let raw = self.backend.get(LEGACY_REMOVED_USER)?.unwrap_or_default();
        Ok(split_index(&raw).map(str::to_owned).collect())
    }

    fn is_legacy_removed(&self, provider_id: &str) -> Result<bool, VaultError> {
        Ok(self.legacy_removed()?.iter().any(|id| id == provider_id))
    }

    /// Adds (`removed = true`) or clears a [`LEGACY_REMOVED_USER`] tombstone; writes only on
    /// change.
    fn mark_legacy_removed(&self, provider_id: &str, removed: bool) -> Result<(), VaultError> {
        let mut ids = self.legacy_removed()?;
        let present = ids.iter().any(|id| id == provider_id);
        if present == removed {
            return Ok(());
        }
        if removed {
            ids.push(provider_id.to_owned());
        } else {
            ids.retain(|id| id != provider_id);
        }
        write_id_list(&self.backend, LEGACY_REMOVED_USER, &ids)
    }

    /// Stores (or replaces) the key of `provider_id`. `key` must be 1..=512 printable ASCII bytes.
    pub fn set(&self, provider_id: &str, key: &[u8]) -> Result<(), VaultError> {
        if !is_vault_provider_id(provider_id) {
            return Err(VaultError::InvalidProvider);
        }
        if key.is_empty()
            || key.len() > MAX_KEY_BYTES
            || !key.iter().all(|b| (0x21..=0x7e).contains(b))
        {
            return Err(VaultError::InvalidKey);
        }
        let text = std::str::from_utf8(key).map_err(|_| VaultError::InvalidKey)?;
        let _guard = self.lock.lock().map_err(|_| VaultError::Backend)?;
        self.backend.set(provider_id, text)?;
        // A stale pre-rename copy must not outlive the key that replaced it.
        self.legacy_forget_migrated(provider_id);
        if self.legacy.is_some() {
            // The current key now shadows any legacy copy, so the tombstone is no longer needed.
            self.mark_legacy_removed(provider_id, false)?;
        }
        let mut ids = self.read_index()?;
        if !ids.iter().any(|id| id == provider_id) {
            ids.push(provider_id.to_owned());
            self.write_index(&ids)?;
        }
        Ok(())
    }

    /// Validates Settings input and returns the stored bytes for the private engine channel.
    pub fn store_input(&self, provider_id: &str, key: &str) -> Result<Vec<u8>, VaultError> {
        if key.len() > MAX_KEY_BYTES || key.chars().any(char::is_control) {
            return Err(VaultError::InvalidKey);
        }
        let key = key.trim().as_bytes();
        self.set(provider_id, key)?;
        Ok(key.to_vec())
    }

    /// Whether a key is stored for `provider_id`. Never returns the key.
    pub fn has(&self, provider_id: &str) -> Result<bool, VaultError> {
        if !is_vault_provider_id(provider_id) {
            return Err(VaultError::InvalidProvider);
        }
        let _guard = self.lock.lock().map_err(|_| VaultError::Backend)?;
        let found = self.fetch(provider_id)?;
        let present = found.as_ref().is_some_and(|k| !k.is_empty());
        if let Some(text) = found {
            zero(text);
        }
        Ok(present)
    }

    /// Reads the key bytes to hand to the engine; the caller must zeroize them.
    pub fn get(&self, provider_id: &str) -> Result<Option<Vec<u8>>, VaultError> {
        if !is_vault_provider_id(provider_id) {
            return Err(VaultError::InvalidProvider);
        }
        let _guard = self.lock.lock().map_err(|_| VaultError::Backend)?;
        Ok(self
            .fetch(provider_id)?
            .filter(|k| !k.is_empty())
            .map(String::into_bytes))
    }

    /// Deletes the credential (and any pre-rename copy, so it cannot resurrect); returns
    /// whether one existed.
    pub fn remove(&self, provider_id: &str) -> Result<bool, VaultError> {
        if !is_vault_provider_id(provider_id) {
            return Err(VaultError::InvalidProvider);
        }
        let _guard = self.lock.lock().map_err(|_| VaultError::Backend)?;
        let mut existed = self.backend.delete(provider_id)?;
        let mut tombstone = Ok(());
        if let Some(legacy) = &self.legacy {
            // The current credential is already gone; a legacy store failure must not skip the
            // index update. (A missing legacy entry is already `Ok(false)`.) When the legacy
            // copy cannot be deleted, tombstone the id so `fetch`/`ids` stop reading it back.
            match legacy.delete(provider_id) {
                Ok(found) => {
                    existed |= found;
                    tombstone = self.mark_legacy_removed(provider_id, false);
                }
                Err(err) => {
                    eprintln!(
                        "usagii: could not delete legacy credential on remove ({}); \
                         tombstoning it",
                        err.code()
                    );
                    // A legacy copy that was still visible (not yet tombstoned) counts as a key.
                    existed |= !self.is_legacy_removed(provider_id).unwrap_or(true)
                        && self.legacy_get(provider_id).map(zero).is_some();
                    tombstone = self.mark_legacy_removed(provider_id, true);
                }
            }
        }
        let ids = self.read_index()?;
        if ids.iter().any(|id| id == provider_id) {
            let rest: Vec<String> = ids.into_iter().filter(|id| id != provider_id).collect();
            self.write_index(&rest)?;
        }
        // Without the tombstone the legacy key would come back on the next read, so the
        // removal is reported as failed (the caller can retry).
        tombstone?;
        Ok(existed)
    }

    /// Provider ids that hold a key.
    pub fn ids(&self) -> Result<Vec<String>, VaultError> {
        let _guard = self.lock.lock().map_err(|_| VaultError::Backend)?;
        self.read_index()
    }
}

/// Windows Credential Manager through the `keyring` crate, under [`SERVICE`].
pub struct KeyringBackend;

/// Windows Credential Manager under the pre-rename [`LEGACY_SERVICE`]; only read and cleaned up.
pub struct LegacyKeyringBackend;

#[cfg(windows)]
mod keyring_store {
    use super::VaultError;

    pub fn get(service: &str, user: &str) -> Result<Option<String>, VaultError> {
        let entry = keyring::Entry::new(service, user).map_err(|_| VaultError::Backend)?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(VaultError::Backend),
        }
    }

    pub fn set(service: &str, user: &str, secret: &str) -> Result<(), VaultError> {
        keyring::Entry::new(service, user)
            .and_then(|entry| entry.set_password(secret))
            .map_err(|_| VaultError::Backend)
    }

    pub fn delete(service: &str, user: &str) -> Result<bool, VaultError> {
        let entry = keyring::Entry::new(service, user).map_err(|_| VaultError::Backend)?;
        match entry.delete_credential() {
            Ok(()) => Ok(true),
            Err(keyring::Error::NoEntry) => Ok(false),
            Err(_) => Err(VaultError::Backend),
        }
    }
}

#[cfg(not(windows))]
mod keyring_store {
    use super::VaultError;

    pub fn get(_service: &str, _user: &str) -> Result<Option<String>, VaultError> {
        Err(VaultError::Backend)
    }

    pub fn set(_service: &str, _user: &str, _secret: &str) -> Result<(), VaultError> {
        Err(VaultError::Backend)
    }

    pub fn delete(_service: &str, _user: &str) -> Result<bool, VaultError> {
        Err(VaultError::Backend)
    }
}

impl SecretBackend for KeyringBackend {
    fn get(&self, user: &str) -> Result<Option<String>, VaultError> {
        keyring_store::get(SERVICE, user)
    }

    fn set(&self, user: &str, secret: &str) -> Result<(), VaultError> {
        keyring_store::set(SERVICE, user, secret)
    }

    fn delete(&self, user: &str) -> Result<bool, VaultError> {
        keyring_store::delete(SERVICE, user)
    }
}

impl SecretBackend for LegacyKeyringBackend {
    fn get(&self, user: &str) -> Result<Option<String>, VaultError> {
        keyring_store::get(LEGACY_SERVICE, user)
    }

    fn set(&self, user: &str, secret: &str) -> Result<(), VaultError> {
        keyring_store::set(LEGACY_SERVICE, user, secret)
    }

    fn delete(&self, user: &str) -> Result<bool, VaultError> {
        keyring_store::delete(LEGACY_SERVICE, user)
    }
}

/// The vault Tauri manages: real Credential Manager in production.
pub type SystemKeyVault = ProviderKeyVault<KeyringBackend>;

impl Default for SystemKeyVault {
    /// Current-service vault that migrates pre-rename keys from [`LEGACY_SERVICE`] on read.
    fn default() -> Self {
        Self::with_legacy(KeyringBackend, LegacyKeyringBackend)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Arc;

    /// In-memory stand-in for Credential Manager; clones share the same slots.
    #[derive(Default, Clone)]
    struct MemoryBackend {
        slots: Arc<Mutex<HashMap<String, String>>>,
    }

    /// Reads like `inner` but rejects every write (a locked or full credential store).
    struct ReadOnlyBackend(MemoryBackend);
    impl SecretBackend for ReadOnlyBackend {
        fn get(&self, user: &str) -> Result<Option<String>, VaultError> {
            self.0.get(user)
        }
        fn set(&self, _: &str, _: &str) -> Result<(), VaultError> {
            Err(VaultError::Backend)
        }
        fn delete(&self, _: &str) -> Result<bool, VaultError> {
            Err(VaultError::Backend)
        }
    }

    /// A vault over fresh `current` + `legacy` stores, with handles to inspect both.
    fn migrating_vault() -> (
        ProviderKeyVault<MemoryBackend>,
        MemoryBackend,
        MemoryBackend,
    ) {
        let current = MemoryBackend::default();
        let legacy = MemoryBackend::default();
        let vault = ProviderKeyVault::with_legacy(current.clone(), legacy.clone());
        (vault, current, legacy)
    }

    #[test]
    fn legacy_service_is_the_pre_rename_identifier() {
        assert_eq!(LEGACY_SERVICE, "app.uraura.desktop");
    }

    #[test]
    fn get_migrates_a_legacy_key_then_deletes_the_legacy_copy() {
        let (vault, current, legacy) = migrating_vault();
        legacy.set("openrouter", "sk-old").unwrap();
        assert_eq!(vault.get("openrouter").unwrap().unwrap(), b"sk-old");
        assert_eq!(current.get("openrouter"), Ok(Some("sk-old".to_owned())));
        assert_eq!(legacy.get("openrouter"), Ok(None));
        // Second read is served from the current store.
        assert_eq!(vault.get("openrouter").unwrap().unwrap(), b"sk-old");
    }

    #[test]
    fn has_sees_and_migrates_legacy_keys() {
        let (vault, current, legacy) = migrating_vault();
        legacy.set("custom:acme", "sk-acme").unwrap();
        assert_eq!(vault.has("custom:acme"), Ok(true));
        assert_eq!(current.get("custom:acme"), Ok(Some("sk-acme".to_owned())));
        assert_eq!(legacy.get("custom:acme"), Ok(None));
        assert_eq!(vault.has("missing"), Ok(false));
    }

    #[test]
    fn current_key_wins_over_a_legacy_copy() {
        let (vault, _current, legacy) = migrating_vault();
        legacy.set("openrouter", "sk-old").unwrap();
        vault.set("openrouter", b"sk-new").unwrap();
        assert_eq!(legacy.get("openrouter"), Ok(None));
        assert_eq!(vault.get("openrouter").unwrap().unwrap(), b"sk-new");
    }

    #[test]
    fn legacy_copy_is_kept_when_the_current_store_cannot_be_written() {
        let current = MemoryBackend::default();
        let legacy = MemoryBackend::default();
        legacy.set("openrouter", "sk-old").unwrap();
        let vault = ProviderKeyVault::with_legacy(ReadOnlyBackend(current.clone()), legacy.clone());
        assert_eq!(vault.get("openrouter").unwrap().unwrap(), b"sk-old");
        assert_eq!(current.get("openrouter"), Ok(None));
        assert_eq!(legacy.get("openrouter"), Ok(Some("sk-old".to_owned())));
    }

    #[test]
    fn failed_legacy_delete_still_returns_the_migrated_key() {
        let current = MemoryBackend::default();
        let legacy = MemoryBackend::default();
        legacy.set("openrouter", "sk-old").unwrap();
        let vault = ProviderKeyVault::with_legacy(current.clone(), ReadOnlyBackend(legacy.clone()));
        assert_eq!(vault.get("openrouter").unwrap().unwrap(), b"sk-old");
        assert_eq!(current.get("openrouter"), Ok(Some("sk-old".to_owned())));
    }

    #[test]
    fn unreadable_legacy_store_counts_as_empty() {
        let vault = ProviderKeyVault::with_legacy(MemoryBackend::default(), FailingBackend);
        assert_eq!(vault.has("openrouter"), Ok(false));
        assert!(vault.ids().unwrap().is_empty());
        vault.set("openrouter", b"sk").unwrap();
        assert_eq!(vault.ids().unwrap(), vec!["openrouter".to_owned()]);
    }

    #[test]
    fn ids_merge_and_migrate_the_legacy_index() {
        let (vault, current, legacy) = migrating_vault();
        legacy.set(INDEX_USER, "openrouter,custom:acme").unwrap();
        current.set(INDEX_USER, "anthropic,openrouter").unwrap();
        assert_eq!(
            vault.ids().unwrap(),
            vec![
                "anthropic".to_owned(),
                "openrouter".to_owned(),
                "custom:acme".to_owned()
            ]
        );
        assert_eq!(
            current.get(INDEX_USER),
            Ok(Some("anthropic,openrouter,custom:acme".to_owned()))
        );
        assert_eq!(legacy.get(INDEX_USER), Ok(None));
    }

    #[test]
    fn setting_a_new_key_keeps_legacy_ids_listed() {
        let (vault, _current, legacy) = migrating_vault();
        legacy.set(INDEX_USER, "openrouter").unwrap();
        legacy.set("openrouter", "sk-old").unwrap();
        vault.set("custom:acme", b"sk-acme").unwrap();
        assert_eq!(
            vault.ids().unwrap(),
            vec!["openrouter".to_owned(), "custom:acme".to_owned()]
        );
        assert_eq!(vault.get("openrouter").unwrap().unwrap(), b"sk-old");
    }

    #[test]
    fn remove_deletes_the_legacy_copy_so_it_cannot_resurrect() {
        let (vault, current, legacy) = migrating_vault();
        legacy.set(INDEX_USER, "openrouter").unwrap();
        legacy.set("openrouter", "sk-old").unwrap();
        assert_eq!(vault.remove("openrouter"), Ok(true));
        assert_eq!(legacy.get("openrouter"), Ok(None));
        assert_eq!(current.get("openrouter"), Ok(None));
        assert_eq!(vault.has("openrouter"), Ok(false));
        assert!(vault.ids().unwrap().is_empty());
        assert_eq!(legacy.get(INDEX_USER), Ok(None));
        assert_eq!(vault.remove("openrouter"), Ok(false));
    }

    #[test]
    fn failed_legacy_delete_on_remove_still_removes_and_updates_the_index() {
        let current = MemoryBackend::default();
        let legacy = MemoryBackend::default();
        let vault = ProviderKeyVault::with_legacy(current.clone(), ReadOnlyBackend(legacy.clone()));
        vault.set("openrouter", b"sk-new").unwrap();
        vault.set("custom:acme", b"sk-acme").unwrap();
        assert_eq!(vault.remove("openrouter"), Ok(true));
        assert_eq!(current.get("openrouter"), Ok(None));
        assert_eq!(vault.ids().unwrap(), vec!["custom:acme".to_owned()]);
        assert_eq!(vault.remove("openrouter"), Ok(false));
    }

    #[test]
    fn failed_legacy_delete_on_remove_tombstones_the_legacy_key() {
        let current = MemoryBackend::default();
        let legacy = MemoryBackend::default();
        legacy.set(INDEX_USER, "openrouter,custom:acme").unwrap();
        legacy.set("openrouter", "sk-old").unwrap();
        legacy.set("custom:acme", "sk-acme").unwrap();
        let vault = ProviderKeyVault::with_legacy(current.clone(), ReadOnlyBackend(legacy.clone()));
        assert_eq!(vault.remove("openrouter"), Ok(true));
        assert_eq!(
            current.get(LEGACY_REMOVED_USER),
            Ok(Some("openrouter".to_owned()))
        );
        // The undeletable legacy copy is never read back or re-migrated.
        assert_eq!(vault.get("openrouter"), Ok(None));
        assert_eq!(vault.has("openrouter"), Ok(false));
        assert_eq!(current.get("openrouter"), Ok(None));
        assert_eq!(vault.ids().unwrap(), vec!["custom:acme".to_owned()]);
        assert_eq!(vault.remove("openrouter"), Ok(false));
        assert_eq!(legacy.get("openrouter"), Ok(Some("sk-old".to_owned())));
        // Other legacy keys still migrate.
        assert_eq!(vault.get("custom:acme").unwrap().unwrap(), b"sk-acme");
    }

    #[test]
    fn set_clears_the_legacy_removed_tombstone() {
        let current = MemoryBackend::default();
        let legacy = MemoryBackend::default();
        legacy.set("openrouter", "sk-old").unwrap();
        let vault = ProviderKeyVault::with_legacy(current.clone(), ReadOnlyBackend(legacy.clone()));
        vault.remove("openrouter").unwrap();
        assert_eq!(vault.get("openrouter"), Ok(None));
        vault.set("openrouter", b"sk-new").unwrap();
        assert_eq!(current.get(LEGACY_REMOVED_USER), Ok(None));
        assert_eq!(vault.get("openrouter").unwrap().unwrap(), b"sk-new");
        assert_eq!(vault.ids().unwrap(), vec!["openrouter".to_owned()]);
        // Removing again re-tombstones it.
        assert_eq!(vault.remove("openrouter"), Ok(true));
        assert_eq!(vault.get("openrouter"), Ok(None));
    }

    #[test]
    fn tombstone_entry_is_not_a_provider_id() {
        let vault = ProviderKeyVault::new(MemoryBackend::default());
        assert_eq!(
            vault.set(LEGACY_REMOVED_USER, b"k"),
            Err(VaultError::InvalidProvider)
        );
    }

    impl SecretBackend for MemoryBackend {
        fn get(&self, user: &str) -> Result<Option<String>, VaultError> {
            Ok(self.slots.lock().unwrap().get(user).cloned())
        }
        fn set(&self, user: &str, secret: &str) -> Result<(), VaultError> {
            self.slots
                .lock()
                .unwrap()
                .insert(user.to_owned(), secret.to_owned());
            Ok(())
        }
        fn delete(&self, user: &str) -> Result<bool, VaultError> {
            Ok(self.slots.lock().unwrap().remove(user).is_some())
        }
    }

    struct FailingBackend;
    impl SecretBackend for FailingBackend {
        fn get(&self, _: &str) -> Result<Option<String>, VaultError> {
            Err(VaultError::Backend)
        }
        fn set(&self, _: &str, _: &str) -> Result<(), VaultError> {
            Err(VaultError::Backend)
        }
        fn delete(&self, _: &str) -> Result<bool, VaultError> {
            Err(VaultError::Backend)
        }
    }

    #[test]
    fn service_name_is_the_documented_one() {
        assert_eq!(SERVICE, "app.usagii.desktop");
    }

    #[test]
    fn settings_input_stores_trimmed_keys_and_returns_the_bytes_for_the_engine() {
        let vault = ProviderKeyVault::new(MemoryBackend::default());
        for id in ["openrouter", "custom:acme"] {
            let secret = vault.store_input(id, "  fake-key  ").unwrap();
            assert_eq!(secret, b"fake-key");
            assert_eq!(vault.get(id).unwrap(), Some(secret));
        }
    }

    #[test]
    fn settings_input_does_not_store_empty_oversized_or_control_character_keys() {
        let vault = ProviderKeyVault::new(MemoryBackend::default());
        for key in ["", "  ", "key\n", "a\tb", "a\u{7f}", &"a".repeat(513)] {
            assert_eq!(
                vault.store_input("openrouter", key),
                Err(VaultError::InvalidKey)
            );
        }
        assert_eq!(
            vault.store_input("provider-index", "fake-key"),
            Err(VaultError::InvalidProvider)
        );
        assert!(vault.ids().unwrap().is_empty());
        assert_eq!(vault.has("openrouter"), Ok(false));
    }

    #[test]
    fn set_has_get_remove_round_trip_per_provider() {
        let vault = ProviderKeyVault::new(MemoryBackend::default());
        assert_eq!(vault.has("openrouter"), Ok(false));
        vault.set("openrouter", b"sk-or-one").unwrap();
        vault.set("custom:acme", b"sk-acme").unwrap();
        assert_eq!(vault.has("openrouter"), Ok(true));
        assert_eq!(vault.get("custom:acme").unwrap().unwrap(), b"sk-acme");
        assert_eq!(
            vault.ids().unwrap(),
            vec!["openrouter".to_owned(), "custom:acme".to_owned()]
        );

        assert_eq!(vault.remove("custom:acme"), Ok(true));
        assert_eq!(vault.remove("custom:acme"), Ok(false));
        assert_eq!(vault.has("custom:acme"), Ok(false));
        assert_eq!(vault.ids().unwrap(), vec!["openrouter".to_owned()]);
        assert_eq!(vault.has("openrouter"), Ok(true));
    }

    #[test]
    fn replacing_a_key_keeps_one_index_entry() {
        let vault = ProviderKeyVault::new(MemoryBackend::default());
        vault.set("custom:acme", b"first").unwrap();
        vault.set("custom:acme", b"second").unwrap();
        assert_eq!(vault.get("custom:acme").unwrap().unwrap(), b"second");
        assert_eq!(vault.ids().unwrap(), vec!["custom:acme".to_owned()]);
    }

    #[test]
    fn removing_the_last_key_clears_the_index_entry() {
        let backend = MemoryBackend::default();
        let vault = ProviderKeyVault::new(backend);
        vault.set("a", b"k").unwrap();
        vault.remove("a").unwrap();
        assert!(vault.ids().unwrap().is_empty());
        assert_eq!(vault.backend.get(INDEX_USER), Ok(None));
    }

    #[test]
    fn rejects_bad_provider_ids_and_keys() {
        let vault = ProviderKeyVault::new(MemoryBackend::default());
        let too_long = "a".repeat(65);
        for bad in ["", "Upper", "has space", "-lead", "x/y", too_long.as_str()] {
            assert_eq!(vault.set(bad, b"k"), Err(VaultError::InvalidProvider));
            assert_eq!(vault.has(bad), Err(VaultError::InvalidProvider));
            assert_eq!(vault.remove(bad), Err(VaultError::InvalidProvider));
        }
        assert_eq!(vault.set("ok", b""), Err(VaultError::InvalidKey));
        assert_eq!(vault.set("ok", b"has space"), Err(VaultError::InvalidKey));
        assert_eq!(vault.set("ok", &[b'a'; 513]), Err(VaultError::InvalidKey));
        assert_eq!(vault.set("ok", b"line\nbreak"), Err(VaultError::InvalidKey));
        assert_eq!(vault.has("ok"), Ok(false));
    }

    #[test]
    fn index_ignores_corrupt_entries() {
        let backend = MemoryBackend::default();
        backend
            .set(INDEX_USER, "openrouter,BAD ID,,custom:x")
            .unwrap();
        let vault = ProviderKeyVault::new(backend);
        assert_eq!(
            vault.ids().unwrap(),
            vec!["openrouter".to_owned(), "custom:x".to_owned()]
        );
    }

    #[test]
    fn backend_failures_surface_as_a_secret_free_code() {
        let vault = ProviderKeyVault::new(FailingBackend);
        let err = vault.set("openrouter", b"sk-secret-value").unwrap_err();
        assert_eq!(err, VaultError::Backend);
        assert_eq!(err.code(), "credential_store_failed");
        assert!(!format!("{err:?}").contains("sk-secret-value"));
        assert!(vault.has("openrouter").is_err());
    }
}
