use ellmgate_tui_core::local_sign_in::Secret;
use ratatui::style::{Style, Stylize};
use ratatui::text::{Line, Span};

use crate::dialog::LoginState;
use crate::login_form::{CHANGE_PASSWORD_NOTICE, CredentialField, LoginForm, NewPasswordField};
use crate::theme::Theme;

const MASK: char = '\u{2022}';
const MAX_MASK_CHARS: usize = 32;
const CURSOR: &str = "\u{2588}";

pub(crate) fn masked(secret: &Secret) -> String {
    std::iter::repeat_n(MASK, secret.chars().min(MAX_MASK_CHARS)).collect()
}

fn field_line(label: &str, value: String, focused: bool, theme: &Theme) -> Line<'static> {
    let marker = if focused { "\u{203a} " } else { "  " };
    let style: Style = if focused { theme.accent } else { theme.text };
    let cursor = if focused { CURSOR } else { "" };
    Line::from(vec![
        Span::styled(format!("  {marker}{label:<18}"), style),
        Span::styled(value, theme.text.bold()),
        Span::styled(cursor.to_string(), theme.accent),
    ])
}

fn credential_lines(
    email: &str,
    password: &Secret,
    focus: CredentialField,
    theme: &Theme,
) -> Vec<Line<'static>> {
    vec![
        Line::from(Span::styled(
            "  Sign in with your Ellmgate email and password.",
            theme.dim,
        )),
        Line::from(""),
        field_line(
            "Email",
            email.to_string(),
            focus == CredentialField::Email,
            theme,
        ),
        field_line(
            "Password",
            masked(password),
            focus == CredentialField::Password,
            theme,
        ),
    ]
}

fn new_password_lines(
    new_password: &Secret,
    confirm: &Secret,
    focus: NewPasswordField,
    theme: &Theme,
) -> Vec<Line<'static>> {
    vec![
        Line::from(Span::styled(
            format!("  {CHANGE_PASSWORD_NOTICE}"),
            theme.conn_warn,
        )),
        Line::from(""),
        field_line(
            "New password",
            masked(new_password),
            focus == NewPasswordField::NewPassword,
            theme,
        ),
        field_line(
            "Confirm password",
            masked(confirm),
            focus == NewPasswordField::Confirm,
            theme,
        ),
    ]
}

fn footer(state: &LoginState, change: bool, spin: char, theme: &Theme) -> Vec<Line<'static>> {
    if state.submitting {
        return vec![
            Line::from(vec![
                Span::styled(format!("  {spin} "), theme.accent),
                Span::styled("Signing in\u{2026}", theme.dim),
            ]),
            Line::from(""),
            Line::from(Span::styled("  Esc cancel \u{b7} Ctrl+C quit", theme.dim)),
        ];
    }
    let error = state
        .error
        .as_ref()
        .map(|error| Line::from(Span::styled(format!("  {error}"), theme.tool_err)));
    let hint = if change {
        "  Tab next field \u{b7} Enter save \u{b7} Esc back \u{b7} Ctrl+C quit"
    } else {
        "  Tab next field \u{b7} Enter sign in \u{b7} Ctrl+C quit"
    };
    error
        .into_iter()
        .chain([Line::from(""), Line::from(Span::styled(hint, theme.dim))])
        .collect()
}

pub(crate) fn password_form_lines(
    state: &LoginState,
    form: &LoginForm,
    theme: &Theme,
    spin: char,
) -> Vec<Line<'static>> {
    let fields = match form {
        LoginForm::Credentials {
            email,
            password,
            focus,
        } => credential_lines(email, password, *focus, theme),
        LoginForm::NewPassword {
            new_password,
            confirm,
            focus,
            ..
        } => new_password_lines(new_password, confirm, *focus, theme),
    };
    fields
        .into_iter()
        .chain(std::iter::once(Line::from("")))
        .chain(footer(state, form.is_password_change(), spin, theme))
        .collect()
}

#[cfg(test)]
#[path = "ui_local_sign_in_tests.rs"]
mod tests;
