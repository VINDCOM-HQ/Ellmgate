use ellmgate_client::api::approval::ApprovalRequest;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Style, Stylize};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Borders, Clear, List, ListItem, ListState, Paragraph, Wrap};

use crate::dialog::{ConfirmState, LoginState, Overlay, PickerState, PromptState};
use crate::mcp::{McpGate, McpPanel, McpRow, McpSeverity, McpTone};
use crate::question::QuestionState;
use crate::state::{AUTO_COMPACTION_OFF_LABEL, AppState, ConnState, Focus};
use crate::theme::Theme;
use ellmgate_tui_core::state::ConfigState;

#[cfg(test)]
#[path = "ui_mouse_tests.rs"]
mod mouse_tests;

#[cfg(test)]
#[path = "ui_keybinds_tests.rs"]
mod keybinds_tests;

#[cfg(test)]
#[path = "ui_questions_tests.rs"]
mod question_tests;

#[cfg(test)]
#[path = "ui_policy_tests.rs"]
mod ui_policy_tests;

#[cfg(test)]
#[path = "ui_policy_screens_tests.rs"]
mod ui_policy_screens_tests;

#[cfg(test)]
#[path = "ui_persona_colour_tests.rs"]
mod persona_colour_tests;

#[cfg(test)]
#[path = "ui_sub_agent_tests.rs"]
mod sub_agent_tests;

