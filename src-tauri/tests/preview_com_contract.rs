//! S11.2 (RED contract): injectable WebView2 backend port; no real WebView2 needed.

use usagii_lib::preview_com::{
    call_preview_com, FakePreviewCom, PermissionKind, PreviewComCommand,
};

fn fake() -> FakePreviewCom {
    FakePreviewCom::new()
}

#[test]
fn history_commands_delegate_to_port_without_webview2() {
    let port = fake();
    assert!(call_preview_com(&port, "preview-0", PreviewComCommand::CanGoBack).is_ok());
    assert!(call_preview_com(&port, "preview-0", PreviewComCommand::CanGoForward).is_ok());
    assert!(call_preview_com(&port, "preview-0", PreviewComCommand::GoBack).is_ok());
    assert!(call_preview_com(&port, "preview-0", PreviewComCommand::GoForward).is_ok());
    assert!(call_preview_com(&port, "preview-0", PreviewComCommand::Reload).is_ok());
    assert!(call_preview_com(&port, "preview-0", PreviewComCommand::Stop).is_ok());
    assert_eq!(
        port.calls(),
        vec![
            "can_go_back",
            "can_go_forward",
            "go_back",
            "go_forward",
            "reload",
            "stop"
        ]
    );
}

#[test]
fn tool_commands_delegate_and_feature_detection_fails_soft() {
    let port = fake();
    port.set_supported(false);
    assert_eq!(
        call_preview_com(
            &port,
            "preview-1",
            PreviewComCommand::Find("needle".to_string())
        ),
        Err("unsupported".to_string())
    );
    port.set_supported(true);
    assert!(call_preview_com(
        &port,
        "preview-1",
        PreviewComCommand::Find("needle".to_string())
    )
    .is_ok());
    assert!(call_preview_com(&port, "preview-1", PreviewComCommand::Favicon).is_ok());
    assert!(call_preview_com(&port, "preview-1", PreviewComCommand::ClearData).is_ok());
    assert!(call_preview_com(
        &port,
        "preview-1",
        PreviewComCommand::Theme("dark".to_string())
    )
    .is_ok());
    assert!(call_preview_com(&port, "preview-1", PreviewComCommand::Zoom(1.25)).is_ok());
}

#[test]
fn new_window_and_permission_are_routed_by_code_only() {
    let port = fake();
    let response = call_preview_com(
        &port,
        "preview-2",
        PreviewComCommand::NewWindowRequested("https://example.com/popup".to_string()),
    )
    .expect("new window request");
    assert_eq!(response, "new_tab");
    assert_eq!(
        call_preview_com(
            &port,
            "preview-2",
            PreviewComCommand::Permission(PermissionKind::Camera)
        ),
        Ok("deny".to_string())
    );
    assert_eq!(
        call_preview_com(
            &port,
            "preview-2",
            PreviewComCommand::Permission(PermissionKind::Unknown)
        ),
        Ok("deny".to_string())
    );
}

#[test]
fn invalid_label_is_rejected_before_port_call() {
    let port = fake();
    for bad in ["main", "preview", "preview.x", "*"] {
        assert_eq!(
            call_preview_com(&port, bad, PreviewComCommand::Reload),
            Err("forbidden_target".to_string())
        );
    }
    assert!(port.calls().is_empty(), "no COM call for a forbidden label");
}
