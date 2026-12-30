# Legacy-only Hextom proposal

Read-only schedule inspection on 2026-12-30 at about 07:53 Central. Times below are displayed daily schedule labels. History appeared an hour earlier. Verify timezone and queued executions before any change. Never depend on ordering or assume tag case folding.

| Schedule | Existing conditions, all required | Existing action |
|---|---|---|
| 5:30 PM | Tag is not master, tag is adjust, tag is 320Y, status is active | Append the existing HTML to the description |
| 7 PM | Availability is not set to published on each of Online Store, Facebook & Instagram, Shop and Amazon Channel - CED, status is active, tag is adjust | Publish to Online Store, Facebook & Instagram, Shop, Faire: Sell Wholesale, Inbox and Google & YouTube |
| 9 PM | Tag is Adjust | Remove tag if tag is adjust |

Add **Tag is tees4-hextom-legacy-v1** as one more required AND condition on each. Keep the exact existing predicates, action payloads and schedules. No price or template edits. This is a proposal only.

The separate paused 6:15 PM SKU task selects tag is adjust and all variants, setting SKU to [current_sku]-[option1]-[option2]. Leave paused. Other active adjust rules include pricing and description edits. These three filters alone cannot guarantee storewide protection. Before unattended rollout verify every other modifying rule excludes Worker products or obtain separate scope to protect those rules. Never resume the SKU task without equivalent protection.

## Change control

1. Obtain an authoritative, owner-approved complete legacy roster and independently reconcile pending and completed Worker ownership by shop and product GID. Include future legacy onboarding in the opt-in process. Never infer legacy from absence, tags or SKU. Reject unknown ownership, stale snapshots, marker collisions including aliases, or conflicting automation that could assign the marker. Worker products must never receive it.
2. Capture all pages of original previews and original rule definitions including HTML, schedules, action settings and pre-change tag sets. Verify exact marker matching in Hextom. Require a quiet window free of queued runs and edits through verification. Stop if previews, controlled staging or sufficient time are unavailable.
3. Obtain separate approval for the exact legacy GIDs and additive marker writes and for the three filter edits. Stage only approved legacy markers, preserve every other tag, verify readback, then preview unsaved AND rules. Never run actions for validation.
4. Run verifyLegacyPreview from scripts/pr35-hextom-eligibility.mjs with verified shop, complete, approvedLegacy, workerOwned, markerMatches and previews keyed by description320Y, sixChannels and removeAdjust. Each preview requires complete, before and after GID arrays (complete is a boolean). The offline check trusts supplied provenance and completeness. Require actual marker matches equal approved roster and each after set equal before intersect approved roster. Archive timestamped exports, hashes and results privately. Recheck for drift immediately before saving.
5. Read back all saved rules and repeat the complete comparison before the next run. Compare all other fields with originals. Monitor natural history against approved IDs. On failure stop further changes and escalate immediately. Restoring original predicates exposes Worker products again. Require explicit safe rollback authorization before restoring captured definitions or removing only newly added markers.
