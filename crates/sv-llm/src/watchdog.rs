use crate::LlmError;
use bytes::Bytes;
use futures_util::{stream, Stream, StreamExt};
use tokio::time::{timeout_at, Duration, Instant};

/// Wrap raw bytes before SSE decoding so even comments and split frames count.
pub fn watchdog_stream<E>(
    input: impl Stream<Item = Result<Bytes, E>>,
    first: Duration,
    idle: Duration,
) -> impl Stream<Item = Result<Bytes, LlmError>> {
    let state = (
        Box::pin(input),
        Instant::now() + first,
        LlmError::ConnectTimeout,
    );
    stream::try_unfold(state, move |(mut input, deadline, error)| async move {
        loop {
            match timeout_at(deadline, input.next()).await {
                Err(_) => return Err(error),
                Ok(None) => return Ok(None),
                Ok(Some(Err(_))) => return Err(LlmError::Transport),
                Ok(Some(Ok(bytes))) if bytes.is_empty() => continue,
                Ok(Some(Ok(bytes))) => {
                    let next = (input, Instant::now() + idle, LlmError::StreamIdleTimeout);
                    return Ok(Some((bytes, next)));
                }
            }
        }
    })
}
