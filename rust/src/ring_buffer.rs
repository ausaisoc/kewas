//! Fixed-size circular PCM buffer with global sample offsets.

#[derive(Debug)]
pub struct RingBuffer {
    pub sample_rate: u32,
    pub max_frames: usize,
    buffer: Vec<f32>,
    current_frame: usize,
}

impl RingBuffer {
    pub fn new(sample_rate: u32, duration_seconds: f32) -> Self {
        let max_frames = (sample_rate as f32 * duration_seconds).floor() as usize;
        Self {
            sample_rate,
            max_frames,
            buffer: vec![0.0; max_frames],
            current_frame: 0,
        }
    }

    pub fn write(&mut self, chunk: &[f32]) {
        let mut data = chunk;
        let mut chunk_len = chunk.len();
        if chunk_len > self.max_frames {
            let start = chunk_len - self.max_frames;
            data = &chunk[start..];
            self.current_frame += start;
            chunk_len = self.max_frames;
        }
        let write_pos = self.current_frame % self.max_frames;
        let remaining = self.max_frames - write_pos;
        if chunk_len <= remaining {
            self.buffer[write_pos..write_pos + chunk_len].copy_from_slice(&data[..chunk_len]);
        } else {
            self.buffer[write_pos..].copy_from_slice(&data[..remaining]);
            self.buffer[..chunk_len - remaining].copy_from_slice(&data[remaining..chunk_len]);
        }
        self.current_frame += chunk_len;
    }

    pub fn read(&self, start_frame: usize, end_frame: usize) -> Result<Vec<f32>, String> {
        if start_frame > end_frame {
            return Err("startFrame must be <= endFrame".into());
        }
        if end_frame == start_frame {
            return Ok(Vec::new());
        }
        let base = self.base_frame();
        if start_frame < base {
            return Err(format!("Requested frame {start_frame} overwritten. Oldest: {base}"));
        }
        if end_frame > self.current_frame {
            return Err(format!(
                "Requested frame {end_frame} is in the future. Latest: {}",
                self.current_frame
            ));
        }
        let length = end_frame - start_frame;
        let mut result = vec![0.0; length];
        self.read_into(start_frame, end_frame, &mut result)?;
        Ok(result)
    }

    pub fn read_into(&self, start_frame: usize, end_frame: usize, dest: &mut [f32]) -> Result<usize, String> {
        if start_frame > end_frame {
            return Err("startFrame must be <= endFrame".into());
        }
        if end_frame == start_frame {
            return Ok(0);
        }
        let base = self.base_frame();
        if start_frame < base {
            return Err(format!("Requested frame {start_frame} overwritten. Oldest: {base}"));
        }
        if end_frame > self.current_frame {
            return Err(format!(
                "Requested frame {end_frame} is in the future. Latest: {}",
                self.current_frame
            ));
        }
        let length = end_frame - start_frame;
        let read_pos = start_frame % self.max_frames;
        let remaining = self.max_frames - read_pos;
        if length <= remaining {
            dest[..length].copy_from_slice(&self.buffer[read_pos..read_pos + length]);
        } else {
            dest[..remaining].copy_from_slice(&self.buffer[read_pos..]);
            dest[remaining..length].copy_from_slice(&self.buffer[..length - remaining]);
        }
        Ok(length)
    }

    pub fn current_frame(&self) -> usize {
        self.current_frame
    }

    pub fn fill_count(&self) -> usize {
        self.current_frame.min(self.max_frames)
    }

    pub fn size(&self) -> usize {
        self.max_frames
    }

    pub fn current_time(&self) -> f32 {
        self.current_frame as f32 / self.sample_rate as f32
    }

    pub fn base_frame(&self) -> usize {
        self.current_frame.saturating_sub(self.max_frames)
    }

    pub fn reset(&mut self) {
        self.current_frame = 0;
        self.buffer.fill(0.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_read_append() {
        let mut rb = RingBuffer::new(16_000, 1.0);
        rb.write(&[1.0, 2.0]);
        rb.write(&[3.0, 4.0]);
        assert_eq!(rb.current_frame(), 4);
        assert_eq!(rb.read(0, 4).unwrap(), vec![1.0, 2.0, 3.0, 4.0]);
    }

    #[test]
    fn wrap() {
        let mut rb = RingBuffer::new(8, 1.0);
        rb.write(&[0.5; 6]);
        rb.write(&[1.0, 2.0, 3.0, 4.0]);
        assert_eq!(rb.current_frame(), 10);
        assert_eq!(rb.read(6, 10).unwrap(), vec![1.0, 2.0, 3.0, 4.0]);
    }

    #[test]
    fn two_hour_session_keeps_bounded_pcm() {
        let mut rb = RingBuffer::new(16_000, 120.0);
        assert_eq!(rb.max_frames, 1_920_000);
        let chunk = vec![0.01_f32; 16_000];
        for _ in 0..7_200 {
            rb.write(&chunk);
        }
        assert_eq!(rb.current_time() as u32, 7_200);
        assert_eq!(rb.fill_count(), 1_920_000);
        assert_eq!(rb.size(), 1_920_000);
        let tail = rb.read(rb.base_frame(), rb.current_frame()).unwrap();
        assert_eq!(tail.len(), 1_920_000);
    }
}
