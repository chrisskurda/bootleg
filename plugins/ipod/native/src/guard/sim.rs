//! The simulator guard: holds nothing, counts holds and releases, so tests can see a hold end with the job.
use super::{Guard, Hold};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

#[derive(Default, Clone)]
pub struct SimGuard {
    active: Arc<AtomicUsize>,
    total: Arc<AtomicUsize>,
}

impl SimGuard {
    pub fn active(&self) -> usize {
        self.active.load(Ordering::SeqCst)
    }

    pub fn total(&self) -> usize {
        self.total.load(Ordering::SeqCst)
    }
}

struct Release(Arc<AtomicUsize>);

impl Drop for Release {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Guard for SimGuard {
    fn hold(&self, _root: &Path) -> Result<Option<Hold>, String> {
        self.active.fetch_add(1, Ordering::SeqCst);
        self.total.fetch_add(1, Ordering::SeqCst);
        Ok(Some(Hold::new(Box::new(Release(self.active.clone())))))
    }

    fn name(&self) -> &'static str {
        "sim"
    }
}
