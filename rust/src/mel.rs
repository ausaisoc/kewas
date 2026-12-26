//! Slaney-normalized log-mel features matching Keet / NeMo / parakeet.js.

pub const SAMPLE_RATE: u32 = 16_000;
pub const N_FFT: usize = 512;
pub const WIN_LENGTH: usize = 400;
pub const HOP_LENGTH: usize = 160;
pub const PREEMPH: f32 = 0.97;
pub const LOG_ZERO_GUARD: f32 = 5.960_464_5e-8; // 2^-24
pub const N_FREQ_BINS: usize = (N_FFT / 2) + 1;
pub const DEFAULT_N_MELS: usize = 128;

const F_SP: f64 = 200.0 / 3.0;
const MIN_LOG_HZ: f64 = 1000.0;
const MIN_LOG_MEL: f64 = MIN_LOG_HZ / F_SP;
const LOG_STEP: f64 = 0.068_751_777_420_949_22; // ln(6.4) / 27

pub fn hz_to_mel(freq: f64) -> f64 {
    if freq >= MIN_LOG_HZ {
        MIN_LOG_MEL + (freq / MIN_LOG_HZ).ln() / LOG_STEP
    } else {
        freq / F_SP
    }
}

pub fn mel_to_hz(mel: f64) -> f64 {
    if mel >= MIN_LOG_MEL {
        MIN_LOG_HZ * (LOG_STEP * (mel - MIN_LOG_MEL)).exp()
    } else {
        mel * F_SP
    }
}

pub fn create_mel_filterbank(n_mels: usize) -> Vec<f32> {
    let f_max = f64::from(SAMPLE_RATE) / 2.0;
    let mut all_freqs = vec![0.0_f64; N_FREQ_BINS];
    for (i, freq) in all_freqs.iter_mut().enumerate() {
        *freq = (f_max * i as f64) / (N_FREQ_BINS - 1) as f64;
    }

    let mel_min = hz_to_mel(0.0);
    let mel_max = hz_to_mel(f_max);
    let n_points = n_mels + 2;
    let mut f_pts = vec![0.0_f64; n_points];
    for (i, pt) in f_pts.iter_mut().enumerate() {
        *pt = mel_to_hz(mel_min + ((mel_max - mel_min) * i as f64) / (n_points - 1) as f64);
    }

    let mut f_diff = vec![0.0_f64; n_points - 1];
    for i in 0..n_points - 1 {
        f_diff[i] = f_pts[i + 1] - f_pts[i];
    }

    let mut fb = vec![0.0_f32; n_mels * N_FREQ_BINS];
    for m in 0..n_mels {
        let enorm = 2.0 / (f_pts[m + 2] - f_pts[m]);
        let offset = m * N_FREQ_BINS;
        for k in 0..N_FREQ_BINS {
            let down_slope = (all_freqs[k] - f_pts[m]) / f_diff[m];
            let up_slope = (f_pts[m + 2] - all_freqs[k]) / f_diff[m + 1];
            fb[offset + k] = down_slope.min(up_slope).max(0.0) as f32 * enorm as f32;
        }
    }
    fb
}

pub fn create_padded_hann_window() -> Vec<f64> {
    let mut window = vec![0.0_f64; N_FFT];
    let pad_left = (N_FFT - WIN_LENGTH) / 2;
    for n in 0..WIN_LENGTH {
        window[pad_left + n] =
            0.5 * (1.0 - (2.0 * std::f64::consts::PI * n as f64 / (WIN_LENGTH - 1) as f64).cos());
    }
    window
}

#[derive(Clone)]
pub struct Twiddles {
    pub cos: Vec<f64>,
    pub sin: Vec<f64>,
}

pub fn precompute_twiddles(n: usize) -> Twiddles {
    let half = n / 2;
    let mut cos = vec![0.0; half];
    let mut sin = vec![0.0; half];
    for i in 0..half {
        let angle = -2.0 * std::f64::consts::PI * i as f64 / n as f64;
        cos[i] = angle.cos();
        sin[i] = angle.sin();
    }
    Twiddles { cos, sin }
}

pub fn fft(re: &mut [f64], im: &mut [f64], n: usize, tw: &Twiddles) {
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    let mut size = 2usize;
    while size <= n {
        let half = size >> 1;
        let step = n / size;
        let mut i = 0usize;
        while i < n {
            for k in 0..half {
                let idx = k * step;
                let t_re = re[i + k + half] * tw.cos[idx] - im[i + k + half] * tw.sin[idx];
                let t_im = re[i + k + half] * tw.sin[idx] + im[i + k + half] * tw.cos[idx];
                re[i + k + half] = re[i + k] - t_re;
                im[i + k + half] = im[i + k] - t_im;
                re[i + k] += t_re;
                im[i + k] += t_im;
            }
            i += size;
        }
        size <<= 1;
    }
}

pub fn preemphasize(chunk: &[f32], last_sample: f32, coeff: f32) -> Vec<f32> {
    if chunk.is_empty() {
        return Vec::new();
    }
    let mut out = vec![0.0; chunk.len()];
    out[0] = chunk[0] - coeff * last_sample;
    for i in 1..chunk.len() {
        out[i] = chunk[i] - coeff * chunk[i - 1];
    }
    out
}

