use tracing::warn;
use uuid::Uuid;

use crate::crypto::{self, RootKek, Sealed};
use crate::ids::{TenantId, UserId};

pub const MESSAGE_CONTENT_FALLBACK: &str = "[Content unavailable]";
pub const FOLDER_NAME_FALLBACK: &str = "Unavailable folder";
pub const ATTACHMENT_FILENAME_FALLBACK: &str = "attachment";
pub const TOOL_EVENT_CONTENT_FALLBACK: &str = "[Tool result unavailable]";
pub const TOOL_EVENT_DESCRIPTION_FALLBACK: &str = "";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecryptedText {
    pub text: String,
    pub available: bool,
}

#[derive(Debug, Clone, Copy)]
enum SealedField {
    SessionTitle,
    SessionTags,
    MessageContent,
    AttachmentFilename,
    FolderName,
    ToolEventContent,
    ToolEventDescription,
    ToolEventPrompt,
}

#[must_use]
pub fn session_title_fallback(session_id: Uuid) -> String {
    let id = session_id.to_string();
    let prefix = id.get(..8).unwrap_or(&id);
    format!("Unavailable chat ({prefix})")
}

pub fn open_session_title(
    root: &RootKek,
    tenant: TenantId,
    user: UserId,
    session_id: Uuid,
    ciphertext: Vec<u8>,
    nonce: &[u8],
) -> DecryptedText {
    open_utf8(
        SealOwner { root, tenant, user },
        crypto::aad::SESSION_TITLE,
        ciphertext,
        nonce,
        || session_title_fallback(session_id),
        SealedField::SessionTitle,
        session_id,
    )
}

pub fn open_session_tags(
    root: &RootKek,
    tenant: TenantId,
    user: UserId,
    session_id: Uuid,
    ciphertext: Option<Vec<u8>>,
    nonce: Option<Vec<u8>>,
) -> (Vec<String>, bool) {
    let (Some(ciphertext), Some(nonce)) = (ciphertext, nonce) else {
        return (Vec::new(), true);
    };
    let decrypted = open_utf8(
        SealOwner { root, tenant, user },
        crypto::aad::SESSION_TAGS,
        ciphertext,
        &nonce,
        String::new,
        SealedField::SessionTags,
        session_id,
    );
    if !decrypted.available {
        return (Vec::new(), false);
    }
    let tags: Vec<String> = serde_json::from_slice(decrypted.text.as_bytes()).unwrap_or_default();
    (tags, true)
}

pub fn open_message_content(
    root: &RootKek,
    tenant: TenantId,
    user: UserId,
    message_id: Uuid,
    ciphertext: Vec<u8>,
    nonce: &[u8],
) -> DecryptedText {
    open_utf8(
        SealOwner { root, tenant, user },
        crypto::aad::MESSAGE_CONTENT,
        ciphertext,
        nonce,
        || MESSAGE_CONTENT_FALLBACK.to_string(),
        SealedField::MessageContent,
        message_id,
    )
}

pub fn open_folder_name(
    root: &RootKek,
    tenant: TenantId,
    user: UserId,
    folder_id: Uuid,
    ciphertext: Vec<u8>,
    nonce: &[u8],
) -> DecryptedText {
    open_utf8(
        SealOwner { root, tenant, user },
        crypto::aad::FOLDER_NAME,
        ciphertext,
        nonce,
        || FOLDER_NAME_FALLBACK.to_string(),
        SealedField::FolderName,
        folder_id,
    )
}

pub fn open_attachment_filename(
    root: &RootKek,
    tenant: TenantId,
    user: UserId,
    attachment_id: Uuid,
    ciphertext: Vec<u8>,
    nonce: &[u8],
) -> DecryptedText {
    open_utf8(
        SealOwner { root, tenant, user },
        crypto::aad::ATTACHMENT,
        ciphertext,
        nonce,
        || ATTACHMENT_FILENAME_FALLBACK.to_string(),
        SealedField::AttachmentFilename,
        attachment_id,
    )
}

pub fn open_tool_event_content(
    root: &RootKek,
    tenant: TenantId,
    user: UserId,
    event_id: Uuid,
    ciphertext: Vec<u8>,
    nonce: &[u8],
) -> DecryptedText {
    open_utf8(
        SealOwner { root, tenant, user },
        crypto::aad::TOOL_EVENT,
        ciphertext,
        nonce,
        || TOOL_EVENT_CONTENT_FALLBACK.to_string(),
        SealedField::ToolEventContent,
        event_id,
    )
}

pub fn open_tool_event_description(
    root: &RootKek,
    tenant: TenantId,
    user: UserId,
    event_id: Uuid,
    ciphertext: Option<Vec<u8>>,
    nonce: Option<Vec<u8>>,
) -> DecryptedText {
    let (Some(ciphertext), Some(nonce)) = (ciphertext, nonce) else {
        return DecryptedText {
            text: String::new(),
            available: true,
        };
    };
    open_utf8(
        SealOwner { root, tenant, user },
        crypto::aad::TOOL_EVENT,
        ciphertext,
        &nonce,
        || TOOL_EVENT_DESCRIPTION_FALLBACK.to_string(),
        SealedField::ToolEventDescription,
        event_id,
    )
}

