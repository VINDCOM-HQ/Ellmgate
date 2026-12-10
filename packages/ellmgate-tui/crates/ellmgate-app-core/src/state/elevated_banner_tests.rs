use ellmgate_engine_api::block::RefusalClass;
use ellmgate_engine_api::settings::{
    CompactionSettings, EffectiveSettings, ElevatedExecutionMode, ExecutionStatus, PrivilegeKind,
};

use super::*;

fn settings(elevated: bool, effective: ElevatedExecutionMode) -> AppEvent {
    AppEvent::EngineConfig(EffectiveSettings {
        default_model: None,
        compaction: CompactionSettings::default(),
        session_exports: None,
        effort_policy: None,
        logging: None,
        execution: ExecutionStatus {
            elevated,
            kinds: if elevated {
                vec![PrivilegeKind::Administrators]
            } else {
                Vec::new()
            },
            effective,
        },
    })
}

#[test]
fn there_is_no_banner_before_the_engine_reports_its_settings() {
    let app = AppState::new();
    assert_eq!(app.elevated_banner(), None);
}

#[test]
fn there_is_no_banner_when_the_engine_is_not_elevated() {
    let mut app = AppState::new();
    for mode in [
        ElevatedExecutionMode::Refuse,
        ElevatedExecutionMode::Approve,
        ElevatedExecutionMode::Allow,
    ] {
        app.apply(settings(false, mode));
        assert_eq!(app.elevated_banner(), None);
    }
}

#[test]
fn an_elevated_engine_the_organisation_refuses_shows_a_warning_to_restart_normally() {
    let mut app = AppState::new();
    app.apply(settings(true, ElevatedExecutionMode::Refuse));
    let banner = app.elevated_banner().expect("banner");
    assert_eq!(banner.title, "Running with administrator rights");
    assert_eq!(banner.tone, BannerTone::Warning);
    assert_eq!(
        banner.body,
        "Ellmgate is running with administrator rights, so your organisation has turned off commands and local files. Close Ellmgate and start it as a normal user. If this machine must run elevated, ask your administrator to allow it for this device."
    );
}

#[test]
fn allow_with_approval_says_every_tool_call_asks_first() {
    let mut app = AppState::new();
    app.apply(settings(true, ElevatedExecutionMode::Approve));
    let banner = app.elevated_banner().expect("banner");
    assert_eq!(banner.tone, BannerTone::Calm);
    assert_eq!(
        banner.body,
        "Ellmgate is running with administrator rights. Your organisation allows commands and local files with approval, so every tool call asks you first."
    );
}

#[test]
fn allow_says_tools_run_with_those_rights() {
    let mut app = AppState::new();
    app.apply(settings(true, ElevatedExecutionMode::Allow));
    let banner = app.elevated_banner().expect("banner");
    assert_eq!(banner.tone, BannerTone::Calm);
    assert_eq!(
        banner.body,
        "Ellmgate is running with administrator rights. Your organisation allows commands and local files to run with those rights."
    );
}

#[test]
fn a_settings_refresh_replaces_the_banner() {
    let mut app = AppState::new();
    app.apply(settings(true, ElevatedExecutionMode::Refuse));
    app.apply(settings(true, ElevatedExecutionMode::Allow));
    assert_eq!(
        app.elevated_banner().map(|banner| banner.tone),
        Some(BannerTone::Calm)
    );
    app.apply(settings(false, ElevatedExecutionMode::Allow));
    assert_eq!(app.elevated_banner(), None);
}

#[test]
fn retry_is_withheld_for_an_elevated_refusal_while_the_engine_still_refuses() {
    let mut app = AppState::new();
    assert!(
        !app.retry_offered(Some(RefusalClass::ElevatedExecution)),
        "unknown status counts as refusing"
    );
    app.apply(settings(true, ElevatedExecutionMode::Refuse));
    assert!(!app.retry_offered(Some(RefusalClass::ElevatedExecution)));
    assert!(app.retry_offered(Some(RefusalClass::FileDelete)));
    assert!(app.retry_offered(None));
    app.apply(settings(true, ElevatedExecutionMode::Approve));
    assert!(app.retry_offered(Some(RefusalClass::ElevatedExecution)));
    app.apply(settings(false, ElevatedExecutionMode::Refuse));
    assert!(app.retry_offered(Some(RefusalClass::ElevatedExecution)));
}

#[test]
fn no_banner_text_uses_an_em_or_en_dash() {
    for text in [
        ELEVATED_BANNER_TITLE,
        ELEVATED_REFUSE_TEXT,
        ELEVATED_APPROVE_TEXT,
        ELEVATED_ALLOW_TEXT,
    ] {
        assert!(
            !text.contains('\u{2014}') && !text.contains('\u{2013}'),
            "{text}"
        );
    }
}