pub fn sample_to_frame(sample_offset: usize) -> usize {
    sample_offset / HOP_LENGTH
}

pub fn normalize_mel_features(features: &[f32], n_mels: usize, t: usize) -> Vec<f32> {
    let mut out = vec![0.0; features.len()];
    if t == 0 {
        return out;
    }
    for m in 0..n_mels {
        let base = m * t;
        let mut sum = 0.0_f32;
        for i in 0..t {
            out[base + i] = features[base + i];
            sum += features[base + i];
        }
        let mean = sum / t as f32;
        let mut var_sum = 0.0_f32;
        for i in 0..t {
            let d = out[base + i] - mean;
            var_sum += d * d;
        }
        let inv_std = if t > 1 {
            1.0 / ((var_sum / (t as f32 - 1.0)).sqrt() + 1e-5)
        } else {
            0.0
        };
        for i in 0..t {
            out[base + i] = (out[base + i] - mean) * inv_std;
        }
    }
    out
}

/// Incremental log-mel producer with a compact circular frame buffer.
pub struct MelProducer {
    n_mels: usize,
    filterbank: Vec<f32>,
    hann: Vec<f64>,
    twiddles: Twiddles,
    fft_re: Vec<f64>,
    fft_im: Vec<f64>,
    power: Vec<f32>,
    preemph: Vec<f32>,
    preemph_len: usize,
    preemph_base_idx: isize,
    last_raw_sample: f32,
    total_samples: usize,
    raw_mel: Vec<f32>,
    max_frames: usize,
    computed_frames: usize,
    base_frame: usize,
}

impl MelProducer {
    pub fn new(n_mels: usize, max_frames: usize) -> Self {
        Self {
            n_mels,
            filterbank: create_mel_filterbank(n_mels),
            hann: create_padded_hann_window(),
            twiddles: precompute_twiddles(N_FFT),
            fft_re: vec![0.0; N_FFT],
            fft_im: vec![0.0; N_FFT],
            power: vec![0.0; N_FREQ_BINS],
            preemph: vec![0.0; N_FFT + SAMPLE_RATE as usize],
            preemph_len: 0,
            preemph_base_idx: 0,
            last_raw_sample: 0.0,
            total_samples: 0,
            raw_mel: vec![0.0; n_mels * max_frames],
            max_frames,
            computed_frames: 0,
            base_frame: 0,
        }
    }

    pub fn reset(&mut self) {
        self.preemph_len = 0;
        self.preemph_base_idx = 0;
        self.last_raw_sample = 0.0;
        self.total_samples = 0;
        self.computed_frames = 0;
        self.base_frame = 0;
        self.raw_mel.fill(0.0);
    }

    pub fn computed_frames(&self) -> usize {
        self.computed_frames
    }

    pub fn base_frame(&self) -> usize {
        self.base_frame
    }

    pub fn push_audio(&mut self, chunk: &[f32]) {
        if chunk.is_empty() {
            return;
        }
        if self.preemph_len + chunk.len() > self.preemph.len() {
            let new_size = (self.preemph.len() * 2).max(self.preemph_len + chunk.len());
            let mut grown = vec![0.0; new_size];
            grown[..self.preemph_len].copy_from_slice(&self.preemph[..self.preemph_len]);
            self.preemph = grown;
        }

        self.preemph[self.preemph_len] = chunk[0] - PREEMPH * self.last_raw_sample;
        for i in 1..chunk.len() {
            self.preemph[self.preemph_len + i] = chunk[i] - PREEMPH * chunk[i - 1];
        }
        self.preemph_len += chunk.len();
        self.last_raw_sample = chunk[chunk.len() - 1];
        self.total_samples += chunk.len();

        let new_total_frames = self.total_samples / HOP_LENGTH;
        if new_total_frames <= self.computed_frames {
            self.compact_preemph();
            return;
        }

        let pad = (N_FFT / 2) as isize;
        for t in self.computed_frames..new_total_frames {
            let frame_start = t as isize * HOP_LENGTH as isize - pad;
            let circular_t = t % self.max_frames;
            for k in 0..N_FFT {
                let global_idx = frame_start + k as isize;
                let local_idx = global_idx - self.preemph_base_idx;
                let sample = if local_idx >= 0 && (local_idx as usize) < self.preemph_len {
                    self.preemph[local_idx as usize]
                } else {
                    0.0
                };
                self.fft_re[k] = f64::from(sample) * self.hann[k];
                self.fft_im[k] = 0.0;
            }
            fft(&mut self.fft_re, &mut self.fft_im, N_FFT, &self.twiddles);
            for k in 0..N_FREQ_BINS {
                self.power[k] = (self.fft_re[k] * self.fft_re[k] + self.fft_im[k] * self.fft_im[k]) as f32;
            }
            for m in 0..self.n_mels {
                let mut mel_val = 0.0_f32;
                let fb_off = m * N_FREQ_BINS;
                for k in 0..N_FREQ_BINS {
                    mel_val += self.power[k] * self.filterbank[fb_off + k];
                }
                self.raw_mel[m * self.max_frames + circular_t] = (mel_val + LOG_ZERO_GUARD).ln();
            }
        }

        self.computed_frames = new_total_frames;
        if self.computed_frames - self.base_frame > self.max_frames {
            self.base_frame = self.computed_frames - self.max_frames;
        }
        self.compact_preemph();
    }

