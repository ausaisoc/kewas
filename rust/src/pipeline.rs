//! Combined live/file processing engine: PCM → VAD → mel → windows → merger.

use crate::energy_vad::{EnergyVad, EnergyVadConfig, VadResult};
use crate::mel::{MelProducer, SAMPLE_RATE};
use crate::merger::{AsrWord, MergerResult, UtteranceMerger};
use crate::ring_buffer::RingBuffer;
use crate::scheduler::{next_work, SchedulerInput, WorkKind};
use crate::srt::sentences_to_srt;
use crate::window_builder::{TranscriptionWindow, WindowBuilder, WindowBuilderConfig};

pub struct PipelineConfig {
    pub sample_rate: u32,
    pub pcm_duration_sec: f32,
    pub mel_max_frames: usize,
    pub n_mels: usize,
}

impl Default for PipelineConfig {
    fn default() -> Self {
        Self {
            sample_rate: SAMPLE_RATE,
            pcm_duration_sec: 120.0,
            mel_max_frames: 12_000,
            n_mels: 128,
        }
    }
}

pub struct WindowFeatures {
    pub window: TranscriptionWindow,
    pub features: Vec<f32>,
    pub t: usize,
    pub mel_bins: usize,
    pub time_offset: f32,
}

pub struct Pipeline {
    pcm: RingBuffer,
    vad: EnergyVad,
    mel: MelProducer,
    pub raw_audio: bool,
    windows: WindowBuilder,
    merger: UtteranceMerger,
    last_vad: Option<VadResult>,
    silence_tail_samples: usize,
    has_speech_since_cursor: bool,
}

impl Pipeline {
    pub fn new(config: PipelineConfig) -> Self {
        Self {
            pcm: RingBuffer::new(config.sample_rate, config.pcm_duration_sec),
            vad: EnergyVad::new(EnergyVadConfig {
                sample_rate: config.sample_rate,
                ..EnergyVadConfig::default()
            }),
            raw_audio: false,
            mel: MelProducer::new(config.n_mels, config.mel_max_frames),
            windows: WindowBuilder::new(WindowBuilderConfig {
                sample_rate: config.sample_rate,
                ..WindowBuilderConfig::default()
            }),
            merger: UtteranceMerger::new(),
            last_vad: None,
            silence_tail_samples: 0,
            has_speech_since_cursor: false,
        }
    }

    pub fn push_pcm(&mut self, samples: &[f32]) -> VadResult {
        self.pcm.write(samples);
        if !self.raw_audio { self.mel.push_audio(samples); }
        let vad = self.vad.process(samples);
        if vad.is_speech {
            self.silence_tail_samples = 0;
            self.has_speech_since_cursor = true;
        } else {
            self.silence_tail_samples += samples.len();
        }
        self.last_vad = Some(vad.clone());
        vad
    }

    pub fn silence_tail_sec(&self) -> f32 {
        self.silence_tail_samples as f32 / self.pcm.sample_rate as f32
    }

    pub fn has_speech(&self) -> bool {
        self.has_speech_since_cursor
    }

    pub fn take_window(&mut self, require_speech: bool) -> Option<WindowFeatures> {
        if require_speech && !self.has_speech_since_cursor {
            return None;
        }
        let window = self.windows.build_window(self.pcm.base_frame(), self.pcm.current_frame())?;
        if self.raw_audio {
            let features = self.pcm.read(window.start_frame, window.end_frame).ok()?;
            return Some(WindowFeatures {
                time_offset: window.start_frame as f32 / self.pcm.sample_rate as f32,
                window, t: features.len(), features, mel_bins: 0,
            });
        }
        let start_mel = crate::mel::sample_to_frame(window.start_frame);
        let end_mel = crate::mel::sample_to_frame(window.end_frame);
        let (features, t, mel_bins) = self.mel.get_features(start_mel, end_mel, true)?;
        Some(WindowFeatures {
            time_offset: window.start_frame as f32 / self.pcm.sample_rate as f32,
            window,
            features,
            t,
            mel_bins,
        })
    }

