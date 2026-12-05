//! One-time, non-destructive data migrations from the pre-rename `uraura` install.
//!
//! The Tauri identifier changed from [`LEGACY_IDENTIFIER`] to [`IDENTIFIER`]. Tauri 2 points the
//! main WebView2 user-data folder at `app_local_data_dir()` (`%LOCALAPPDATA%\<identifier>`), and
//! WebView2 keeps its profile in `EBWebView` below it, so the UI's `localStorage` would start
//! empty after an upgrade. [`migrate_webview_local_storage`] copies only the `Local Storage`
//! folder (never caches) into the new profile before any webview exists; the legacy copy is left
//! untouched. [`migrate_preview_profile`] does the same for the isolated browser-preview WebView2
//! user-data folder (`preview::preview_data_directory`), so preview cookies and logins survive,
//! skipping cache folders.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Current Tauri identifier (`tauri.conf.json` `identifier`).
pub const IDENTIFIER: &str = "app.usagii.desktop";
/// Tauri identifier used before the uraura -> usagii rename.
pub const LEGACY_IDENTIFIER: &str = "app.uraura.desktop";

/// What a directory migration ([`migrate_webview_local_storage`], [`migrate_preview_profile`])
/// did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MigrationOutcome {
    /// The new location already has (non-empty) data; nothing was touched.
    AlreadyPresent,
    /// No legacy data exists; nothing to migrate.
    NoLegacyData,
    /// The legacy data was copied into the new location.
    Migrated,
    /// The legacy app or engine is still running, so its files may be mid-write; nothing was
    /// copied. A `.migration-pending` marker was written next to the destination so a later
    /// launch (with legacy stopped) moves the fresh destination aside and migrates.
    LegacyRunning,
    /// A fresh `.usagii-migration-tmp` staging dir exists, i.e. another (racing) launch is
    /// migrating right now; nothing was copied. The pending marker was written (unless that
    /// launch already finished) so a later launch retries if the other one did not complete.
    InProgress,
}

/// A `.usagii-migration-tmp` staging dir older than this belongs to a crashed or killed
/// attempt and may be removed; a younger one belongs to a concurrent launch.
pub const STAGING_STALE_AFTER: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// At most this many `<target>.pre-migration-*` siblings are created per destination. Once
/// reached, the move-aside is refused (error, marker kept, nothing deleted) so repeated failed
/// attempts cannot pile up directories; the user can delete old asides to let it retry.
pub const MAX_PRE_MIGRATION_ASIDES: usize = 5;

/// Directory names never copied by [`migrate_preview_profile`], at any depth: disposable
/// Chromium/WebView2 caches, crash dumps, and the profile lock file.
const PREVIEW_SKIPPED_NAMES: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "DawnCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "GraphiteDawnCache",
    "GrShaderCache",
    "ShaderCache",
    "CacheStorage",
    "ScriptCache",
    "Crashpad",
    "component_crx_cache",
    "extensions_crx_cache",
    "lockfile",
];

/// Pre-rename single-instance mutex of the legacy app. `tauri-plugin-single-instance` 2.x (no
/// `semver` feature) creates the unprefixed (session-local) mutex `<identifier>-sim` and holds it
/// for the life of the app, independent of whether the legacy engine is running. Source:
/// `tauri-plugin-single-instance-2.5.5/src/platform_impl/windows.rs:90`,
/// `let mutex_name = encode_wide(format!("{id}-sim"));` (then `CreateMutexW` at line 93).
pub fn legacy_single_instance_mutex_name() -> String {
    format!("{LEGACY_IDENTIFIER}-sim")
}

/// `<base>\EBWebView\Default\Local Storage`: where WebView2 keeps `localStorage` for a profile.
pub fn local_storage_dir(base: &Path) -> PathBuf {
    base.join("EBWebView").join("Default").join("Local Storage")
}

/// Copies `<legacy_base>\EBWebView\Default\Local Storage` to the same place under `new_base`
/// when the new one is missing (or an empty directory) and the legacy one exists. See
/// [`migrate_dir`] for the copy and gating rules.
pub fn migrate_webview_local_storage(
    legacy_base: &Path,
    new_base: &Path,
    legacy_running: impl FnOnce() -> bool,
) -> io::Result<MigrationOutcome> {
    migrate_dir(
        &local_storage_dir(legacy_base),
        &local_storage_dir(new_base),
        legacy_running,
        |_| false,
        STAGING_STALE_AFTER,
    )
}

/// Copies the legacy browser-preview WebView2 user-data folder
/// (`<legacy_base>\preview-webview2`) to the same place under `new_base`, skipping
/// [`PREVIEW_SKIPPED_NAMES`]. The destination counts as missing when it is absent or an empty
/// directory, because `prewarm_preview_environment_dir` creates it empty after the first paint.
pub fn migrate_preview_profile(
    legacy_base: &Path,
    new_base: &Path,
    legacy_running: impl FnOnce() -> bool,
) -> io::Result<MigrationOutcome> {
    migrate_dir(
        &crate::preview::preview_data_directory(legacy_base),
        &crate::preview::preview_data_directory(new_base),
        legacy_running,
        |name| {
            PREVIEW_SKIPPED_NAMES
                .iter()
                .any(|skip| name.eq_ignore_ascii_case(skip))
        },
        STAGING_STALE_AFTER,
    )
}

