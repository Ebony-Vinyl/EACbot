use super::protocol::*;
use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[derive(Debug, Clone)]
pub struct TransportLimits {
    pub frame_bytes: usize,
    pub pending_bytes: usize,
    pub pending_frames: usize,
    pub offline: Duration,
    pub shutdown: Duration,
}
impl Default for TransportLimits {
    fn default() -> Self { Self { frame_bytes: MAX_FRAME, pending_bytes: PENDING_WRITE_BYTES, pending_frames: PENDING_WRITE_FRAMES, offline: Duration::from_millis(OFFLINE_MS), shutdown: Duration::from_millis(SHUTDOWN_MS) } }
}
impl TransportLimits {
    fn clamp(&mut self) { self.frame_bytes = self.frame_bytes.min(MAX_FRAME).max(1); self.pending_bytes = self.pending_bytes.min(PENDING_WRITE_BYTES).max(1); self.pending_frames = self.pending_frames.min(PENDING_WRITE_FRAMES).max(1); self.offline = self.offline.min(Duration::from_millis(OFFLINE_MS)); self.shutdown = self.shutdown.min(Duration::from_millis(SHUTDOWN_MS)); }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportStatus { Connected, Backpressure, Eof, InvalidFrame(ErrorCode), ReadFailed, WriteFailed, Blocked, Shutdown, ThreadPanicked }
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SendOutcome { Queued, SnapshotReplaced }
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SendFailure { Full, Closed, Invalid(ErrorCode) }
#[derive(Debug)]
pub struct SendError { pub reason: SendFailure, pub message: Message }

pub struct NdjsonDecoder { frame: Vec<u8>, limit: usize, failed: bool }
impl NdjsonDecoder {
    pub fn new(limit: usize) -> Self { Self { frame: Vec::new(), limit: limit.min(MAX_FRAME), failed: false } }
    pub fn push(&mut self, bytes: &[u8]) -> Check<Vec<Message>> {
        if self.failed { return Err(ProtocolError::new(ErrorCode::DesktopUnavailable)); }
        let mut messages = Vec::new();
        for byte in bytes {
            if *byte == b'\n' {
                let message = match parse_frame(&self.frame) { Ok(message) => message, Err(error) => { self.failed = true; self.frame.clear(); return Err(error); } };
                self.frame.clear(); messages.push(message);
            } else {
                if self.frame.len() == self.limit { self.failed = true; self.frame.clear(); return Err(ProtocolError::new(ErrorCode::FrameTooLarge)); }
                self.frame.push(*byte);
            }
        }
        Ok(messages)
    }
    pub fn finish(&mut self) -> bool { let complete = self.frame.is_empty(); self.frame.clear(); self.failed = true; complete }
}

struct QueuedFrame { bytes: Vec<u8>, snapshot_scope: Option<(String, u64)> }
struct WriteQueue {
    frames: VecDeque<QueuedFrame>,
    bytes: usize,
    active_bytes: usize,
    active_frames: usize,
    closed: bool,
    closing: bool,
    shutdown_frame: Option<QueuedFrame>,
    last_snapshot: Option<Instant>,
}
impl WriteQueue {
    fn new() -> Self { Self { frames: VecDeque::new(), bytes: 0, active_bytes: 0, active_frames: 0, closed: false, closing: false, shutdown_frame: None, last_snapshot: None } }
    fn push(&mut self, frame: QueuedFrame, limits: &TransportLimits) -> Result<SendOutcome, SendFailure> {
        if self.closed || self.closing { return Err(SendFailure::Closed); }
        let replace = frame.snapshot_scope.as_ref().and_then(|scope| self.frames.iter().rposition(|prior| prior.snapshot_scope.as_ref() == Some(scope)));
        let replaced_bytes = replace.map(|index| self.frames[index].bytes.len()).unwrap_or(0);
        let next_count = self.frames.len() + self.active_frames + usize::from(replace.is_none());
        let next_bytes = self.bytes + self.active_bytes - replaced_bytes + frame.bytes.len();
        if next_count > limits.pending_frames || next_bytes > limits.pending_bytes { return Err(SendFailure::Full); }
        if let Some(index) = replace { self.frames.remove(index); }
        self.bytes = self.bytes - replaced_bytes + frame.bytes.len(); self.frames.push_back(frame);
        Ok(if replace.is_some() { SendOutcome::SnapshotReplaced } else { SendOutcome::Queued })
    }
    fn pop(&mut self) -> Option<QueuedFrame> {
        let frame = self.frames.pop_front()?; self.bytes -= frame.bytes.len(); self.active_bytes += frame.bytes.len(); self.active_frames += 1; Some(frame)
    }
    fn complete(&mut self, bytes: usize) { self.active_bytes = self.active_bytes.saturating_sub(bytes); self.active_frames = self.active_frames.saturating_sub(1); }
}

struct Shared { queue: Mutex<WriteQueue>, changed: Condvar, status: Arc<dyn Fn(TransportStatus) + Send + Sync>, wake: Arc<dyn Fn() + Send + Sync> }
impl Shared {
    fn status(&self, status: TransportStatus) { (self.status)(status); (self.wake)(); }
    fn fail(&self, status: TransportStatus) {
        if let Ok(mut queue) = self.queue.lock() { queue.closed = true; }
        self.changed.notify_all(); self.status(status);
        eprintln!("eacbot transport: {status:?}");
    }
}

pub struct TransportHandle {
    shared: Arc<Shared>,
    inbox: mpsc::Receiver<Message>,
    limits: TransportLimits,
    reader: Option<JoinHandle<()>>,
    writer: Option<JoinHandle<()>>,
}

impl TransportHandle {
    pub fn send(&self, message: Message) -> Result<SendOutcome, SendError> {
        let frame = match frame_for(&message, &self.limits) { Ok(frame) => frame, Err(error) => return Err(SendError { reason: SendFailure::Invalid(error.code), message }) };
        let outcome = match self.shared.queue.lock() { Ok(mut queue) => queue.push(frame, &self.limits), Err(_) => Err(SendFailure::Closed) };
        match outcome {
            Ok(outcome) => { self.shared.changed.notify_all(); Ok(outcome) }
            Err(reason) => { if reason == SendFailure::Full { self.shared.status(TransportStatus::Backpressure); } Err(SendError { reason, message }) }
        }
    }
    pub fn try_recv(&self) -> Result<Message, mpsc::TryRecvError> { self.inbox.try_recv() }
    pub fn recv_timeout(&self, timeout: Duration) -> Result<Message, mpsc::RecvTimeoutError> { self.inbox.recv_timeout(timeout) }
    pub fn pending(&self) -> (usize, usize) { self.shared.queue.lock().map(|queue| (queue.frames.len() + queue.active_frames, queue.bytes + queue.active_bytes)).unwrap_or_default() }
    pub fn is_closed(&self) -> bool { self.shared.queue.lock().map(|queue| queue.closed).unwrap_or(true) }
    /// Arbitrary blocking Read/Write implementations must be interrupted by their owner to join all threads.
    pub fn shutdown(&mut self, reason: &str) -> bool {
        let shutdown = Message::Shutdown(Shutdown { protocol: DAOZAI_PROTOCOL, id: "transport-shutdown".into(), reason: reason.into() });
        let Ok(frame) = frame_for(&shutdown, &self.limits) else { return false; };
        if let Ok(mut queue) = self.shared.queue.lock() {
            if !queue.closed { queue.closing = true; queue.shutdown_frame = Some(frame); }
        }
        self.shared.changed.notify_all();
        let deadline = Instant::now() + self.limits.shutdown;
        loop {
            let reader_done = self.reader.as_ref().is_none_or(JoinHandle::is_finished);
            let writer_done = self.writer.as_ref().is_none_or(JoinHandle::is_finished);
            if reader_done && writer_done { break; }
            let remaining = deadline.saturating_duration_since(Instant::now()); if remaining.is_zero() { break; }
            let Ok(queue) = self.shared.queue.lock() else { break; };
            let _ = self.shared.changed.wait_timeout(queue, remaining.min(Duration::from_millis(10)));
        }
        let joined = self.reader.as_ref().is_none_or(JoinHandle::is_finished) && self.writer.as_ref().is_none_or(JoinHandle::is_finished);
        if !joined { self.shared.fail(TransportStatus::Blocked); }
        if self.reader.as_ref().is_some_and(JoinHandle::is_finished) { if let Some(handle) = self.reader.take() { let _ = handle.join(); } }
        if self.writer.as_ref().is_some_and(JoinHandle::is_finished) { if let Some(handle) = self.writer.take() { let _ = handle.join(); } }
        joined
    }
}
impl Drop for TransportHandle {
    fn drop(&mut self) { if let Ok(mut queue) = self.shared.queue.lock() { queue.closed = true; } self.shared.changed.notify_all(); }
}

fn frame_for(message: &Message, limits: &TransportLimits) -> Check<QueuedFrame> {
    let frame = encode_message(message)?;
    if frame.len() > limits.frame_bytes { return Err(ProtocolError::new(ErrorCode::FrameTooLarge)); }
    let snapshot_scope = match message { Message::Snapshot(snapshot) => Some((snapshot.workspace_id.clone(), snapshot.generation)), _ => None };
    let mut bytes = frame.into_bytes(); bytes.push(b'\n'); Ok(QueuedFrame { bytes, snapshot_scope })
}

fn write_frame(writer: &mut impl Write, frame: &[u8], shared: &Shared, limits: &TransportLimits) -> io::Result<()> {
    let started = Instant::now(); let mut offset = 0;
    loop {
        if shared.queue.lock().map(|queue| queue.closed).unwrap_or(true) { return Err(io::ErrorKind::BrokenPipe.into()); }
        let result = if offset < frame.len() {
            match writer.write(&frame[offset..]) { Ok(0) => Err(io::ErrorKind::WriteZero.into()), Ok(written) => { offset += written; continue; }, Err(error) => Err(error) }
        } else { writer.flush() };
        match result {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                if started.elapsed() >= limits.offline { return Err(io::ErrorKind::TimedOut.into()); }
                let queue = shared.queue.lock().map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                let _ = shared.changed.wait_timeout(queue, Duration::from_millis(5));
            }
            Err(error) => return Err(error),
        }
    }
}