    pub fn ingest_asr(&mut self, words: &[AsrWord]) -> MergerResult {
        let result = self.merger.process(words);
        if result.mature_cursor_time > self.windows.mature_cursor_time() {
            self.windows.advance_mature_cursor_by_time(result.mature_cursor_time);
            self.windows.mark_sentence_end(
                (result.mature_cursor_time * self.pcm.sample_rate as f32).round() as usize,
            );
            self.has_speech_since_cursor = false;
        }
        result
    }

    pub fn flush_timeout(&mut self) -> Option<MergerResult> {
        let result = self.merger.finalize_timeout()?;
        if result.mature_cursor_time > self.windows.mature_cursor_time() {
            self.windows.advance_mature_cursor_by_time(result.mature_cursor_time);
            self.windows.mark_sentence_end(
                (result.mature_cursor_time * self.pcm.sample_rate as f32).round() as usize,
            );
        }
        Some(result)
    }

    pub fn force_finalize(&mut self) -> MergerResult {
        self.merger.force_finalize_all();
        self.merger.process(&[])
    }

    pub fn transcript(&mut self) -> String {
        self.merger.full_text()
    }

    pub fn mature_text(&mut self) -> String {
        self.merger.mature_text()
    }

    pub fn all_mature_sentences(&self) -> &[crate::merger::MergerSentence] {
        self.merger.all_mature_sentences()
    }

    pub fn srt(&self) -> String {
        sentences_to_srt(self.merger.all_mature_sentences())
    }

    pub fn current_time(&self) -> f32 {
        self.pcm.current_time()
    }

    pub fn advise(&self, input: SchedulerInput) -> WorkKind {
        next_work(input)
    }

    pub fn reset(&mut self) {
        self.pcm.reset();
        self.vad.reset();
        self.mel.reset();
        self.windows.reset();
        self.merger.reset();
        self.last_vad = None;
        self.silence_tail_samples = 0;
        self.has_speech_since_cursor = false;
    }

    pub fn last_energy(&self) -> f32 {
        self.last_vad.as_ref().map(|v| v.energy).unwrap_or(0.0)
    }

    pub fn pcm_capacity(&self) -> usize {
        self.pcm.size()
    }

    pub fn pcm_fill(&self) -> usize {
        self.pcm.fill_count()
    }

    pub fn mel_capacity(&self) -> usize {
        self.mel.max_frames()
    }

    pub fn stored_mel_frames(&self) -> usize {
        self.mel.stored_mel_frames()
    }

    pub fn preemph_capacity(&self) -> usize {
        self.mel.preemph_capacity()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiny_receives_pcm_without_mel_transform() {
        let mut pipeline = Pipeline::new(PipelineConfig::default());
        pipeline.raw_audio = true;
        let pcm: Vec<f32> = (0..64000).map(|i| (i as f32 * 0.03).sin()).collect();
        for chunk in pcm.chunks(1600) { pipeline.push_pcm(chunk); }
        let w = pipeline.take_window(false).unwrap();
        assert_eq!(w.mel_bins, 0);
        assert_eq!(w.features, pcm[w.window.start_frame..w.window.end_frame]);
        assert_eq!(w.t, w.features.len());
    }

    #[test]
    fn pcm_produces_window() {
        let mut p = Pipeline::new(PipelineConfig::default());
        let mut chunk = vec![0.0_f32; 16_000];
        for (i, s) in chunk.iter_mut().enumerate() {
            *s = ((i as f32) / 40.0).sin() * 0.3;
        }
        for _ in 0..3 {
            p.push_pcm(&chunk);
        }
        let window = p.take_window(false);
        assert!(window.is_some());
        let w = window.unwrap();
        assert!(w.t > 0);
        assert_eq!(w.mel_bins, 128);
    }

    #[test]
    fn two_hour_equivalent_stays_bounded() {
        let mut p = Pipeline::new(PipelineConfig::default());
        let chunk = vec![0.02_f32; 16_000];
        for _ in 0..180 {
            p.push_pcm(&chunk);
        }
        assert_eq!(p.pcm_capacity(), 1_920_000);
        assert!(p.pcm_fill() <= p.pcm_capacity());
        assert!(p.stored_mel_frames() <= p.mel_capacity());
        assert!(
            p.preemph_capacity() <= 16_000 * 4,
            "preemph grew to {}",
            p.preemph_capacity()
        );
        assert!((p.current_time() - 180.0).abs() < 0.01);
    }
}
