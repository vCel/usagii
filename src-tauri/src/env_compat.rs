//! Environment-variable compatibility for the `uraura` -> `usagii` rename.
//!
//! Every `USAGII_*` variable the shell reads also accepts its pre-rename `URAURA_*` spelling
//! when the new name is unset. The new name always wins when both are present.

use std::ffi::OsString;

/// Env var the supervisor sets on a spawned engine when a pre-rename engine still holds the
/// legacy per-user mutex, so the engine skips the legacy profile-DB migration.
pub const LEGACY_ENGINE_RUNNING_ENV: &str = "USAGII_LEGACY_ENGINE_RUNNING";

const NEW_PREFIX: &str = "USAGII_";
const LEGACY_PREFIX: &str = "URAURA_";

/// Maps a `USAGII_*` name to its pre-rename `URAURA_*` name; `None` for any other name.
pub fn legacy_env_name(name: &str) -> Option<String> {
    name.strip_prefix(NEW_PREFIX)
        .map(|rest| format!("{LEGACY_PREFIX}{rest}"))
}

/// Looks up `name` via `get`; when it is a `USAGII_*` name and unset, falls back to the
/// matching `URAURA_*` name. Pure over `get` so it is testable without touching process env.
pub fn env_with_legacy_fallback(
    name: &str,
    get: impl Fn(&str) -> Option<OsString>,
) -> Option<OsString> {
    get(name).or_else(|| legacy_env_name(name).and_then(|legacy| get(&legacy)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<OsString> {
        let map: HashMap<String, OsString> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), OsString::from(v)))
            .collect();
        move |key| map.get(key).cloned()
    }

    #[test]
    fn maps_only_usagii_names_to_legacy_names() {
        assert_eq!(
            legacy_env_name("USAGII_BUN_PATH").as_deref(),
            Some("URAURA_BUN_PATH")
        );
        assert_eq!(legacy_env_name("PATH"), None);
        assert_eq!(legacy_env_name("URAURA_BUN_PATH"), None);
    }

    #[test]
    fn prefers_new_name_over_legacy() {
        let get = env(&[("USAGII_PIPE_NAME", "new"), ("URAURA_PIPE_NAME", "old")]);
        assert_eq!(
            env_with_legacy_fallback("USAGII_PIPE_NAME", get),
            Some(OsString::from("new"))
        );
    }

    #[test]
    fn uses_legacy_name_when_new_is_unset() {
        let get = env(&[("URAURA_LOCK_NAME", "old")]);
        assert_eq!(
            env_with_legacy_fallback("USAGII_LOCK_NAME", get),
            Some(OsString::from("old"))
        );
    }

    #[test]
    fn unset_everywhere_and_non_usagii_names_do_not_fall_back() {
        assert_eq!(env_with_legacy_fallback("USAGII_LOCK_NAME", env(&[])), None);
        let get = env(&[("URAURA_PATH", "old")]);
        assert_eq!(env_with_legacy_fallback("PATH", get), None);
    }
}
