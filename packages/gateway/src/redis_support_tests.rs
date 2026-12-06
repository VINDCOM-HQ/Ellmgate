use std::time::Instant;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;

#[derive(Clone, Copy)]
pub(crate) enum Answer {
    Stored,
    Exists,
    Silent,
}

async fn stand_in_redis(answers: Vec<Answer>) -> Result<String, std::io::Error> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    tokio::spawn(async move {
        let Ok((mut stream, _)) = listener.accept().await else {
            return;
        };
        let mut answers = answers.into_iter();
        let mut buffer = vec![0u8; 4096];
        while let Ok(read) = stream.read(&mut buffer).await {
            if read == 0 {
                break;
            }
            let text = String::from_utf8_lossy(&buffer[..read]).to_string();
            let setup = text.matches("SETINFO").count();
            let mut reply = "+OK\r\n".repeat(setup);
            if text.contains("\r\nNX\r\n") {
                match answers.next() {
                    Some(Answer::Stored) => reply.push_str("+OK\r\n"),
                    Some(Answer::Exists) => reply.push_str("$-1\r\n"),
                    Some(Answer::Silent) | None => {}
                }
            }
            if !reply.is_empty() && stream.write_all(reply.as_bytes()).await.is_err() {
                break;
            }
        }
    });
    Ok(format!("redis://{address}"))
}

pub(crate) async fn manager(
    answers: Vec<Answer>,
) -> Result<ConnectionManager, Box<dyn std::error::Error>> {
    let url = stand_in_redis(answers).await?;
    Ok(connect(redis::Client::open(url)?).await?)
}

#[tokio::test]
async fn a_key_is_reserved_once_and_then_reported_as_replayed()
-> Result<(), Box<dyn std::error::Error>> {
    let redis = manager(vec![Answer::Stored, Answer::Exists]).await?;
    assert_eq!(
        reserve_once(&redis, "ibgw:test:k", 60).await,
        Reservation::Fresh
    );
    assert_eq!(
        reserve_once(&redis, "ibgw:test:k", 60).await,
        Reservation::Replayed
    );
    Ok(())
}

#[tokio::test]
async fn a_redis_that_stops_answering_is_unavailable_within_the_response_timeout()
-> Result<(), Box<dyn std::error::Error>> {
    let redis = manager(vec![Answer::Silent]).await?;
    let started = Instant::now();
    assert_eq!(
        reserve_once(&redis, "ibgw:test:slow", 60).await,
        Reservation::Unavailable
    );
    let waited = started.elapsed();
    assert!(waited >= RESPONSE_TIMEOUT, "{waited:?}");
    assert!(waited < RESPONSE_TIMEOUT * 4, "{waited:?}");
    Ok(())
}
