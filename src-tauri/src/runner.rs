//! The queue: which jobs run now, pausing and cancelling them, and what
//! happens when one ends. The encoding itself is behind [`Engine`].

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use chrono::Utc;
use vidsize_core::{plan, EncoderCaps};

use crate::engine::{Control, Engine, Finished, Stop};
use crate::history::HistoryDb;
use crate::models::{EnqueueRequest, HistoryRecord, JobProgressEvent, JobStatus, JobStatusEvent};

/// Where the queue reports to. The app sends these to the interface.
pub trait Events: Send + Sync + 'static {
    fn status(&self, event: JobStatusEvent);
    fn progress(&self, event: JobProgressEvent);
    /// The last waiting job ended. Counts cover everything since the queue was last empty.
    fn all_done(&self, finished: usize, failed: usize, saved_bytes: i64);
    /// The queue went from idle to busy, or back.
    fn busy(&self, busy: bool);
}

#[derive(Default)]
struct Queue {
    limit: usize,
    waiting: VecDeque<EnqueueRequest>,
    running: HashMap<String, Arc<Control>>,
    /// Everything is paused: nothing new starts until `resume_all`.
    held: bool,
    /// Running jobs stopped by `hold_all`, which go back in the line.
    set_aside: HashSet<String>,
    finished: usize,
    failed: usize,
    saved_bytes: i64,
}

impl Queue {
    fn is_empty(&self) -> bool {
        self.running.is_empty() && self.waiting.is_empty()
    }

    /// Whether anything is being worked on, or is about to be.
    fn is_working(&self) -> bool {
        !self.running.is_empty() || (!self.held && !self.waiting.is_empty())
    }
}

/// A job that worked and still has its original.
#[derive(Clone)]
struct Pressed {
    original: String,
    original_bytes: u64,
    copy: String,
    copy_bytes: u64,
    record: String,
}

struct Inner {
    engine: Arc<dyn Engine>,
    events: Arc<dyn Events>,
    history: HistoryDb,
    queue: Mutex<Queue>,
    /// What `busy` was last told. Taken before `queue`, never while holding it.
    told_busy: Mutex<bool>,
    /// By job id. The interface can only ask to delete what is listed here.
    pressed: Mutex<HashMap<String, Pressed>>,
}

#[derive(Clone)]
pub struct Runner(Arc<Inner>);

impl Runner {
    pub fn new(
        engine: Arc<dyn Engine>,
        events: Arc<dyn Events>,
        history: HistoryDb,
        limit: usize,
    ) -> Self {
        let queue = Mutex::new(Queue {
            limit: limit.clamp(1, 8),
            ..Default::default()
        });
        Self(Arc::new(Inner {
            engine,
            events,
            history,
            queue,
            told_busy: Mutex::new(false),
            pressed: Mutex::default(),
        }))
    }

    fn queue(&self) -> MutexGuard<'_, Queue> {
        self.0.queue.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Takes effect at once: raising it starts waiting jobs, lowering it lets running ones finish.
    pub fn set_limit(&self, limit: usize) {
        self.queue().limit = limit.clamp(1, 8);
        self.start_next();
    }

    pub fn enqueue(&self, jobs: Vec<EnqueueRequest>) {
        {
            let mut q = self.queue();
            for job in jobs {
                if q.running.contains_key(&job.id) || q.waiting.iter().any(|w| w.id == job.id) {
                    continue;
                }
                self.0
                    .events
                    .status(JobStatusEvent::new(&job.id, JobStatus::Queued));
                q.waiting.push_back(job);
            }
        }
        self.tell_busy();
        self.start_next();
    }

    /// Reports a change between idle and busy, in the order the changes happen.
    fn tell_busy(&self) {
        let mut told = self.0.told_busy.lock().unwrap_or_else(|e| e.into_inner());
        let busy = self.queue().is_working();
        if *told != busy {
            *told = busy;
            self.0.events.busy(busy);
        }
    }

    fn start_next(&self) {
        loop {
            let (job, control) = {
                let mut q = self.queue();
                if q.held || q.running.len() >= q.limit {
                    return;
                }
                let Some(job) = q.waiting.pop_front() else {
                    return;
                };
                let control = Arc::new(Control::default());
                q.running.insert(job.id.clone(), control.clone());
                // Sent under the lock, so a pause cannot be reported before this.
                self.0
                    .events
                    .status(JobStatusEvent::new(&job.id, JobStatus::Compressing));
                (job, control)
            };
            let runner = self.clone();
            tauri::async_runtime::spawn(async move { runner.run(job, control).await });
        }
    }