pub fn spawn_transport<R, W, F, S>(mut reader: R, mut writer: W, wake: F, mut limits: TransportLimits, status_sink: S) -> TransportHandle
where R: Read + Send + 'static, W: Write + Send + 'static, F: Fn() + Send + Sync + 'static, S: Fn(TransportStatus) + Send + Sync + 'static {
    limits.clamp();
    let shared = Arc::new(Shared { queue: Mutex::new(WriteQueue::new()), changed: Condvar::new(), status: Arc::new(status_sink), wake: Arc::new(wake) });
    let (sender, inbox) = mpsc::sync_channel(limits.pending_frames);
    let reader_shared = shared.clone(); let reader_limits = limits.clone();
    let reader_thread = thread::spawn(move || {
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut decoder = NdjsonDecoder::new(reader_limits.frame_bytes); let mut buffer = [0u8; 4_096];
            loop {
                if reader_shared.queue.lock().map(|queue| queue.closed).unwrap_or(true) { break; }
                match reader.read(&mut buffer) {
                    Ok(0) => { decoder.finish(); reader_shared.fail(TransportStatus::Eof); break; }
                    Ok(count) => match decoder.push(&buffer[..count]) {
                        Ok(messages) => for message in messages {
                            if sender.try_send(message).is_err() { reader_shared.fail(TransportStatus::Backpressure); return; }
                            (reader_shared.wake)();
                        },
                        Err(error) => { reader_shared.fail(TransportStatus::InvalidFrame(error.code)); break; }
                    },
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => (),
                    Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                        let Ok(queue) = reader_shared.queue.lock() else { break; }; let _ = reader_shared.changed.wait_timeout(queue, Duration::from_millis(5));
                    }
                    Err(_) => { reader_shared.fail(TransportStatus::ReadFailed); break; }
                }
            }
        }));
        if outcome.is_err() { reader_shared.fail(TransportStatus::ThreadPanicked); }
        reader_shared.changed.notify_all();
    });
    let writer_shared = shared.clone(); let writer_limits = limits.clone();
    let writer_thread = thread::spawn(move || {
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            loop {
                let mut queue = match writer_shared.queue.lock() { Ok(queue) => queue, Err(_) => return };
                while queue.frames.is_empty() && !queue.closed && !queue.closing { queue = match writer_shared.changed.wait(queue) { Ok(queue) => queue, Err(_) => return }; }
                if queue.closed { return; }
                let (frame, shutdown) = if let Some(frame) = queue.pop() { (frame, false) }
                    else if let Some(frame) = queue.shutdown_frame.take() { queue.active_bytes += frame.bytes.len(); queue.active_frames += 1; (frame, true) }
                    else { return; };
                if frame.snapshot_scope.is_some() {
                    while let Some(last) = queue.last_snapshot {
                        let wait = Duration::from_millis(1_000 / SNAPSHOTS_PER_SECOND).saturating_sub(last.elapsed());
                        if wait.is_zero() || queue.closed { break; }
                        let waited = writer_shared.changed.wait_timeout(queue, wait);
                        queue = match waited { Ok((queue, _)) => queue, Err(_) => return };
                    }
                }
                drop(queue);
                if let Err(error) = write_frame(&mut writer, &frame.bytes, &writer_shared, &writer_limits) {
                    writer_shared.fail(if error.kind() == io::ErrorKind::TimedOut { TransportStatus::Blocked } else { TransportStatus::WriteFailed }); return;
                }
                if let Ok(mut queue) = writer_shared.queue.lock() { queue.complete(frame.bytes.len()); if frame.snapshot_scope.is_some() { queue.last_snapshot = Some(Instant::now()); } if shutdown { queue.closed = true; } }
                writer_shared.changed.notify_all(); (writer_shared.wake)();
                if shutdown { writer_shared.status(TransportStatus::Shutdown); return; }
            }
        }));
        if outcome.is_err() { writer_shared.fail(TransportStatus::ThreadPanicked); }
        drop(writer); writer_shared.changed.notify_all();
    });
    shared.status(TransportStatus::Connected);
    TransportHandle { shared, inbox, limits, reader: Some(reader_thread), writer: Some(writer_thread) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    fn ping() -> Message { Message::Ping(Ping { protocol: 1, id: "ping-fixture".into(), at: "2026-12-11T03:04:05Z".into() }) }
    #[test]
    fn decoder_handles_split_multibyte_multiple_frames_and_eof() {
        let mut message = ping(); if let Message::Ping(value) = &mut message { value.id = "ping-🚀".into(); }
        let frame = format!("{}\n", encode_message(&message).unwrap()); let mut decoder = NdjsonDecoder::new(MAX_FRAME); let mut received = vec![];
        for byte in frame.as_bytes() { received.extend(decoder.push(&[*byte]).unwrap()); }
        assert_eq!(received, vec![message]); assert!(decoder.finish());
        let frame = format!("{}\n", encode_message(&ping()).unwrap()); let mut decoder = NdjsonDecoder::new(MAX_FRAME);
        assert_eq!(decoder.push(format!("{frame}{frame}").as_bytes()).unwrap().len(), 2);
        assert!(decoder.push(b"{\"protocol\":1").unwrap().is_empty()); assert!(!decoder.finish());
    }
    #[test]
    fn decoder_fails_closed_before_json_on_oversize() {
        let mut decoder = NdjsonDecoder::new(10); assert_eq!(decoder.push(b"xxxxxxxxxxx").unwrap_err().code, ErrorCode::FrameTooLarge); assert!(decoder.push(b"\n").is_err());
        let mut decoder = NdjsonDecoder::new(MAX_FRAME); assert_eq!(decoder.push(b"\xff\n").unwrap_err().code, ErrorCode::InvalidJson);
    }
    #[test]
    fn queue_backpressure_preserves_critical_frames_and_coalesces_snapshots() {
        let limits = TransportLimits { pending_frames: 2, ..TransportLimits::default() }; let mut queue = WriteQueue::new();
        let mut snapshot = super::super::protocol::tests::snapshot();
        assert_eq!(queue.push(frame_for(&Message::Snapshot(snapshot.clone()), &limits).unwrap(), &limits).unwrap(), SendOutcome::Queued);
        queue.push(frame_for(&ping(), &limits).unwrap(), &limits).unwrap();
        snapshot.sequence += 1; snapshot.snapshot.connection.sequence += 1;
        assert_eq!(queue.push(frame_for(&Message::Snapshot(snapshot), &limits).unwrap(), &limits).unwrap(), SendOutcome::SnapshotReplaced);
        assert_eq!(queue.push(frame_for(&ping(), &limits).unwrap(), &limits).unwrap_err(), SendFailure::Full);
        let first = queue.pop().unwrap(); assert!(first.snapshot_scope.is_none());
        assert_eq!(queue.push(frame_for(&ping(), &limits).unwrap(), &limits).unwrap_err(), SendFailure::Full);
        queue.complete(first.bytes.len()); assert!(queue.push(frame_for(&ping(), &limits).unwrap(), &limits).is_ok());
    }
    struct WaitingReader(Arc<AtomicBool>);
    impl Read for WaitingReader { fn read(&mut self, _: &mut [u8]) -> io::Result<usize> { if self.0.load(Ordering::SeqCst) { Ok(0) } else { Err(io::ErrorKind::WouldBlock.into()) } } }
    struct CapturingWriter { bytes: Arc<Mutex<Vec<u8>>>, closed: Arc<AtomicBool>, block_once: bool }
    impl Write for CapturingWriter {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> { if self.block_once { self.block_once = false; return Err(io::ErrorKind::WouldBlock.into()); } let count = bytes.len().min(7); self.bytes.lock().unwrap().extend_from_slice(&bytes[..count]); Ok(count) }
        fn flush(&mut self) -> io::Result<()> { Ok(()) }
    }
    impl Drop for CapturingWriter { fn drop(&mut self) { self.closed.store(true, Ordering::SeqCst); } }
    #[test]
    fn threaded_write_handles_backpressure_flush_and_shutdown() {
        let closed = Arc::new(AtomicBool::new(false)); let bytes = Arc::new(Mutex::new(vec![]));
        let mut handle = spawn_transport(WaitingReader(closed.clone()), CapturingWriter { bytes: bytes.clone(), closed, block_once: true }, || {}, TransportLimits { shutdown: Duration::from_millis(500), ..TransportLimits::default() }, |_| {});
        handle.send(ping()).unwrap(); assert!(handle.shutdown("quit"));
        let frames = bytes.lock().unwrap().clone(); let mut decoder = NdjsonDecoder::new(MAX_FRAME); let messages = decoder.push(&frames).unwrap(); assert_eq!(messages.len(), 2); assert!(matches!(messages[1], Message::Shutdown(_)));
    }
    #[test]
    fn threaded_reader_eof_discards_unterminated_tail() {
        let frame = format!("{}\n{{\"protocol\":1", encode_message(&ping()).unwrap());
        let mut handle = spawn_transport(io::Cursor::new(frame.into_bytes()), io::sink(), || {}, TransportLimits::default(), |_| {});
        assert!(matches!(handle.recv_timeout(Duration::from_millis(500)).unwrap(), Message::Ping(_)));
        assert!(handle.shutdown("quit")); assert!(handle.try_recv().is_err());
    }
}
