use super::*;

impl ResponsesStreamState {
    pub(super) fn new(meta: compat::ResponsesSseMeta) -> Self {
        Self {
            meta,
            message: None,
            emitted_text: String::new(),
            functions: HashMap::new(),
            next_output_index: 0,
        }
    }

    pub(super) fn initial_events(&self) -> [Event; 2] {
        [
            compat::responses_sse_created(&self.meta),
            compat::responses_sse_in_progress(&self.meta),
        ]
    }

    pub(super) fn text_delta_events(&mut self, delta: &str) -> Vec<Event> {
        let opening = match &self.message {
            Some(_) => Vec::new(),
            None => {
                let item = ResponsesMessageItem {
                    item_id: format!("msg_{}", Uuid::now_v7()),
                    output_index: self.next_output_index,
                };
                self.next_output_index += 1;
                let events = vec![
                    compat::responses_sse_message_added(
                        &self.meta,
                        &item.item_id,
                        item.output_index,
                    ),
                    compat::responses_sse_text_part_added(
                        &self.meta,
                        &item.item_id,
                        item.output_index,
                    ),
                ];
                self.message = Some(item);
                events
            }
        };
        self.emitted_text.push_str(delta);
        let delta_event = self.message.as_ref().map(|item| {
            compat::responses_sse_text_delta(&self.meta, &item.item_id, item.output_index, delta)
        });
        opening.into_iter().chain(delta_event).collect()
    }

    fn function_entry(&mut self, key: &str, name: Option<&str>) -> &mut ResponsesFunctionItem {
        let next = self.next_output_index;
        let mut inserted = false;
        let item = self.functions.entry(key.to_string()).or_insert_with(|| {
            inserted = true;
            ResponsesFunctionItem {
                item_id: format!("fc_{}", Uuid::now_v7()),
                call_id: key.to_string(),
                output_index: next,
                name: String::new(),
                arguments: String::new(),
                announced: false,
            }
        });
        if inserted {
            self.next_output_index += 1;
        }
        if item.name.is_empty() {
            item.name = name.unwrap_or_default().to_string();
        }
        item
    }

    pub(super) fn function_delta_events(
        &mut self,
        index: u32,
        id: Option<&str>,
        name: Option<&str>,
        arguments_delta: Option<&str>,
    ) -> Vec<Event> {
        let key = id
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("index_{index}"));
        let meta = self.meta.clone();
        let item = self.function_entry(&key, name);
        let announce = (!item.announced).then(|| {
            compat::responses_sse_function_added(
                &meta,
                &item.item_id,
                item.output_index,
                &item.call_id,
                &item.name,
            )
        });
        item.announced = true;
        let delta = arguments_delta
            .filter(|delta| !delta.is_empty())
            .map(|delta| {
                item.arguments.push_str(delta);
                compat::responses_sse_function_delta(&meta, &item.item_id, item.output_index, delta)
            });
        announce.into_iter().chain(delta).collect()
    }

    pub(super) fn function_done_events(
        &mut self,
        call_id: &str,
        name: &str,
        arguments: &str,
    ) -> Vec<Event> {
        let meta = self.meta.clone();
        let item = self.function_entry(call_id, Some(name));
        let announce = (!item.announced).then(|| {
            compat::responses_sse_function_added(
                &meta,
                &item.item_id,
                item.output_index,
                call_id,
                &item.name,
            )
        });
        item.announced = true;
        item.call_id = call_id.to_string();
        item.arguments = arguments.to_string();
        let done = [
            compat::responses_sse_function_done(
                &meta,
                &item.item_id,
                item.output_index,
                &item.name,
                &item.arguments,
            ),
            compat::responses_sse_item_done(
                &meta,
                compat::function_call_item(
                    &item.item_id,
                    call_id,
                    &item.name,
                    &item.arguments,
                    "completed",
                ),
                item.output_index,
            ),
        ];
        announce.into_iter().chain(done).collect()
    }

    fn output_items(&self, status: compat::ResponseStatus) -> Vec<compat::OutputItem> {
        let message = self.message.as_ref().map(|item| {
            (
                item.output_index,
                compat::message_item(&item.item_id, &self.emitted_text, status.item_status()),
            )
        });
        let functions = self.functions.values().map(|item| {
            (
                item.output_index,
                compat::function_call_item(
                    &item.item_id,
                    &item.call_id,
                    &item.name,
                    &item.arguments,
                    "completed",
                ),
            )
        });
        let mut indexed = message.into_iter().chain(functions).collect::<Vec<_>>();
        indexed.sort_by_key(|(output_index, _)| *output_index);
        indexed.into_iter().map(|(_, item)| item).collect()
    }

    pub(super) fn done_events(
        &mut self,
        finish_reason: &str,
        usage: &compat::WireUsage,
    ) -> Vec<Event> {
        let status = compat::ResponseStatus::for_finish(finish_reason, !self.functions.is_empty());
        let message_done = self.message.as_ref().map(|item| {
            [
                compat::responses_sse_text_done(
                    &self.meta,
                    &item.item_id,
                    item.output_index,
                    &self.emitted_text,
                ),
                compat::responses_sse_text_part_done(
                    &self.meta,
                    &item.item_id,
                    item.output_index,
                    &self.emitted_text,
                ),
                compat::responses_sse_item_done(
                    &self.meta,
                    compat::message_item(&item.item_id, &self.emitted_text, status.item_status()),
                    item.output_index,
                ),
            ]
        });
        let completed =
            compat::responses_sse_completed(&self.meta, status, self.output_items(status), usage);
        message_done
            .into_iter()
            .flatten()
            .chain([completed])
            .collect()
    }

    pub(super) fn error_events(&self, message: &str) -> [Event; 2] {
        [
            compat::responses_sse_error(&self.meta, "server_error", message),
            compat::responses_sse_failed(&self.meta, "server_error", message),
        ]
    }

    pub(super) fn overflow_events(&self) -> [Event; 2] {
        [
            compat::responses_sse_error(
                &self.meta,
                crate::error::CONTEXT_OVERFLOW_CODE,
                crate::error::CONTEXT_OVERFLOW_MESSAGE,
            ),
            compat::responses_sse_failed(
                &self.meta,
                crate::error::CONTEXT_OVERFLOW_CODE,
                crate::error::CONTEXT_OVERFLOW_MESSAGE,
            ),
        ]
    }
}