    pub fn pause(&self, id: &str, paused: bool) -> Result<(), String> {
        // Held until the status is sent, so it can never arrive after the job's last one.
        let q = self.queue();
        let control = q
            .running
            .get(id)
            .ok_or("This video is not being shrunk right now")?;
        control
            .set_paused(paused)
            .map_err(|e| format!("It could not be paused: {e}"))?;
        let status = if paused {
            JobStatus::Paused
        } else {
            JobStatus::Compressing
        };
        self.0.events.status(JobStatusEvent::new(id, status));
        Ok(())
    }

    /// Pauses the whole queue. With `freeze`, running jobs stop where they are.
    /// Without it (the phone's encoder cannot pause) they are stopped, and
    /// start from the beginning when the queue carries on.
    pub fn hold_all(&self, freeze: bool) -> Result<(), String> {
        let mut failed = Ok(());
        {
            let mut q = self.queue();
            if q.is_empty() {
                return Ok(());
            }
            q.held = true;
            let Queue {
                running, set_aside, ..
            } = &mut *q;
            for (id, control) in running.iter() {
                if control.is_cancelled() {
                    continue;
                }
                if !freeze {
                    set_aside.insert(id.clone());
                    control.cancel();
                    self.0
                        .events
                        .status(JobStatusEvent::new(id, JobStatus::Queued));
                } else if !control.is_paused() {
                    match control.set_paused(true) {
                        Ok(()) => self
                            .0
                            .events
                            .status(JobStatusEvent::new(id, JobStatus::Paused)),
                        Err(e) => failed = Err(format!("It could not be paused: {e}")),
                    }
                }
            }
        }
        self.tell_busy();
        failed
    }

    /// Carries on with everything that is paused, whether by `hold_all` or one at a time.
    pub fn resume_all(&self) -> Result<(), String> {
        let mut failed = Ok(());
        {
            let mut q = self.queue();
            q.held = false;
            for (id, control) in q
                .running
                .iter()
                .filter(|(_, c)| c.is_paused() && !c.is_cancelled())
            {
                match control.set_paused(false) {
                    Ok(()) => self
                        .0
                        .events
                        .status(JobStatusEvent::new(id, JobStatus::Compressing)),
                    Err(e) => failed = Err(format!("It could not carry on: {e}")),
                }
            }
        }
        self.tell_busy();
        self.start_next();
        failed
    }

    /// Stops a job. A job that already ended is left alone, along with its file.
    pub fn cancel(&self, id: &str) {
        let mut q = self.queue();
        // A job that was only set aside is now stopped for good.
        q.set_aside.remove(id);
        if let Some(control) = q.running.get(id) {
            control.cancel();
        } else if let Some(at) = q.waiting.iter().position(|j| j.id == id) {
            q.waiting.remove(at);
            self.0
                .events
                .status(JobStatusEvent::new(id, JobStatus::Cancelled));
            drop(q);
            self.finish_if_empty();
        }
    }

    pub fn is_busy(&self) -> bool {
        let q = self.queue();
        !q.is_empty()
    }

