#![allow(dead_code)]

mod energy_vad;
mod mel;
mod merger;
mod pipeline;
mod ring_buffer;
mod scheduler;
mod srt;
mod window_builder;

pub use energy_vad::{EnergyVad, EnergyVadConfig, VadResult};
pub use mel::{MelProducer, SAMPLE_RATE};
pub use merger::{AsrWord, MergerResult, MergerSentence, UtteranceMerger};
pub use pipeline::{Pipeline, PipelineConfig, WindowFeatures};
pub use ring_buffer::RingBuffer;
pub use scheduler::{next_work, SchedulerInput, WorkKind};
pub use srt::sentences_to_srt;
pub use window_builder::{TranscriptionWindow, WindowBuilder, WindowBuilderConfig};

#[cfg(feature = "wasm")]
mod wasm_api {
    use crate::merger::AsrWord;
    use crate::pipeline::{Pipeline, PipelineConfig};
    use crate::scheduler::{next_work, SchedulerInput, WorkKind};
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    pub struct SessionEngine {
        pipeline: Pipeline,
    }

    #[wasm_bindgen]
    pub struct JsVad {
        pub is_speech: bool,
        pub energy: f32,
        pub snr: f32,
        pub speech_start: bool,
        pub speech_end: bool,
    }

    #[wasm_bindgen]
    pub struct JsWindow {
        pub start_frame: u32,
        pub end_frame: u32,
        pub duration_seconds: f32,
        pub is_initial: bool,
        pub t: u32,
        pub mel_bins: u32,
        pub time_offset: f32,
        features: Vec<f32>,
    }

    #[wasm_bindgen]
    impl JsWindow {
        #[wasm_bindgen(getter)]
        pub fn features(&self) -> Vec<f32> {
            self.features.clone()
        }
    }

    #[wasm_bindgen]
    pub struct JsMerger {
        pub mature_cursor_time: f32,
        pub total_sentences: u32,
        mature_text: String,
        immature_text: String,
        full_text: String,
        srt: String,
        mature_json: String,
    }

    #[wasm_bindgen]
    impl JsMerger {
        #[wasm_bindgen(getter)]
        pub fn mature_text(&self) -> String {
            self.mature_text.clone()
        }
        #[wasm_bindgen(getter)]
        pub fn immature_text(&self) -> String {
            self.immature_text.clone()
        }
        #[wasm_bindgen(getter)]
        pub fn full_text(&self) -> String {
            self.full_text.clone()
        }
        #[wasm_bindgen(getter)]
        pub fn srt(&self) -> String {
            self.srt.clone()
        }
        #[wasm_bindgen(getter)]
        pub fn mature_json(&self) -> String {
            self.mature_json.clone()
        }
    }

    /// Step result: only sentences matured in this call. Text and SRT stay empty.
    fn delta_to_js(result: crate::merger::MergerResult) -> JsMerger {
        JsMerger {
            mature_cursor_time: result.mature_cursor_time,
            total_sentences: result.mature_count as u32,
            mature_text: String::new(),
            immature_text: result.immature_text,
            full_text: String::new(),
            srt: String::new(),
            mature_json: serialize_sentences(&result.mature_sentences),
        }
    }

    fn full_to_js(pipeline: &mut Pipeline, result: crate::merger::MergerResult) -> JsMerger {
        JsMerger {
            mature_cursor_time: result.mature_cursor_time,
            total_sentences: result.mature_count as u32,
            mature_text: pipeline.mature_text(),
            immature_text: result.immature_text,
            full_text: pipeline.transcript(),
            srt: pipeline.srt(),
            mature_json: serialize_sentences(pipeline.all_mature_sentences()),
        }
    }

