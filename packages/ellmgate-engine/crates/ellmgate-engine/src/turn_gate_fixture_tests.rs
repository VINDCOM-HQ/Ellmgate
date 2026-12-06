use axum::http::{HeaderMap, HeaderValue};
use serde_json::json;

use crate::AppState;

pub(crate) struct ManagedFixture {
    pub(crate) root: std::path::PathBuf,
    _managed: crate::enrollment::console::ManagedDirScope,
    developer_override:
        std::cell::RefCell<Option<crate::config::developer_override_scope::DeveloperOverrideScope>>,
    _lock: std::sync::MutexGuard<'static, ()>,
}

impl ManagedFixture {
    pub(crate) fn new(label: &str, enrolled: bool) -> Self {
        let lock = crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let root = std::env::temp_dir().join(format!(
            "ellmgate-turn-gate-{label}-{}-{}",
            std::process::id(),
            crate::clock::now_ms()
        ));
        let managed = root.join("managed");
        std::fs::create_dir_all(&managed).expect("managed dir");
        std::fs::create_dir_all(root.join("project")).expect("project dir");
        std::fs::write(
            managed.join("ellmgate.json"),
            json!({
                "provider": {
                    "gateway": { "models": { "sonnet": {}, "haiku": {} } }
                }
            })
            .to_string(),
        )
        .expect("managed config");
        if enrolled {
            std::fs::write(
                managed.join(".enrollment-config"),
                r#"{"adminConsoleUrl":"http://127.0.0.1:9"}"#,
            )
            .expect("enrolment config");
        }
        let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&managed);
        Self {
            root,
            _managed: managed_scope,
            developer_override: std::cell::RefCell::new(None),
            _lock: lock,
        }
    }

    pub(crate) fn developer_override(&self, content: &str) {
        drop(self.developer_override.borrow_mut().take());
        let scope = crate::config::developer_override_scope::DeveloperOverrideScope::enter(content);
        self.developer_override.replace(Some(scope));
    }

    pub(crate) fn state(&self) -> AppState {
        AppState {
            client: reqwest::Client::new(),
            storage: crate::storage::Storage::at(self.root.join("storage")),
        }
    }

    pub(crate) fn headers(&self) -> HeaderMap {
        let mut headers = HeaderMap::new();
        let project = self.root.join("project");
        headers.insert(
            "x-ellmgate-workspace",
            HeaderValue::from_str(&crate::api_v1::workspace_header::encode(
                &project.to_string_lossy(),
            ))
            .expect("header"),
        );
        headers
    }
}

impl Drop for ManagedFixture {
    fn drop(&mut self) {
        drop(self.developer_override.borrow_mut().take());
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