/// `<target>` with `suffix` appended to its file name (a sibling of `target`).
fn sibling_with_suffix(target: &Path, suffix: &str) -> Option<PathBuf> {
    let mut name = target.file_name()?.to_os_string();
    name.push(suffix);
    Some(target.parent()?.join(name))
}

/// Marker written next to `target` (`<target>.migration-pending`, outside the replaced dir) when
/// a migration could not complete this launch (legacy running, a racing launch, or an error),
/// so a later launch moves the then-fresh `target` aside and migrates.
pub fn pending_marker_path(target: &Path) -> Option<PathBuf> {
    sibling_with_suffix(target, ".migration-pending")
}

/// `<target>.usagii-migration-tmp`: where the copy is staged before it is renamed into place.
fn staging_path(target: &Path) -> Option<PathBuf> {
    sibling_with_suffix(target, ".usagii-migration-tmp")
}

/// Number of existing `<target>.pre-migration-*` siblings (user data backups; never deleted).
fn pre_migration_aside_count(target: &Path) -> usize {
    let (Some(parent), Some(name)) = (target.parent(), target.file_name()) else {
        return 0;
    };
    let prefix = format!("{}.pre-migration-", name.to_string_lossy()).to_lowercase();
    fs::read_dir(parent)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .filter(|e| {
                    e.file_name()
                        .to_string_lossy()
                        .to_lowercase()
                        .starts_with(&prefix)
                })
                .count()
        })
        .unwrap_or(0)
}

/// A free `<target>.pre-migration-<unix seconds>[-n]` sibling to move a fresh `target` aside
/// to, or `None` once [`MAX_PRE_MIGRATION_ASIDES`] asides exist (repeated failed attempts must
/// not pile up directories; existing asides are never deleted).
fn pre_migration_path(target: &Path) -> Option<PathBuf> {
    if pre_migration_aside_count(target) >= MAX_PRE_MIGRATION_ASIDES {
        return None;
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    std::iter::once(String::new())
        .chain((1..MAX_PRE_MIGRATION_ASIDES).map(|n| format!("-{n}")))
        .filter_map(|n| sibling_with_suffix(target, &format!(".pre-migration-{secs}{n}")))
        .find(|candidate| !candidate.exists())
}

/// Whether `dir` was created at least `stale_after` ago (by the clock, in either direction, so
/// a clock jump cannot pin it forever). Unreadable timestamps count as stale; a vanished `dir`
/// does not.
fn is_stale(dir: &Path, stale_after: Duration) -> bool {
    let Ok(meta) = fs::symlink_metadata(dir) else {
        return false;
    };
    let Ok(stamp) = meta.created().or_else(|_| meta.modified()) else {
        return true;
    };
    let age = SystemTime::now()
        .duration_since(stamp)
        .unwrap_or_else(|err| err.duration());
    age >= stale_after
}

/// Garbage-collects a stale staging dir left by a crashed or killed attempt (best-effort).
/// Only staging dirs are collected; `.pre-migration-*` asides are user data and stay.
fn gc_stale_staging(staging: &Path, stale_after: Duration) {
    if staging.symlink_metadata().is_ok() && is_stale(staging, stale_after) {
        match fs::remove_dir_all(staging) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => eprintln!(
                "usagii: could not remove stale staging dir {} ({err})",
                staging.display()
            ),
        }
    }
}

/// Creates `staging` exclusively. Returns `Ok(false)` when a fresh one already exists (another
/// launch is migrating; migrations run before the single-instance plugin). A stale one is
/// removed and creation retried once.
fn acquire_staging(staging: &Path, stale_after: Duration) -> io::Result<bool> {
    for attempt in 0..2 {
        match fs::create_dir(staging) {
            Ok(()) => return Ok(true),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
                if attempt > 0 || !is_stale(staging, stale_after) {
                    return Ok(false);
                }
                match fs::remove_dir_all(staging) {
                    Ok(()) => {}
                    Err(err) if err.kind() == io::ErrorKind::NotFound => {}
                    Err(err) => return Err(err),
                }
            }
            Err(err) => return Err(err),
        }
    }
    Ok(false)
}

/// Best-effort write of the pending marker.
fn write_marker(parent: &Path, marker: &Path) {
    if let Err(err) = fs::create_dir_all(parent).and_then(|()| fs::write(marker, b"")) {
        eprintln!(
            "usagii: could not write migration marker {} ({err})",
            marker.display()
        );
    }
}

/// On Windows, the `\\?\` verbatim form of an existing `path` (`fs::canonicalize` returns it),
/// so profiles nested deeper than `MAX_PATH` copy; falls back to `path` itself. Elsewhere,
/// `path` unchanged.
fn verbatim(path: &Path) -> PathBuf {
    #[cfg(windows)]
    if let Ok(canonical) = fs::canonicalize(path) {
        return canonical;
    }
    path.to_path_buf()
}

