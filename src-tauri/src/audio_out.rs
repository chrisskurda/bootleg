//! The name of the audio output in use on this computer, so headphone profiles can be matched to it (headphone_eq.md §3).
//! Best effort: a name or nothing. The 3.5 mm jack has no name of its own: it shows as the computer's "Headphones" or
//! "Speakers", which matches no profile, and the person picks.
use std::process::Command;

/// The default output's name: macOS from the audio devices the system lists, Linux from PulseAudio or PipeWire.
#[tauri::command(async)]
pub fn audio_output() -> Option<String> {
    #[cfg(target_os = "macos")]
    { return mac(&Command::new("/usr/sbin/system_profiler").args(["SPAudioDataType", "-json"]).output().ok().filter(|o| o.status.success())?.stdout) }
    #[cfg(target_os = "linux")]
    { return linux() }
    #[allow(unreachable_code)]
    None
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn mac(json: &[u8]) -> Option<String> {
    let v: serde_json::Value = serde_json::from_slice(json).ok()?;
    v["SPAudioDataType"].as_array()?.iter().flat_map(|g| g["_items"].as_array().into_iter().flatten())
        .find(|d| d["coreaudio_default_audio_output_device"] == "spaudio_yes").and_then(|d| d["_name"].as_str()).map(String::from)
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn linux() -> Option<String> {
    let sink = String::from_utf8(Command::new("pactl").arg("get-default-sink").output().ok()?.stdout).ok()?.trim().to_string();
    if sink.is_empty() { return None }
    let list = String::from_utf8(Command::new("pactl").args(["list", "sinks"]).output().ok()?.stdout).ok()?;
    pulse_description(&list, &sink).or(Some(sink))
}
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn pulse_description(list: &str, sink: &str) -> Option<String> {
    let mut on = false;
    for l in list.lines() {
        let t = l.trim();
        if let Some(n) = t.strip_prefix("Name: ") { on = n == sink }
        else if on { if let Some(d) = t.strip_prefix("Description: ") { return Some(d.to_string()) } }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_default_output_is_the_one_the_system_marks() {
        let j = br#"{"SPAudioDataType":[{"_items":[{"_name":"MacBook Pro Speakers"},{"_name":"Chris\u2019s AirPods Pro","coreaudio_default_audio_output_device":"spaudio_yes"}]}]}"#;
        assert_eq!(mac(j).as_deref(), Some("Chris\u{2019}s AirPods Pro"));
        assert_eq!(mac(br#"{"SPAudioDataType":[{"_items":[{"_name":"X"}]}]}"#), None);
        assert_eq!(pulse_description("Sink #1\n\tName: a\n\tDescription: One\nSink #2\n\tName: b\n\tDescription: Two\n", "b").as_deref(), Some("Two"));
    }
}
