//! One fixed window per listener or authenticated phone connection. No client-controlled map.
use std::time::{Instant, Duration};

pub struct Limit {
    start: Instant,
    count: usize,
    maximum: usize,
}

impl Limit {
    pub fn new(maximum: usize) -> Self {
        Self { start: Instant::now(), count: 0, maximum }
    }

    pub fn accept(&mut self) -> bool {
        if self.start.elapsed() >= Duration::from_secs(1) {
            self.start = Instant::now();
            self.count = 0;
        }
        if self.count >= self.maximum { return false; }
        self.count += 1;
        true
    }
}

#[test]
fn burst_is_refused_until_next_window() {
    let mut limit = Limit::new(2);
    assert!(limit.accept() && limit.accept());
    assert!(!limit.accept());
    limit.start -= Duration::from_secs(1);
    assert!(limit.accept());
    let settings = crate::settings::Settings::default();
    assert!(!settings.remote_enabled && !settings.mcp_server);
}