pub fn open_tool_event_prompt(
    root: &RootKek,
    tenant: TenantId,
    user: UserId,
    event_id: Uuid,
    ciphertext: Option<Vec<u8>>,
    nonce: Option<Vec<u8>>,
) -> DecryptedText {
    let (Some(ciphertext), Some(nonce)) = (ciphertext, nonce) else {
        return DecryptedText {
            text: String::new(),
            available: true,
        };
    };
    open_utf8(
        SealOwner { root, tenant, user },
        crypto::aad::TOOL_EVENT,
        ciphertext,
        &nonce,
        String::new,
        SealedField::ToolEventPrompt,
        event_id,
    )
}

pub fn open_attachment_bytes(
    root: &RootKek,
    tenant: TenantId,
    user: UserId,
    attachment_id: Uuid,
    ciphertext: Vec<u8>,
    nonce: &[u8],
) -> Option<Vec<u8>> {
    let nonce_arr = parse_nonce(nonce, SealedField::AttachmentFilename, attachment_id)?;
    crypto::open(
        root,
        tenant,
        user,
        crypto::aad::ATTACHMENT,
        &Sealed {
            ciphertext,
            nonce: nonce_arr,
        },
    )
    .inspect_err(|_| {
        warn!(
            event = "sealed_content_unavailable",
            field = "attachment_bytes",
            resource_id = %attachment_id,
            reason = "decrypt_failed",
        );
    })
    .ok()
}

#[derive(Clone, Copy)]
struct SealOwner<'a> {
    root: &'a RootKek,
    tenant: TenantId,
    user: UserId,
}

fn open_utf8(
    owner: SealOwner<'_>,
    aad: &[u8],
    ciphertext: Vec<u8>,
    nonce: &[u8],
    fallback: impl FnOnce() -> String,
    field: SealedField,
    resource_id: Uuid,
) -> DecryptedText {
    let SealOwner { root, tenant, user } = owner;
    let Some(nonce_arr) = parse_nonce(nonce, field, resource_id) else {
        return DecryptedText {
            text: fallback(),
            available: false,
        };
    };
    match crypto::open(
        root,
        tenant,
        user,
        aad,
        &Sealed {
            ciphertext,
            nonce: nonce_arr,
        },
    ) {
        Ok(pt) => match String::from_utf8(pt) {
            Ok(text) => DecryptedText {
                text,
                available: true,
            },
            Err(_) => {
                warn!(
                    event = "sealed_content_unavailable",
                    field = ?field,
                    resource_id = %resource_id,
                    reason = "invalid_utf8",
                );
                DecryptedText {
                    text: fallback(),
                    available: false,
                }
            }
        },
        Err(_) => {
            warn!(
                event = "sealed_content_unavailable",
                field = ?field,
                resource_id = %resource_id,
                reason = "decrypt_failed",
            );
            DecryptedText {
                text: fallback(),
                available: false,
            }
        }
    }
}

fn parse_nonce(nonce: &[u8], field: SealedField, resource_id: Uuid) -> Option<[u8; 12]> {
    nonce.try_into().ok().or_else(|| {
        warn!(
            event = "sealed_content_unavailable",
            field = ?field,
            resource_id = %resource_id,
            reason = "bad_nonce_length",
        );
        None
    })
}

#[cfg(test)]
mod tests {
    use secrecy::SecretString;

    use super::*;
    use crate::crypto::RootKek;

    fn root() -> RootKek {
        RootKek::from_secret(&SecretString::from("x".repeat(32))).expect("root kek")
    }

    fn ids() -> (TenantId, UserId, Uuid) {
        (
            TenantId::new(uuid::Uuid::now_v7()),
            UserId::new(uuid::Uuid::now_v7()),
            uuid::Uuid::now_v7(),
        )
    }

    #[test]
    fn wrong_key_returns_fallback_without_panic() {
        let kek_a = root();
        let kek_b = RootKek::from_secret(&SecretString::from("y".repeat(32))).expect("root kek");
        let (tenant, user, session_id) = ids();
        let sealed =
            crypto::seal(&kek_a, tenant, user, crypto::aad::SESSION_TITLE, b"hello").expect("seal");
        let out = open_session_title(
            &kek_b,
            tenant,
            user,
            session_id,
            sealed.ciphertext,
            &sealed.nonce,
        );
        assert!(!out.available);
        assert!(out.text.starts_with("Unavailable chat"));
    }

    #[test]
    fn matching_key_round_trips() {
        let kek = root();
        let (tenant, user, session_id) = ids();
        let sealed =
            crypto::seal(&kek, tenant, user, crypto::aad::SESSION_TITLE, b"My chat").expect("seal");
        let out = open_session_title(
            &kek,
            tenant,
            user,
            session_id,
            sealed.ciphertext,
            &sealed.nonce,
        );
        assert!(out.available);
        assert_eq!(out.text, "My chat");
    }

    #[test]
    fn absent_tags_are_available_empty() {
        let kek = root();
        let (tenant, user, session_id) = ids();
        let (tags, available) = open_session_tags(&kek, tenant, user, session_id, None, None);
        assert!(available);
        assert!(tags.is_empty());
    }
}
