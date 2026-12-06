use std::time::Duration;

use futures_util::{Stream, StreamExt};

use crate::KEEPALIVE_FRAME;

enum Piece {
    Frame(String),
    End,
}

fn keepalives(interval: Duration) -> impl Stream<Item = Piece> {
    futures_util::stream::unfold((), move |()| async move {
        tokio::time::sleep(interval).await;
        Some((Piece::Frame(String::from(KEEPALIVE_FRAME)), ()))
    })
}

pub fn with_keepalive<S>(frames: S, interval: Duration) -> impl Stream<Item = String>
where
    S: Stream<Item = String>,
{
    let frames = frames
        .map(Piece::Frame)
        .chain(futures_util::stream::iter([Piece::End]));
    futures_util::stream::select(frames, keepalives(interval))
        .take_while(|piece| std::future::ready(matches!(piece, Piece::Frame(_))))
        .filter_map(|piece| {
            std::future::ready(match piece {
                Piece::Frame(frame) => Some(frame),
                Piece::End => None,
            })
        })
}
