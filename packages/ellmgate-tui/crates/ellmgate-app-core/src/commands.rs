use ratatui::crossterm::event::{KeyCode, KeyModifiers};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CommandId {
    New,
    Resume,
    Rename,
    Delete,
    Fork,
    Background,
    Recover,
    Branches,
    Parent,
    NextSubagent,
    PrevSubagent,
    Tasks,
    Waiting,
    Cost,
    Kill,
    Processes,
    Share,
    Exports,
    Interrupt,
    Compact,
    Undo,
    Redo,
    Revert,
    Checkpoint,
    Rewind,
    Timeline,
    JumpUser,
    NextMessage,
    PrevMessage,
    Context,
    Copy,
    CopyAll,
    Export,
    Select,
    Draft,
    Drafts,
    History,
    Editor,
    PasteImage,
    Shell,
    Vim,
    Model,
    NextModel,
    PrevModel,
    Variant,
    Mode,
    Plan,
    Agents,
    Skills,
    Mcp,
    Memory,
    Improve,
    Lessons,
    ClearLessons,
    Theme,
    Appearance,
    HighContrast,
    Sidebar,
    Todos,
    Details,
    Thinking,
    Timestamps,
    Scrollbar,
    Animations,
    DiffWrap,
    Conceal,
    Accessibility,
    TerminalTitle,
    Statusline,
    Mouse,
    Notifications,
    Commands,
    Keys,
    Help,
    Status,
    Debug,
    Docs,
    Logout,
    Suspend,
    Exit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Group {
    Session,
    Conversation,
    Prompt,
    Model,
    View,
    App,
}

pub const GROUPS: &[Group] = &[
    Group::Session,
    Group::Conversation,
    Group::Prompt,
    Group::Model,
    Group::View,
    Group::App,
];

impl Group {
    pub fn title(self) -> &'static str {
        match self {
            Group::Session => "Sessions",
            Group::Conversation => "Conversation",
            Group::Prompt => "Prompt",
            Group::Model => "Models, agents and tools",
            Group::View => "View",
            Group::App => "Ellmgate",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyChord {
    pub code: KeyCode,
    pub modifiers: KeyModifiers,
}

impl KeyChord {
    pub const fn ctrl(letter: char) -> Self {
        Self {
            code: KeyCode::Char(letter),
            modifiers: KeyModifiers::CONTROL,
        }
    }

    pub fn label(&self) -> String {
        let base = match self.code {
            KeyCode::BackTab => return String::from("Shift+Tab"),
            KeyCode::Char(letter) => letter.to_ascii_uppercase().to_string(),
            KeyCode::Enter => String::from("Enter"),
            KeyCode::Esc => String::from("Esc"),
            KeyCode::Tab => String::from("Tab"),
            other => format!("{other:?}"),
        };
        let mut parts: Vec<&str> = Vec::new();
        if self.modifiers.contains(KeyModifiers::CONTROL) {
            parts.push("Ctrl");
        }
        if self.modifiers.contains(KeyModifiers::ALT) {
            parts.push("Alt");
        }
        if self.modifiers.contains(KeyModifiers::SHIFT) {
            parts.push("Shift");
        }
        parts.push(&base);
        parts.join("+")
    }

    pub fn matches(&self, code: KeyCode, modifiers: KeyModifiers) -> bool {
        let wanted = self.modifiers & (KeyModifiers::CONTROL | KeyModifiers::ALT);
        let held = modifiers & (KeyModifiers::CONTROL | KeyModifiers::ALT);
        let code_matches = match (self.code, code) {
            (KeyCode::Char(want), KeyCode::Char(got)) => want.eq_ignore_ascii_case(&got),
            (want, got) => want == got,
        };
        code_matches && wanted == held
    }
}

pub struct CommandSpec {
    pub id: CommandId,
    pub slash: &'static str,
    pub title: &'static str,
    pub group: Group,
    pub key: Option<KeyChord>,
    pub palette: bool,
}

const fn command(
    id: CommandId,
    slash: &'static str,
    title: &'static str,
    group: Group,
) -> CommandSpec {
    CommandSpec {
        id,
        slash,
        title,
        group,
        key: None,
        palette: true,
    }
}

const fn keyed(
    id: CommandId,
    slash: &'static str,
    title: &'static str,
    group: Group,
    key: KeyChord,
) -> CommandSpec {
    CommandSpec {
        id,
        slash,
        title,
        group,
        key: Some(key),
        palette: true,
    }
}

pub const COMMANDS: &[CommandSpec] = &[
    command(CommandId::New, "new", "Start a new session", Group::Session),
    command(
        CommandId::Resume,
        "resume",
        "Switch to another session",
        Group::Session,
    ),
    command(
        CommandId::Rename,
        "rename",
        "Rename the session",
        Group::Session,
    ),
    command(
        CommandId::Delete,
        "delete",
        "Delete the session",
        Group::Session,
    ),
    command(
        CommandId::Fork,
        "fork",
        "Fork the session from a message",
        Group::Session,
    ),
    command(
        CommandId::Background,
        "background",
        "Keep the turn running and go home",
        Group::Session,
    ),
    command(
        CommandId::Recover,
        "recover",
        "Resume an interrupted session",
        Group::Session,
    ),
    command(
        CommandId::Branches,
        "branches",
        "Session branch tree",
        Group::Session,
    ),
    command(
        CommandId::Parent,
        "parent",
        "Go to the parent session",
        Group::Session,
    ),
    command(
        CommandId::NextSubagent,
        "next-subagent",
        "Go to the next subagent session",
        Group::Session,
    ),
    command(
        CommandId::PrevSubagent,
        "prev-subagent",
        "Go to the previous subagent session",
        Group::Session,
    ),
    keyed(
        CommandId::Tasks,
        "tasks",
        "Sub-agents: status, scope and cost; Enter opens one",
        Group::Session,
        KeyChord::ctrl('t'),
    ),
    keyed(
        CommandId::Waiting,
        "waiting",
        "Answer what waits on you: a sub-agent's question or approval, or a lesson",
        Group::Session,
        KeyChord::ctrl('l'),
    ),
    command(
        CommandId::Cost,
        "cost",
        "Session cost: this session, its sub-agents and each persona",
        Group::Session,
    ),
    command(
        CommandId::Kill,
        "kill",
        "Stop running subagents",
        Group::Session,
    ),
    keyed(
        CommandId::Processes,
        "processes",
        "Background processes: list and stop them",
        Group::Session,
        KeyChord::ctrl('o'),
    ),
    command(
        CommandId::Share,
        "share",
        "Share the session with your organisation",
        Group::Session,
    ),
    command(
        CommandId::Exports,
        "exports",
        "Shared sessions (mine and shared with me)",
        Group::Session,
    ),
    command(
        CommandId::Interrupt,
        "interrupt",
        "Interrupt the running turn",
        Group::Conversation,
    ),
    command(
        CommandId::Compact,
        "compact",
        "Summarise the session to free context",
        Group::Conversation,
    ),
    command(
        CommandId::Undo,
        "undo",
        "Undo the last message",
        Group::Conversation,
    ),
    command(
        CommandId::Redo,
        "redo",
        "Restore reverted messages",
        Group::Conversation,
    ),
    command(
        CommandId::Revert,
        "revert",
        "Revert to a message",
        Group::Conversation,
    ),
    command(
        CommandId::Checkpoint,
        "checkpoint",
        "Create a checkpoint",
        Group::Conversation,
    ),
    command(
        CommandId::Rewind,
        "rewind",
        "Restore a checkpoint",
        Group::Conversation,
    ),
    command(
        CommandId::Timeline,
        "timeline",
        "Jump to a message",
        Group::Conversation,
    ),
    command(
        CommandId::JumpUser,
        "jump-user",
        "Jump to the last user message",
        Group::Conversation,
    ),
    command(
        CommandId::NextMessage,
        "next-message",
        "Jump to the next message",
        Group::Conversation,
    ),
    command(
        CommandId::PrevMessage,
        "prev-message",
        "Jump to the previous message",
        Group::Conversation,
    ),
    command(
        CommandId::Context,
        "context",
        "Session context preview",
        Group::Conversation,
    ),
    command(
        CommandId::Copy,
        "copy",
        "Copy the last reply",
        Group::Conversation,
    ),
    command(
        CommandId::CopyAll,
        "copy-all",
        "Copy the whole transcript",
        Group::Conversation,
    ),
    command(
        CommandId::Export,
        "export",
        "Export the transcript to a file",
        Group::Conversation,
    ),
    command(
        CommandId::Select,
        "select",
        "Select and copy transcript text by keyboard",
        Group::Conversation,
    ),
    command(
        CommandId::Draft,
        "draft",
        "Save the prompt as a draft",
        Group::Prompt,
    ),
    command(CommandId::Drafts, "drafts", "Saved drafts", Group::Prompt),
    keyed(
        CommandId::History,
        "history",
        "Search prompt history",
        Group::Prompt,
        KeyChord::ctrl('r'),
    ),
    keyed(
        CommandId::Editor,
        "editor",
        "Edit the prompt in $EDITOR",
        Group::Prompt,
        KeyChord::ctrl('g'),
    ),
    command(
        CommandId::PasteImage,
        "paste-image",
        "Attach an image from the clipboard",
        Group::Prompt,
    ),
    command(
        CommandId::Shell,
        "shell",
        "Toggle the embedded terminal",
        Group::Prompt,
    ),
    command(
        CommandId::Vim,
        "vim",
        "Toggle vim modal editing",
        Group::Prompt,
    ),
    command(CommandId::Model, "model", "Choose a model", Group::Model),
    command(
        CommandId::NextModel,
        "next-model",
        "Switch to the next recent model",
        Group::Model,
    ),
    command(
        CommandId::PrevModel,
        "prev-model",
        "Switch to the previous recent model",
        Group::Model,
    ),
    command(
        CommandId::Variant,
        "variant",
        "Cycle reasoning effort",
        Group::Model,
    ),
    command(
        CommandId::Mode,
        "mode",
        "Cycle mode: the agents your organisation allows",
        Group::Model,
    ),
    command(CommandId::Plan, "plan", "Toggle plan mode", Group::Model),
    command(CommandId::Agents, "agents", "Choose an agent", Group::Model),
    command(CommandId::Skills, "skills", "Insert a skill", Group::Model),
    command(
        CommandId::Mcp,
        "mcp",
        "MCP servers, tools and authorisation",
        Group::Model,
    ),
    command(CommandId::Memory, "memory", "Browse memory", Group::Model),
    command(
        CommandId::Improve,
        "improve",
        "Run a task through the improvement loop: /improve, then the task",
        Group::Model,
    ),
    command(
        CommandId::Lessons,
        "lessons",
        "Lessons from the improvement loop: keep, discard or delete",
        Group::Model,
    ),
    command(
        CommandId::ClearLessons,
        "clear-lessons",
        "Remove every lesson in this workspace",
        Group::Model,
    ),
    command(CommandId::Theme, "theme", "Change the theme", Group::View),
    command(
        CommandId::Appearance,
        "appearance",
        "Toggle light / dark appearance",
        Group::View,
    ),
    command(
        CommandId::HighContrast,
        "high-contrast",
        "Toggle high-contrast mode",
        Group::View,
    ),
    command(
        CommandId::Sidebar,
        "sidebar",
        "Toggle the workspace sidebar",
        Group::View,
    ),
    command(
        CommandId::Todos,
        "todos",
        "View the model's to-do list",
        Group::View,
    ),
    command(
        CommandId::Details,
        "details",
        "Toggle tool details",
        Group::View,
    ),
    command(
        CommandId::Thinking,
        "thinking",
        "Toggle reasoning visibility",
        Group::View,
    ),
    command(
        CommandId::Timestamps,
        "timestamps",
        "Toggle message timestamps",
        Group::View,
    ),
    command(
        CommandId::Scrollbar,
        "scrollbar",
        "Toggle the transcript scrollbar",
        Group::View,
    ),
    command(
        CommandId::Animations,
        "animations",
        "Toggle spinner animations",
        Group::View,
    ),
    command(
        CommandId::DiffWrap,
        "diff-wrap",
        "Toggle diff word-wrap",
        Group::View,
    ),
    command(
        CommandId::Conceal,
        "conceal",
        "Toggle code syntax markers",
        Group::View,
    ),
    command(
        CommandId::Accessibility,
        "accessibility",
        "Toggle screen-reader mode",
        Group::View,
    ),
    command(
        CommandId::TerminalTitle,
        "terminal-title",
        "Toggle setting the terminal title",
        Group::View,
    ),
    command(
        CommandId::Statusline,
        "statusline",
        "Configure the status line",
        Group::View,
    ),
    command(
        CommandId::Mouse,
        "mouse",
        "Toggle mouse capture (off allows native text selection)",
        Group::View,
    ),
    command(
        CommandId::Notifications,
        "notifications",
        "Show notifications",
        Group::View,
    ),
    CommandSpec {
        id: CommandId::Commands,
        slash: "commands",
        title: "Command palette",
        group: Group::App,
        key: Some(KeyChord::ctrl('p')),
        palette: false,
    },
    command(CommandId::Keys, "keys", "Keyboard reference", Group::App),
    command(CommandId::Help, "help", "Help", Group::App),
    command(
        CommandId::Status,
        "status",
        "Engine, sign-in and MCP status",
        Group::App,
    ),
    command(CommandId::Debug, "debug", "Diagnostics panel", Group::App),
    command(
        CommandId::Docs,
        "docs",
        "Where to find the documentation",
        Group::App,
    ),
    command(
        CommandId::Logout,
        "logout",
        "Sign out of your account",
        Group::App,
    ),
    keyed(
        CommandId::Suspend,
        "suspend",
        "Suspend to the shell (Unix only)",
        Group::App,
        KeyChord::ctrl('z'),
    ),
    command(CommandId::Exit, "exit", "Quit Ellmgate", Group::App),
];

pub struct KeyRow {
    pub keys: &'static str,
    pub action: &'static str,
}

pub const COMPOSER_KEYS: &[KeyRow] = &[
    KeyRow {
        keys: "Enter",
        action: "Send the prompt (queued while a turn runs)",
    },
    KeyRow {
        keys: "Shift+Enter / Ctrl+J",
        action: "New line (Alt+Enter, or \\ then Enter, also work)",
    },
    KeyRow {
        keys: "Esc",
        action: "Interrupt the turn or close a dialog; twice on an empty prompt opens /rewind",
    },
    KeyRow {
        keys: "Ctrl+C",
        action: "Copy the selection, else clear the prompt, else cancel the turn; twice to quit",
    },
    KeyRow {
        keys: "Ctrl+D",
        action: "Quit on an empty prompt (press twice); delete the highlighted item in lists",
    },
    KeyRow {
        keys: "/",
        action: "Command popup",
    },
    KeyRow {
        keys: "@",
        action: "Mention a file or agent",
    },
    KeyRow {
        keys: "!",
        action: "Run a shell command (at the start of an empty prompt)",
    },
    KeyRow {
        keys: "Tab / Shift+Tab",
        action: "Accept the highlighted completion; otherwise switch to the next or previous agent",
    },
    KeyRow {
        keys: "Up / Down",
        action: "Recall earlier prompts",
    },
    KeyRow {
        keys: "PgUp / PgDn",
        action: "Scroll the transcript",
    },
    KeyRow {
        keys: "Ctrl+V",
        action: "Paste; attaches an image when the clipboard holds one",
    },
    KeyRow {
        keys: "Alt+U / Ctrl+_",
        action: "Undo typing",
    },
    KeyRow {
        keys: "Alt+R / Ctrl+Y",
        action: "Redo typing",
    },
];

pub fn by_slash(name: &str) -> Option<&'static CommandSpec> {
    COMMANDS
        .iter()
        .find(|spec| spec.slash.eq_ignore_ascii_case(name))
}

pub fn by_id(id: CommandId) -> Option<&'static CommandSpec> {
    COMMANDS.iter().find(|spec| spec.id == id)
}

pub fn by_key(code: KeyCode, modifiers: KeyModifiers) -> Option<&'static CommandSpec> {
    COMMANDS
        .iter()
        .find(|spec| spec.key.is_some_and(|chord| chord.matches(code, modifiers)))
}

