use crate::AppState;
use crate::harness::limits::RunLimits;

fn state() -> AppState {
    AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(std::env::temp_dir().join(format!(
            "ellmgate-improvement-defaults-{}",
            crate::id_mint::scratch_token()
        ))),
    }
}

#[tokio::test]
async fn an_ordinary_turn_is_left_unchanged() {
    let state = state();
    assert!(
        super::run_instead(&state, "/improve", "ses_improve", "build", ("/w", "/w"))
            .await
            .is_none()
    );
    assert_eq!(super::registry::limits("ses_improve"), RunLimits::default());
    assert_eq!(
        crate::lessons::block_for_turn(&state, "/improve", "sn_seam", "build"),
        None
    );
    assert_eq!(super::registry::label("ses_improve"), None);
}
