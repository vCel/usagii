use std::{fs, path::PathBuf};

use usagii_lib::preview::{
    resolve_preview_profile_dir, sanitize_profile_id, sweep_orphaned_ephemeral_profiles,
    EPHEMERAL_PROFILE_SENTINEL,
};

#[test]
fn accepts_the_maximum_profile_id_length_and_resolves_distinct_ephemeral_instances() {
    let id = "Ab_9-".repeat(12) + "Ab_9";
    assert_eq!(id.len(), 64);
    assert_eq!(sanitize_profile_id(&id).as_deref(), Ok(id.as_str()));
    assert!(sanitize_profile_id(&(id.clone() + "x")).is_err());

    let base = PathBuf::from("test-app-data");
    let persistent = resolve_preview_profile_dir(&base, &id, 1, false).unwrap();
    let first = resolve_preview_profile_dir(&base, &id, 1, true).unwrap();
    let second = resolve_preview_profile_dir(&base, &id, 2, true).unwrap();
    assert_eq!(first.parent(), persistent.parent());
    assert_eq!(second.parent(), persistent.parent());
    assert_ne!(first, persistent);
    assert_ne!(first, second);
    assert_eq!(
        first,
        resolve_preview_profile_dir(&base, &id, 1, true).unwrap()
    );
}

#[test]
fn sweeper_requires_a_sentinel_in_each_immediate_profile_and_is_idempotent() {
    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    let path = std::env::temp_dir().join(format!("usagii-profile-sweep-{}", std::process::id()));
    fs::create_dir(&path).unwrap();
    let base = Scratch(path);
    assert_eq!(sweep_orphaned_ephemeral_profiles(&base.0), 0);
    // A profile of this live process is never swept; an orphan's owning pid is gone.
    let live = resolve_preview_profile_dir(&base.0, "live", 1, true).unwrap();
    let orphan = live.with_file_name(format!("orphan-ephemeral-{}-1", u32::MAX - 3));
    let unmarked = resolve_preview_profile_dir(&base.0, "unmarked", 2, true).unwrap();
    fs::create_dir_all(&live).unwrap();
    fs::write(live.join(EPHEMERAL_PROFILE_SENTINEL), b"1").unwrap();
    let nested = unmarked.join("nested");
    fs::create_dir_all(&orphan).unwrap();
    fs::create_dir_all(&nested).unwrap();
    fs::write(orphan.join(EPHEMERAL_PROFILE_SENTINEL), b"1").unwrap();
    fs::write(nested.join(EPHEMERAL_PROFILE_SENTINEL), b"1").unwrap();
    let regular_file = orphan.with_file_name("not-a-profile");
    fs::write(&regular_file, b"keep").unwrap();

    assert_eq!(sweep_orphaned_ephemeral_profiles(&base.0), 1);
    assert!(!orphan.exists());
    assert!(live.join(EPHEMERAL_PROFILE_SENTINEL).is_file());
    assert!(nested.join(EPHEMERAL_PROFILE_SENTINEL).is_file());
    assert!(regular_file.is_file());
    assert_eq!(sweep_orphaned_ephemeral_profiles(&base.0), 0);
}
