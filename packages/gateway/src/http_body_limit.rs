use futures::StreamExt;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CappedBodyError {
    #[error("response body stream failed")]
    Transport(#[source] reqwest::Error),
    #[error("response body exceeded {limit} bytes")]
    TooLarge { limit: usize },
}

pub async fn read_body_capped(
    response: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>, CappedBodyError> {
    let mut stream = response.bytes_stream();
    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(CappedBodyError::Transport)?;
        if body.len().saturating_add(chunk.len()) > max_bytes {
            return Err(CappedBodyError::TooLarge { limit: max_bytes });
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

pub async fn read_text_capped(
    response: reqwest::Response,
    max_bytes: usize,
) -> Result<String, CappedBodyError> {
    read_body_capped(response, max_bytes)
        .await
        .map(|body| String::from_utf8_lossy(&body).to_string())
}

#[cfg(test)]
pub mod probe {
    use std::net::SocketAddr;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use axum::Router;
    use axum::body::Body;
    use axum::extract::State;
    use axum::response::{IntoResponse, Response};
    use axum::routing::get;
    use bytes::Bytes;
    use url::Url;

    const CHUNK_BYTES: usize = 64 * 1024;
    const SETTLE: Duration = Duration::from_millis(300);

    #[derive(Clone)]
    struct ProbeState {
        total_bytes: usize,
        served: Arc<AtomicUsize>,
    }

    pub struct OversizedBodyProbe {
        base: Url,
        served: Arc<AtomicUsize>,
    }

    impl OversizedBodyProbe {
        #[must_use]
        pub fn origin(&self) -> String {
            self.base.origin().ascii_serialization()
        }

        #[must_use]
        pub fn url(&self, path: &str) -> String {
            format!("{}{path}", self.origin())
        }

        pub async fn bytes_served_after_settling(&self) -> usize {
            tokio::time::sleep(SETTLE).await;
            self.served.load(Ordering::SeqCst)
        }
    }

    pub async fn spawn_oversized_body_probe(
        paths: &[&str],
        total_bytes: usize,
    ) -> OversizedBodyProbe {
        let served = Arc::new(AtomicUsize::new(0));
        let mut router = Router::new();
        for path in paths {
            router = router.route(path, get(serve_oversized_body).post(serve_oversized_body));
        }
        let router = router.with_state(ProbeState {
            total_bytes,
            served: served.clone(),
        });

        let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .expect("probe listener binds");
        let port = listener
            .local_addr()
            .expect("probe listener address")
            .port();
        let base = Url::parse(&format!("http://127.0.0.1:{port}")).expect("probe base url");
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        OversizedBodyProbe { base, served }
    }

    async fn serve_oversized_body(State(state): State<ProbeState>) -> Response {
        let filler = Bytes::from(vec![b'a'; CHUNK_BYTES]);
        let served = state.served.clone();
        let total_bytes = state.total_bytes;
        let stream = futures::stream::unfold(0usize, move |sent| {
            let filler = filler.clone();
            let served = served.clone();
            async move {
                if sent >= total_bytes {
                    return None;
                }
                let take = CHUNK_BYTES.min(total_bytes - sent);
                served.fetch_add(take, Ordering::SeqCst);
                Some((
                    Ok::<Bytes, std::io::Error>(filler.slice(0..take)),
                    sent + take,
                ))
            }
        });

        (
            [(axum::http::header::CONTENT_TYPE, "application/json")],
            Body::from_stream(stream),
        )
            .into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::probe::spawn_oversized_body_probe;
    use super::{CappedBodyError, read_body_capped};

    const PROBE_TOTAL_BYTES: usize = 128 * 1024 * 1024;
    const CAP: usize = 64 * 1024;
    const MAX_TOLERATED_SERVED_BYTES: usize = 8 * 1024 * 1024;

    #[tokio::test]
    async fn a_body_past_the_cap_stops_the_read_instead_of_buffering_the_whole_response() {
        let probe = spawn_oversized_body_probe(&["/big"], PROBE_TOTAL_BYTES).await;
        let response = reqwest::Client::new()
            .get(probe.url("/big"))
            .send()
            .await
            .expect("the probe answers");

        let error = read_body_capped(response, CAP)
            .await
            .expect_err("a body past the cap is refused");
        assert!(
            matches!(error, CappedBodyError::TooLarge { limit } if limit == CAP),
            "expected a cap refusal, got {error:?}"
        );

        let served = probe.bytes_served_after_settling().await;
        assert!(
            served < MAX_TOLERATED_SERVED_BYTES,
            "the reader must abandon the stream near the cap, but the endpoint served {served} \
             of {PROBE_TOTAL_BYTES} bytes"
        );
    }

    #[tokio::test]
    async fn a_body_within_the_cap_is_returned_whole() {
        let probe = spawn_oversized_body_probe(&["/small"], 1024).await;
        let response = reqwest::Client::new()
            .get(probe.url("/small"))
            .send()
            .await
            .expect("the probe answers");

        let body = read_body_capped(response, CAP)
            .await
            .expect("a body inside the cap is read in full");
        assert_eq!(body.len(), 1024);
    }
}
