use ellmgate_client::api::catalog::AgentProfile;
use ratatui::style::Color;
use ratatui::{Terminal, backend::TestBackend, buffer::Buffer};

use crate::state::{AppEvent, AppState, ListKind, ListRow};
use crate::theme::Theme;

const ORANGE: &str = "#FF8800";
const ORANGE_RGB: Color = Color::Rgb(255, 136, 0);

fn render(app: &mut AppState) -> Buffer {
    let mut terminal = Terminal::new(TestBackend::new(120, 36)).expect("terminal");
    terminal
        .draw(|frame| crate::ui::draw(frame, app))
        .expect("draw");
    terminal.backend().buffer().clone()
}

fn screen_text(buffer: &Buffer) -> String {
    let area = buffer.area;
    (0..area.height)
        .map(|row| {
            (0..area.width)
                .map(|column| buffer[(column, row)].symbol())
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn find(buffer: &Buffer, needle: &str) -> Option<(u16, u16)> {
    let area = buffer.area;
    let width = needle.chars().count() as u16;
    (0..area.height).find_map(|row| {
        (0..area.width.saturating_sub(width)).find_map(|column| {
            let text: String = (column..column + width)
                .map(|x| buffer[(x, row)].symbol())
                .collect();
            (text == needle).then_some((column, row))
        })
    })
}

fn profile(name: &str, color: Option<&str>) -> AgentProfile {
    let value = serde_json::json!({
        "name": name,
        "mode": "primary",
        "color": color,
        "toolRules": [],
    });
    serde_json::from_value(value).expect("agent profile fixture")
}

fn row(name: &str, accent: Option<&str>) -> ListRow {
    ListRow {
        id: String::from(name),
        label: String::from(name),
        detail: format!("{name} persona"),
        accent: accent.map(String::from),
    }
}

fn agents_picker(app: &mut AppState, rows: Vec<ListRow>) -> Buffer {
    app.apply(AppEvent::ListLoaded(ListKind::Agents, rows));
    render(app)
}

#[test]
fn the_agents_picker_marks_each_persona_with_its_colour() {
    let mut app = AppState::new();
    let buffer = agents_picker(
        &mut app,
        vec![row("build", Some(ORANGE)), row("plan", None)],
    );
    let (dot, dot_row) = find(&buffer, "\u{25cf} build").expect("marked build row");
    assert_eq!(buffer[(dot, dot_row)].fg, ORANGE_RGB);
    let (plan, _) = find(&buffer, "plan   plan persona").expect("plan row");
    assert_eq!(plan, dot + 2, "rows without a colour keep the label column");
}

#[test]
fn a_picker_with_no_persona_colours_draws_no_markers() {
    let mut app = AppState::new();
    let buffer = agents_picker(&mut app, vec![row("build", None), row("plan", None)]);
    let text = screen_text(&buffer);
    assert!(!text.contains('\u{25cf}'), "{text}");
    assert!(text.contains("  build   build persona"), "{text}");
}

#[test]
fn an_invalid_persona_colour_is_ignored() {
    let mut app = AppState::new();
    let buffer = agents_picker(&mut app, vec![row("build", Some("orange"))]);
    let text = screen_text(&buffer);
    assert!(!text.contains('\u{25cf}'), "{text}");
}

#[test]
fn the_high_contrast_theme_hides_persona_colours() {
    let mut app = AppState::new();
    app.theme = Theme::high_contrast();
    app.theme_name = String::from("contrast");
    app.apply(AppEvent::Agents(vec![profile("build", Some(ORANGE))]));
    app.selected_agent = Some(String::from("build"));
    let buffer = agents_picker(&mut app, vec![row("build", Some(ORANGE))]);
    let text = screen_text(&buffer);
    assert!(!text.contains('\u{25cf}'), "{text}");
    let (diamond, header_row) = find(&buffer, "\u{25c6} build").expect("header agent");
    assert_eq!(
        buffer[(diamond, header_row)].fg,
        app.theme.role_assistant.fg.expect("assistant colour")
    );
}

#[test]
fn no_color_hides_persona_colours() {
    let mut app = AppState::new();
    app.no_color = true;
    app.apply(AppEvent::Agents(vec![profile("build", Some(ORANGE))]));
    app.selected_agent = Some(String::from("build"));
    let buffer = agents_picker(&mut app, vec![row("build", Some(ORANGE))]);
    let text = screen_text(&buffer);
    assert!(!text.contains('\u{25cf}'), "{text}");
    let (diamond, header_row) = find(&buffer, "\u{25c6} build").expect("header agent");
    assert_ne!(buffer[(diamond, header_row)].fg, ORANGE_RGB);
}

#[test]
fn the_header_diamond_takes_the_current_agent_colour() {
    let mut app = AppState::new();
    app.apply(AppEvent::Agents(vec![
        profile("build", Some(ORANGE)),
        profile("plan", None),
    ]));
    app.selected_agent = Some(String::from("build"));
    let buffer = render(&mut app);
    let (diamond, header_row) = find(&buffer, "\u{25c6} build").expect("header agent");
    assert_eq!(buffer[(diamond, header_row)].fg, ORANGE_RGB);
    assert_eq!(
        buffer[(diamond + 2, header_row)].fg,
        app.theme.role_assistant.fg.expect("assistant colour")
    );
}

#[test]
fn the_header_diamond_falls_back_to_the_assistant_colour() {
    let mut app = AppState::new();
    app.apply(AppEvent::Agents(vec![profile("plan", None)]));
    app.selected_agent = Some(String::from("plan"));
    let buffer = render(&mut app);
    let (diamond, header_row) = find(&buffer, "\u{25c6} plan").expect("header agent");
    assert_eq!(
        buffer[(diamond, header_row)].fg,
        app.theme.role_assistant.fg.expect("assistant colour")
    );
}

#[test]
fn the_composer_title_marks_the_agent_with_its_colour() {
    let mut app = AppState::new();
    app.apply(AppEvent::Agents(vec![profile("build", Some(ORANGE))]));
    app.selected_agent = Some(String::from("build"));
    let buffer = render(&mut app);
    let (dot, title_row) = find(&buffer, "\u{25cf} build ").expect("composer title");
    assert_eq!(buffer[(dot, title_row)].fg, ORANGE_RGB);
}

#[test]
fn the_composer_title_has_no_marker_without_a_colour() {
    let mut app = AppState::new();
    app.apply(AppEvent::Agents(vec![profile("plan", None)]));
    app.selected_agent = Some(String::from("plan"));
    let text = screen_text(&render(&mut app));
    assert!(!text.contains('\u{25cf}'), "{text}");
    assert!(text.contains(" plan "), "{text}");
}
