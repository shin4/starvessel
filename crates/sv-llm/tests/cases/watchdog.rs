use super::*;
use futures_util::FutureExt;
use tokio::time::{advance, pause, Duration};

#[tokio::test]
async fn slow_thinking_survives_comments_and_partial_frames_then_times_out() {
    pause();
    let (tx, rx) = tokio::sync::mpsc::channel(1);
    let chunks = stream::unfold(rx, |mut rx| async move { rx.recv().await.map(|v| (v, rx)) });
    let mut bytes = Box::pin(watchdog_stream(
        chunks,
        Duration::from_millis(15),
        Duration::from_millis(180),
    ));
    advance(Duration::from_millis(10)).await;
    for frame in [
        ": heartbeat\n\n",
        ": ping\n\n",
        "data: ",
        "{\"type\":\"ping\"}\n\n",
    ] {
        tx.send(Ok::<_, ()>(Bytes::from_static(frame.as_bytes())))
            .await
            .unwrap();
        assert_eq!(bytes.next().await.unwrap().unwrap(), frame);
        advance(Duration::from_millis(170)).await;
        assert!(bytes.next().now_or_never().is_none());
    }
    tx.send(Ok(Bytes::new())).await.unwrap();
    assert!(bytes.next().now_or_never().is_none());
    advance(Duration::from_millis(11)).await;
    assert_eq!(bytes.next().await, Some(Err(LlmError::StreamIdleTimeout)));
    assert_eq!(bytes.next().await, None);
}

#[tokio::test(start_paused = true)]
async fn first_byte_timeout_is_distinct_from_idle() {
    let source = stream::pending::<Result<Bytes, ()>>();
    let mut bytes = Box::pin(watchdog_stream(
        source,
        Duration::from_millis(15),
        Duration::from_secs(180),
    ));
    advance(Duration::from_millis(14)).await;
    assert!(bytes.next().now_or_never().is_none());
    advance(Duration::from_millis(2)).await;
    assert_eq!(bytes.next().await, Some(Err(LlmError::ConnectTimeout)));
}
