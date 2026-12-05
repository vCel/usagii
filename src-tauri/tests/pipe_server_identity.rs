//! The desktop never writes to a pipe whose server runs as another Windows account.

#![cfg(windows)]

use std::os::windows::io::AsRawHandle;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{ClientOptions, ServerOptions};
use usagii_lib::pipe::PipeClient;
use usagii_lib::user::{current_user_sid, is_same_user, verify_pipe_server_is_current_user};

fn unique_pipe(tag: &str) -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    format!(
        r"\\.\pipe\usagii-identity-test-{tag}-{}-{nanos}",
        std::process::id()
    )
}

#[tokio::test]
async fn same_user_server_is_accepted_and_frames_flow() {
    let name = unique_pipe("ok");
    let server = ServerOptions::new()
        .first_pipe_instance(true)
        .create(&name)
        .expect("server");
    let accept = tokio::spawn(async move {
        server.connect().await.expect("accept");
        let mut reader = BufReader::new(server);
        let mut line = String::new();
        reader.read_line(&mut line).await.expect("read");
        reader
            .get_mut()
            .write_all(line.as_bytes())
            .await
            .expect("echo");
        line
    });

    let mut client = PipeClient::connect(&name).expect("same-user server must be trusted");
    client
        .send_line(r#"{"v":1,"id":"h1","type":"hello","payload":{"client":"shell"}}"#)
        .await
        .expect("send");
    let (echo, env) = client.read_line().await.expect("read").expect("line");
    assert_eq!(env.kind, "hello");
    assert!(echo.contains("\"h1\""));
    assert!(accept.await.expect("join").contains("hello"));
}

#[tokio::test]
async fn raw_handle_verification_matches_the_current_user() {
    let name = unique_pipe("raw");
    let server = ServerOptions::new()
        .first_pipe_instance(true)
        .create(&name)
        .expect("server");
    let client = ClientOptions::new().open(&name).expect("client");
    verify_pipe_server_is_current_user(client.as_raw_handle()).expect("same user");
    drop(server);
}

#[test]
fn a_different_server_sid_is_never_trusted() {
    let me = current_user_sid().expect("sid");
    assert!(is_same_user(&me, &me));
    assert!(
        !is_same_user("S-1-5-18", &me),
        "LocalSystem-owned server is not the user"
    );
    assert!(!is_same_user("S-1-5-21-0-0-0-500", &me));
}
