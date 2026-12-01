use domain::Timestamp;

/// What happened in a scenario, in order, with time relative to its start. Printed when the scenario ends
/// (nextest shows it on failure, `just scenario` always).
#[derive(Debug)]
pub(crate) struct Timeline {
    start: Timestamp,
    lines: Vec<String>,
}

impl Timeline {
    pub(crate) const fn new(start: Timestamp) -> Self {
        Self {
            start,
            lines: Vec::new(),
        }
    }

    pub(crate) fn record(&mut self, now: Timestamp, actor: &str, event: impl AsRef<str>) {
        let millis = now.0 - self.start.0;
        self.lines.push(format!(
            "[+{:>5}.{:03}s] {actor:<8} {}",
            millis / 1_000,
            millis % 1_000,
            event.as_ref()
        ));
    }

    pub(crate) fn render(&self) -> String {
        let mut out = String::from("── scenario timeline ──\n");
        for line in &self.lines {
            out.push_str(line);
            out.push('\n');
        }
        out
    }
}