    fn serialize_sentences(sentences: &[crate::merger::MergerSentence]) -> String {
        let mut out = String::from("[");
        for (i, s) in sentences.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push('{');
            out.push_str("\"id\":\"");
            out.push_str(&escape_json(&s.id));
            out.push_str("\",\"text\":\"");
            out.push_str(&escape_json(&s.text));
            out.push_str("\",\"startTime\":");
            out.push_str(&format!("{:.3}", s.start_time));
            out.push_str(",\"endTime\":");
            out.push_str(&format!("{:.3}", s.end_time));
            out.push('}');
        }
        out.push(']');
        out
    }

    fn escape_json(value: &str) -> String {
        value
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('\n', "\\n")
            .replace('\r', "\\r")
    }

    #[wasm_bindgen]
    impl SessionEngine {
        #[wasm_bindgen(constructor)]
        pub fn new() -> SessionEngine {
            SessionEngine {
                pipeline: Pipeline::new(PipelineConfig::default()),
            }
        }

        pub fn push_file(&mut self, samples: &[f32]) {
            for frame in samples.chunks(1600) {
                self.pipeline.push_pcm(frame);
            }
        }

        pub fn use_raw_audio(&mut self) {
            self.pipeline.raw_audio = true;
        }

        pub fn reset(&mut self) {
            self.pipeline.reset();
        }

        pub fn push_pcm(&mut self, samples: &[f32]) -> JsVad {
            let vad = self.pipeline.push_pcm(samples);
            JsVad {
                is_speech: vad.is_speech,
                energy: vad.energy,
                snr: vad.snr,
                speech_start: vad.speech_start,
                speech_end: vad.speech_end,
            }
        }

        pub fn silence_tail_sec(&self) -> f32 {
            self.pipeline.silence_tail_sec()
        }

        pub fn take_window(&mut self, require_speech: bool) -> Option<JsWindow> {
            self.pipeline.take_window(require_speech).map(|w| JsWindow {
                start_frame: w.window.start_frame as u32,
                end_frame: w.window.end_frame as u32,
                duration_seconds: w.window.duration_seconds,
                is_initial: w.window.is_initial,
                t: w.t as u32,
                mel_bins: w.mel_bins as u32,
                time_offset: w.time_offset,
                features: w.features,
            })
        }

        pub fn ingest_asr(&mut self, texts: &str, starts: &[f32], ends: &[f32], confidences: &[f32]) -> JsMerger {
            let parts: Vec<&str> = if texts.is_empty() { Vec::new() } else { texts.split('\u{1f}').collect() };
            let mut words = Vec::with_capacity(parts.len());
            for (i, text) in parts.into_iter().enumerate() {
                words.push(AsrWord {
                    text: text.to_string(),
                    start_time: *starts.get(i).unwrap_or(&0.0),
                    end_time: *ends.get(i).unwrap_or(&0.0),
                    confidence: *confidences.get(i).unwrap_or(&1.0),
                });
            }
            delta_to_js(self.pipeline.ingest_asr(&words))
        }

        pub fn flush_timeout(&mut self) -> Option<JsMerger> {
            self.pipeline.flush_timeout().map(delta_to_js)
        }

        pub fn force_finalize(&mut self) -> JsMerger {
            let result = self.pipeline.force_finalize();
            full_to_js(&mut self.pipeline, result)
        }

        pub fn transcript(&mut self) -> String {
            self.pipeline.transcript()
        }

        pub fn srt(&self) -> String {
            self.pipeline.srt()
        }

        pub fn current_time(&self) -> f32 {
            self.pipeline.current_time()
        }

        pub fn advise(
            &self,
            live_active: bool,
            live_queue: u32,
            file_queue: u32,
            last_live_latency_ms: f32,
            target_interval_ms: f32,
            hw_threads: u32,
            isolated: bool,
            low_end: bool,
        ) -> u32 {
            match next_work(SchedulerInput {
                live_active,
                live_queue,
                file_queue,
                last_live_latency_ms,
                target_interval_ms,
                hw_threads,
                cross_origin_isolated: isolated,
                low_end_device: low_end,
            }) {
                WorkKind::Idle => 0,
                WorkKind::Live => 1,
                WorkKind::File => 2,
            }
        }
    }
}

#[cfg(feature = "wasm")]
pub use wasm_api::SessionEngine;