#[cfg(test)]
#[path = "ui_harness_tests.rs"]
mod harness_tests;

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn draw(frame: &mut ratatui::Frame, app: &mut AppState) {
    let theme = app.theme;
    if let Some(message) = app.fatal.clone() {
        draw_fatal(frame, frame.area(), &message, &theme);
        return;
    }
    if app.auth_state.blocks_ui() {
        draw_auth(frame, frame.area(), app, &theme);
        return;
    }
    let rows = Layout::vertical([
        Constraint::Length(3),
        Constraint::Min(0),
        Constraint::Length(1),
    ])
    .split(frame.area());

    if !app.sidebar_initialized {
        app.show_sidebar = rows[1].width >= 120;
        app.sidebar_initialized = true;
    }
    app.refresh_vcs_branch();
    let sidebar_visible = app.show_sidebar && app.transcript.is_some() && rows[1].width >= 70;
    let (main_pane, sidebar_area) = if sidebar_visible {
        let cols = Layout::horizontal([Constraint::Min(0), Constraint::Length(34)]).split(rows[1]);
        (cols[0], Some(cols[1]))
    } else {
        (rows[1], None)
    };
    let (banner, main_pane) = split_elevated_banner(main_pane, app, &theme);
    if let Some((area, banner, lines)) = banner {
        draw_elevated_banner(frame, area, &banner, lines, &theme);
    }

    if app.shell.is_some() {
        draw_header(frame, rows[0], app, &theme);
        let split = Layout::vertical([Constraint::Min(0), Constraint::Length(4)]).split(main_pane);
        draw_shell(frame, split[0], app, &theme);
        draw_composer(frame, split[1], app, &theme);
        draw_footer(frame, rows[2], app, &theme);
        return;
    }

    let dock = harness::dock_height(app, main_pane);
    let split = Layout::vertical([
        Constraint::Min(0),
        Constraint::Length(dock),
        Constraint::Length(4),
    ])
    .split(main_pane);
    let transcript_area = split[0];
    let composer_area = split[2];

    let spinner = app.spinner_char().to_string();
    let pending_call_id = app.pending_tool_call_id().map(str::to_string);
    let revert_message_id = app.current_revert_message_id().map(str::to_string);
    let ctx = crate::transcript::RenderContext {
        details: app.show_tool_details,
        spinner: &spinner,
        pending_call_id: pending_call_id.as_deref(),
        revert_message_id: revert_message_id.as_deref(),
        diff_wrap: app.diff_wrap,
        conceal: app.conceal_code,
        show_thinking: app.show_thinking,
        show_timestamps: app.show_timestamps,
    };
    let transcript_lines = app.transcript.as_mut().map(|transcript| {
        transcript.set_viewport_area(transcript_area);
        let lines =
            transcript.viewport_lines(transcript_area.width, transcript_area.height, &theme, &ctx);
        let button = crate::ui_jump_to_live::jump_button_area(transcript_area, transcript);
        transcript.set_jump_button_area(button);
        lines
    });

    draw_header(frame, rows[0], app, &theme);
    draw_transcript(frame, transcript_area, app, transcript_lines, &theme);
    harness::draw_dock(frame, split[1], app, &theme);
    {
        let area = composer_area;
        draw_composer(frame, area, app, &theme);
        if app.reverse_search.is_some() {
            draw_reverse_search(frame, area, app, &theme);
        } else if app.slash_query.is_some() && !app.slash_matches.is_empty() {
            let items: Vec<String> = app
                .slash_matches
                .iter()
                .map(|(_, display, label)| {
                    if label.is_empty() {
                        format!("/{display}")
                    } else {
                        format!("/{display}   {label}")
                    }
                })
                .collect();
            draw_completion_popup(
                frame,
                area,
                &items,
                app.slash_selected,
                " commands ",
                &theme,
            );
        } else if app.file_query.is_some() {
            let items = app.at_items();
            if !items.is_empty() {
                let title = match (app.at_agents.is_empty(), app.at_resources.is_empty()) {
                    (true, true) => " files ",
                    (false, true) => " agents · files ",
                    (true, false) => " resources · files ",
                    (false, false) => " agents · resources · files ",
                };
                draw_completion_popup(frame, area, &items, app.file_selected, title, &theme);
            }
        }
    }
    draw_footer(frame, rows[2], app, &theme);
    if let Some(area) = sidebar_area {
        draw_sidebar(frame, area, app, &theme);
    }

    if let Some(request) = app.blocking_permission() {
        draw_permission_modal(
            frame,
            composer_area,
            request,
            &app.permission_stage,
            app.permission_selected,
            app.request_opened_from_dock(&request.id),
            &theme,
        );
    } else if let Some(question) = app.active_question() {
        let later = app.request_opened_from_dock(&question.id);
        draw_question_modal(frame, frame.area(), question, later, &theme);
    } else if let Some(overlay) = &app.overlay {
        match overlay {
            Overlay::Sessions(picker)
            | Overlay::Models(picker)
            | Overlay::Commands(picker)
            | Overlay::Revert(picker)
            | Overlay::Fork(picker)
            | Overlay::Checkpoints(picker)
            | Overlay::Tasks(picker)
            | Overlay::Timeline(picker)
            | Overlay::List { picker, .. } => draw_picker(frame, frame.area(), picker, &theme),
            Overlay::Todos(picker) => draw_todos_picker(frame, frame.area(), picker, &theme),
            Overlay::Themes { picker, .. } => draw_picker(frame, frame.area(), picker, &theme),
            Overlay::Mcp(panel) => draw_mcp(frame, frame.area(), panel, &theme),
            Overlay::Login(state) => draw_login(
                frame,
                frame.area(),
                state,
                app.session_expiry_view().as_ref(),
                &theme,
                app.spinner_frame(),
                app.product_tagline(),
            ),
            Overlay::Prompt(state) => draw_prompt(frame, frame.area(), state, &theme),
            Overlay::Confirm(state) => draw_confirm(frame, frame.area(), state, &theme),
            Overlay::Help => draw_help(frame, frame.area(), &theme),
            Overlay::Keys => draw_keys(frame, frame.area(), &theme),
            Overlay::Info { title, lines } => draw_info(frame, frame.area(), title, lines, &theme),
            Overlay::Export(state) => draw_export(frame, frame.area(), state, &theme),
            Overlay::Share(dialog) => {
                crate::ui_session_export::draw_share(frame, frame.area(), dialog, &theme)
            }
            Overlay::Exports(panel) => {
                crate::ui_session_export::draw_exports(frame, frame.area(), panel, &theme)
            }
            Overlay::Lesson(prompt) => harness::draw_lesson(frame, frame.area(), prompt, &theme),
        }
    } else if app.policy_hold_shown()
        && let Some(view) = app.policy_hold_view()
    {
        draw_policy_hold(frame, composer_area, &view, &theme);
    }

    if app.overlay.is_none()
        && !app.request_blocks()
        && !app.policy_hold_shown()
        && let Some(view) = app.model_availability_view()
    {
        crate::ui_availability::draw_model_availability(frame, frame.area(), &view, &theme);
    }

    if app.config_state.blocks_ui() {
        draw_config_gate(
            frame,
            frame.area(),
            &app.config_state,
            &theme,
            app.spinner_frame(),
        );
    }

    if let Some(toast) = &app.toast {
        draw_toast(frame, frame.area(), &toast.text, &theme);
    }
}

