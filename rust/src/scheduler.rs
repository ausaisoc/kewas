//! Deadline-priority scheduler for live vs uploaded-file ASR windows.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkKind {
    Idle,
    Live,
    File,
}

#[derive(Clone, Copy, Debug)]
pub struct SchedulerInput {
    pub live_active: bool,
    pub live_queue: u32,
    pub file_queue: u32,
    pub last_live_latency_ms: f32,
    pub target_interval_ms: f32,
    pub hw_threads: u32,
    pub cross_origin_isolated: bool,
    pub low_end_device: bool,
}

impl SchedulerInput {
    pub fn inferred_low_end(hw_threads: u32, isolated: bool) -> bool {
        hw_threads <= 2 || !isolated
    }
}

/// Choose the next ASR window. Live always preempts file work.
pub fn next_work(input: SchedulerInput) -> WorkKind {
    if input.live_queue > 0 {
        return WorkKind::Live;
    }
    if input.file_queue == 0 {
        return WorkKind::Idle;
    }
    if input.low_end_device || input.hw_threads <= 2 {
        if input.live_active {
            return WorkKind::Idle;
        }
        return WorkKind::File;
    }
    if input.live_active {
        let budget = input.target_interval_ms.max(200.0);
        if input.last_live_latency_ms > budget * 1.4 {
            return WorkKind::Idle;
        }
        if !input.cross_origin_isolated && input.hw_threads < 8 {
            return WorkKind::Idle;
        }
    }
    WorkKind::File
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> SchedulerInput {
        SchedulerInput {
            live_active: true,
            live_queue: 0,
            file_queue: 1,
            last_live_latency_ms: 80.0,
            target_interval_ms: 480.0,
            hw_threads: 8,
            cross_origin_isolated: true,
            low_end_device: false,
        }
    }

    #[test]
    fn live_preempts() {
        let mut input = base();
        input.live_queue = 1;
        assert_eq!(next_work(input), WorkKind::Live);
    }

    #[test]
    fn low_end_defers_file_while_live() {
        let mut input = base();
        input.low_end_device = true;
        assert_eq!(next_work(input), WorkKind::Idle);
        input.live_active = false;
        assert_eq!(next_work(input), WorkKind::File);
    }

    #[test]
    fn latency_budget_pauses_file() {
        let mut input = base();
        input.last_live_latency_ms = 900.0;
        assert_eq!(next_work(input), WorkKind::Idle);
        input.last_live_latency_ms = 100.0;
        assert_eq!(next_work(input), WorkKind::File);
    }
}
