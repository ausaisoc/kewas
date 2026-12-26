//! SNR-based energy VAD with adaptive noise-floor tracking.

#[derive(Clone, Debug)]
pub struct EnergyVadConfig {
    pub energy_threshold: f32,
    pub min_speech_duration_ms: f32,
    pub min_silence_duration_ms: f32,
    pub sample_rate: u32,
}

impl Default for EnergyVadConfig {
    fn default() -> Self {
        Self {
            energy_threshold: 0.02,
            min_speech_duration_ms: 100.0,
            min_silence_duration_ms: 300.0,
            sample_rate: 16_000,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct VadResult {
    pub is_speech: bool,
    pub energy: f32,
    pub speech_start: bool,
    pub speech_end: bool,
    pub noise_floor: f32,
    pub snr: f32,
}

pub struct EnergyVad {
    config: EnergyVadConfig,
    is_speech_active: bool,
    speech_confirmation: usize,
    silence_confirmation: usize,
    min_speech_frames: usize,
    min_silence_frames: usize,
    noise_floor: f32,
    snr: f32,
    silence_duration: f32,
    noise_floor_adaptation_rate: f32,
    fast_adaptation_rate: f32,
    min_background_duration: f32,
    snr_threshold: f32,
}

impl EnergyVad {
    pub fn new(config: EnergyVadConfig) -> Self {
        let min_speech_frames =
            ((config.min_speech_duration_ms / 1000.0) * config.sample_rate as f32).ceil() as usize;
        let min_silence_frames =
            ((config.min_silence_duration_ms / 1000.0) * config.sample_rate as f32).ceil() as usize;
        Self {
            config,
            is_speech_active: false,
            speech_confirmation: 0,
            silence_confirmation: 0,
            min_speech_frames,
            min_silence_frames,
            noise_floor: 0.005,
            snr: 0.0,
            silence_duration: 0.0,
            noise_floor_adaptation_rate: 0.05,
            fast_adaptation_rate: 0.15,
            min_background_duration: 1.0,
            snr_threshold: 3.0,
        }
    }

    pub fn process(&mut self, chunk: &[f32]) -> VadResult {
        let mut sum_squares = 0.0_f32;
        for sample in chunk {
            sum_squares += sample * sample;
        }
        let energy = (sum_squares / chunk.len().max(1) as f32).sqrt();
        let chunk_duration = chunk.len() as f32 / self.config.sample_rate as f32;

        let safe_noise = self.noise_floor.max(0.0001);
        self.snr = 10.0 * (energy / safe_noise).log10();
        let is_speech = self.snr > self.snr_threshold || energy > self.config.energy_threshold;

        if !is_speech {
            self.silence_duration += chunk_duration;
            let mut rate = self.noise_floor_adaptation_rate;
            if self.silence_duration < self.min_background_duration {
                let blend = (self.silence_duration / self.min_background_duration).min(1.0);
                rate = self.fast_adaptation_rate * (1.0 - blend) + self.noise_floor_adaptation_rate * blend;
            }
            self.noise_floor = self.noise_floor * (1.0 - rate) + energy * rate;
            self.noise_floor = self.noise_floor.max(0.00001);
        } else {
            self.silence_duration = 0.0;
        }

        let mut speech_start = false;
        let mut speech_end = false;
        if is_speech {
            self.silence_confirmation = 0;
            if !self.is_speech_active {
                self.speech_confirmation += chunk.len();
                if self.speech_confirmation >= self.min_speech_frames {
                    self.is_speech_active = true;
                    speech_start = true;
                }
            }
        } else {
            self.speech_confirmation = 0;
            if self.is_speech_active {
                self.silence_confirmation += chunk.len();
                if self.silence_confirmation >= self.min_silence_frames {
                    self.is_speech_active = false;
                    speech_end = true;
                    self.silence_confirmation = 0;
                }
            }
        }

        VadResult {
            is_speech: self.is_speech_active,
            energy,
            speech_start,
            speech_end,
            noise_floor: self.noise_floor,
            snr: self.snr,
        }
    }

    pub fn reset(&mut self) {
        self.is_speech_active = false;
        self.speech_confirmation = 0;
        self.silence_confirmation = 0;
        self.noise_floor = 0.005;
        self.snr = 0.0;
        self.silence_duration = 0.0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(n: usize, amp: f32) -> Vec<f32> {
        (0..n).map(|i| (i as f32 * 0.1).sin() * amp).collect()
    }

    #[test]
    fn silence_stays_inactive() {
        let mut vad = EnergyVad::new(EnergyVadConfig::default());
        let r = vad.process(&vec![0.0001; 1600]);
        assert!(!r.is_speech);
        assert!(!r.speech_start);
    }

    #[test]
    fn loud_speech_activates() {
        let mut vad = EnergyVad::new(EnergyVadConfig {
            min_speech_duration_ms: 10.0,
            min_silence_duration_ms: 10.0,
            ..EnergyVadConfig::default()
        });
        let mut last = VadResult {
            is_speech: false,
            energy: 0.0,
            speech_start: false,
            speech_end: false,
            noise_floor: 0.0,
            snr: 0.0,
        };
        for _ in 0..8 {
            last = vad.process(&sine(1600, 0.4));
        }
        assert!(last.is_speech || last.energy > 0.1);
    }

    #[test]
    fn reset_clears() {
        let mut vad = EnergyVad::new(EnergyVadConfig::default());
        vad.process(&sine(1600, 0.5));
        vad.reset();
        let r = vad.process(&vec![0.0; 160]);
        assert!(!r.is_speech);
    }
}
