//! A whole import: copies in plan order and reports each track. One failing file is that file's error and the run
//! goes on, except that several reads from the iPod failing in a row mean the iPod stopped answering (it was
//! unplugged, or it reset itself), and the run stops there instead of failing every remaining track.
use crate::copy::{copy_verified, Copied, CopyError};
use crate::plan::{Plan, Skipped};
use serde::Serialize;

/// Reads from the iPod that may fail in a row before the import stops.
pub const MAX_CONSECUTIVE_SOURCE_ERRORS: usize = 3;

pub struct Hooks<'a> {
    /// Fraction done (0 to 1) and the file being copied (its name only; the page writes the sentence).
    pub progress: &'a mut dyn FnMut(f64, &str),
    pub emit: &'a mut dyn FnMut(&TrackResult),
    pub cancelled: &'a dyn Fn() -> bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackResult {
    pub track_id: u32,
    pub path: Option<String>,
    pub copied: Option<Copied>,
    pub error: Option<CopyError>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub copied: usize,
    pub failed: usize,
    pub not_attempted: usize,
    pub skipped: Vec<Skipped>,
    pub cancelled: bool,
    /// The iPod stopped answering: the rest of the plan was not attempted.
    pub device_stopped: bool,
}

pub fn run(plan: &Plan, hooks: &mut Hooks) -> Summary {
    let mut summary = Summary { skipped: plan.skipped.clone(), ..Summary::default() };
    let total = plan.copies.len().max(1) as f64;
    let mut source_errors_in_a_row = 0;
    for (index, copy) in plan.copies.iter().enumerate() {
        if (hooks.cancelled)() {
            summary.cancelled = true;
            summary.not_attempted = plan.copies.len() - index;
            break;
        }
        if source_errors_in_a_row >= MAX_CONSECUTIVE_SOURCE_ERRORS {
            summary.device_stopped = true;
            summary.not_attempted = plan.copies.len() - index;
            break;
        }
        let name = copy.destination.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        (hooks.progress)(index as f64 / total, &name);
        let result = match copy_verified(&copy.source, &copy.destination) {
            Ok(copied) => {
                summary.copied += 1;
                source_errors_in_a_row = 0;
                TrackResult { track_id: copy.track_id, path: Some(copy.destination.display().to_string()), copied: Some(copied), error: None }
            }
            Err(error) => {
                summary.failed += 1;
                if error.is_source() {
                    source_errors_in_a_row += 1;
                } else {
                    source_errors_in_a_row = 0;
                }
                TrackResult { track_id: copy.track_id, path: None, copied: None, error: Some(error) }
            }
        };
        (hooks.emit)(&result);
    }
    (hooks.progress)(1.0, "");
    summary
}
