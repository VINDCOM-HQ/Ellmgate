use super::turn_history::LoadedHistory;
use super::*;

pub(crate) const ATTACHMENTS_OMITTED_HEADER: &str = "x-ellmgate-attachments-omitted";

pub(crate) const OMITTED_NOTE_LEAD: &str =
    "Files attached earlier in this conversation were left out of this request";

const MAX_CARRIED_REMOTE_FETCHES: usize = crate::openai_media::MAX_REMOTE_IMAGE_URLS;

pub(crate) fn omitted_note(count: u32) -> String {
    format!(
        "{OMITTED_NOTE_LEAD} because they are over the attachment limits or can no longer be sent ({count} left out). If you need one of them to answer, ask the user to attach it again."
    )
}

pub(crate) const TOOLS_UNAVAILABLE_HEADER: &str = "x-ellmgate-tools-unavailable";

pub(crate) fn with_tools_notice(
    mut response: axum::response::Response,
    unavailable: bool,
) -> axum::response::Response {
    if unavailable {
        response.headers_mut().insert(
            axum::http::HeaderName::from_static(TOOLS_UNAVAILABLE_HEADER),
            axum::http::HeaderValue::from_static("1"),
        );
    }
    response
}

pub(crate) fn with_attachment_notice(
    mut response: axum::response::Response,
    omitted: u32,
) -> axum::response::Response {
    if omitted == 0 {
        return response;
    }
    if let Ok(value) = axum::http::HeaderValue::from_str(&omitted.to_string()) {
        response.headers_mut().insert(
            axum::http::HeaderName::from_static(ATTACHMENTS_OMITTED_HEADER),
            value,
        );
    }
    response
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub(crate) struct StoredFile {
    pub(crate) id: Uuid,
    pub(crate) message_id: Uuid,
    pub(crate) mime: String,
    pub(crate) size_bytes: i64,
}

#[derive(Clone, Debug)]
pub(crate) enum PendingFile {
    Inline(ClientAttachment),
    Remote(String),
    Stored(StoredFile),
}

#[derive(Debug, Default)]
pub(crate) struct TurnFiles {
    pub(crate) current: Vec<ClientAttachment>,
    pub(crate) current_remote: Vec<String>,
    pub(crate) current_at: Option<usize>,
    pub(crate) carried: Vec<Vec<PendingFile>>,
    pub(crate) client_omitted: u32,
}

impl TurnFiles {
    pub(crate) fn current_count(&self) -> usize {
        self.current.len() + self.current_remote.len()
    }

    pub(crate) fn has_current(&self) -> bool {
        self.current_count() > 0
    }

    pub(crate) fn has_carried(&self) -> bool {
        self.carried.iter().any(|files| !files.is_empty())
    }

    pub(crate) fn has_any(&self) -> bool {
        self.has_current() || self.has_carried()
    }
}

fn body_files(message: &ClientMessage) -> Vec<PendingFile> {
    message
        .attachments
        .iter()
        .cloned()
        .map(PendingFile::Inline)
        .chain(
            message
                .remote_image_urls
                .iter()
                .cloned()
                .map(PendingFile::Remote),
        )
        .collect()
}

pub(crate) fn split_files(
    body: &ChatCompletionBody,
    history: &LoadedHistory,
    fresh: bool,
    stored: Vec<StoredFile>,
) -> TurnFiles {
    let stored_count = history.stored_ids.iter().flatten().count();
    let latest_user = history
        .messages
        .iter()
        .rposition(|message| message.role == MessageRole::User);
    let current_at = if fresh { latest_user } else { None };
    let from_body = |index: usize| -> Vec<PendingFile> {
        index
            .checked_sub(stored_count)
            .and_then(|position| body.messages.get(position))
            .filter(|_| fresh)
            .map(body_files)
            .unwrap_or_default()
    };
    let carried: Vec<Vec<PendingFile>> = history
        .stored_ids
        .iter()
        .enumerate()
        .map(|(index, stored_id)| match stored_id {
            Some(id) => stored
                .iter()
                .filter(|file| file.message_id == *id)
                .cloned()
                .map(PendingFile::Stored)
                .collect(),
            None if Some(index) == current_at => Vec::new(),
            None => from_body(index),
        })
        .collect();
    let latest_files = current_at.map(from_body).unwrap_or_default();
    let top_level = || fresh.then_some(body).into_iter();
    let current = top_level()
        .flat_map(|body| body.attachments.iter().cloned())
        .chain(latest_files.iter().filter_map(|file| match file {
            PendingFile::Inline(attachment) => Some(attachment.clone()),
            _ => None,
        }))
        .collect();
    let current_remote = top_level()
        .flat_map(|body| body.pending_remote_image_urls.iter().cloned())
        .chain(latest_files.iter().filter_map(|file| match file {
            PendingFile::Remote(url) => Some(url.clone()),
            _ => None,
        }))
        .collect();
    TurnFiles {
        current,
        current_remote,
        current_at,
        carried,
        client_omitted: body.client_omitted_attachments,
    }
}

pub(crate) async fn stored_files(
    db: &Db,
    authed: &AuthedUser,
    history: &LoadedHistory,
) -> Result<Vec<StoredFile>> {
    let ids: Vec<Uuid> = history.stored_ids.iter().flatten().copied().collect();
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut scoped = db.scope(authed).await?;
    let files: Vec<StoredFile> = sqlx::query_as(
        "SELECT id, message_id, mime, size_bytes
         FROM chat_message_attachments
         WHERE message_id = ANY($1)
         ORDER BY created_at ASC, id ASC",
    )
    .bind(&ids)
    .fetch_all(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(files)
}

pub(crate) struct FileScope<'a> {
    pub(crate) db: &'a Db,
    pub(crate) kek: &'a Arc<RootKek>,
    pub(crate) authed: &'a AuthContext,
    pub(crate) admin: &'a dyn AdminClient,
    pub(crate) policy: &'a AttachmentPolicy,
    pub(crate) scanner: &'a Arc<dyn AttachmentScanner>,
    pub(crate) scanning_entitled: bool,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PlacedFiles {
    pub(crate) count: usize,
    pub(crate) total_bytes: usize,
    pub(crate) current_bytes: usize,
    pub(crate) current_binaries: usize,
    pub(crate) omitted: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Budget {
    files: usize,
    bytes: usize,
    text: usize,
    max_files: usize,
    max_file: usize,
    max_total: usize,
}

impl Budget {
    pub(crate) fn for_policy(policy: &AttachmentPolicy) -> Self {
        Self {
            files: 0,
            bytes: 0,
            text: 0,
            max_files: usize::try_from(policy.max_file_count)
                .unwrap_or(usize::MAX)
                .min(MAX_FILE_COUNT),
            max_file: usize::try_from(policy.max_file_bytes)
                .unwrap_or(usize::MAX)
                .min(MAX_FILE_BYTES),
            max_total: usize::try_from(policy.max_total_bytes)
                .unwrap_or(usize::MAX)
                .min(MAX_TOTAL_BYTES),
        }
    }

    pub(crate) const fn spent(self, files: usize, bytes: usize, text: usize) -> Self {
        Self {
            files,
            bytes,
            text,
            ..self
        }
    }

    pub(crate) const fn fits_one(&self, size: usize) -> bool {
        size <= self.max_file
    }

    pub(crate) fn admits(&self, size: usize, text: bool) -> bool {
        self.files < self.max_files
            && self.bytes.saturating_add(size) <= self.max_total
            && (!text || self.text.saturating_add(size) <= MAX_INLINE_TEXT_BYTES)
    }

    pub(crate) fn take(self, size: usize, text: bool) -> Self {
        Self {
            files: self.files + 1,
            bytes: self.bytes.saturating_add(size),
            text: if text {
                self.text.saturating_add(size)
            } else {
                self.text
            },
            ..self
        }
    }
}

fn allowed_by_policy(policy: &AttachmentPolicy, mime: &str) -> bool {
    policy.enabled
        && (policy.allowed_mime_types.is_empty()
            || policy
                .allowed_mime_types
                .iter()
                .any(|allowed| allowed == mime))
}

fn carried_kind(mime: &str) -> Option<Option<AttachmentKind>> {
    if is_inline_text_mime(mime) {
        return Some(None);
    }
    Attachment::classify(mime).map(Some)
}

struct Resolved {
    filename: String,
    mime: String,
    data: Vec<u8>,
}

#[derive(sqlx::FromRow)]
struct SealedFileRow {
    data_ct: Vec<u8>,
    data_nonce: Vec<u8>,
    filename_ct: Vec<u8>,
    filename_nonce: Vec<u8>,
}

async fn stored_bytes(scope: &FileScope<'_>, file: &StoredFile) -> Option<Resolved> {
    let mut scoped = scope.db.scope(scope.authed).await.ok()?;
    let row: Option<SealedFileRow> = sqlx::query_as(
        "SELECT data_ct, data_nonce, filename_ct, filename_nonce
         FROM chat_message_attachments WHERE id = $1 AND message_id = $2",
    )
    .bind(file.id)
    .bind(file.message_id)
    .fetch_optional(scoped.tx().as_mut())
    .await
    .ok()?;
    scoped.commit().await.ok()?;
    let SealedFileRow {
        data_ct,
        data_nonce,
        filename_ct,
        filename_nonce,
    } = row?;
    let data = crate::sealed_read::open_attachment_bytes(
        scope.kek,
        scope.authed.tenant(),
        scope.authed.user(),
        file.id,
        data_ct,
        &data_nonce,
    )?;
    let filename = crate::sealed_read::open_attachment_filename(
        scope.kek,
        scope.authed.tenant(),
        scope.authed.user(),
        file.id,
        filename_ct,
        &filename_nonce,
    );
    Some(Resolved {
        filename: if filename.available {
            filename.text
        } else {
            String::from("attachment")
        },
        mime: normalize_mime(&file.mime),
        data,
    })
}

fn decoded(attachment: &ClientAttachment) -> Option<Resolved> {
    use base64::Engine as _;
    let data = base64::engine::general_purpose::STANDARD
        .decode(&attachment.data_base64)
        .ok()?;
    Some(Resolved {
        filename: sanitize_filename(&attachment.filename).ok()?,
        mime: normalize_mime(&attachment.mime_type),
        data,
    })
}

enum Sized {
    Ready(Resolved),
    Stored(StoredFile),
}

impl Sized {
    fn size(&self) -> usize {
        match self {
            Self::Ready(resolved) => resolved.data.len(),
            Self::Stored(file) => usize::try_from(file.size_bytes).unwrap_or(usize::MAX),
        }
    }

    fn mime(&self) -> String {
        match self {
            Self::Ready(resolved) => resolved.mime.clone(),
            Self::Stored(file) => normalize_mime(&file.mime),
        }
    }
}

async fn sized(
    scope: &FileScope<'_>,
    file: &PendingFile,
    remote_fetches: &mut usize,
) -> Option<Sized> {
    match file {
        PendingFile::Inline(attachment) => decoded(attachment).map(Sized::Ready),
        PendingFile::Stored(stored) => Some(Sized::Stored(stored.clone())),
        PendingFile::Remote(url) => {
            if *remote_fetches >= MAX_CARRIED_REMOTE_FETCHES {
                return None;
            }
            *remote_fetches += 1;
            crate::openai_media::fetch_remote_images(
                scope.admin,
                scope.authed,
                scope.policy,
                0,
                std::slice::from_ref(url),
            )
            .await
            .ok()?
            .first()
            .and_then(decoded)
            .map(Sized::Ready)
        }
    }
}

enum Carried {
    Text(String),
    Binary(Attachment),
}

async fn checked(scope: &FileScope<'_>, file: Sized) -> Option<Carried> {
    let resolved = match file {
        Sized::Ready(resolved) => resolved,
        Sized::Stored(stored) => stored_bytes(scope, &stored).await?,
    };
    let Resolved {
        filename,
        mime,
        data,
    } = resolved;
    let Some(kind) = Attachment::classify(&mime) else {
        let text = std::str::from_utf8(&data).ok()?;
        return Some(Carried::Text(fenced_text(&filename, text)));
    };
    verify_magic_bytes(&mime, &data).ok()?;
    if scope.scanning_entitled {
        scope.scanner.scan(&mime, &data).await.ok()?;
    }
    let data = match kind {
        AttachmentKind::Image => strip_image_metadata(&mime, &data),
        AttachmentKind::Pdf => data,
    };
    Some(Carried::Binary(Attachment {
        filename,
        mime_type: mime,
        data,
        kind,
    }))
}

struct CarryState {
    budget: Budget,
    stopped: bool,
    omitted: u32,
    remote_fetches: usize,
}

impl CarryState {
    fn leave_out(&mut self) {
        self.omitted = self.omitted.saturating_add(1);
    }
}

async fn carry_one(
    scope: &FileScope<'_>,
    state: &mut CarryState,
    file: &PendingFile,
) -> Option<Carried> {
    if state.stopped || !scope.policy.enabled {
        return None;
    }
    let sized = sized(scope, file, &mut state.remote_fetches).await?;
    let mime = sized.mime();
    let text = carried_kind(&mime)?.is_none();
    if !allowed_by_policy(scope.policy, &mime) || !state.budget.fits_one(sized.size()) {
        return None;
    }
    if !state.budget.admits(sized.size(), text) {
        state.stopped = true;
        return None;
    }
    let size = sized.size();
    let carried = checked(scope, sized).await?;
    state.budget = state.budget.take(size, text);
    Some(carried)
}

async fn carry_message(
    scope: &FileScope<'_>,
    state: &mut CarryState,
    files: &[PendingFile],
) -> Vec<Carried> {
    let mut kept: Vec<Carried> = Vec::new();
    for file in files.iter().rev() {
        match carry_one(scope, state, file).await {
            Some(carried) => kept.push(carried),
            None => state.leave_out(),
        }
    }
    kept.into_iter().rev().collect()
}

fn place_carried(message: &mut ChatMessage, kept: Vec<Carried>) {
    for carried in kept {
        match carried {
            Carried::Text(block) => append_block(&mut message.content, &block),
            Carried::Binary(attachment) => message.attachments.push(attachment),
        }
    }
}

struct CurrentFiles {
    count: usize,
    total_bytes: usize,
    inline_bytes: usize,
    binaries: usize,
}

async fn place_current(
    scope: &FileScope<'_>,
    files: &TurnFiles,
    messages: &mut Vec<ChatMessage>,
) -> Result<CurrentFiles> {
    let remote = crate::openai_media::fetch_remote_images(
        scope.admin,
        scope.authed,
        scope.policy,
        files.current.len(),
        &files.current_remote,
    )
    .await?;
    let merged: Vec<ClientAttachment> = files.current.iter().cloned().chain(remote).collect();
    let mut inline_text = String::new();
    let processed = process_attachments(
        &merged,
        &mut inline_text,
        scope.policy,
        scope.scanner,
        scope.scanning_entitled,
    )
    .await?;
    let summary = CurrentFiles {
        count: processed.count,
        total_bytes: processed.total_bytes,
        inline_bytes: processed.inline_bytes,
        binaries: processed.binaries.len(),
    };
    if inline_text.is_empty() && processed.binaries.is_empty() {
        return Ok(summary);
    }
    let at = match files.current_at {
        Some(at) if at < messages.len() => at,
        _ => {
            messages.push(ChatMessage::text(MessageRole::User, String::new()));
            messages.len() - 1
        }
    };
    if let Some(message) = messages.get_mut(at) {
        if !inline_text.is_empty() {
            append_block(&mut message.content, &inline_text);
        }
        message.attachments = processed.binaries;
    }
    Ok(summary)
}

pub(crate) async fn place_turn_files(
    scope: &FileScope<'_>,
    files: TurnFiles,
    messages: &mut Vec<ChatMessage>,
) -> Result<PlacedFiles> {
    let current = place_current(scope, &files, messages).await?;
    let mut state = CarryState {
        budget: Budget::for_policy(scope.policy).spent(
            current.count,
            current.total_bytes,
            current.inline_bytes,
        ),
        stopped: false,
        omitted: files.client_omitted,
        remote_fetches: 0,
    };
    for index in (0..files.carried.len()).rev() {
        let Some(pending) = files.carried.get(index) else {
            continue;
        };
        if pending.is_empty() {
            continue;
        }
        let kept = carry_message(scope, &mut state, pending).await;
        if let Some(message) = messages.get_mut(index) {
            place_carried(message, kept);
        }
    }
    Ok(PlacedFiles {
        count: state.budget.files,
        total_bytes: state.budget.bytes,
        current_bytes: current.total_bytes,
        current_binaries: current.binaries,
        omitted: state.omitted,
    })
}

pub(crate) fn note_omitted(messages: &mut Vec<ChatMessage>, omitted: u32) {
    if omitted > 0 {
        messages.insert(
            0,
            ChatMessage::text(MessageRole::System, omitted_note(omitted)),
        );
    }
}

#[cfg(test)]
#[path = "turn_files_tests.rs"]
mod tests;
