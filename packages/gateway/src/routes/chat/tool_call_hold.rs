use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ToolCallDeltaFrame {
    pub index: u32,
    pub id: Option<String>,
    pub name: Option<String>,
    pub arguments_delta: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SlotState {
    AwaitingName,
    PassThrough,
    AwaitingAdvisor,
}

#[derive(Debug)]
struct Slot {
    id: Option<String>,
    name: Option<String>,
    state: SlotState,
    pending: Vec<ToolCallDeltaFrame>,
}

#[derive(Debug, Default)]
pub(crate) struct ToolCallHold {
    slots: BTreeMap<u32, Slot>,
}

impl ToolCallHold {
    pub(crate) fn observe<F>(
        &mut self,
        frame: ToolCallDeltaFrame,
        is_high_risk: F,
    ) -> Vec<ToolCallDeltaFrame>
    where
        F: FnOnce(&str) -> bool,
    {
        let slot = self.slots.entry(frame.index).or_insert_with(|| Slot {
            id: None,
            name: None,
            state: SlotState::AwaitingName,
            pending: Vec::new(),
        });
        if let Some(id) = frame.id.as_ref().filter(|id| !id.is_empty()) {
            slot.id = Some(id.clone());
        }
        if let Some(name) = frame.name.as_ref().filter(|name| !name.is_empty()) {
            slot.name = Some(name.clone());
        }
        match slot.state {
            SlotState::PassThrough => vec![frame],
            SlotState::AwaitingAdvisor => {
                slot.pending.push(frame);
                Vec::new()
            }
            SlotState::AwaitingName => {
                slot.pending.push(frame);
                match slot.name.as_deref() {
                    Some(name) if is_high_risk(name) => {
                        slot.state = SlotState::AwaitingAdvisor;
                        Vec::new()
                    }
                    Some(_) => {
                        slot.state = SlotState::PassThrough;
                        std::mem::take(&mut slot.pending)
                    }
                    None => Vec::new(),
                }
            }
        }
    }

    pub(crate) fn release(&mut self, call_id: &str, call_name: &str) -> Vec<ToolCallDeltaFrame> {
        match self.slot_for(call_id, call_name) {
            Some(index) => match self.slots.get_mut(&index) {
                Some(slot) => {
                    slot.state = SlotState::PassThrough;
                    std::mem::take(&mut slot.pending)
                }
                None => Vec::new(),
            },
            None => Vec::new(),
        }
    }

    pub(crate) fn discard(&mut self, call_id: &str, call_name: &str) {
        if let Some(index) = self.slot_for(call_id, call_name) {
            self.slots.remove(&index);
        }
    }

    pub(crate) fn withheld_count(&self) -> usize {
        self.slots
            .values()
            .filter(|slot| slot.state != SlotState::PassThrough && !slot.pending.is_empty())
            .count()
    }

    fn slot_for(&self, call_id: &str, call_name: &str) -> Option<u32> {
        let by_id = self
            .slots
            .iter()
            .find(|(_, slot)| !call_id.is_empty() && slot.id.as_deref() == Some(call_id))
            .map(|(index, _)| *index);
        by_id.or_else(|| {
            self.slots
                .iter()
                .find(|(_, slot)| {
                    slot.state != SlotState::PassThrough
                        && slot
                            .name
                            .as_deref()
                            .is_none_or(|name| name.eq_ignore_ascii_case(call_name))
                })
                .map(|(index, _)| *index)
        })
    }
}

#[cfg(test)]
#[path = "tool_call_hold_tests.rs"]
mod tests;
