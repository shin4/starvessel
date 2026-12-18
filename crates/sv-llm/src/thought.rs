use crate::{OpaqueThought, ProviderProfile, ThoughtBlock};
use std::collections::BTreeMap;

pub fn wire_family_tag(profile: &ProviderProfile) -> String {
    let wire = serde_json::json!(profile.wire);
    format!("{}:{}", wire.as_str().unwrap(), profile.name)
}

/// No fallback to a bare wire name, model substring, or shared gateway dialect.
pub(crate) fn matching<'a>(
    profile: &ProviderProfile,
    thought: &'a Option<ThoughtBlock>,
) -> Option<&'a OpaqueThought> {
    thought
        .as_ref()?
        .opaque
        .as_ref()
        .filter(|o| o.wire == wire_family_tag(profile))
}

// The session contract has one opaque slot. Keep a single signature verbatim;
// for multiple signed blocks store ordered (index, text, signature) tuples.
// Concatenating distinct signatures would invalidate every block on replay.
type SignedBlocks = Vec<(usize, String, String)>;

pub(crate) fn assemble(mut blocks: BTreeMap<usize, ThoughtBlock>) -> Option<ThoughtBlock> {
    if blocks.len() <= 1 {
        return blocks.pop_first().map(|(_, b)| b);
    }
    let summary: String = blocks
        .values()
        .filter_map(|b| b.summary.as_deref())
        .collect();
    let mut opaque = blocks
        .values()
        .find_map(|b| b.opaque.as_ref())
        .map(|o| OpaqueThought {
            wire: o.wire.clone(),
            kind: format!("{}[]", o.kind),
            payload: String::new(),
        });
    if let Some(o) = &mut opaque {
        let signed: SignedBlocks = blocks
            .into_iter()
            .filter_map(|(i, b)| Some((i, b.summary.unwrap_or_default(), b.opaque?.payload)))
            .collect();
        o.payload = serde_json::json!(signed).to_string();
    }
    Some(ThoughtBlock {
        summary: (!summary.is_empty()).then_some(summary),
        opaque,
    })
}

pub(crate) fn signed_blocks(
    p: &ProviderProfile,
    thought: &Option<ThoughtBlock>,
    kind: &str,
) -> SignedBlocks {
    let Some(o) = matching(p, thought) else {
        return vec![];
    };
    if o.kind == kind {
        let summary = thought
            .as_ref()
            .and_then(|t| t.summary.clone())
            .unwrap_or_default();
        vec![(0, summary, o.payload.clone())]
    } else if o.kind.strip_suffix("[]") == Some(kind) {
        serde_json::from_str(&o.payload).unwrap_or_default()
    } else {
        vec![]
    }
}
