use super::*;

fn typed(form: &mut LoginForm, text: &str) {
    text.chars().for_each(|character| {
        form.key(KeyCode::Char(character));
    });
}

#[test]
fn the_form_starts_on_the_email_unless_one_is_remembered() {
    assert!(matches!(
        LoginForm::credentials(String::new()),
        LoginForm::Credentials {
            focus: CredentialField::Email,
            ..
        }
    ));
    assert!(matches!(
        LoginForm::credentials(String::from("a@corp.example")),
        LoginForm::Credentials {
            focus: CredentialField::Password,
            ..
        }
    ));
}

#[test]
fn enter_on_the_email_moves_to_the_password_and_then_submits() {
    let mut form = LoginForm::credentials(String::new());
    typed(&mut form, " member@corp.example ");
    assert!(matches!(form.key(KeyCode::Enter), FormKey::Idle));
    typed(&mut form, "correct horse");
    let FormKey::Submit(LocalStep::Password { email, password }) = form.key(KeyCode::Enter) else {
        panic!("the credentials are submitted");
    };
    assert_eq!(email, "member@corp.example");
    assert_eq!(password.expose(), "correct horse");
    let LoginForm::Credentials { password, .. } = &form else {
        panic!("the form stays on the credentials");
    };
    assert!(password.is_empty(), "the typed password leaves the form");
}

#[test]
fn an_empty_field_is_refused_before_anything_is_sent() {
    let mut form = LoginForm::credentials(String::new());
    form.key(KeyCode::Tab);
    assert!(matches!(
        form.key(KeyCode::Enter),
        FormKey::Invalid(EMAIL_AND_PASSWORD_REQUIRED)
    ));
}

#[test]
fn backspace_and_tab_edit_the_focused_field_only() {
    let mut form = LoginForm::credentials(String::new());
    typed(&mut form, "ab");
    form.key(KeyCode::Backspace);
    form.key(KeyCode::Tab);
    typed(&mut form, "pw");
    let LoginForm::Credentials {
        email, password, ..
    } = &form
    else {
        panic!("credentials");
    };
    assert_eq!(email, "a");
    assert_eq!(password.expose(), "pw");
}

#[test]
fn a_paste_goes_into_the_focused_field() {
    let mut form = LoginForm::credentials(String::from("a@corp.example"));
    form.paste("from-a-password-manager");
    let LoginForm::Credentials { password, .. } = &form else {
        panic!("credentials");
    };
    assert_eq!(password.expose(), "from-a-password-manager");
}

#[test]
fn the_new_password_must_be_typed_twice_alike() {
    let mut form = LoginForm::new_password(
        String::from("a@corp.example"),
        Secret::from_text(String::from("session")),
    );
    typed(&mut form, "first-choice-1");
    form.key(KeyCode::Enter);
    typed(&mut form, "other-choice-2");
    assert!(matches!(
        form.key(KeyCode::Enter),
        FormKey::Invalid(PASSWORDS_DIFFER)
    ));
    let LoginForm::NewPassword {
        new_password,
        confirm,
        focus,
        ..
    } = &form
    else {
        panic!("still changing the password");
    };
    assert!(new_password.is_empty() && confirm.is_empty());
    assert_eq!(*focus, NewPasswordField::NewPassword);
}

#[test]
fn a_matching_new_password_is_sent_with_the_session() {
    let mut form = LoginForm::new_password(
        String::from("a@corp.example"),
        Secret::from_text(String::from("session")),
    );
    typed(&mut form, "my-own-password-1");
    form.key(KeyCode::Tab);
    typed(&mut form, "my-own-password-1");
    let FormKey::Submit(LocalStep::PasswordChange {
        email,
        auth_session,
        new_password,
    }) = form.key(KeyCode::Enter)
    else {
        panic!("the change is submitted");
    };
    assert_eq!(email, "a@corp.example");
    assert_eq!(auth_session.expose(), "session");
    assert_eq!(new_password.expose(), "my-own-password-1");
}

#[test]
fn escape_leaves_the_password_change_for_the_sign_in() {
    let mut form = LoginForm::new_password(String::new(), Secret::new());
    assert!(matches!(form.key(KeyCode::Esc), FormKey::BackToCredentials));
    let mut credentials = LoginForm::credentials(String::new());
    assert!(matches!(credentials.key(KeyCode::Esc), FormKey::Idle));
}

#[test]
fn control_characters_never_enter_a_field() {
    let mut form = LoginForm::credentials(String::new());
    form.key(KeyCode::Char('\u{1b}'));
    assert_eq!(form.email(), "");
}
