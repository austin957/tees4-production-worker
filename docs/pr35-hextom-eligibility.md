# Legacy-only Hextom proposal

## Full schedule audit on 2026-12-30 at 08:08 Central

This inventory supersedes the initial three-rule scope below. The dashboard reported 26 scheduled bulk edits and zero scheduled CSV imports. The unfiltered schedule showed 26 active daily tasks and one paused daily SKU task. No active rule displayed a legacy-only condition. Live Worker exclusion is unproven.

For each of the 26 active rules add exactly one product-level AND condition **Tag is tees4-hextom-legacy-v1**. Retain all original conditions and action bytes. Never add it as an OR or variant selector. Local checker keys identify tasks by action and selectors, not by row number. Require a unique provider ID match before editing.

* Seven description tasks use description followed by S105, 320Y, 320, 202ls, 235, 202 or 213. Each requires that exact garment tag, adjust, not master and active status. S105 runs at 4:30 PM and the others at 5:30 PM. Append existing HTML unchanged. S105, 320Y, 320 and 213 explicitly specify no added spaces. Preserve each original setting.
* Fourteen 5 PM price tasks require adjust AND the exact garment tag. Keys are price followed by garment, underscore and size. Each size below denotes the exact option value ending in -Large. Preserve even the unusual 202ls conjunction.

| Garment | Option and price per rule |
|---|---|
| S105 | 3X 23.99, 2X 21.99 |
| 202ls | 4X 27.99, **2X AND 3X** 24.99 in a single all-conditions rule (price202ls_2X_AND_3X) |
| 320 | 5X 45.99, 4X 41.99, 3X 39.99, 2X 38.99 |
| 213 | 3X 23.99, 2X 21.99 |
| 202 | 5X 27.99, 4X 26.99, 3X 23.99, 2X 21.99 |

* spangle at 5:05 PM requires adjust AND spangle. Increase all variant prices by USD 3 rounded to nearest .99.
* compareAt at 5:50 PM requires adjust. Set all compare-at prices to 120% of actual price rounded to nearest .99.
* sortVariants at 6:30 PM requires adjust. Keep X-Small, Small, Medium, Large, X-Large then 2X-Large through 5X-Large. Include in protection because it can reorder Worker variants.
* sixChannels and removeAdjust are the 7 PM and 9 PM rules below. Preserve the uppercase Adjust selector on the latter. Verify actual case behavior.
* Leave the paused SKU task entirely unchanged. Require skuTaskPaused true.

For all 26 previews require distinct originalHash values and matching retainedHash values (lowercase SHA-256 of canonical rule definitions including provider ID, status, schedule, exact original product and variant conditions, action HTML, price settings and template fields). Compare against the proposed definition after removing only the new required product conjunct. Supply addedAll as [["Tag","is","tees4-hextom-legacy-v1"]]. Reject extra, missing, unclassified or ambiguous evidence. Verify complete per-variant matches separately where applicable. The checker trusts independently acquired hashes, classifications and previews. This inventory cannot establish an approved roster.

The marker persists after adjust removal. Include only products explicitly approved for ongoing legacy handling. Revoke eligibility before any transfer to Worker ownership. Require affirmative coverage of all pending and completed Worker IDs, including IDs reserved by uncertain claims. Never interpret missing ownership as legacy.

## Original three-rule detail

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
3. Obtain separate approval for the exact legacy GIDs and additive marker writes and for the 26 active filter edits. Stage only approved legacy markers, preserve every other tag, verify readback, then preview unsaved AND rules. Never run actions for validation.
4. Run verifyLegacyPreview from scripts/pr35-hextom-eligibility.mjs with verified shop, complete, approvedLegacy, workerOwned, markerMatches and previews keyed by all 26 exported task names. Each preview requires complete, before and after GID arrays (complete is a boolean). The offline check trusts supplied provenance and completeness. Require actual marker matches equal approved roster and each after set equal before intersect approved roster. Archive timestamped exports, hashes and results privately. Recheck for drift immediately before saving.
5. Read back all saved rules and repeat the complete comparison before the next run. Compare all other fields with originals. Monitor natural history against approved IDs. On failure stop further changes and escalate immediately. Restoring original predicates exposes Worker products again. Require explicit safe rollback authorization before restoring captured definitions or removing only newly added markers.
