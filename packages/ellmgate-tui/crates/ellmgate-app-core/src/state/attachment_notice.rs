use ellmgate_engine_api::event_data::SessionAttachmentsOmittedEvent;

pub(super) fn attachment_notice(event: &SessionAttachmentsOmittedEvent) -> Option<String> {
    match event.omitted_count {
        0 => None,
        1 => Some(String::from(
            "1 file attached earlier in this session was left out of the request because it is over the attachment limits or can no longer be sent.",
        )),
        count => Some(format!(
            "{count} files attached earlier in this session were left out of the request because they are over the attachment limits or can no longer be sent."
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(omitted_count: u64) -> SessionAttachmentsOmittedEvent {
        SessionAttachmentsOmittedEvent {
            session_id: String::from("sn_1"),
            omitted_count,
        }
    }

    #[test]
    fn the_notice_counts_the_files_left_out() {
        assert_eq!(attachment_notice(&event(0)), None);
        assert!(
            attachment_notice(&event(1))
                .is_some_and(|notice| notice.starts_with("1 file attached earlier"))
        );
        assert!(
            attachment_notice(&event(3))
                .is_some_and(|notice| notice.starts_with("3 files attached earlier"))
        );
    }
}