/// Copies `source` to `target` when `source` is a directory and either `target` is missing or
/// an empty directory, or a [`pending_marker_path`] marker exists.
///
/// The copy goes to a `<target>.usagii-migration-tmp` sibling that is renamed into place only
/// once complete; on error the partial copy is removed and the legacy data is never modified.
/// Entries whose file name satisfies `skip` are not copied (at any depth), nor are symlinks,
/// junctions or other reparse points (never followed).
///
/// The staging dir is created exclusively: a fresh existing one means another launch is
/// migrating ([`MigrationOutcome::InProgress`]); one older than `stale_after` is a leftover and
/// is removed (also at the start of every call, even when nothing would be copied).
///
/// `legacy_running` is consulted only when a copy would otherwise happen; when it returns true
/// nothing is copied ([`MigrationOutcome::LegacyRunning`]) because a live legacy WebView2 may be
/// writing its leveldb/SQLite files and a copy could be torn.
///
/// Whenever legacy data exists but was not migrated this launch (legacy running, a racing
/// launch, or any error), the marker is written best-effort: the new app's webview creates a
/// fresh `target` during this launch, which would otherwise look like migrated data forever.
///
/// With a marker present, a non-empty `target` (the fresh one) is renamed aside to
/// `<target>.pre-migration-<unix seconds>[-n]` (never deleted, at most
/// [`MAX_PRE_MIGRATION_ASIDES`] per destination) after the staged copy completes, and the
/// staged copy is renamed into place. If the move-aside fails the staged copy is discarded, the
/// marker is kept and the error is returned (callers log and continue). After a successful
/// rename the marker is removed.
fn migrate_dir(
    source: &Path,
    target: &Path,
    legacy_running: impl FnOnce() -> bool,
    skip: impl Fn(&str) -> bool + Copy,
    stale_after: Duration,
) -> io::Result<MigrationOutcome> {
    let (Some(parent), Some(marker), Some(staging)) = (
        target.parent(),
        pending_marker_path(target),
        staging_path(target),
    ) else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "target has no parent",
        ));
    };
    gc_stale_staging(&staging, stale_after);
    let pending = marker.is_file();
    let target_is_empty_dir = target.is_dir() && fs::read_dir(target)?.next().is_none();
    let target_has_data = target.exists() && !target_is_empty_dir;
    if target_has_data && !pending {
        return Ok(MigrationOutcome::AlreadyPresent);
    }
    if !source.is_dir() {
        if pending {
            // Nothing left to migrate; a stale marker must not trigger a later replacement.
            let _ = fs::remove_file(&marker);
        }
        return Ok(MigrationOutcome::NoLegacyData);
    }
    if legacy_running() {
        if !pending {
            write_marker(parent, &marker);
        }
        return Ok(MigrationOutcome::LegacyRunning);
    }
    let attempt = || -> io::Result<MigrationOutcome> {
        fs::create_dir_all(parent)?;
        if !acquire_staging(&staging, stale_after)? {
            return Ok(MigrationOutcome::InProgress);
        }
        if let Err(err) = copy_dir_contents(&verbatim(source), &verbatim(&staging), skip) {
            let _ = fs::remove_dir_all(&staging);
            return Err(err);
        }
        if target_has_data {
            let moved = pre_migration_path(target)
                .ok_or_else(|| {
                    io::Error::new(
                        io::ErrorKind::AlreadyExists,
                        format!(
                            "no free .pre-migration name ({MAX_PRE_MIGRATION_ASIDES} asides \
                             exist; delete old ones to retry)"
                        ),
                    )
                })
                .and_then(|aside| fs::rename(target, &aside).map(|()| aside));
            match moved {
                Ok(aside) => eprintln!(
                    "usagii: moved fresh {} aside to {}",
                    target.display(),
                    aside.display()
                ),
                Err(err) => {
                    let _ = fs::remove_dir_all(&staging);
                    return Err(io::Error::new(
                        err.kind(),
                        format!(
                            "could not move {} aside (marker kept, retrying next launch): {err}",
                            target.display()
                        ),
                    ));
                }
            }
        }
        let placed = (|| {
            if target_is_empty_dir {
                // `remove_dir` only succeeds on an empty directory, so no data can be lost here.
                fs::remove_dir(target)?;
            }
            fs::rename(&staging, target)
        })();
        if let Err(err) = placed {
            let _ = fs::remove_dir_all(&staging);
            return Err(err);
        }
        // Also clears a marker a racing launch wrote while this one was copying.
        match fs::remove_file(&marker) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => eprintln!(
                "usagii: could not remove migration marker {} ({err})",
                marker.display()
            ),
        }
        Ok(MigrationOutcome::Migrated)
    };
    match attempt() {
        Ok(MigrationOutcome::InProgress) => {
            if !pending {
                write_marker(parent, &marker);
                // The racing launch may have finished between our check and the write; then
                // the marker would needlessly move freshly migrated data aside next launch.
                // (If it finishes later, it removes the marker itself after its rename.)
                if staging.symlink_metadata().is_err() && target.exists() {
                    let _ = fs::remove_file(&marker);
                }
            }
            Ok(MigrationOutcome::InProgress)
        }
        Ok(outcome) => Ok(outcome),
        Err(err) => {
            // Without the marker, the fresh `target` this launch's webview creates would read
            // as `AlreadyPresent` on every later launch and the legacy data would be lost.
            if !marker.is_file() {
                write_marker(parent, &marker);
            }
            Err(err)
        }
    }
}

