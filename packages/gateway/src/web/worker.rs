use std::io::{Read, Write};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::sync::Semaphore;

use crate::web::extract::{ExtractedPage, extract_html};
use crate::web::fetch::MAX_BODY_BYTES;
use crate::web::pdf::read_pdf_text_guarded;
use ellmgate_gateway_api::web::FetchFormat;

pub const EXTRACT_WORKER_ARG: &str = "--ellmgate-internal-extract-worker";
pub const EXTRACTION_TIMEOUT: Duration = Duration::from_secs(10);
pub const MAX_CONCURRENT_EXTRACTIONS: usize = 4;
pub const WORKER_ADDRESS_SPACE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub const WORKER_CPU_SECONDS: u64 = 20;
const WORKER_CPU_GRACE_SECONDS: u64 = 5;
const WORKER_STACK_BYTES: usize = 64 * 1024 * 1024;
const MAX_JOB_HEADER_BYTES: usize = 16 * 1024;
const MAX_WORKER_OUTPUT_BYTES: usize = 4 * MAX_BODY_BYTES + 64 * 1024;

static EXTRACTION_SLOTS: Semaphore = Semaphore::const_new(MAX_CONCURRENT_EXTRACTIONS);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkerFailure {
    Unreadable,
    TimedOut,
    ReaderUnavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ExtractionJob {
    Pdf,
    Html { url: String, format: FetchFormat },
}

pub fn extraction_slots() -> &'static Semaphore {
    &EXTRACTION_SLOTS
}

pub fn worker_requested() -> bool {
    ellmgate_process_self::arguments_os()
        .first()
        .is_some_and(|argument| argument == EXTRACT_WORKER_ARG)
}

pub const WORKER_LIMITS: gateway_process_limits::ProcessLimits =
    gateway_process_limits::ProcessLimits {
        cpu_seconds: WORKER_CPU_SECONDS,
        cpu_grace_seconds: WORKER_CPU_GRACE_SECONDS,
        address_space_bytes: WORKER_ADDRESS_SPACE_BYTES,
    };

pub fn apply_worker_limits() -> Result<(), gateway_process_limits::LimitError> {
    gateway_process_limits::apply(WORKER_LIMITS)
}

pub fn split_job(input: &[u8]) -> Option<(ExtractionJob, &[u8])> {
    let window = &input[..input.len().min(MAX_JOB_HEADER_BYTES)];
    let newline = window.iter().position(|byte| *byte == b'\n')?;
    let job = serde_json::from_slice(&input[..newline]).ok()?;
    Some((job, &input[newline + 1..]))
}

pub fn perform_job(job: &ExtractionJob, body: &[u8]) -> Result<Vec<u8>, WorkerFailure> {
    match job {
        ExtractionJob::Pdf => {
            let text = read_pdf_text_guarded(body)?;
            serde_json::to_vec(&text).map_err(|_| WorkerFailure::Unreadable)
        }
        ExtractionJob::Html { url, format } => {
            let page = catch_unwind(AssertUnwindSafe(|| {
                extract_html(&String::from_utf8_lossy(body), url, *format)
            }))
            .map_err(|_| WorkerFailure::Unreadable)?;
            serde_json::to_vec(&page).map_err(|_| WorkerFailure::Unreadable)
        }
    }
}

fn perform_on_large_stack(input: Vec<u8>) -> Result<Vec<u8>, WorkerFailure> {
    let handle = std::thread::Builder::new()
        .stack_size(WORKER_STACK_BYTES)
        .spawn(move || {
            let (job, body) = split_job(&input).ok_or(WorkerFailure::Unreadable)?;
            perform_job(&job, body)
        })
        .map_err(|_| WorkerFailure::ReaderUnavailable)?;
    handle.join().unwrap_or(Err(WorkerFailure::Unreadable))
}

pub fn run_worker() -> i32 {
    std::panic::set_hook(Box::new(|_| {}));
    if apply_worker_limits().is_err() {
        return 3;
    }
    let mut input = Vec::new();
    let limit = u64::try_from(MAX_BODY_BYTES + MAX_JOB_HEADER_BYTES + 1).unwrap_or(u64::MAX);
    if std::io::stdin()
        .lock()
        .take(limit)
        .read_to_end(&mut input)
        .is_err()
    {
        return 2;
    }
    let Ok(encoded) = perform_on_large_stack(input) else {
        return 1;
    };
    let mut stdout = std::io::stdout().lock();
    if stdout.write_all(&encoded).is_err() || stdout.flush().is_err() {
        return 2;
    }
    0
}

