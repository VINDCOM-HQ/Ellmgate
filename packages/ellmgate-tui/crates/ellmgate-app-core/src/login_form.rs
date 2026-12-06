use ellmgate_tui_core::local_sign_in::{LocalStep, MAX_EMAIL_CHARS, MAX_PASSWORD_CHARS, Secret};
use ratatui::crossterm::event::KeyCode;

pub const PASSWORDS_DIFFER: &str = "The two passwords do not match.";
pub const EMAIL_AND_PASSWORD_REQUIRED: &str = "Enter your email and password.";
pub const NEW_PASSWORD_REQUIRED: &str = "Enter your new password twice.";
pub const CHANGE_PASSWORD_NOTICE: &str =
    "Your administrator gave you a temporary password. Choose your own to finish signing in.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CredentialField {
    Email,
    Password,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NewPasswordField {
    NewPassword,
    Confirm,
}

pub enum LoginForm {
    Credentials {
        email: String,
        password: Secret,
        focus: CredentialField,
    },
    NewPassword {
        email: String,
        auth_session: Secret,
        new_password: Secret,
        confirm: Secret,
        focus: NewPasswordField,
    },
}

pub enum FormKey {
    Idle,
    Submit(LocalStep),
    Invalid(&'static str),
    BackToCredentials,
}

impl LoginForm {
    pub fn credentials(email: String) -> Self {
        let focus = if email.is_empty() {
            CredentialField::Email
        } else {
            CredentialField::Password
        };
        Self::Credentials {
            email,
            password: Secret::new(),
            focus,
        }
    }

    pub fn new_password(email: String, auth_session: Secret) -> Self {
        Self::NewPassword {
            email,
            auth_session,
            new_password: Secret::new(),
            confirm: Secret::new(),
            focus: NewPasswordField::NewPassword,
        }
    }

    pub fn email(&self) -> &str {
        match self {
            Self::Credentials { email, .. } | Self::NewPassword { email, .. } => email,
        }
    }

    pub fn is_password_change(&self) -> bool {
        matches!(self, Self::NewPassword { .. })
    }

    pub fn paste(&mut self, text: &str) {
        text.chars().for_each(|character| self.type_char(character));
    }

    fn type_char(&mut self, character: char) {
        match self {
            Self::Credentials {
                email,
                focus: CredentialField::Email,
                ..
            } => {
                if !character.is_control() && email.chars().count() < MAX_EMAIL_CHARS {
                    email.push(character);
                }
            }
            Self::Credentials { password, .. } => {
                password.push(character, MAX_PASSWORD_CHARS);
            }
            Self::NewPassword {
                new_password,
                focus: NewPasswordField::NewPassword,
                ..
            } => {
                new_password.push(character, MAX_PASSWORD_CHARS);
            }
            Self::NewPassword { confirm, .. } => {
                confirm.push(character, MAX_PASSWORD_CHARS);
            }
        }
    }

    fn backspace(&mut self) {
        match self {
            Self::Credentials {
                email,
                focus: CredentialField::Email,
                ..
            } => {
                email.pop();
            }
            Self::Credentials { password, .. } => password.pop(),
            Self::NewPassword {
                new_password,
                focus: NewPasswordField::NewPassword,
                ..
            } => new_password.pop(),
            Self::NewPassword { confirm, .. } => confirm.pop(),
        }
    }

    fn next_field(&mut self) {
        match self {
            Self::Credentials { focus, .. } => {
                *focus = match focus {
                    CredentialField::Email => CredentialField::Password,
                    CredentialField::Password => CredentialField::Email,
                }
            }
            Self::NewPassword { focus, .. } => {
                *focus = match focus {
                    NewPasswordField::NewPassword => NewPasswordField::Confirm,
                    NewPasswordField::Confirm => NewPasswordField::NewPassword,
                }
            }
        }
    }

    fn submit_credentials(&mut self) -> FormKey {
        let Self::Credentials {
            email,
            password,
            focus,
        } = self
        else {
            return FormKey::Idle;
        };
        if *focus == CredentialField::Email && password.is_empty() && !email.trim().is_empty() {
            *focus = CredentialField::Password;
            return FormKey::Idle;
        }
        if email.trim().is_empty() || password.is_empty() {
            return FormKey::Invalid(EMAIL_AND_PASSWORD_REQUIRED);
        }
        FormKey::Submit(LocalStep::Password {
            email: email.trim().to_string(),
            password: password.take(),
        })
    }

    fn submit_new_password(&mut self) -> FormKey {
        let Self::NewPassword {
            email,
            auth_session,
            new_password,
            confirm,
            focus,
        } = self
        else {
            return FormKey::Idle;
        };
        if *focus == NewPasswordField::NewPassword && confirm.is_empty() && !new_password.is_empty()
        {
            *focus = NewPasswordField::Confirm;
            return FormKey::Idle;
        }
        if new_password.is_empty() || confirm.is_empty() {
            return FormKey::Invalid(NEW_PASSWORD_REQUIRED);
        }
        if new_password.expose() != confirm.expose() {
            new_password.wipe();
            confirm.wipe();
            *focus = NewPasswordField::NewPassword;
            return FormKey::Invalid(PASSWORDS_DIFFER);
        }
        confirm.wipe();
        FormKey::Submit(LocalStep::PasswordChange {
            email: email.clone(),
            auth_session: auth_session.take(),
            new_password: new_password.take(),
        })
    }

    pub fn key(&mut self, code: KeyCode) -> FormKey {
        match code {
            KeyCode::Char(character) => {
                self.type_char(character);
                FormKey::Idle
            }
            KeyCode::Backspace => {
                self.backspace();
                FormKey::Idle
            }
            KeyCode::Tab | KeyCode::BackTab | KeyCode::Up | KeyCode::Down => {
                self.next_field();
                FormKey::Idle
            }
            KeyCode::Enter if self.is_password_change() => self.submit_new_password(),
            KeyCode::Enter => self.submit_credentials(),
            KeyCode::Esc if self.is_password_change() => FormKey::BackToCredentials,
            _ => FormKey::Idle,
        }
    }
}

#[cfg(test)]
#[path = "login_form_tests.rs"]
mod tests;
