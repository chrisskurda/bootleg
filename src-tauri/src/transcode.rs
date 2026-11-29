// Converting tracks for players that can't play them (bootleg-sync's `Transcoder`): decode anything symphonia reads
// (FLAC, ALAC, AAC, WAV, AIFF, OGG Vorbis, MP3), encode MP3 with LAME, then copy the tags and front cover. Owner,
// 2026-11-28: built-in MP3 via LAME (LGPL; see docs/THIRD-PARTY.md). Targets: mp3-v0 (best VBR, the default),
// mp3-v2, mp3-320, mp3-256, mp3-192, mp3-128.
use mp3lame_encoder::{max_required_buffer_size, Bitrate, Builder, DualPcm, FlushNoGap, Quality, VbrMode};
use std::path::Path;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymErr;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

pub struct Lame;

/// How a target name encodes: VBR at a LAME quality, or constant bitrate
#[derive(Debug, PartialEq)]
pub enum Target { Vbr(u8), Cbr(u16) }

pub fn target(name: &str) -> Result<Target, String> {
    Ok(match name {
        "mp3-v0" | "mp3" => Target::Vbr(0),
        "mp3-v2" => Target::Vbr(2),
        "mp3-320" => Target::Cbr(320),
        "mp3-256" => Target::Cbr(256),
        "mp3-192" => Target::Cbr(192),
        "mp3-128" => Target::Cbr(128),
        other => return Err(format!("bootleg can't convert to {other} (it makes MP3: mp3-v0, mp3-v2, mp3-320, mp3-256, mp3-192, mp3-128)")),
    })
}

fn encoder(t: &Target, rate: u32) -> Result<mp3lame_encoder::Encoder, String> {
    let e = |x: mp3lame_encoder::BuildError| format!("MP3 encoder: {x:?}");
    let mut b = Builder::new().ok_or("MP3 encoder: out of memory")?;
    b.set_num_channels(2).map_err(e)?;
    b.set_sample_rate(rate).map_err(e)?;
    // MP3 stops at 48 kHz: hi-res input is resampled by LAME (to 44.1 kHz for its multiples, else 48 kHz)
    if rate > 48_000 { b.set_output_sample_rate(std::num::NonZeroU32::new(if rate % 44_100 == 0 { 44_100 } else { 48_000 })).map_err(e)?; }
    match t {
        Target::Vbr(q) => {
            b.set_vbr_mode(VbrMode::Mtrh).map_err(e)?;
            b.set_vbr_quality(match q { 0 => Quality::Best, 1 => Quality::SecondBest, 2 => Quality::NearBest, _ => Quality::VeryNice }).map_err(e)?;
            b.set_to_write_vbr_tag(true).map_err(e)?;
        }
        Target::Cbr(k) => {
            b.set_vbr_mode(VbrMode::Off).map_err(e)?;
            b.set_brate(match k { 320 => Bitrate::Kbps320, 256 => Bitrate::Kbps256, 192 => Bitrate::Kbps192, _ => Bitrate::Kbps128 }).map_err(e)?;
        }
    }
    b.set_quality(Quality::NearBest).map_err(e)?;
    b.build().map_err(e)
}