    /// Stops everything and waits a moment for unfinished files to be removed.
    pub async fn shut_down(&self) {
        {
            let mut q = self.queue();
            q.waiting.clear();
            q.set_aside.clear();
            q.running.values().for_each(|c| c.cancel());
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        while self.is_busy() && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    fn pressed(&self) -> MutexGuard<'_, HashMap<String, Pressed>> {
        self.0.pressed.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Deletes the original of a finished job, because the person checked the
    /// copy and asked. False means they said no when the system asked again.
    pub async fn delete_original(&self, id: &str) -> Result<bool, String> {
        let job = self
            .pressed()
            .get(id)
            .cloned()
            .ok_or("The original of this video cannot be deleted from here")?;
        let copy = self.0.engine.probe(&job.copy).await;
        if job.copy == job.original || !copy.is_ok_and(|c| c.size_bytes == job.copy_bytes) {
            return Err("The new copy is missing or has changed, so the original was kept.".into());
        }
        if !self
            .0
            .engine
            .remove_original(&job.original, job.original_bytes)
            .await?
        {
            return Ok(false);
        }
        self.pressed().remove(id);
        if let Err(e) = self.0.history.mark_original_deleted(&job.record) {
            tracing::error!("history: {e}");
        }
        Ok(true)
    }

    async fn run(&self, job: EnqueueRequest, control: Arc<Control>) {
        let id = job.id.as_str();
        self.pressed().remove(id);
        let last_sent = Mutex::new(None::<Instant>);
        let on_progress = |done: f64, speed: Option<f64>| {
            let mut last = last_sent.lock().unwrap_or_else(|e| e.into_inner());
            if control.is_paused() || last.is_some_and(|t| t.elapsed() < Duration::from_millis(200))
            {
                return;
            }
            *last = Some(Instant::now());
            let spent = control.elapsed().as_secs_f64();
            self.0.events.progress(JobProgressEvent {
                job_id: id.to_string(),
                progress_pct: (done * 100.0).clamp(0.0, 99.9),
                speed,
                eta_sec: (done > 0.01).then(|| spent * (1.0 - done) / done),
            });
        };
        let result = self.0.engine.encode(&job, &control, &on_progress).await;

        let mut event = JobStatusEvent::new(id, JobStatus::Success);
        let mut saved = 0;
        match result {
            Ok(done) => {
                event.deleted_original = self.maybe_delete_original(&job, &done);
                let record = history_record(&job, &done, control.elapsed(), event.deleted_original);
                saved = record.saved_bytes;
                if let Err(e) = self.0.history.insert_record(&record) {
                    tracing::error!("history: {e}");
                }
                if !event.deleted_original {
                    let pressed = Pressed {
                        original: job.media.path.clone(),
                        original_bytes: job.media.size_bytes,
                        copy: done.output_path.clone(),
                        copy_bytes: done.size_bytes,
                        record: record.id.clone(),
                    };
                    self.pressed().insert(id.to_string(), pressed);
                }
                event.output_path = Some(done.output_path);
                event.output_size_bytes = Some(done.size_bytes);
                event.encoder = Some(done.encoder);
                event.note = done.note;
            }
            Err(Stop::Cancelled) => event.status = JobStatus::Cancelled,
            // Whatever went wrong while stopping, the person asked for it to stop.
            Err(Stop::Failed(_)) if control.is_cancelled() => event.status = JobStatus::Cancelled,
            Err(Stop::Failed(reason)) => {
                event.status = JobStatus::Failed;
                event.error_message = Some(reason);
            }
        }
        {
            let mut q = self.queue();
            q.running.remove(id);
            if q.set_aside.remove(id) && event.status == JobStatus::Cancelled {
                // Already reported as queued when it was set aside.
                q.waiting.push_front(job.clone());
            } else {
                match event.status {
                    JobStatus::Success => {
                        q.finished += 1;
                        q.saved_bytes += saved;
                    }
                    JobStatus::Failed => q.failed += 1,
                    _ => {}
                }
                self.0.events.status(event);
            }
        }
        self.start_next();
        self.finish_if_empty();
    }

    fn finish_if_empty(&self) {
        self.tell_busy();
        let (finished, failed, saved) = {
            let mut q = self.queue();
            if !q.is_empty() {
                return;
            }
            q.held = false;
            (
                std::mem::take(&mut q.finished),
                std::mem::take(&mut q.failed),
                std::mem::take(&mut q.saved_bytes),
            )
        };
        if finished + failed > 0 {
            self.0.events.all_done(finished, failed, saved);
        }
    }

    /// Deletes the original only if it was asked for and nothing in it would be lost.
    fn maybe_delete_original(&self, job: &EnqueueRequest, done: &Finished) -> bool {
        let source = Path::new(&job.media.path);
        job.options.delete_original
            && done.is_faithful
            && source != Path::new(&done.output_path)
            && std::fs::remove_file(source).is_ok()
    }
}

fn history_record(
    job: &EnqueueRequest,
    done: &Finished,
    elapsed: Duration,
    deleted: bool,
) -> HistoryRecord {
    let p = plan(&job.media, &job.options, &EncoderCaps::default());
    let saved = p.source_bytes as i64 - done.size_bytes as i64;
    HistoryRecord {
        id: uuid::Uuid::new_v4().to_string(),
        input_path: job.media.path.clone(),
        output_path: done.output_path.clone(),
        file_name: job.media.file_name.clone(),
        original_size_bytes: p.source_bytes,
        compressed_size_bytes: done.size_bytes,
        saved_bytes: saved,
        reduction_pct: saved as f64 / (p.source_bytes as f64).max(1.0) * 100.0,
        codec: job.options.codec.as_str().to_string(),
        profile: job.options.profile.as_str().to_string(),
        encoder: done.encoder.clone(),
        width: p.target_width,
        height: p.target_height,
        duration_sec: p.duration_sec,
        elapsed_sec: elapsed.as_secs_f64(),
        completed_at: Utc::now().to_rfc3339(),
        deleted_original: deleted,
    }
}
