use crate::routes::sse_frame::Event;

use super::responses_types::{
    EmptyList, OutputItem, ResponseError, ResponsesStreamEvent, SequencedEvent, StreamPart,
};
use super::{ResponseRender, ResponseStatus, ResponsesSseMeta, WireUsage, response_object};

fn responses_sse(meta: &ResponsesSseMeta, event: ResponsesStreamEvent) -> Event {
    let sequenced = SequencedEvent {
        event: &event,
        sequence_number: meta.next_sequence(),
    };
    Event::named_json(event.name(), &sequenced)
}

pub fn responses_sse_created(meta: &ResponsesSseMeta) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::Created {
            response: Box::new(response_object(meta, ResponseRender::in_progress())),
        },
    )
}

pub fn responses_sse_in_progress(meta: &ResponsesSseMeta) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::InProgress {
            response: Box::new(response_object(meta, ResponseRender::in_progress())),
        },
    )
}

pub fn responses_sse_message_added(
    meta: &ResponsesSseMeta,
    item_id: &str,
    output_index: u32,
) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::OutputItemAdded {
            output_index,
            item: OutputItem::Message {
                id: item_id.to_string(),
                role: "assistant",
                status: "in_progress",
                content: Vec::new(),
            },
        },
    )
}

pub fn responses_sse_text_part_added(
    meta: &ResponsesSseMeta,
    item_id: &str,
    output_index: u32,
) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::ContentPartAdded {
            item_id: item_id.to_string(),
            output_index,
            content_index: 0,
            part: StreamPart::Text(super::output_text_part("")),
        },
    )
}

pub fn responses_sse_text_delta(
    meta: &ResponsesSseMeta,
    item_id: &str,
    output_index: u32,
    delta: &str,
) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::OutputTextDelta {
            item_id: item_id.to_string(),
            output_index,
            content_index: 0,
            delta: delta.to_string(),
            logprobs: EmptyList,
        },
    )
}

pub fn responses_sse_text_done(
    meta: &ResponsesSseMeta,
    item_id: &str,
    output_index: u32,
    text: &str,
) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::OutputTextDone {
            item_id: item_id.to_string(),
            output_index,
            content_index: 0,
            text: text.to_string(),
            logprobs: EmptyList,
        },
    )
}

pub fn responses_sse_text_part_done(
    meta: &ResponsesSseMeta,
    item_id: &str,
    output_index: u32,
    text: &str,
) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::ContentPartDone {
            item_id: item_id.to_string(),
            output_index,
            content_index: 0,
            part: StreamPart::Text(super::output_text_part(text)),
        },
    )
}

pub fn responses_sse_function_added(
    meta: &ResponsesSseMeta,
    item_id: &str,
    output_index: u32,
    call_id: &str,
    name: &str,
) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::OutputItemAdded {
            output_index,
            item: super::function_call_item(item_id, call_id, name, "", "in_progress"),
        },
    )
}

pub fn responses_sse_function_delta(
    meta: &ResponsesSseMeta,
    item_id: &str,
    output_index: u32,
    delta: &str,
) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::FunctionCallArgumentsDelta {
            item_id: item_id.to_string(),
            output_index,
            delta: delta.to_string(),
        },
    )
}

pub fn responses_sse_function_done(
    meta: &ResponsesSseMeta,
    item_id: &str,
    output_index: u32,
    name: &str,
    arguments: &str,
) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::FunctionCallArgumentsDone {
            item_id: item_id.to_string(),
            output_index,
            name: name.to_string(),
            arguments: arguments.to_string(),
        },
    )
}

pub fn responses_sse_item_done(
    meta: &ResponsesSseMeta,
    item: OutputItem,
    output_index: u32,
) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::OutputItemDone { output_index, item },
    )
}

pub fn responses_sse_completed(
    meta: &ResponsesSseMeta,
    status: ResponseStatus,
    output: Vec<OutputItem>,
    usage: &WireUsage,
) -> Event {
    let response = Box::new(response_object(
        meta,
        ResponseRender {
            status,
            output,
            usage: Some(usage),
            error: None,
        },
    ));
    let event = match status {
        ResponseStatus::Incomplete(_) => ResponsesStreamEvent::Incomplete { response },
        _ => ResponsesStreamEvent::Completed { response },
    };
    responses_sse(meta, event)
}

pub fn responses_sse_error(meta: &ResponsesSseMeta, code: &str, message: &str) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::Error {
            code: code.to_string(),
            message: message.to_string(),
            param: None,
        },
    )
}

pub fn responses_sse_failed(meta: &ResponsesSseMeta, code: &str, message: &str) -> Event {
    responses_sse(
        meta,
        ResponsesStreamEvent::Failed {
            response: Box::new(response_object(
                meta,
                ResponseRender::failed(ResponseError {
                    code: code.to_string(),
                    message: message.to_string(),
                }),
            )),
        },
    )
}
