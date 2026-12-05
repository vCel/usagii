//! Multi-process lifecycle, kill/reconnect and single-engine lock tests (R3, AC2, workflow gate).

use std::fs;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use usagii_lib::env_compat::env_with_legacy_fallback;
use usagii_lib::pipe::{PipeClient, PipeError};
use usagii_lib::protocol::{parse_envelope, PROTOCOL_VERSION};
use usagii_lib::supervisor::{
    resolve_bun_program, AttachedInfo, EngineSpawnConfig, Supervisor, SupervisorError,
};
use windows_sys::Win32::Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::System::Threading::{
    OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
};

fn unique_suffix(label: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    format!("{label}-{}-{nanos}", std::process::id())
}

struct Scratch(PathBuf);

impl Scratch {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!("usagii-supervisor-{tag}"));
        fs::create_dir(&path).expect("create private scratch directory");
        Self(path)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct EngineProcess(OwnedHandle);

impl EngineProcess {
    fn from_spawn(info: &AttachedInfo, pipe: &str) -> Self {
        assert!(!info.reattached, "must own the engine on the test pipe");
        assert_eq!(info.pipe_name, pipe);
        assert!(info.pid > 0);
        // SAFETY: A non-null OpenProcess result is a newly owned process handle.
        let handle = unsafe { OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, info.pid) };
        assert!(!handle.is_null(), "open the spawned engine process");
        Self(unsafe { OwnedHandle::from_raw_handle(handle) })
    }

    fn terminate(&self) {
        // SAFETY: Use the held handle so a recycled PID cannot change the kill target.
        unsafe {
            assert_ne!(TerminateProcess(self.0.as_raw_handle(), 1), 0);
            assert_eq!(
                WaitForSingleObject(self.0.as_raw_handle(), 5_000),
                WAIT_OBJECT_0
            );
        }
    }
}

impl Drop for EngineProcess {
    fn drop(&mut self) {
        // SAFETY: The process handle remains owned throughout cleanup.
        unsafe {
            let handle = self.0.as_raw_handle();
            if WaitForSingleObject(handle, 200) == WAIT_TIMEOUT {
                let _ = TerminateProcess(handle, 1);
                let _ = WaitForSingleObject(handle, 5_000);
            }
        }
    }
}