async fn run_worker_process(
    program: &Path,
    job: &ExtractionJob,
    bytes: Vec<u8>,
) -> Result<Vec<u8>, WorkerFailure> {
    let mut header = serde_json::to_vec(job).map_err(|_| WorkerFailure::Unreadable)?;
    header.push(b'\n');
    let mut child = tokio::process::Command::new(program)
        .arg(EXTRACT_WORKER_ARG)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| {
            tracing::warn!(error = %error, "the content extraction process could not be started");
            WorkerFailure::ReaderUnavailable
        })?;
    let mut stdin = child.stdin.take().ok_or(WorkerFailure::ReaderUnavailable)?;
    let feed = tokio::spawn(async move {
        if stdin.write_all(&header).await.is_ok() {
            let _ = stdin.write_all(&bytes).await;
        }
        let _ = stdin.shutdown().await;
    });
    let output = child
        .wait_with_output()
        .await
        .map_err(|_| WorkerFailure::Unreadable)?;
    feed.abort();
    if !output.status.success() || output.stdout.len() > MAX_WORKER_OUTPUT_BYTES {
        return Err(WorkerFailure::Unreadable);
    }
    Ok(output.stdout)
}

pub async fn run_in_worker_with<T: DeserializeOwned>(
    slots: &Semaphore,
    program: &Path,
    job: &ExtractionJob,
    bytes: Vec<u8>,
    limit: Duration,
) -> Result<T, WorkerFailure> {
    let work = async {
        let _slot = slots
            .acquire()
            .await
            .map_err(|_| WorkerFailure::ReaderUnavailable)?;
        let stdout = run_worker_process(program, job, bytes).await?;
        serde_json::from_slice(&stdout).map_err(|_| WorkerFailure::Unreadable)
    };
    tokio::time::timeout(limit, work)
        .await
        .unwrap_or(Err(WorkerFailure::TimedOut))
}

pub async fn run_in_worker<T: DeserializeOwned>(
    program: &Path,
    job: &ExtractionJob,
    bytes: Vec<u8>,
    limit: Duration,
) -> Result<T, WorkerFailure> {
    run_in_worker_with(extraction_slots(), program, job, bytes, limit).await
}

pub async fn run_in_process_with<T, F>(
    slots: &Semaphore,
    limit: Duration,
    work: F,
) -> Result<T, WorkerFailure>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, WorkerFailure> + Send + 'static,
{
    let guarded = async {
        let _slot = slots
            .acquire()
            .await
            .map_err(|_| WorkerFailure::ReaderUnavailable)?;
        tokio::task::spawn_blocking(work)
            .await
            .unwrap_or(Err(WorkerFailure::Unreadable))
    };
    tokio::time::timeout(limit, guarded)
        .await
        .unwrap_or(Err(WorkerFailure::TimedOut))
}

fn worker_program() -> Result<PathBuf, WorkerFailure> {
    ellmgate_process_self::image_path().map_err(|_| WorkerFailure::ReaderUnavailable)
}

pub async fn extract_isolated_html(
    html: Vec<u8>,
    url: String,
    format: FetchFormat,
) -> Result<ExtractedPage, WorkerFailure> {
    if cfg!(test) {
        return run_in_process_with(extraction_slots(), EXTRACTION_TIMEOUT, move || {
            Ok(extract_html(&String::from_utf8_lossy(&html), &url, format))
        })
        .await;
    }
    let program = worker_program()?;
    run_in_worker(
        &program,
        &ExtractionJob::Html { url, format },
        html,
        EXTRACTION_TIMEOUT,
    )
    .await
}

pub async fn extract_isolated_pdf(
    bytes: Vec<u8>,
) -> Result<crate::web::pdf::PdfText, WorkerFailure> {
    if cfg!(test) {
        return run_in_process_with(extraction_slots(), EXTRACTION_TIMEOUT, move || {
            read_pdf_text_guarded(&bytes)
        })
        .await;
    }
    let program = worker_program()?;
    run_in_worker(&program, &ExtractionJob::Pdf, bytes, EXTRACTION_TIMEOUT).await
}

#[cfg(test)]
#[path = "worker_tests.rs"]
mod tests;
