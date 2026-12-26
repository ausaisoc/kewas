//! SubRip subtitle generation from finalized sentences.

use crate::merger::MergerSentence;

fn srt_timestamp(seconds: f32) -> String {
    let total_ms = (seconds.max(0.0) * 1000.0).round() as u64;
    let hours = total_ms / 3_600_000;
    let minutes = (total_ms % 3_600_000) / 60_000;
    let secs = (total_ms % 60_000) / 1000;
    let ms = total_ms % 1000;
    format!("{hours:02}:{minutes:02}:{secs:02},{ms:03}")
}

pub fn sentences_to_srt(sentences: &[MergerSentence]) -> String {
    let mut out = String::new();
    for (idx, sentence) in sentences.iter().enumerate() {
        let start = srt_timestamp(sentence.start_time);
        let end = srt_timestamp(sentence.end_time.max(sentence.start_time + 0.2));
        out.push_str(&(idx + 1).to_string());
        out.push_str("\r\n");
        out.push_str(&start);
        out.push_str(" --> ");
        out.push_str(&end);
        out.push_str("\r\n");
        out.push_str(sentence.text.trim());
        out.push_str("\r\n\r\n");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::merger::{AsrWord, MergerSentence};

    #[test]
    fn timestamp_format() {
        assert_eq!(srt_timestamp(0.0), "00:00:00,000");
        assert_eq!(srt_timestamp(3661.5), "01:01:01,500");
    }

    #[test]
    fn renders_cues() {
        let srt = sentences_to_srt(&[MergerSentence {
            id: "s1".into(),
            text: "Hello world.".into(),
            start_time: 1.0,
            end_time: 2.5,
            words: vec![AsrWord {
                text: "Hello".into(),
                start_time: 1.0,
                end_time: 1.4,
                confidence: 1.0,
            }],
            is_mature: true,
        }]);
        assert!(srt.contains("1\r\n00:00:01,000 --> 00:00:02,500\r\nHello world."));
    }
}
