//! Utterance merger with deterministic punctuation sentence splitting.

#[derive(Clone, Debug)]
pub struct AsrWord {
    pub text: String,
    pub start_time: f32,
    pub end_time: f32,
    pub confidence: f32,
}

#[derive(Clone, Debug)]
pub struct MergerSentence {
    pub id: String,
    pub text: String,
    pub start_time: f32,
    pub end_time: f32,
    pub words: Vec<AsrWord>,
    pub is_mature: bool,
}

#[derive(Clone, Debug, Default)]
pub struct MergerStats {
    pub utterances_processed: u32,
    pub sentences_detected: u32,
    pub mature_sentences_created: u32,
    pub mature_cursor_updates: u32,
}

/// Per-call result. Only sentences matured in this call are included so the
/// payload stays bounded for multi-hour sessions.
#[derive(Clone, Debug)]
pub struct MergerResult {
    pub immature_text: String,
    pub mature_cursor_time: f32,
    pub total_sentences: usize,
    pub mature_sentences: Vec<MergerSentence>,
    pub mature_count: usize,
}

struct InternalWord {
    text: String,
    start_time: f32,
    end_time: f32,
    confidence: f32,
}

struct FinalizedMeta {
    normalized_text: String,
    end_time: f32,
}

pub struct UtteranceMerger {
    merged: Vec<InternalWord>,
    cached_mature: String,
    mature_dirty: bool,
    last_immature: Vec<InternalWord>,
    mature_cursor_time: f32,
    finalized_meta: Vec<FinalizedMeta>,
    mature_sentences: Vec<MergerSentence>,
    sentence_sequence: u32,
    stats: MergerStats,
    dedup_tolerance_sec: f32,
}

impl Default for UtteranceMerger {
    fn default() -> Self {
        Self {
            merged: Vec::new(),
            cached_mature: String::new(),
            mature_dirty: false,
            last_immature: Vec::new(),
            mature_cursor_time: 0.0,
            finalized_meta: Vec::new(),
            mature_sentences: Vec::new(),
            sentence_sequence: 0,
            stats: MergerStats::default(),
            dedup_tolerance_sec: 0.15,
        }
    }
}

impl UtteranceMerger {
    pub fn new() -> Self {
        Self::default()
    }

    fn normalize_words(words: &[AsrWord]) -> Vec<InternalWord> {
        let mut result = Vec::new();
        for word in words {
            let text = word.text.trim();
            if text.is_empty() {
                continue;
            }
            let start = word.start_time.max(0.0);
            result.push(InternalWord {
                text: text.to_string(),
                start_time: start,
                end_time: word.end_time.max(start),
                confidence: word.confidence.clamp(0.0, 1.0),
            });
        }
        result
    }

    fn join_words(words: &[InternalWord]) -> String {
        words
            .iter()
            .map(|w| w.text.as_str())
            .collect::<Vec<_>>()
            .join(" ")
            .trim()
            .to_string()
    }

    fn normalize_for_boundary(value: &str) -> String {
        value.split_whitespace().collect::<String>().to_lowercase()
    }

    fn normalize_sentence_text(value: &str) -> String {
        value.trim().to_lowercase()
    }

