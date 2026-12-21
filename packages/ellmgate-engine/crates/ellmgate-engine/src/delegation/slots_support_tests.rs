use super::*;

pub(crate) fn admit_for_tests(root: &str, session_id: Option<&str>) -> Result<Admission, Refusal> {
    admit(Admitting {
        root,
        session_id,
        parent_session_id: root,
        limits: RunLimits::default(),
    })
}

pub(crate) async fn occupy(root: &str, session_id: &str) -> Slot {
    let admitted = admit_for_tests(root, Some(session_id))
        .unwrap_or_else(|refusal| panic!("{session_id} was not admitted: {refusal:?}"));
    admitted
        .start()
        .await
        .unwrap_or_else(|_| panic!("{session_id} was stopped"))
}

pub(crate) fn running(root: &str) -> usize {
    pools().get(root).map_or(0, |pool| pool.running)
}

pub(crate) fn waiting(root: &str) -> usize {
    pools().get(root).map_or(0, |pool| pool.waiting.len())
}

pub(crate) fn tracked(root: &str) -> bool {
    pools().contains_key(root)
}