mod screens;
use screens::*;

mod panels;
pub(crate) use panels::*;

mod key_reference;
use key_reference::*;

mod workspace;
pub(crate) use workspace::*;

mod policy;
use policy::*;

mod harness;

#[cfg(test)]
mod permission_modal_tests {
    use super::*;

    #[test]
    fn anchored_above_sits_flush_against_the_containers_top_edge_and_is_horizontally_centered() {
        let container = Rect {
            x: 10,
            y: 50,
            width: 100,
            height: 4,
        };
        let modal = anchored_above(container, 66, 11);
        assert_eq!(modal.width, 66);
        assert_eq!(modal.height, 11);
        assert_eq!(modal.x, 10 + (100 - 66) / 2);
        assert_eq!(
            modal.y + modal.height,
            container.y,
            "the modal's bottom edge must land exactly on the container's top edge"
        );
    }

    #[test]
    fn anchored_above_clamps_height_when_there_is_not_enough_room_above() {
        let container = Rect {
            x: 0,
            y: 5,
            width: 100,
            height: 4,
        };
        let modal = anchored_above(container, 66, 11);
        assert_eq!(
            modal.height, 5,
            "must not request more height than exists above the container"
        );
        assert_eq!(modal.y, 0);
    }

    #[test]
    fn anchored_above_handles_a_zero_width_container_without_panicking() {
        let container = Rect {
            x: 3,
            y: 3,
            width: 0,
            height: 4,
        };
        let modal = anchored_above(container, 66, 11);
        assert_eq!(modal.width, 0);
        assert_eq!(modal.height, 0);
    }

    #[test]
    fn the_active_option_line_gets_a_cursor_and_the_highlight_style_the_inactive_one_does_not() {
        let theme = Theme::dusk();
        let active = permission_option_line(true, "y", "allow once", &theme);
        let inactive = permission_option_line(false, "y", "allow once", &theme);
        assert!(active.to_string().starts_with('\u{25b8}'), "{active:?}");
        assert!(inactive.to_string().starts_with(' '), "{inactive:?}");
        assert_eq!(active.spans[2].style, theme.role_assistant);
        assert_eq!(inactive.spans[2].style, Style::default());
    }
}

#[cfg(test)]
mod context_gauge_tests {
    use super::*;

    #[test]
    fn below_sixty_percent_is_the_ok_tier() {
        let theme = Theme::dusk();
        assert_eq!(context_gauge_style(0, &theme), theme.conn_ok);
        assert_eq!(context_gauge_style(59, &theme), theme.conn_ok);
    }

    #[test]
    fn sixty_to_eighty_four_percent_is_the_warning_tier() {
        let theme = Theme::dusk();
        assert_eq!(context_gauge_style(60, &theme), theme.conn_warn);
        assert_eq!(context_gauge_style(84, &theme), theme.conn_warn);
    }

    #[test]
    fn eighty_five_percent_and_above_is_the_error_tier() {
        let theme = Theme::dusk();
        assert_eq!(context_gauge_style(85, &theme), theme.conn_err);
        assert_eq!(context_gauge_style(100, &theme), theme.conn_err);
    }
}

#[cfg(test)]
mod mcp_panel_tests {
    use super::*;
    use crate::mcp::{McpInventory, McpState};

