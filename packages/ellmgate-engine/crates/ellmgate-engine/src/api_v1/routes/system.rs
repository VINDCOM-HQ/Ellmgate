use axum::extract::State;
use ellmgate_engine_api::ModelRef;
use ellmgate_engine_api::device_report::DeviceReport;
use ellmgate_engine_api::settings::{
    CompactionSettings, DiagnosticPaths, EffectiveSettings, RuntimeInfo, SystemDiagnostics,
};
use ellmgate_engine_api::version::{
    EngineVersionInfo, HealthStatus, StorageHealth, StorageState, SystemHealth,
};
use serde_json::Value;

use crate::AppState;
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::Workspace;
use crate::api_v1::map::fields::typed;
use crate::store::RepoError;

pub(crate) fn storage_state(state: &AppState) -> StorageState {
    match state.storage.repository() {
        Ok(_) => StorageState::Ready,
        Err(RepoError::Locked) => StorageState::Locked,
        Err(_) => StorageState::Fault,
    }
}

pub(crate) async fn get_system_health(State(state): State<AppState>) -> Body<SystemHealth> {
    data_body(SystemHealth {
        status: HealthStatus::Ok,
        storage: StorageHealth {
            state: storage_state(&state),
        },
    })
}

pub(crate) async fn get_system_version() -> Body<EngineVersionInfo> {
    data_body(crate::api_v1::version_info())
}

fn platform() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    }
}

fn arch() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        other => other,
    }
}

fn lossy(path: &std::path::Path) -> String {
    path.to_string_lossy().into_owned()
}

pub(crate) async fn get_system_diagnostics() -> Body<SystemDiagnostics> {
    let data = crate::storage::data_dir();
    data_body(SystemDiagnostics {
        engine_version: crate::config::version(),
        log_level: crate::managed_log_level::in_effect(),
        paths: DiagnosticPaths {
            home_path: crate::config::home(),
            data_path: lossy(&data),
            config_path: lossy(&crate::config::config_dir()),
            state_path: lossy(&crate::config::state_dir()),
            cache_path: lossy(&crate::config_get::cache_dir()),
            log_path: crate::config::active_log_dir()
                .map(|dir| lossy(&dir))
                .unwrap_or_default(),
        },
        runtime: RuntimeInfo {
            platform: platform().to_string(),
            arch: arch().to_string(),
            pid: u64::from(std::process::id()),
        },
    })
}

pub(crate) async fn list_device_reports() -> Body<Vec<DeviceReport>> {
    data_body(crate::device_report_seam::hooks().reports())
}

fn default_model(config: &Value) -> Option<ModelRef> {
    let (provider_id, model_id) = config.get("model")?.as_str()?.split_once('/')?;
    (!provider_id.is_empty() && !model_id.is_empty()).then(|| ModelRef {
        provider_id: provider_id.to_string(),
        model_id: model_id.to_string(),
    })
}

pub(crate) fn effective_settings(config: &Value) -> EffectiveSettings {
    EffectiveSettings {
        default_model: default_model(config),
        compaction: CompactionSettings {
            auto_disabled_by_organisation: config
                .get("enterprise")
                .and_then(|enterprise| {
                    enterprise
                        .get(crate::config_get::COMPACTION_AUTO_DISABLED_BY_ORGANISATION_FIELD)
                })
                .and_then(Value::as_bool)
                .unwrap_or(false),
        },
        session_exports: typed(config, "sessionExports"),
        effort_policy: typed(config, crate::agent_controls::EFFORT_POLICY_KEY),
        logging: crate::managed_log_level::effective(config),
        execution: crate::elevated_execution::status(),
    }
}

pub(crate) async fn get_effective_settings(workspace: Workspace) -> Body<EffectiveSettings> {
    let config = crate::config_get::config_get(workspace.as_str());
    data_body(effective_settings(&config))
}

#[cfg(test)]
#[path = "system_tests.rs"]
mod tests;
