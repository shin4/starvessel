use similar::{ChangeTag, TextDiff};

#[derive(Debug, Default, PartialEq, Eq)]
pub struct FileDiff {
    pub unified: String,
    pub added: u32,
    pub removed: u32,
}

pub fn compute_unified_diff(path: &str, before: &str, after: &str) -> FileDiff {
    let diff = TextDiff::from_lines(before, after);
    let mut result = FileDiff::default();
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Insert => result.added += 1,
            ChangeTag::Delete => result.removed += 1,
            ChangeTag::Equal => {}
        }
    }
    result.unified = diff
        .unified_diff()
        .header(&format!("a/{path}"), &format!("b/{path}"))
        .to_string();
    result
}

#[test]
fn cjk_hunk() {
    let d = compute_unified_diff("说明", "标题\n旧\n", "标题\n新\n部署\n");
    assert_eq!((d.added, d.removed), (2, 1));
    assert!(d.unified.starts_with("--- a/说明\n+++ b/说明\n@@"));
    assert!(d.unified.contains("-旧\n+新\n+部署\n"));
}
