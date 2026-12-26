//! Cursor-based transcription window builder.

#[derive(Clone, Debug, PartialEq)]
pub struct TranscriptionWindow {
    pub start_frame: usize,
    pub end_frame: usize,
    pub duration_seconds: f32,
    pub is_initial: bool,
}

#[derive(Clone, Debug)]
pub struct WindowBuilderConfig {
    pub sample_rate: u32,
    pub min_duration_sec: f32,
    pub max_duration_sec: f32,
    pub min_initial_duration_sec: f32,
}

impl Default for WindowBuilderConfig {
    fn default() -> Self {
        Self {
            sample_rate: 16_000,
            min_duration_sec: 3.0,
            max_duration_sec: 30.0,
            min_initial_duration_sec: 1.5,
        }
    }
}

pub struct WindowBuilder {
    config: WindowBuilderConfig,
    sentence_ends: Vec<usize>,
    mature_cursor_frame: usize,
    first_sentence_received: bool,
    max_sentences: usize,
}

impl WindowBuilder {
    pub fn new(config: WindowBuilderConfig) -> Self {
        Self {
            config,
            sentence_ends: Vec::new(),
            mature_cursor_frame: 0,
            first_sentence_received: false,
            max_sentences: 4,
        }
    }

    pub fn mark_sentence_end(&mut self, frame_idx: usize) {
        self.sentence_ends.push(frame_idx);
        if self.sentence_ends.len() > self.max_sentences {
            let keep = self.sentence_ends.len() - self.max_sentences;
            self.sentence_ends.drain(0..keep);
        }
        self.first_sentence_received = true;
    }

    pub fn advance_mature_cursor(&mut self, frame_idx: usize) {
        if frame_idx > self.mature_cursor_frame {
            self.mature_cursor_frame = frame_idx;
            self.first_sentence_received = true;
        }
    }

    pub fn advance_mature_cursor_by_time(&mut self, time_sec: f32) {
        let frame = (time_sec * self.config.sample_rate as f32).round() as usize;
        self.advance_mature_cursor(frame);
    }

    pub fn mature_cursor_frame(&self) -> usize {
        self.mature_cursor_frame
    }

    pub fn mature_cursor_time(&self) -> f32 {
        self.mature_cursor_frame as f32 / self.config.sample_rate as f32
    }

    pub fn build_window(&self, base_frame: usize, end_frame: usize) -> Option<TranscriptionWindow> {
        if end_frame == base_frame {
            return None;
        }
        let available = end_frame - base_frame;
        if !self.first_sentence_received {
            let min_initial =
                (self.config.min_initial_duration_sec * self.config.sample_rate as f32).round() as usize;
            if available < min_initial {
                return None;
            }
            let max_frames = (self.config.max_duration_sec * self.config.sample_rate as f32).round() as usize;
            let clipped_end = end_frame.min(base_frame + max_frames);
            return Some(TranscriptionWindow {
                start_frame: base_frame,
                end_frame: clipped_end,
                duration_seconds: (clipped_end - base_frame) as f32 / self.config.sample_rate as f32,
                is_initial: true,
            });
        }

        let mut start_frame = if self.mature_cursor_frame > 0 {
            self.mature_cursor_frame
        } else if self.sentence_ends.len() >= 2 {
            self.sentence_ends[self.sentence_ends.len() - 2]
        } else if !self.sentence_ends.is_empty() {
            self.sentence_ends[0]
        } else {
            base_frame
        };
        if start_frame < base_frame {
            start_frame = base_frame;
        }
        if start_frame >= end_frame {
            return None;
        }
        let mut window_frames = end_frame - start_frame;
        let min_frames = (self.config.min_duration_sec * self.config.sample_rate as f32).round() as usize;
        if window_frames < min_frames {
            return None;
        }
        let max_frames = (self.config.max_duration_sec * self.config.sample_rate as f32).round() as usize;
        if window_frames > max_frames {
            let proposed = end_frame - max_frames;
            start_frame = if proposed < self.mature_cursor_frame {
                self.mature_cursor_frame
            } else {
                proposed
            };
            window_frames = end_frame - start_frame;
        }
        if start_frame >= end_frame {
            return None;
        }
        let _ = window_frames;
        Some(TranscriptionWindow {
            start_frame,
            end_frame,
            duration_seconds: (end_frame - start_frame) as f32 / self.config.sample_rate as f32,
            is_initial: false,
        })
    }

    pub fn reset(&mut self) {
        self.sentence_ends.clear();
        self.mature_cursor_frame = 0;
        self.first_sentence_received = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_for_initial_duration() {
        let wb = WindowBuilder::new(WindowBuilderConfig::default());
        assert!(wb.build_window(0, 8_000).is_none());
        let win = wb.build_window(0, 32_000).unwrap();
        assert!(win.is_initial);
        assert_eq!(win.start_frame, 0);
    }

    #[test]
    fn advances_from_cursor() {
        let mut wb = WindowBuilder::new(WindowBuilderConfig::default());
        wb.advance_mature_cursor(16_000);
        let win = wb.build_window(0, 80_000).unwrap();
        assert!(!win.is_initial);
        assert_eq!(win.start_frame, 16_000);
        assert_eq!(win.end_frame, 80_000);
    }

    #[test]
    fn clips_to_max() {
        let mut wb = WindowBuilder::new(WindowBuilderConfig::default());
        wb.advance_mature_cursor(1);
        let win = wb.build_window(0, 16_000 * 40).unwrap();
        assert!(win.duration_seconds <= 30.01);
    }
}
