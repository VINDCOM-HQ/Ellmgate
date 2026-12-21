use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum EidKind {
    Session,
    Message,
    Block,
    Approval,
    Question,
    Checkpoint,
    Terminal,
    ToolCall,
    TriggerResult,
}

impl EidKind {
    pub const ALL: [Self; 9] = [
        Self::Session,
        Self::Message,
        Self::Block,
        Self::Approval,
        Self::Question,
        Self::Checkpoint,
        Self::Terminal,
        Self::ToolCall,
        Self::TriggerResult,
    ];

    pub const fn tag(self) -> &'static str {
        match self {
            Self::Session => "sn",
            Self::Message => "mg",
            Self::Block => "bk",
            Self::Approval => "ap",
            Self::Question => "qn",
            Self::Checkpoint => "cp",
            Self::Terminal => "tm",
            Self::ToolCall => "tc",
            Self::TriggerResult => "tr",
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Session => "session",
            Self::Message => "message",
            Self::Block => "block",
            Self::Approval => "approval",
            Self::Question => "question",
            Self::Checkpoint => "checkpoint",
            Self::Terminal => "terminal",
            Self::ToolCall => "toolCall",
            Self::TriggerResult => "triggerResult",
        }
    }

    pub fn from_tag(tag: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.tag() == tag)
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.name() == name)
    }
}

impl fmt::Display for EidKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.name())
    }
}