    pub fn preemph_capacity(&self) -> usize {
        self.preemph.len()
    }

    pub fn stored_mel_frames(&self) -> usize {
        self.computed_frames.min(self.max_frames)
    }

    pub fn max_frames(&self) -> usize {
        self.max_frames
    }

    fn compact_preemph(&mut self) {
        let pad = (N_FFT / 2) as isize;
        let next_frame_start = self.computed_frames as isize * HOP_LENGTH as isize - pad;
        let discard_before = next_frame_start.max(0);
        let discard_local = discard_before - self.preemph_base_idx;
        if discard_local > 0 && (discard_local as usize) < self.preemph_len {
            let remaining = self.preemph_len - discard_local as usize;
            self.preemph.copy_within(discard_local as usize..discard_local as usize + remaining, 0);
            self.preemph_len = remaining;
            self.preemph_base_idx = discard_before;
        } else if discard_local >= self.preemph_len as isize {
            self.preemph_len = 0;
            self.preemph_base_idx = discard_before;
        }
        let cap = SAMPLE_RATE as usize * 2;
        if self.preemph.len() > cap && self.preemph_len <= SAMPLE_RATE as usize {
            let mut tight = vec![0.0; cap];
            tight[..self.preemph_len].copy_from_slice(&self.preemph[..self.preemph_len]);
            self.preemph = tight;
        }
    }

    pub fn get_features(&self, start_frame: usize, end_frame: usize, normalize: bool) -> Option<(Vec<f32>, usize, usize)> {
        if self.computed_frames == 0 {
            return None;
        }
        let sf = start_frame.max(self.base_frame);
        let ef = end_frame.min(self.computed_frames);
        if ef <= sf {
            return None;
        }
        let t = ef - sf;
        let mut features = vec![0.0; self.n_mels * t];
        for m in 0..self.n_mels {
            for i in 0..t {
                let src_t = (sf + i) % self.max_frames;
                features[m * t + i] = self.raw_mel[m * self.max_frames + src_t];
            }
        }
        if normalize {
            features = normalize_mel_features(&features, self.n_mels, t);
        }
        Some((features, t, self.n_mels))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constants_match_nemo() {
        assert_eq!(SAMPLE_RATE, 16_000);
        assert_eq!(N_FFT, 512);
        assert_eq!(WIN_LENGTH, 400);
        assert_eq!(HOP_LENGTH, 160);
        assert_eq!(N_FREQ_BINS, 257);
    }

    #[test]
    fn hz_mel_roundtrip() {
        for freq in [0.0, 100.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0] {
            let recovered = mel_to_hz(hz_to_mel(freq));
            assert!((recovered - freq).abs() < 1e-6, "{recovered} vs {freq}");
        }
    }

    #[test]
    fn linear_region() {
        let freq = 500.0;
        assert!((hz_to_mel(freq) - freq / F_SP).abs() < 1e-9);
        assert!((hz_to_mel(1000.0) - 15.0).abs() < 1e-9);
    }

    #[test]
    fn filterbank_shape() {
        let fb = create_mel_filterbank(128);
        assert_eq!(fb.len(), 128 * 257);
        assert!(fb.iter().all(|v| *v >= 0.0));
    }

    #[test]
    fn hann_peak() {
        let w = create_padded_hann_window();
        assert_eq!(w.len(), 512);
        assert_eq!(w[0], 0.0);
        let peak = w.iter().copied().fold(0.0_f64, f64::max);
        assert!(peak > 0.99, "peak={peak}");
        assert!(w[56] >= 0.0);
    }

    #[test]
    fn sample_frame() {
        assert_eq!(sample_to_frame(0), 0);
        assert_eq!(sample_to_frame(160), 1);
        assert_eq!(sample_to_frame(319), 1);
    }

    #[test]
    fn normalize_zero_var_safe() {
        let features = vec![1.0_f32; 8];
        let out = normalize_mel_features(&features, 2, 4);
        assert!(out.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn incremental_mel_grows() {
        let mut prod = MelProducer::new(8, 256);
        let mut chunk = vec![0.0_f32; 1600];
        for (i, s) in chunk.iter_mut().enumerate() {
            *s = ((i as f32) * 0.01).sin() * 0.2;
        }
        prod.push_audio(&chunk);
        assert!(prod.computed_frames() >= 9);
        let feats = prod.get_features(0, prod.computed_frames(), true);
        assert!(feats.is_some());
        let (data, t, bins) = feats.unwrap();
        assert_eq!(bins, 8);
        assert_eq!(data.len(), 8 * t);
    }
}