    fn inventory() -> McpInventory {
        let inventory: ellmgate_client::api::mcp::McpInventory = serde_json::from_value(serde_json::json!({
            "generation": 1,
            "governanceMode": "enforce",
            "maxAgeSeconds": 300,
            "ageMs": 5,
            "stale": false,
            "loaded": true,
            "servers": [
                { "serverName": "github", "status": "connected", "toolCount": 2, "gateRequirement": "none" },
                { "serverName": "jira", "status": "needs_authorization", "toolCount": 0 }
            ],
            "tools": [
                { "wireName": "github__search", "serverName": "github", "severity": "read", "gateRequirement": "none" },
                { "wireName": "github__delete_repo", "serverName": "github", "severity": "destructive", "gateRequirement": "human_gate" }
            ],
            "serversPendingAuthorization": [
                { "serverName": "jira", "credentialMode": "per_user_oauth", "reason": "user_authorization_required" }
            ]
        }))
        .unwrap();
        McpInventory::from_engine(&inventory)
    }

    #[test]
    fn a_needs_auth_row_never_paints_the_same_as_an_unavailable_one() {
        let theme = Theme::dusk();
        assert_ne!(
            mcp_tone_style(McpState::NeedsAuth.tone(), &theme),
            mcp_tone_style(McpState::Unavailable.tone(), &theme)
        );
        assert_ne!(
            mcp_tone_style(McpState::Ready.tone(), &theme),
            mcp_tone_style(McpState::Withheld.tone(), &theme)
        );
    }

    #[test]
    fn a_server_row_carries_the_glyph_the_label_and_a_flush_right_measurement() {
        let theme = Theme::dusk();
        let mut panel = McpPanel::new(inventory());
        panel.select("jira");
        let rendered: Vec<String> = panel
            .rows()
            .iter()
            .map(|row| mcp_row_line(row, 80, &theme).to_string())
            .collect();
        let github = rendered
            .iter()
            .find(|line| line.contains("github"))
            .expect("github is drawn");
        assert!(github.contains(McpState::Ready.glyph()), "{github}");
        assert!(github.contains(McpState::Ready.label()), "{github}");
        assert!(github.trim_end().ends_with("2 tools"), "{github}");
        let jira = rendered
            .iter()
            .find(|line| line.contains("jira"))
            .expect("jira is drawn");
        assert!(jira.contains(McpState::NeedsAuth.label()), "{jira}");
        assert!(jira.contains("per_user_oauth"), "{jira}");
        assert!(
            rendered
                .iter()
                .any(|line| line.contains("sign in") && line.contains("browser")),
            "{rendered:?}"
        );
        assert!(
            !rendered.iter().any(|line| line.contains("console")),
            "a standard user cannot log into the admin console: {rendered:?}"
        );
        assert!(
            rendered.iter().any(|line| line.contains("works once")),
            "the panel must say the link is single use: {rendered:?}"
        );
    }

    #[test]
    fn an_expanded_tool_row_shows_its_severity_and_its_gate() {
        let theme = Theme::dusk();
        let mut panel = McpPanel::new(inventory());
        panel.select("github");
        panel.toggle_expanded();
        let rendered: Vec<String> = panel
            .rows()
            .iter()
            .map(|row| mcp_row_line(row, 80, &theme).to_string())
            .collect();
        let destructive = rendered
            .iter()
            .find(|line| line.contains("delete_repo"))
            .expect("the destructive tool is drawn");
        assert!(destructive.contains("destructive"), "{destructive}");
        assert!(
            destructive.trim_end().ends_with("human gate"),
            "{destructive}"
        );
    }

    #[test]
    fn a_narrow_panel_never_panics_on_the_measurement_column() {
        let theme = Theme::dusk();
        let panel = McpPanel::new(inventory());
        for width in 0..40 {
            for row in panel.rows() {
                mcp_row_line(&row, width, &theme);
            }
        }
    }

    #[test]
    fn no_row_ever_renders_wider_than_the_panel_it_is_drawn_into() {
        let theme = Theme::dusk();
        let mut panel = McpPanel::new(inventory());
        panel.select("github");
        panel.toggle_expanded();
        for width in 8..120usize {
            for row in panel.rows() {
                let rendered = mcp_row_line(&row, width, &theme).to_string();
                assert!(
                    rendered.chars().count() <= width,
                    "row {rendered:?} is {} wide at width {width}",
                    rendered.chars().count()
                );
            }
        }
    }
}