/// Decode `src` and encode it as MP3 bytes
pub fn encode_mp3(src: &Path, t: &Target) -> Result<Vec<u8>, String> {
    let f = std::fs::File::open(src).map_err(|e| format!("{}: {e}", src.display()))?;
    let mss = MediaSourceStream::new(Box::new(f), Default::default());
    let mut hint = Hint::new();
    if let Some(x) = src.extension().and_then(|x| x.to_str()) { hint.with_extension(x); }
    let probed = symphonia::default::get_probe().format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default()).map_err(|e| format!("can't read {}: {e}", src.display()))?;
    let mut format = probed.format;
    let track = format.default_track().ok_or("no audio track")?.clone();
    let mut dec = symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default()).map_err(|e| format!("can't decode {}: {e}", src.display()))?;
    let (mut enc, mut out, mut left, mut right) = (None, Vec::new(), Vec::new(), Vec::new());
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymErr::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(SymErr::ResetRequired) => break,
            Err(e) => return Err(format!("reading {}: {e}", src.display())),
        };
        if packet.track_id() != track.id { continue }
        let buf = match dec.decode(&packet) { Ok(b) => b, Err(SymErr::DecodeError(_)) => continue, Err(e) => return Err(format!("decoding {}: {e}", src.display())) };
        let spec = *buf.spec();
        let n = spec.channels.count();
        if enc.is_none() { enc = Some(encoder(t, spec.rate)?); }
        let mut sb = SampleBuffer::<f32>::new(buf.capacity() as u64, spec);
        sb.copy_interleaved_ref(buf);
        // to stereo: mono goes to both sides; channels past the first two are mixed into both at half level
        left.clear(); right.clear();
        for fr in sb.samples().chunks(n.max(1)) {
            let rest: f32 = fr.iter().skip(2).sum::<f32>() * 0.5;
            let (l, r) = match fr.len() { 0 => (0.0, 0.0), 1 => (fr[0], fr[0]), _ => (fr[0], fr[1]) };
            left.push((l + rest).clamp(-1.0, 1.0)); right.push((r + rest).clamp(-1.0, 1.0));
        }
        let e = enc.as_mut().expect("made above");
        out.reserve(max_required_buffer_size(left.len()));
        e.encode_to_vec(DualPcm { left: &left, right: &right }, &mut out).map_err(|x| format!("MP3 encoder: {x:?}"))?;
    }
    let mut e = enc.ok_or_else(|| format!("{}: no audio in it", src.display()))?;
    out.reserve(7200);
    e.flush_to_vec::<FlushNoGap>(&mut out).map_err(|x| format!("MP3 encoder: {x:?}"))?;
    Ok(out)
}

/// The source's tags and front cover onto the MP3 (ID3v2); a file without tags is left as it is
fn copy_tags(src: &Path, dest: &Path) -> Result<(), String> {
    use lofty::{config::WriteOptions, file::TaggedFileExt, prelude::TagExt, probe::Probe, tag::TagType};
    let tagged = Probe::open(src).and_then(|p| p.read()).map_err(|e| e.to_string())?;
    let Some(t) = tagged.primary_tag().or_else(|| tagged.first_tag()) else { return Ok(()) };
    let mut tag = t.clone();
    tag.re_map(TagType::Id3v2);
    let mut f = std::fs::OpenOptions::new().read(true).write(true).open(dest).map_err(|e| e.to_string())?;
    tag.save_to(&mut f, WriteOptions::default()).map_err(|e| e.to_string())
}