/// Whether `meta` (from `symlink_metadata`) is a symlink, junction or other reparse point,
/// which the copy never follows (loops would recurse forever; junctions may point at other
/// volumes).
#[cfg(windows)]
fn is_link_or_reparse_point(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || meta.file_type().is_symlink()
}

#[cfg(not(windows))]
fn is_link_or_reparse_point(meta: &fs::Metadata) -> bool {
    meta.file_type().is_symlink()
}

/// Copies the contents of `from` into the existing directory `to`. Only real directories and
/// regular files are copied; links, junctions, reparse points and other special entries are
/// skipped, so recursion depth is bounded by the real tree.
fn copy_dir_contents(from: &Path, to: &Path, skip: impl Fn(&str) -> bool + Copy) -> io::Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let file_name = entry.file_name();
        if file_name.to_str().is_some_and(skip) {
            continue;
        }
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)?;
        if is_link_or_reparse_point(&meta) {
            continue;
        }
        let dest = to.join(&file_name);
        if meta.is_dir() {
            fs::create_dir(&dest)?;
            copy_dir_contents(&path, &dest, skip)?;
        } else if meta.is_file() {
            fs::copy(&path, &dest)?;
        }
    }
    Ok(())
}

/// Runs the startup migrations. Must be called before any webview window is created. Never
/// panics: failures are logged and startup continues. No-op outside Windows.
///
/// `legacy_engine_lock_name` is the pre-rename per-user engine mutex
/// (`user::legacy_lock_name_for_sid`). The copy is skipped while that mutex or the legacy app's
/// single-instance mutex exists.
pub fn run_startup_migrations(legacy_engine_lock_name: &str) {
    #[cfg(not(windows))]
    let _ = legacy_engine_lock_name;
    #[cfg(windows)]
    {
        let Some(local_app_data) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) else {
            return;
        };
        let legacy = local_app_data.join(LEGACY_IDENTIFIER);
        let current = local_app_data.join(IDENTIFIER);
        // Checked at most once, and only if some migration would actually copy.
        let running = std::cell::OnceCell::new();
        let legacy_running = || {
            *running.get_or_init(|| {
                crate::user::named_mutex_exists(&legacy_single_instance_mutex_name())
                    || crate::user::named_mutex_exists(legacy_engine_lock_name)
            })
        };
        report(
            "WebView2 Local Storage",
            migrate_webview_local_storage(&legacy, &current, legacy_running),
        );
        report(
            "browser preview profile",
            migrate_preview_profile(&legacy, &current, legacy_running),
        );
    }
}