fn engine_spawn_config(profile: &Path) -> EngineSpawnConfig {
    let profile_args = [
        "--profile-db".to_owned(),
        profile.to_str().expect("profile path").to_owned(),
    ];
    if let Some(executable) =
        env_with_legacy_fallback("USAGII_TEST_ENGINE_EXE", |key| std::env::var_os(key))
    {
        let program = PathBuf::from(executable);
        assert!(
            program.is_absolute(),
            "test engine override must be absolute"
        );
        return EngineSpawnConfig {
            program,
            base_args: profile_args.into(),
            expected_build_stamp: None,
            resolve_error: None,
        };
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir.parent().expect("repo root").to_path_buf();
    let entry = repo_root
        .join("packages")
        .join("engine")
        .join("src")
        .join("main.ts");
    EngineSpawnConfig {
        program: test_bun_executable(),
        base_args: std::iter::once(entry.to_str().expect("source entry").to_owned())
            .chain(profile_args)
            .collect(),
        expected_build_stamp: None,
        resolve_error: None,
    }
}

fn test_bun_executable() -> PathBuf {
    if let Some(executable) =
        env_with_legacy_fallback("USAGII_TEST_BUN", |key| std::env::var_os(key))
    {
        return PathBuf::from(executable);
    }
    resolve_bun_program(|key| std::env::var_os(key), |path| path.is_file())
        .unwrap_or_else(|err| panic!("{err}; or set USAGII_TEST_BUN for tests"))
}

#[tokio::test]
async fn start_reattach_detach_and_quit_lifecycle() {
    let tag = unique_suffix("life");
    let scratch = Scratch::new(&tag);
    let pipe = format!(r"\\.\pipe\usagii-test-{tag}");
    let lock = format!(r"Local\usagii-test-{tag}");
    let cfg = engine_spawn_config(&scratch.0.join("profile.db"));

    let sup1 = Supervisor::new(pipe.clone(), lock.clone(), cfg.clone());
    let first = sup1.attach_or_start().await.expect("initial start");
    let _engine = EngineProcess::from_spawn(&first, &pipe);
    assert!(!first.reattached, "first launch must spawn a new engine");
    assert!(first.pid > 0);

    let sup2 = Supervisor::new(pipe.clone(), lock.clone(), cfg.clone());
    let second = sup2.attach_or_start().await.expect("reattach");
    assert!(second.reattached, "second supervisor must reattach");
    assert_eq!(second.pid, first.pid);

    sup1.detach().await;
    sup2.detach().await;

    let sup3 = Supervisor::new(pipe.clone(), lock.clone(), cfg);
    let third = sup3.attach_or_start().await.expect("reattach after detach");
    assert!(third.reattached);
    assert_eq!(third.pid, first.pid);

    sup3.quit_engine(2_000).await.expect("quit engine");
    assert!(
        PipeClient::connect(&pipe).is_err(),
        "pipe must be closed after quit_engine"
    );
}

#[tokio::test]
async fn legacy_engine_is_quit_and_replaced_before_reattach() {
    let tag = unique_suffix("stale");
    let scratch = Scratch::new(&tag);
    let pipe = format!(r"\\.\pipe\usagii-test-{tag}");
    let lock = format!(r"Local\usagii-test-{tag}");
    let script = scratch.0.join("mock-engine.js");
    fs::write(
        &script,
        r#"
import { createServer } from 'node:net';
const stamp = process.argv[2];
const pipe = process.argv[process.argv.indexOf('--pipe') + 1];
const server = createServer(socket => {
  let buffered = '';
  socket.setEncoding('utf8');
  socket.on('data', chunk => {
    buffered += chunk;
    let newline;
    while ((newline = buffered.indexOf('\n')) !== -1) {
      const { id, type } = JSON.parse(buffered.slice(0, newline));
      buffered = buffered.slice(newline + 1);
      if (type === 'hello') {
        const payload = { pid: process.pid, engineVersion: '0.1.0' };
        if (stamp !== 'legacy') payload.buildStamp = stamp;
        socket.write(JSON.stringify({ v: 1, id, type: 'hello.ack', payload }) + '\n');
      } else if (type === 'engine.quit') {
        socket.end();
        server.close();
        setTimeout(() => process.exit(0), 250);
      }
    }
  });
}).listen(pipe);
"#,
    )
    .expect("write mock engine");
    let config = |stamp: &str, expected_build_stamp| EngineSpawnConfig {
        program: test_bun_executable(),
        base_args: vec![script.to_str().unwrap().to_owned(), stamp.to_owned()],
        expected_build_stamp,
        resolve_error: None,
    };

    let old = Supervisor::new(pipe.clone(), lock.clone(), config("legacy", None));
    let first = old.attach_or_start().await.expect("start legacy engine");
    let legacy = EngineProcess::from_spawn(&first, &pipe);
    old.detach().await;

    let new = Supervisor::new(pipe.clone(), lock, config("new-build", Some("new-build")));
    let restarted = new.attach_or_start().await.expect("replace legacy engine");
    let _replacement = EngineProcess::from_spawn(&restarted, &pipe);
    assert_ne!(restarted.pid, first.pid);
    // SAFETY: The process handle remains owned by `legacy`.
    assert_eq!(
        unsafe { WaitForSingleObject(legacy.0.as_raw_handle(), 0) },
        WAIT_OBJECT_0
    );
    let attached = new.attach_or_start().await.expect("reattach to new build");
    assert!(attached.reattached);
    assert_eq!(attached.pid, restarted.pid);
    new.quit_engine(2_000).await.expect("cleanup quit");
}

#[tokio::test]
async fn per_user_lock_prevents_second_engine_instance() {
    let tag = unique_suffix("lock");
    let scratch = Scratch::new(&tag);
    let pipe = format!(r"\\.\pipe\usagii-test-{tag}");
    let lock = format!(r"Local\usagii-test-{tag}");
    let cfg = engine_spawn_config(&scratch.0.join("profile.db"));

    let sup = Supervisor::new(pipe.clone(), lock.clone(), cfg.clone());
    let first = sup.attach_or_start().await.expect("first engine");
    let _engine = EngineProcess::from_spawn(&first, &pipe);

    let mut cmd = Command::new(&cfg.program);
    cmd.args(&cfg.base_args)
        .args(["--pipe", &pipe, "--lock", &lock]);
    let mut competitor = cmd.spawn().expect("spawn competing engine");
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    let status = loop {
        if let Some(status) = competitor.try_wait().expect("read competing engine exit") {
            break status;
        }
        if std::time::Instant::now() >= deadline {
            let _ = competitor.kill();
            let _ = competitor.wait();
            panic!("competing engine did not exit");
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    };
    assert_eq!(
        status.code(),
        Some(42),
        "second engine must exit immediately with EXIT_ALREADY_RUNNING (42)"
    );

    let again = sup.attach_or_start().await.expect("still alive");
    assert_eq!(again.pid, first.pid);

    sup.quit_engine(2_000).await.expect("cleanup quit");
}

#[tokio::test]
async fn dead_pipe_after_crash_restarts_fresh_engine() {
    let tag = unique_suffix("crash");
    let scratch = Scratch::new(&tag);
    let pipe = format!(r"\\.\pipe\usagii-test-{tag}");
    let lock = format!(r"Local\usagii-test-{tag}");

    let cfg = engine_spawn_config(&scratch.0.join("profile.db"));
    let sup = Supervisor::new(pipe.clone(), lock, cfg);
    let first = sup.attach_or_start().await.expect("start first");
    let engine = EngineProcess::from_spawn(&first, &pipe);
    sup.detach().await;

    engine.terminate();

    let restarted = sup.attach_or_start().await.expect("restart after crash");
    let _replacement = EngineProcess::from_spawn(&restarted, &pipe);
    assert!(!restarted.reattached, "must start fresh engine after crash");
    assert_ne!(restarted.pid, first.pid);

    sup.quit_engine(2_000).await.expect("cleanup quit");
}

#[tokio::test]
async fn reconnect_event_fires_only_after_a_lost_connection() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    let tag = unique_suffix("reconnect");
    let scratch = Scratch::new(&tag);
    let pipe = format!(r"\\.\pipe\usagii-test-{tag}");
    let lock = format!(r"Local\usagii-test-{tag}");
    let script = scratch.0.join("mock-engine.js");
    fs::write(
        &script,
        r#"
import { createServer } from 'node:net';
const pipe = process.argv[process.argv.indexOf('--pipe') + 1];
createServer(socket => {
  let buffered = '';
  socket.setEncoding('utf8');
  socket.on('error', () => {});
  socket.on('data', chunk => {
    buffered += chunk;
    let newline;
    while ((newline = buffered.indexOf('\n')) !== -1) {
      const { id, type } = JSON.parse(buffered.slice(0, newline));
      buffered = buffered.slice(newline + 1);
      if (type === 'hello') {
        socket.write(JSON.stringify({ v: 1, id, type: 'hello.ack', payload: { pid: process.pid, engineVersion: '0.1.0' } }) + '\n');
      } else if (type === 'engine.status.get') {
        socket.write(JSON.stringify({ v: 1, id, type: 'engine.status', payload: {} }) + '\n');
      }
    }
  });
}).listen(pipe);
"#,
    )
    .expect("write mock engine");
    let cfg = EngineSpawnConfig {
        program: test_bun_executable(),
        base_args: vec![script.to_str().unwrap().to_owned()],
        expected_build_stamp: None,
        resolve_error: None,
    };
    let status = r#"{"v":1,"id":"st","type":"engine.status.get","payload":{}}"#;

    let sup = Supervisor::new(pipe.clone(), lock, cfg);
    let reconnects = Arc::new(AtomicUsize::new(0));
    let counter = reconnects.clone();
    sup.set_reconnect_sink(Arc::new(move || {
        counter.fetch_add(1, Ordering::SeqCst);
    }));

    let first = sup.attach_or_start().await.expect("first start");
    let engine = EngineProcess::from_spawn(&first, &pipe);
    sup.request_frame(status)
        .await
        .expect("status on first engine");
    assert_eq!(
        reconnects.load(Ordering::SeqCst),
        0,
        "first attach is not a reconnect"
    );

    sup.detach().await;
    sup.attach_or_start().await.expect("reattach after detach");
    assert_eq!(
        reconnects.load(Ordering::SeqCst),
        0,
        "a clean detach/reattach is not a reconnect"
    );

    engine.terminate();
    let stale = tokio::time::timeout(Duration::from_secs(5), sup.request_frame(status))
        .await
        .expect("stale pipe error deadline");
    assert!(stale.is_err(), "request on the dead pipe must fail");
    assert_eq!(reconnects.load(Ordering::SeqCst), 0);

    let restarted = sup.attach_or_start().await.expect("restart after loss");
    let _replacement = EngineProcess::from_spawn(&restarted, &pipe);
    assert_eq!(
        reconnects.load(Ordering::SeqCst),
        1,
        "restart after loss reconnects"
    );
    sup.request_frame(status)
        .await
        .expect("status on restarted engine");
    sup.attach_or_start()
        .await
        .expect("reattach to restarted engine");
    assert_eq!(
        reconnects.load(Ordering::SeqCst),
        1,
        "a reconnect is reported once"
    );
}

fn appearance_frame(id: &str, kind: &str, payload: Value) -> String {
    json!({"v": PROTOCOL_VERSION, "id": id, "type": kind, "payload": payload}).to_string()
}

async fn appearance_reply(sup: &Supervisor, request: &str, id: &str, kind: &str) -> Value {
    let raw = tokio::time::timeout(Duration::from_secs(5), sup.request_frame(request))
        .await
        .expect("appearance reply deadline")
        .expect("appearance relay");
    let reply = parse_envelope(&raw).expect("valid appearance envelope");
    assert_eq!(reply.id, id);
    assert_eq!(
        reply.kind, kind,
        "appearance reply payload: {}",
        reply.payload
    );
    reply.payload
}

#[tokio::test]
async fn appearance_dead_pipe_relay() {
    let tag = unique_suffix("appearance-relay");
    let scratch = Scratch::new(&tag);
    let profile = scratch.0.join("profile.db");
    let source = scratch.0.join("relay.jsonc");
    fs::write(
        &source,
        r##"// Private fixture
{
  "name": "Relay Dark",
  "type": "dark",
  "colors": { "editor.background": "#1E1E1E", "sideBar.background": "#252526" },
  "tokenColors": [{ "scope": "keyword.control", "settings": { "foreground": "#C586C0" } }],
}
"##,
    )
    .expect("write theme fixture");
    let pipe = format!(r"\\.\pipe\usagii-test-{tag}");
    let lock = format!(r"Local\usagii-test-{tag}");
    let sup = Supervisor::new(pipe.clone(), lock, engine_spawn_config(&profile));
    let first = sup.attach_or_start().await.expect("start first");
    let engine = EngineProcess::from_spawn(&first, &pipe);

    let import = appearance_frame(
        "import",
        "theme.import.file",
        json!({"sourceApp": "file", "sourcePath": source.to_str().expect("theme path")}),
    );
    let imported = appearance_reply(&sup, &import, "import", "theme.import.result").await;
    let theme = &imported["theme"];
    assert_eq!(theme["label"], "Relay Dark");
    assert_eq!(theme["slotKind"], "dark");
    assert_eq!(theme["sourceApp"], "file");
    assert_eq!(theme["tokens"]["--ura-bg-surface"], "#252526");
    assert_eq!(theme["tokenColors"][0]["scope"], "keyword.control");

    let settings = json!({
        "mode": "dark",
        "lightSlot": "usagii-warm-light",
        "darkSlot": theme["themeId"].as_str().expect("imported theme ID"),
        "reduceMotion": "on",
        "highContrast": "on",
        "reduceTransparency": true,
    });
    let update = appearance_frame(
        "select",
        "appearance.settings.update",
        json!({"settings": settings}),
    );
    let selected = appearance_reply(&sup, &update, "select", "appearance.state").await;
    assert_eq!(selected["themes"], json!([theme]));
    for (key, expected) in settings.as_object().expect("settings object") {
        assert_eq!(
            &selected["settings"][key], expected,
            "mismatch for settings.{key}"
        );
    }
    let get = appearance_frame("read", "appearance.state.get", json!({}));
    let saved = appearance_reply(&sup, &get, "read", "appearance.state").await;
    assert_eq!(saved, selected);
    assert!(profile.is_file(), "expected the explicit profile database");
    fs::remove_file(&source).expect("delete original theme");

    engine.terminate();
    let stale = tokio::time::timeout(Duration::from_secs(5), sup.request_frame(&get))
        .await
        .expect("stale pipe error deadline");
    assert!(matches!(
        stale,
        Err(SupervisorError::Pipe(PipeError::Closed | PipeError::Io(_)))
    ));

    let restarted = sup
        .attach_or_start()
        .await
        .expect("restart after pipe error");
    let _replacement = EngineProcess::from_spawn(&restarted, &pipe);
    assert_ne!(restarted.pid, first.pid);
    assert!(!restarted.engine_version.is_empty());
    assert!(!source.exists());
    assert_eq!(
        appearance_reply(&sup, &get, "read", "appearance.state").await,
        saved
    );
    sup.quit_engine(2_000).await.expect("cleanup quit");
}
