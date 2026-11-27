use chrono::{DateTime, SecondsFormat, Utc};

/// A time as the reporter sends it: UTC, to the second.
pub fn iso(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub fn parse_time(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s.trim())
        .ok()
        .map(|t| t.with_timezone(&Utc))
}

/// Cut as the Hub cuts (200 characters): a commit subject can be a whole
/// paragraph, and 100 long ones would pass the Hub's size limit.
pub fn limit(s: &str) -> String {
    if s.chars().count() <= 200 {
        return s.to_string();
    }
    let mut out: String = s.chars().take(199).collect();
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cuts_long_text() {
        assert_eq!(limit("short"), "short");
        let long = "é".repeat(250);
        let cut = limit(&long);
        assert_eq!(cut.chars().count(), 200);
        assert!(cut.ends_with('…'));
    }

    #[test]
    fn reads_the_scripts_times() {
        // .NET's round-trip format, seven digits of fraction.
        let t = parse_time("2026-11-26T10:00:00.1234567Z").unwrap();
        assert_eq!(iso(t), "2026-11-26T10:00:00Z");
        assert_eq!(
            iso(parse_time("2026-11-26T11:00:00+01:00").unwrap()),
            "2026-11-26T10:00:00Z"
        );
        assert!(parse_time("soon").is_none());
    }
}