#[cfg(windows)]
fn report(what: &str, outcome: io::Result<MigrationOutcome>) {
    match outcome {
        Ok(MigrationOutcome::Migrated) => {
            eprintln!("usagii: migrated {what} from {LEGACY_IDENTIFIER}");
        }
        Ok(MigrationOutcome::LegacyRunning) => {
            eprintln!(
                "usagii: {LEGACY_IDENTIFIER} app or engine is running; skipping {what} \
                 migration (marked pending; retried on a later launch)"
            );
        }
        Ok(MigrationOutcome::InProgress) => {
            eprintln!(
                "usagii: another launch is migrating {what}; skipping (retried on a later \
                 launch if it does not finish)"
            );
        }
        Ok(_) => {}
        Err(err) => {
            eprintln!("usagii: {what} migration failed (continuing): {err}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// A unique, empty scratch dir removed on drop.
    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "usagii-legacy-migration-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn seed_legacy(base: &Path) {
        let ls = local_storage_dir(base);
        fs::create_dir_all(ls.join("leveldb")).unwrap();
        fs::write(ls.join("leveldb").join("000003.log"), b"uraura.theme=dark").unwrap();
        fs::write(ls.join("leveldb").join("CURRENT"), b"MANIFEST-000001\n").unwrap();
        let cache = base.join("EBWebView").join("Default").join("Cache");
        fs::create_dir_all(&cache).unwrap();
        fs::write(cache.join("data_0"), b"cache").unwrap();
    }

    fn not_running() -> bool {
        false
    }

    #[test]
    fn identifiers_match_the_rename() {
        assert_eq!(IDENTIFIER, "app.usagii.desktop");
        assert_eq!(LEGACY_IDENTIFIER, "app.uraura.desktop");
    }

    #[test]
    fn legacy_single_instance_mutex_matches_the_plugin_naming() {
        // tauri-plugin-single-instance-2.5.5/src/platform_impl/windows.rs:90:
        // `let mutex_name = encode_wide(format!("{id}-sim"));`. Running the plugin needs a full
        // Tauri app, so instead this pins the audited version: bumping the plugin fails here
        // until its mutex naming is re-checked and this test updated.
        assert_eq!(
            legacy_single_instance_mutex_name(),
            "app.uraura.desktop-sim"
        );
        let lock = include_str!("../Cargo.lock");
        assert!(
            lock.contains("name = \"tauri-plugin-single-instance\"\nversion = \"2.5.5\"\n")
                || lock
                    .contains("name = \"tauri-plugin-single-instance\"\r\nversion = \"2.5.5\"\r\n"),
            "tauri-plugin-single-instance changed; re-check its mutex name (`{{id}}-sim`)"
        );
    }

    #[test]
    fn does_not_copy_while_legacy_is_running_and_retries_later() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        assert_eq!(
            migrate_webview_local_storage(&old, &new, || true).unwrap(),
            MigrationOutcome::LegacyRunning
        );
        assert!(!local_storage_dir(&new).exists());
        assert!(!new
            .join("EBWebView")
            .join("Default")
            .join("Local Storage.usagii-migration-tmp")
            .exists());
        // Once the legacy app has exited, the next launch migrates.
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::Migrated
        );
    }

    #[test]
    fn running_check_is_skipped_when_nothing_would_be_copied() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        let panics = || -> bool { panic!("legacy_running must not be consulted") };
        assert_eq!(
            migrate_webview_local_storage(&old, &new, panics).unwrap(),
            MigrationOutcome::NoLegacyData
        );
    }

    fn seed_legacy_preview(base: &Path) -> PathBuf {
        let preview = crate::preview::preview_data_directory(base);
        let default = preview.join("EBWebView").join("Default");
        fs::create_dir_all(default.join("Network")).unwrap();
        fs::write(default.join("Network").join("Cookies"), b"session=abc").unwrap();
        fs::write(default.join("Preferences"), b"{}").unwrap();
        for cache in ["Cache", "Code Cache", "GPUCache"] {
            fs::create_dir_all(default.join(cache)).unwrap();
            fs::write(default.join(cache).join("data_0"), b"cache").unwrap();
        }
        let sw = default.join("Service Worker");
        fs::create_dir_all(sw.join("CacheStorage")).unwrap();
        fs::write(sw.join("CacheStorage").join("blob"), b"cache").unwrap();
        fs::create_dir_all(sw.join("Database")).unwrap();
        fs::write(sw.join("Database").join("CURRENT"), b"MANIFEST").unwrap();
        fs::write(preview.join("EBWebView").join("lockfile"), b"").unwrap();
        preview
    }

    #[test]
    fn preview_profile_copies_cookies_and_skips_caches() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        let legacy_preview = seed_legacy_preview(&old);
        assert_eq!(legacy_preview, old.join("preview-webview2"));
        assert_eq!(
            migrate_preview_profile(&old, &new, not_running).unwrap(),
            MigrationOutcome::Migrated
        );
        let default = new
            .join("preview-webview2")
            .join("EBWebView")
            .join("Default");
        assert_eq!(
            fs::read(default.join("Network").join("Cookies")).unwrap(),
            b"session=abc"
        );
        assert!(default.join("Preferences").is_file());
        assert!(default
            .join("Service Worker")
            .join("Database")
            .join("CURRENT")
            .is_file());
        for skipped in ["Cache", "Code Cache", "GPUCache"] {
            assert!(!default.join(skipped).exists(), "{skipped} was copied");
        }
        assert!(!default.join("Service Worker").join("CacheStorage").exists());
        assert!(!new
            .join("preview-webview2")
            .join("EBWebView")
            .join("lockfile")
            .exists());
        assert!(!new.join("preview-webview2.usagii-migration-tmp").exists());
        // Legacy is untouched, caches included.
        assert!(legacy_preview
            .join("EBWebView")
            .join("Default")
            .join("Cache")
            .join("data_0")
            .exists());
    }

    #[test]
    fn preview_profile_replaces_an_empty_prewarmed_dir_but_never_a_used_one() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy_preview(&old);
        // `prewarm_preview_environment_dir` leaves an empty dir behind.
        crate::preview::prewarm_preview_environment_dir(&new).unwrap();
        assert_eq!(
            migrate_preview_profile(&old, &new, not_running).unwrap(),
            MigrationOutcome::Migrated
        );
        assert!(new
            .join("preview-webview2")
            .join("EBWebView")
            .join("Default")
            .join("Network")
            .join("Cookies")
            .is_file());

        let tmp2 = Scratch::new();
        let (old2, new2) = (tmp2.0.join("old"), tmp2.0.join("new"));
        seed_legacy_preview(&old2);
        let used = crate::preview::preview_data_directory(&new2);
        fs::create_dir_all(&used).unwrap();
        fs::write(used.join("marker"), b"new").unwrap();
        assert_eq!(
            migrate_preview_profile(&old2, &new2, not_running).unwrap(),
            MigrationOutcome::AlreadyPresent
        );
        assert_eq!(fs::read(used.join("marker")).unwrap(), b"new");
        assert!(!used.join("EBWebView").exists());
    }

    #[test]
    fn preview_profile_is_not_copied_while_legacy_is_running() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy_preview(&old);
        assert_eq!(
            migrate_preview_profile(&old, &new, || true).unwrap(),
            MigrationOutcome::LegacyRunning
        );
        assert!(!new.join("preview-webview2").exists());
        assert!(!new.join("preview-webview2.usagii-migration-tmp").exists());
    }

    /// Entries of `dir` whose name starts with `prefix`.
    fn entries_with_prefix(dir: &Path, prefix: &str) -> Vec<PathBuf> {
        fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with(prefix))
            })
            .collect()
    }

    #[test]
    fn marker_paths_sit_next_to_the_destination() {
        let base = Path::new(r"C:\x");
        assert_eq!(
            pending_marker_path(&local_storage_dir(base)).unwrap(),
            base.join("EBWebView")
                .join("Default")
                .join("Local Storage.migration-pending")
        );
        assert_eq!(
            pending_marker_path(&crate::preview::preview_data_directory(base)).unwrap(),
            base.join("preview-webview2.migration-pending")
        );
    }

    #[test]
    fn skip_writes_marker_then_next_run_moves_fresh_local_storage_aside_and_migrates() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        let target = local_storage_dir(&new);
        let marker = pending_marker_path(&target).unwrap();

        assert_eq!(
            migrate_webview_local_storage(&old, &new, || true).unwrap(),
            MigrationOutcome::LegacyRunning
        );
        assert!(marker.is_file());
        assert!(!target.exists());

        // The new app's webview created a fresh Local Storage during that launch.
        fs::create_dir_all(target.join("leveldb")).unwrap();
        fs::write(target.join("leveldb").join("fresh"), b"new-session").unwrap();

        // Still running on the next launch: nothing moves, marker stays.
        assert_eq!(
            migrate_webview_local_storage(&old, &new, || true).unwrap(),
            MigrationOutcome::LegacyRunning
        );
        assert!(marker.is_file());
        assert!(target.join("leveldb").join("fresh").exists());

        // Legacy stopped: fresh dir is moved aside (kept), legacy data copied, marker removed.
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::Migrated
        );
        assert!(!marker.exists());
        assert_eq!(
            fs::read(target.join("leveldb").join("000003.log")).unwrap(),
            b"uraura.theme=dark"
        );
        assert!(!target.join("leveldb").join("fresh").exists());
        let parent = target.parent().unwrap();
        let aside = entries_with_prefix(parent, "Local Storage.pre-migration-");
        assert_eq!(aside.len(), 1, "{aside:?}");
        assert_eq!(
            fs::read(aside[0].join("leveldb").join("fresh")).unwrap(),
            b"new-session"
        );
        assert!(!parent.join("Local Storage.usagii-migration-tmp").exists());

        // Without the marker, the migrated destination is never touched again.
        fs::write(target.join("later"), b"user").unwrap();
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::AlreadyPresent
        );
        assert_eq!(fs::read(target.join("later")).unwrap(), b"user");
        assert_eq!(
            entries_with_prefix(parent, "Local Storage.pre-migration-").len(),
            1
        );
    }

    #[test]
    fn preview_skip_writes_marker_then_next_run_moves_fresh_profile_aside() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy_preview(&old);
        let target = crate::preview::preview_data_directory(&new);
        let marker = pending_marker_path(&target).unwrap();

        assert_eq!(
            migrate_preview_profile(&old, &new, || true).unwrap(),
            MigrationOutcome::LegacyRunning
        );
        assert!(marker.is_file());
        fs::create_dir_all(target.join("EBWebView")).unwrap();
        fs::write(target.join("EBWebView").join("fresh"), b"x").unwrap();

        assert_eq!(
            migrate_preview_profile(&old, &new, not_running).unwrap(),
            MigrationOutcome::Migrated
        );
        assert!(!marker.exists());
        assert!(target
            .join("EBWebView")
            .join("Default")
            .join("Network")
            .join("Cookies")
            .is_file());
        let aside = entries_with_prefix(&new, "preview-webview2.pre-migration-");
        assert_eq!(aside.len(), 1, "{aside:?}");
        assert!(aside[0].join("EBWebView").join("fresh").is_file());
    }

    #[test]
    fn without_a_marker_an_existing_destination_is_never_touched_even_if_legacy_runs() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        let target = local_storage_dir(&new);
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("marker"), b"new").unwrap();
        let panics = || -> bool { panic!("legacy_running must not be consulted") };
        assert_eq!(
            migrate_webview_local_storage(&old, &new, panics).unwrap(),
            MigrationOutcome::AlreadyPresent
        );
        assert!(!pending_marker_path(&target).unwrap().exists());
        assert_eq!(fs::read(target.join("marker")).unwrap(), b"new");
        assert!(
            entries_with_prefix(target.parent().unwrap(), "Local Storage.pre-migration-")
                .is_empty()
        );
    }

    #[test]
    fn stale_marker_without_legacy_data_is_removed_and_nothing_moves() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        let target = local_storage_dir(&new);
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("keep"), b"new").unwrap();
        let marker = pending_marker_path(&target).unwrap();
        fs::write(&marker, b"").unwrap();
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::NoLegacyData
        );
        assert!(!marker.exists());
        assert_eq!(fs::read(target.join("keep")).unwrap(), b"new");
    }

    #[cfg(windows)]
    #[test]
    fn failed_move_aside_keeps_marker_and_fresh_data() {
        use std::os::windows::fs::OpenOptionsExt;
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        let target = local_storage_dir(&new);
        fs::create_dir_all(&target).unwrap();
        let marker = pending_marker_path(&target).unwrap();
        fs::write(&marker, b"").unwrap();
        // An open handle without FILE_SHARE_DELETE inside `target` blocks renaming the dir.
        let locked = target.join("LOCK");
        let _handle = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .share_mode(0)
            .open(&locked)
            .unwrap();
        assert!(migrate_webview_local_storage(&old, &new, not_running).is_err());
        assert!(marker.is_file());
        assert!(locked.exists());
        assert!(!target.join("leveldb").exists());
        let parent = target.parent().unwrap();
        assert!(!parent.join("Local Storage.usagii-migration-tmp").exists());
        assert!(entries_with_prefix(parent, "Local Storage.pre-migration-").is_empty());
    }

    #[test]
    fn copies_only_local_storage_and_leaves_legacy_intact() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::Migrated
        );
        let migrated = local_storage_dir(&new).join("leveldb");
        assert_eq!(
            fs::read(migrated.join("000003.log")).unwrap(),
            b"uraura.theme=dark"
        );
        assert_eq!(
            fs::read(migrated.join("CURRENT")).unwrap(),
            b"MANIFEST-000001\n"
        );
        assert!(!new.join("EBWebView").join("Default").join("Cache").exists());
        assert!(!new
            .join("EBWebView")
            .join("Default")
            .join("Local Storage.usagii-migration-tmp")
            .exists());
        assert!(local_storage_dir(&old)
            .join("leveldb")
            .join("000003.log")
            .exists());
    }

    #[test]
    fn never_overwrites_existing_new_local_storage() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        let existing = local_storage_dir(&new);
        fs::create_dir_all(&existing).unwrap();
        fs::write(existing.join("marker"), b"new").unwrap();
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::AlreadyPresent
        );
        assert_eq!(fs::read(existing.join("marker")).unwrap(), b"new");
        assert!(!existing.join("leveldb").exists());
    }

    #[test]
    fn no_legacy_data_is_a_no_op() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::NoLegacyData
        );
        assert!(!new.exists());
    }

    #[test]
    fn second_run_is_a_no_op() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        migrate_webview_local_storage(&old, &new, not_running).unwrap();
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::AlreadyPresent
        );
    }

    /// [`migrate_dir`] on the Local Storage paths with a custom staging staleness threshold.
    fn migrate_local_storage_with(
        old: &Path,
        new: &Path,
        stale_after: Duration,
    ) -> io::Result<MigrationOutcome> {
        migrate_dir(
            &local_storage_dir(old),
            &local_storage_dir(new),
            not_running,
            |_| false,
            stale_after,
        )
    }

    #[test]
    fn stale_staging_dir_is_replaced() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        let staging = new
            .join("EBWebView")
            .join("Default")
            .join("Local Storage.usagii-migration-tmp");
        fs::create_dir_all(&staging).unwrap();
        fs::write(staging.join("partial"), b"x").unwrap();
        // A zero threshold makes the leftover count as stale (older than any limit).
        assert_eq!(
            migrate_local_storage_with(&old, &new, Duration::ZERO).unwrap(),
            MigrationOutcome::Migrated
        );
        assert!(!staging.exists());
        assert!(!local_storage_dir(&new).join("partial").exists());
    }

    #[test]
    fn stale_staging_dir_is_collected_even_when_nothing_is_copied() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        let target = local_storage_dir(&new);
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("keep"), b"new").unwrap();
        let staging = staging_path(&target).unwrap();
        fs::create_dir_all(&staging).unwrap();
        fs::write(staging.join("partial"), b"x").unwrap();
        // Fresh: left alone (it may belong to a racing launch).
        assert_eq!(
            migrate_local_storage_with(&old, &new, STAGING_STALE_AFTER).unwrap(),
            MigrationOutcome::AlreadyPresent
        );
        assert!(staging.join("partial").exists());
        // Stale: collected; asides would never be.
        let aside = sibling_with_suffix(&target, ".pre-migration-1").unwrap();
        fs::create_dir_all(&aside).unwrap();
        assert_eq!(
            migrate_local_storage_with(&old, &new, Duration::ZERO).unwrap(),
            MigrationOutcome::AlreadyPresent
        );
        assert!(!staging.exists());
        assert!(aside.is_dir());
        assert_eq!(fs::read(target.join("keep")).unwrap(), b"new");
    }

    #[test]
    fn fresh_staging_dir_means_another_launch_is_migrating() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        let target = local_storage_dir(&new);
        let marker = pending_marker_path(&target).unwrap();
        let staging = staging_path(&target).unwrap();
        fs::create_dir_all(&staging).unwrap();
        fs::write(staging.join("in-flight"), b"x").unwrap();

        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::InProgress
        );
        // The other launch's staging dir is untouched, and a retry is guaranteed.
        assert!(staging.join("in-flight").exists());
        assert!(!target.exists());
        assert!(marker.is_file());

        // The other launch died; this launch's webview created a fresh target.
        fs::remove_dir_all(&staging).unwrap();
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("fresh"), b"new-session").unwrap();
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::Migrated
        );
        assert!(target.join("leveldb").join("000003.log").is_file());
        assert!(!marker.exists());
        let aside = entries_with_prefix(target.parent().unwrap(), "Local Storage.pre-migration-");
        assert_eq!(aside.len(), 1, "{aside:?}");
        assert!(aside[0].join("fresh").is_file());
    }

    #[test]
    fn successful_migration_clears_a_marker_a_racing_launch_wrote_meanwhile() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        let target = local_storage_dir(&new);
        let marker = pending_marker_path(&target).unwrap();
        // `legacy_running` runs after the marker was checked and before the copy: a racing
        // launch that saw our staging dir writes its marker there.
        let racing_marker = || {
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::write(&marker, b"").unwrap();
            false
        };
        assert_eq!(
            migrate_dir(
                &local_storage_dir(&old),
                &target,
                racing_marker,
                |_| false,
                STAGING_STALE_AFTER
            )
            .unwrap(),
            MigrationOutcome::Migrated
        );
        assert!(!marker.exists());
        // So the migrated data is never moved aside later.
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::AlreadyPresent
        );
    }

    #[test]
    fn move_aside_is_refused_once_the_aside_cap_is_reached() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        let target = local_storage_dir(&new);
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("fresh"), b"x").unwrap();
        let marker = pending_marker_path(&target).unwrap();
        fs::write(&marker, b"").unwrap();
        for n in 0..MAX_PRE_MIGRATION_ASIDES {
            let aside = sibling_with_suffix(&target, &format!(".pre-migration-{n}")).unwrap();
            fs::create_dir_all(&aside).unwrap();
        }
        let parent = target.parent().unwrap();
        assert!(migrate_webview_local_storage(&old, &new, not_running).is_err());
        assert!(marker.is_file());
        assert!(target.join("fresh").is_file());
        assert_eq!(
            entries_with_prefix(parent, "Local Storage.pre-migration-").len(),
            MAX_PRE_MIGRATION_ASIDES
        );
        assert!(!parent.join("Local Storage.usagii-migration-tmp").exists());
    }

    #[cfg(windows)]
    #[test]
    fn failed_copy_writes_the_marker_so_a_later_launch_retries() {
        use std::os::windows::fs::OpenOptionsExt;
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        let target = local_storage_dir(&new);
        let marker = pending_marker_path(&target).unwrap();
        // An exclusive handle on a legacy file makes the copy fail (sharing violation).
        let locked_path = local_storage_dir(&old).join("leveldb").join("CURRENT");
        let handle = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&locked_path)
            .unwrap();
        assert!(migrate_webview_local_storage(&old, &new, not_running).is_err());
        assert!(marker.is_file());
        assert!(!target.exists());
        assert!(!staging_path(&target).unwrap().exists());
        drop(handle);

        // This launch's webview created a fresh target; the next launch still migrates.
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("fresh"), b"new-session").unwrap();
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::Migrated
        );
        assert_eq!(
            fs::read(target.join("leveldb").join("CURRENT")).unwrap(),
            b"MANIFEST-000001\n"
        );
        assert!(!marker.exists());
        let aside = entries_with_prefix(target.parent().unwrap(), "Local Storage.pre-migration-");
        assert_eq!(aside.len(), 1, "{aside:?}");
        assert!(aside[0].join("fresh").is_file());
    }

    #[cfg(windows)]
    #[test]
    fn junctions_are_not_followed() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        let ls = local_storage_dir(&old);
        let outside = tmp.0.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("foreign"), b"x").unwrap();
        // A loop (junction to an ancestor) and a junction to a foreign tree.
        let made = [("loop", &ls), ("foreign", &outside)]
            .iter()
            .all(|(name, to)| {
                std::process::Command::new("cmd")
                    .args(["/c", "mklink", "/J"])
                    .arg(ls.join(name))
                    .arg(to)
                    .output()
                    .is_ok_and(|out| out.status.success())
            });
        if !made {
            eprintln!("skipping: could not create junctions with mklink /J");
            return;
        }
        assert!(ls.join("foreign").join("foreign").is_file());
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::Migrated
        );
        let migrated = local_storage_dir(&new);
        assert!(migrated.join("leveldb").join("CURRENT").is_file());
        assert!(fs::symlink_metadata(migrated.join("loop")).is_err());
        assert!(fs::symlink_metadata(migrated.join("foreign")).is_err());
        // Legacy junctions and their targets are untouched.
        assert!(outside.join("foreign").is_file());
        // Remove the junctions first so cleanup never descends through them.
        let _ = fs::remove_dir(ls.join("loop"));
        let _ = fs::remove_dir(ls.join("foreign"));
    }

    #[cfg(windows)]
    #[test]
    fn copies_paths_longer_than_max_path() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        let mut deep = local_storage_dir(&old);
        while deep.as_os_str().len() < 300 {
            deep = deep.join("d".repeat(40));
        }
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("leaf"), b"deep").unwrap();
        assert_eq!(
            migrate_webview_local_storage(&old, &new, not_running).unwrap(),
            MigrationOutcome::Migrated
        );
        let rel = deep.strip_prefix(local_storage_dir(&old)).unwrap();
        assert_eq!(
            fs::read(local_storage_dir(&new).join(rel).join("leaf")).unwrap(),
            b"deep"
        );
    }

    #[test]
    fn failure_is_reported_and_leaves_no_target_and_legacy_intact() {
        let tmp = Scratch::new();
        let (old, new) = (tmp.0.join("old"), tmp.0.join("new"));
        seed_legacy(&old);
        // A *file* where the target's parent directory must be makes the copy fail.
        fs::create_dir_all(new.join("EBWebView")).unwrap();
        fs::write(new.join("EBWebView").join("Default"), b"not a dir").unwrap();
        assert!(migrate_webview_local_storage(&old, &new, not_running).is_err());
        assert!(!local_storage_dir(&new).exists());
        assert!(local_storage_dir(&old)
            .join("leveldb")
            .join("CURRENT")
            .exists());
    }
}
