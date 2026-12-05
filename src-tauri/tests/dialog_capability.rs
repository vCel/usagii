//! Native picker grant and dialog plugin registration (R14).
//!
//! Reads the shipped capability files, manifest and builder source; no WebView or real dialog.

use std::fs;
use std::path::PathBuf;

use serde_json::Value;

const DIALOG_OPEN: &str = "dialog:allow-open";
const DIALOG_PLUGIN_INIT: &str = "tauri_plugin_dialog::init()";
const SINGLE_INSTANCE_INIT: &str = "tauri_plugin_single_instance::init";

fn read_repo_file(relative: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(relative);
    fs::read_to_string(&path).unwrap_or_else(|err| panic!("read {}: {err}", path.display()))
}

fn capability_files() -> Vec<(String, Value)> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("capabilities");
    let mut files: Vec<(String, Value)> = fs::read_dir(&dir)
        .unwrap_or_else(|err| panic!("read {}: {err}", dir.display()))
        .map(|entry| entry.expect("capability directory entry").path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .map(|path| {
            let raw = fs::read_to_string(&path).expect("read capability file");
            let value = serde_json::from_str(&raw).expect("capability file is JSON");
            (path.display().to_string(), value)
        })
        .collect();
    files.sort_by(|a, b| a.0.cmp(&b.0));
    files
}

fn default_capability() -> Value {
    serde_json::from_str(&read_repo_file("capabilities/default.json"))
        .expect("default capability is JSON")
}

fn window_labels(capability: &Value) -> Vec<String> {
    capability["windows"]
        .as_array()
        .expect("capability declares a windows array")
        .iter()
        .map(|label| {
            label
                .as_str()
                .expect("window label is a string")
                .to_string()
        })
        .collect()
}

fn webview_labels(capability: &Value) -> Vec<String> {
    capability
        .get("webviews")
        .and_then(|value| value.as_array())
        .map(|labels| {
            labels
                .iter()
                .map(|label| {
                    label
                        .as_str()
                        .expect("webview label is a string")
                        .to_string()
                })
                .collect()
        })
        .unwrap_or_default()
}

fn permission_ids(capability: &Value) -> Vec<String> {
    capability["permissions"]
        .as_array()
        .expect("capability declares a permissions array")
        .iter()
        .map(|entry| match entry {
            Value::String(id) => id.clone(),
            Value::Object(scoped) => scoped["identifier"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
            _ => String::new(),
        })
        .collect()
}

#[test]
fn every_capability_excludes_preview_and_wildcard() {
    for (file, capability) in capability_files() {
        for label in window_labels(&capability)
            .into_iter()
            .chain(webview_labels(&capability))
        {
            assert!(
                label != "preview" && label != "*",
                "{file} must not grant permissions to '{label}'"
            );
        }
    }
}

#[test]
fn native_open_is_granted_to_main_only() {
    let default = default_capability();
    assert_eq!(
        window_labels(&default),
        Vec::<String>::new(),
        "default capability must not grant permissions broadly to windows containing child webviews"
    );
    assert_eq!(
        webview_labels(&default),
        vec!["main"],
        "default capability must target exactly the main webview"
    );
    assert!(
        permission_ids(&default).iter().any(|id| id == DIALOG_OPEN),
        "default capability must grant {DIALOG_OPEN} to main"
    );
    for (file, capability) in capability_files() {
        if permission_ids(&capability)
            .iter()
            .any(|id| id == DIALOG_OPEN)
        {
            assert_eq!(
                window_labels(&capability),
                Vec::<String>::new(),
                "{file} must not grant {DIALOG_OPEN} to an entire window"
            );
            assert_eq!(
                webview_labels(&capability),
                vec!["main"],
                "{file} grants {DIALOG_OPEN} to a webview other than main"
            );
        }
    }
}

#[test]
fn no_other_dialog_filesystem_or_wildcard_permission_is_granted() {
    for (file, capability) in capability_files() {
        for id in permission_ids(&capability) {
            assert!(!id.contains('*'), "{file} grants wildcard permission {id}");
            assert!(
                id == DIALOG_OPEN || !id.starts_with("dialog:"),
                "{file} grants {id}; only {DIALOG_OPEN} is allowed among dialog permissions"
            );
            assert!(
                !id.starts_with("fs:"),
                "{file} grants filesystem permission {id}"
            );
        }
    }
}

#[test]
fn existing_main_grants_remain() {
    let ids = permission_ids(&default_capability());
    for required in ["core:default", "global-shortcut:allow-register"] {
        assert!(
            ids.iter().any(|id| id == required),
            "default capability lost {required}"
        );
    }
}

#[test]
fn dialog_plugin_is_a_manifest_dependency() {
    let manifest = read_repo_file("Cargo.toml");
    let mut in_dependencies = false;
    let declared = manifest.lines().any(|line| {
        let line = line.trim();
        if line.starts_with('[') {
            in_dependencies = line == "[dependencies]";
            return false;
        }
        in_dependencies && line.starts_with("tauri-plugin-dialog")
    });
    assert!(
        declared,
        "Cargo.toml [dependencies] must declare tauri-plugin-dialog"
    );
}

#[test]
fn dialog_plugin_is_registered_after_single_instance() {
    let source = read_repo_file("src/lib.rs");
    let single_instance = source
        .find(SINGLE_INSTANCE_INIT)
        .expect("single-instance plugin is registered");
    let dialog = source
        .find(DIALOG_PLUGIN_INIT)
        .unwrap_or_else(|| panic!("lib.rs must register {DIALOG_PLUGIN_INIT}"));
    assert!(
        dialog > single_instance,
        "{DIALOG_PLUGIN_INIT} must be registered after {SINGLE_INSTANCE_INIT}"
    );
}
