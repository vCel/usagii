use super::{AccessibilityPlatform, UiaActionRequest, UiaActionResult, UiaSnapshot};

pub struct MacosAccessibilityStub;

impl AccessibilityPlatform for MacosAccessibilityStub {
    fn snapshot(&self, _window_id: Option<&str>) -> Result<UiaSnapshot, String> {
        Err("accessibility_platform_unsupported_on_os".to_string())
    }

    fn invoke(&self, _request: &UiaActionRequest) -> Result<UiaActionResult, String> {
        Err("accessibility_platform_unsupported_on_os".to_string())
    }
}