pub fn in_group(group: Group) -> impl Iterator<Item = &'static CommandSpec> {
    COMMANDS.iter().filter(move |spec| spec.group == group)
}

pub fn key_reference() -> Vec<(String, String)> {
    let composer = COMPOSER_KEYS
        .iter()
        .map(|row| (row.keys.to_string(), row.action.to_string()));
    let commands = COMMANDS.iter().filter_map(|spec| {
        spec.key
            .map(|chord| (chord.label(), format!("{} (/{})", spec.title, spec.slash)))
    });
    composer.chain(commands).collect()
}

fn markdown_cell(text: &str) -> String {
    text.replace('|', "\\|")
}

pub fn markdown_key_table() -> String {
    let rows: Vec<String> = key_reference()
        .iter()
        .map(|(keys, action)| format!("| {} | {} |", markdown_cell(keys), markdown_cell(action)))
        .collect();
    format!("| Key | Action |\n|---|---|\n{}\n", rows.join("\n"))
}

pub fn markdown_command_table() -> String {
    GROUPS
        .iter()
        .map(|group| {
            let rows: Vec<String> = in_group(*group)
                .map(|spec| {
                    let key = spec.key.map(|chord| chord.label()).unwrap_or_default();
                    format!(
                        "| `/{}` | {} | {} |",
                        spec.slash,
                        markdown_cell(spec.title),
                        key
                    )
                })
                .collect();
            format!(
                "**{}**\n\n| Command | What it does | Key |\n|---|---|---|\n{}\n",
                group.title(),
                rows.join("\n")
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
#[path = "commands_tests.rs"]
mod tests;