impl bootleg_sync::apply::Transcoder for Lame {
    fn transcode(&self, src: &Path, dest: &Path, target_name: &str) -> Result<(), String> {
        let t = target(target_name)?;
        let bytes = encode_mp3(src, &t)?;
        std::fs::write(dest, bytes).map_err(|e| format!("{}: {e}", dest.display()))?;
        // tags are a nicety: the audio is what was asked for
        if let Err(e) = copy_tags(src, dest) { eprintln!("transcode: tags of {}: {e}", src.display()); }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // a 1 s stereo 44.1 kHz FLAC with a title, made with flacenc-free WAV → our encoder; needs no fixtures
    fn wav(path: &Path, rate: u32, ch: u16, secs: f32) {
        let n = (rate as f32 * secs) as u32;
        let mut d = Vec::new();
        for i in 0..n { for c in 0..ch { let s = ((i as f32 * (440.0 + c as f32 * 110.0) * std::f32::consts::TAU / rate as f32).sin() * 12000.0) as i16; d.extend_from_slice(&s.to_le_bytes()); } }
        let mut h = Vec::new();
        h.extend_from_slice(b"RIFF"); h.extend_from_slice(&(36 + d.len() as u32).to_le_bytes()); h.extend_from_slice(b"WAVEfmt ");
        h.extend_from_slice(&16u32.to_le_bytes()); h.extend_from_slice(&1u16.to_le_bytes()); h.extend_from_slice(&ch.to_le_bytes());
        h.extend_from_slice(&rate.to_le_bytes()); h.extend_from_slice(&(rate * ch as u32 * 2).to_le_bytes()); h.extend_from_slice(&(ch * 2).to_le_bytes()); h.extend_from_slice(&16u16.to_le_bytes());
        h.extend_from_slice(b"data"); h.extend_from_slice(&(d.len() as u32).to_le_bytes()); h.extend_from_slice(&d);
        std::fs::write(path, h).unwrap();
    }
    fn decoded_secs(p: &Path) -> f64 {
        let mss = MediaSourceStream::new(Box::new(std::fs::File::open(p).unwrap()), Default::default());
        let mut hint = Hint::new(); hint.with_extension("mp3");
        let mut f = symphonia::default::get_probe().format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default()).unwrap().format;
        let tr = f.default_track().unwrap().clone();
        let mut dec = symphonia::default::get_codecs().make(&tr.codec_params, &DecoderOptions::default()).unwrap();
        let mut frames = 0u64; let mut rate = 0;
        while let Ok(p) = f.next_packet() { if let Ok(b) = dec.decode(&p) { frames += b.frames() as u64; rate = b.spec().rate; } }
        frames as f64 / rate as f64
    }
    // a real FLAC with tags and a cover (BOOTLEG_TC_FLAC=path; skipped without it)
    #[test]
    fn flac_with_tags_keeps_them() {
        use bootleg_sync::apply::Transcoder;
        use lofty::{file::TaggedFileExt, prelude::Accessor, probe::Probe};
        let Ok(src) = std::env::var("BOOTLEG_TC_FLAC") else { eprintln!("BOOTLEG_TC_FLAC not set: skipped"); return };
        let dest = std::env::temp_dir().join(format!("bootleg-tc-{}.mp3", std::process::id()));
        Lame.transcode(Path::new(&src), &dest, "mp3-v0").unwrap();
        let t = Probe::open(&dest).unwrap().read().unwrap();
        let tag = t.primary_tag().expect("tags copied");
        assert_eq!(tag.title().as_deref(), Some("One More Time")); assert_eq!(tag.artist().as_deref(), Some("Daft Punk")); assert_eq!(tag.album().as_deref(), Some("Discovery"));
        assert!(!tag.pictures().is_empty(), "cover copied");
        eprintln!("{} → {} bytes, {:.1} s", std::fs::metadata(&src).unwrap().len(), std::fs::metadata(&dest).unwrap().len(), decoded_secs(&dest));
        let _ = std::fs::remove_file(&dest);
    }
    #[test]
    fn targets() {
        assert_eq!(target("mp3-v0"), Ok(Target::Vbr(0)));
        assert_eq!(target("mp3-320"), Ok(Target::Cbr(320)));
        assert!(target("aac-256").is_err());
    }
    #[test]
    fn wav_stereo_mono_surround_and_hires_become_playable_mp3() {
        use bootleg_sync::apply::Transcoder;
        let d = std::env::temp_dir().join(format!("bootleg-transcode-{}", std::process::id())); let _ = std::fs::remove_dir_all(&d); std::fs::create_dir_all(&d).unwrap();
        for (name, rate, ch) in [("stereo", 44_100, 2), ("mono", 48_000, 1), ("six", 48_000, 6), ("hires", 96_000, 2)] {
            let (src, dest) = (d.join(format!("{name}.wav")), d.join(format!("{name}.mp3.bootleg-tmp")));
            wav(&src, rate, ch, 1.5);
            Lame.transcode(&src, &dest, "mp3-v0").unwrap();
            let b = std::fs::read(&dest).unwrap();
            assert!(b.len() > 2000 && b.len() < std::fs::metadata(&src).unwrap().len() as usize, "{name}: {} bytes", b.len());
            let secs = decoded_secs(&dest);
            assert!((secs - 1.5).abs() < 0.1, "{name}: decodes to {secs} s");
        }
        assert!(Lame.transcode(&d.join("missing.flac"), &d.join("x.mp3"), "mp3-v0").is_err());
        let _ = std::fs::remove_dir_all(&d);
    }
}