    fn split_sentences(text: &str) -> Vec<String> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        let mut sentences = Vec::new();
        let mut current = String::new();
        let chars: Vec<char> = trimmed.chars().collect();
        let mut i = 0usize;
        while i < chars.len() {
            let ch = chars[i];
            current.push(ch);
            if matches!(ch, '.' | '!' | '?') {
                let next_is_end = i + 1 < chars.len() && matches!(chars[i + 1], '.' | '!' | '?');
                if !next_is_end {
                    let piece = current.trim().to_string();
                    if !piece.is_empty() {
                        sentences.push(piece);
                    }
                    current.clear();
                }
            }
            i += 1;
        }
        let tail = current.trim();
        if !tail.is_empty() {
            sentences.push(tail.to_string());
        }
        sentences
    }

    fn map_boundaries(words: &[InternalWord], sentences: &[String]) -> Vec<usize> {
        let mut boundaries = Vec::new();
        let mut word_idx = 0usize;
        for sentence in sentences {
            let sentence_clean = Self::normalize_for_boundary(sentence);
            let mut accumulated = String::new();
            let mut i = word_idx;
            while i < words.len() {
                accumulated.push_str(&Self::normalize_for_boundary(&words[i].text));
                i += 1;
                if accumulated.len() >= sentence_clean.len() {
                    word_idx = i;
                    break;
                }
            }
            boundaries.push(word_idx);
        }
        boundaries
    }

    fn is_duplicate(&self, text: &str, end_time: f32) -> bool {
        let norm = Self::normalize_sentence_text(text);
        for sentence in self.finalized_meta.iter().rev() {
            if sentence.normalized_text == norm && (sentence.end_time - end_time).abs() < self.dedup_tolerance_sec
            {
                return true;
            }
        }
        false
    }

    fn to_asr_words(words: &[InternalWord]) -> Vec<AsrWord> {
        words
            .iter()
            .map(|w| AsrWord {
                text: w.text.clone(),
                start_time: w.start_time,
                end_time: w.end_time,
                confidence: w.confidence,
            })
            .collect()
    }

    fn append_finalized(&mut self, text: &str, words: &[InternalWord]) -> Option<MergerSentence> {
        if words.is_empty() {
            return None;
        }
        let start_time = words[0].start_time;
        let end_time = words[words.len() - 1].end_time;
        self.finalized_meta.push(FinalizedMeta {
            normalized_text: Self::normalize_sentence_text(text),
            end_time,
        });
        self.stats.mature_sentences_created += 1;
        let sentence = MergerSentence {
            id: format!("sentence_{}", self.sentence_sequence),
            text: text.to_string(),
            start_time,
            end_time,
            words: Self::to_asr_words(words),
            is_mature: true,
        };
        self.sentence_sequence += 1;
        self.mature_sentences.push(sentence.clone());
        Some(sentence)
    }

    pub fn mature_text(&mut self) -> String {
        if self.mature_dirty {
            self.cached_mature = Self::join_words(&self.merged);
            self.mature_dirty = false;
        }
        self.cached_mature.clone()
    }

    pub fn immature_text(&self) -> String {
        Self::join_words(&self.last_immature)
    }

    pub fn full_text(&mut self) -> String {
        let mature = self.mature_text();
        let immature = self.immature_text();
        if !mature.is_empty() && !immature.is_empty() {
            format!("{mature} {immature}")
        } else if !mature.is_empty() {
            mature
        } else {
            immature
        }
    }

    pub fn mature_cursor_time(&self) -> f32 {
        self.mature_cursor_time
    }

    pub fn all_mature_sentences(&self) -> &[MergerSentence] {
        &self.mature_sentences
    }

    pub fn process(&mut self, words: &[AsrWord]) -> MergerResult {
        self.stats.utterances_processed += 1;
        let incoming = Self::normalize_words(words);
        if incoming.is_empty() {
            return self.snapshot(0, Vec::new());
        }
        let utterance = Self::join_words(&incoming);
        let sentences = Self::split_sentences(&utterance);
        self.stats.sentences_detected += sentences.len() as u32;
        let mut matured_this_call = Vec::new();

        if sentences.len() > 1 {
            let boundaries = Self::map_boundaries(&incoming, &sentences);
            let mut prev_idx = 0usize;
            let mut last_consumed = 0usize;
            for sentence_idx in 0..sentences.len() - 1 {
                let end_idx = *boundaries.get(sentence_idx).unwrap_or(&prev_idx);
                if end_idx <= prev_idx {
                    continue;
                }
                let sentence_words = &incoming[prev_idx..end_idx];
                prev_idx = end_idx;
                if sentence_words.is_empty() {
                    continue;
                }
                let joined = Self::join_words(sentence_words);
                let sentence_end = sentence_words[sentence_words.len() - 1].end_time;
                if self.is_duplicate(&joined, sentence_end) {
                    last_consumed = end_idx;
                    continue;
                }
                self.merged.extend(sentence_words.iter().cloned());
                self.mature_dirty = true;
                if let Some(mature) = self.append_finalized(&joined, sentence_words) {
                    matured_this_call.push(mature);
                }
                if sentence_end > self.mature_cursor_time {
                    self.mature_cursor_time = sentence_end;
                    self.stats.mature_cursor_updates += 1;
                }
                last_consumed = end_idx;
            }
            self.last_immature = incoming[last_consumed..].to_vec();
        } else if sentences.len() == 1 {
            let single_text = Self::join_words(&incoming);
            let single_end = incoming[incoming.len() - 1].end_time;
            if self.is_duplicate(&single_text, single_end) {
                self.last_immature.clear();
            } else {
                self.last_immature = incoming;
            }
        } else {
            self.last_immature = incoming;
        }

        self.snapshot(sentences.len(), matured_this_call)
    }

    pub fn is_sentence_complete(text: &str) -> bool {
        let trimmed = text.trim();
        if trimmed.is_empty() || trimmed.ends_with("...") {
            return false;
        }
        matches!(trimmed.chars().last(), Some('.' | '!' | '?'))
    }

    pub fn finalize_timeout(&mut self) -> Option<MergerResult> {
        if self.last_immature.is_empty() {
            return None;
        }
        let pending_text = Self::join_words(&self.last_immature);
        if !Self::is_sentence_complete(&pending_text) {
            return None;
        }
        let pending_end = self
            .last_immature
            .iter()
            .map(|w| w.end_time)
            .fold(f32::NEG_INFINITY, f32::max);
        if self.is_duplicate(&pending_text, pending_end) {
            self.last_immature.clear();
            return None;
        }
        let words = std::mem::take(&mut self.last_immature);
        self.merged.extend(words.iter().cloned());
        self.mature_dirty = true;
        let matured = self.append_finalized(&pending_text, &words);
        if pending_end > self.mature_cursor_time {
            self.mature_cursor_time = pending_end;
            self.stats.mature_cursor_updates += 1;
        }
        Some(self.snapshot(1, matured.into_iter().collect()))
    }

    pub fn force_finalize_all(&mut self) {
        if self.last_immature.is_empty() {
            return;
        }
        let pending_text = Self::join_words(&self.last_immature);
        let pending_end = self
            .last_immature
            .iter()
            .map(|w| w.end_time)
            .fold(f32::NEG_INFINITY, f32::max);
        if self.is_duplicate(&pending_text, pending_end) {
            self.last_immature.clear();
            return;
        }
        let words = std::mem::take(&mut self.last_immature);
        self.merged.extend(words.iter().cloned());
        self.mature_dirty = true;
        self.append_finalized(&pending_text, &words);
        if pending_end > self.mature_cursor_time {
            self.mature_cursor_time = pending_end;
            self.stats.mature_cursor_updates += 1;
        }
    }

    fn snapshot(&mut self, total_sentences: usize, mature_sentences: Vec<MergerSentence>) -> MergerResult {
        MergerResult {
            immature_text: self.immature_text(),
            mature_cursor_time: self.mature_cursor_time,
            total_sentences,
            mature_sentences,
            mature_count: self.mature_sentences.len(),
        }
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

impl Clone for InternalWord {
    fn clone(&self) -> Self {
        Self {
            text: self.text.clone(),
            start_time: self.start_time,
            end_time: self.end_time,
            confidence: self.confidence,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(text: &str, start: f32, end: f32) -> AsrWord {
        AsrWord {
            text: text.into(),
            start_time: start,
            end_time: end,
            confidence: 0.9,
        }
    }

    #[test]
    fn single_sentence_immature() {
        let mut m = UtteranceMerger::new();
        let r = m.process(&[w("Hello", 0.0, 0.5), w("world.", 0.5, 1.0)]);
        assert_eq!(m.mature_text(), "");
        assert_eq!(r.immature_text, "Hello world.");
        assert_eq!(r.mature_cursor_time, 0.0);
    }

    #[test]
    fn multiple_sentences_finalize_all_but_last() {
        let mut m = UtteranceMerger::new();
        let r = m.process(&[
            w("Hello", 0.0, 0.5),
            w("world.", 0.5, 1.0),
            w("How", 1.0, 1.5),
            w("are", 1.5, 2.0),
            w("you?", 2.0, 2.5),
        ]);
        assert_eq!(m.mature_text(), "Hello world.");
        assert_eq!(r.immature_text, "How are you?");
        assert_eq!(r.mature_cursor_time, 1.0);
        assert_eq!(r.mature_count, 1);
        assert_eq!(r.mature_sentences.len(), 1);
    }

    #[test]
    fn cursor_advances_across_cycles() {
        let mut m = UtteranceMerger::new();
        m.process(&[w("Sentence", 0.0, 0.5), w("one.", 0.5, 1.0), w("Start", 1.0, 1.5)]);
        let cycle2 = m.process(&[w("Start", 1.0, 1.5), w("two.", 1.5, 2.0), w("End", 2.0, 2.5)]);
        assert_eq!(m.mature_text(), "Sentence one. Start two.");
        assert_eq!(cycle2.mature_sentences.len(), 1);
        assert_eq!(cycle2.mature_sentences[0].text, "Start two.");
        assert_eq!(cycle2.immature_text, "End");
        assert_eq!(cycle2.mature_cursor_time, 2.0);
    }

    #[test]
    fn duplicate_finalized_not_readded() {
        let mut m = UtteranceMerger::new();
        m.process(&[w("Hello", 0.0, 0.5), w("world.", 0.5, 1.0), w("How", 1.0, 1.5)]);
        let stale = m.process(&[
            w("Hello", 0.0, 0.5),
            w("world.", 0.5, 1.0),
            w("How", 1.0, 1.5),
            w("are", 1.5, 2.0),
        ]);
        assert_eq!(stale.mature_count, 1);
        assert!(stale.mature_sentences.is_empty());
        assert_eq!(m.mature_text(), "Hello world.");
        assert_eq!(stale.immature_text, "How are");
    }

    #[test]
    fn timeout_flush() {
        let mut m = UtteranceMerger::new();
        m.process(&[w("Hello", 0.0, 0.5), w("world.", 0.5, 1.0)]);
        let flushed = m.finalize_timeout().unwrap();
        assert_eq!(flushed.mature_sentences.len(), 1);
        assert_eq!(m.mature_text(), "Hello world.");
        assert!(m.finalize_timeout().is_none());
    }

    #[test]
    fn reset_clears() {
        let mut m = UtteranceMerger::new();
        m.process(&[w("Hello", 0.0, 0.5), w("world.", 0.5, 1.0), w("More", 1.0, 1.5)]);
        m.reset();
        assert_eq!(m.mature_text(), "");
        assert_eq!(m.immature_text(), "");
        assert_eq!(m.mature_cursor_time(), 0.0);
    }

    #[test]
    fn expanding_windows_replace_immature() {
        let mut m = UtteranceMerger::new();
        m.process(&[w("Hello", 0.0, 0.5)]);
        assert_eq!(m.immature_text(), "Hello");
        m.process(&[w("Hello", 0.0, 0.5), w("world", 0.5, 1.0)]);
        assert_eq!(m.immature_text(), "Hello world");
        let third = m.process(&[w("Hello", 0.0, 0.5), w("world.", 0.5, 1.0), w("How", 1.0, 1.5)]);
        assert_eq!(m.mature_text(), "Hello world.");
        assert_eq!(third.immature_text, "How");
    }

    #[test]
    fn two_hour_session_keeps_per_call_output_bounded() {
        let mut m = UtteranceMerger::new();
        let mut max_sentences_per_call = 0usize;
        let mut max_immature_len = 0usize;
        let mut t = 0.0_f32;
        for _ in 0..1_800 {
            let r = m.process(&[
                w("Plenty", t, t + 0.5),
                w("to", t + 0.5, t + 1.0),
                w("say.", t + 1.0, t + 1.5),
                w("Next", t + 2.0, t + 2.5),
            ]);
            max_sentences_per_call = max_sentences_per_call.max(r.mature_sentences.len());
            max_immature_len = max_immature_len.max(r.immature_text.len());
            t += 4.0;
        }
        assert_eq!(m.all_mature_sentences().len(), 1_800);
        assert!(max_sentences_per_call <= 2, "per-call sentences grew to {max_sentences_per_call}");
        assert!(max_immature_len < 64, "immature text grew to {max_immature_len}");
    }
}
