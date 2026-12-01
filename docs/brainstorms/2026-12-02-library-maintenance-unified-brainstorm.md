---
date: 2026-12-02
topic: library-maintenance-unified
status: ready-for-plan
---

# Library maintenance — one scan, one hub, one report trail

## What we're building

Replace **Library → Health** and the scan/apply half of **Settings → Library tools** with **Library → Maintenance**.

One pass over the filed library produces:

- Row-level issues (names/tags, rescue, untracked, duplicates read-only)
- A **bulk plan** (retag + dedupe deletes) from the **same** pass
- An automatic **maintenance-*** md+json pair under `<data>/reports/`

Settings keeps **folders, repoint, covers, tidy** — plus a link **Open Maintenance**. Diagnostics unchanged.

Delete **HealthPage** UX (cards, wide tables, Save report). Implement **MaintenancePage** with existing UI primitives.

## Why this approach

| Today | Engine | Report |
|-------|--------|--------|
| Health | `library_health` → `audit_from_disk` + folders | Optional `health-*` |
| Cleanup | `enrich_library` → `build_report_from_disk` | Always `cleanup-*` |

Same share, duplicated I/O, two entry points. Unify the **scan**; keep **row vs bulk** as safety modes, not two apps.

## Product shape (UI)

| Piece | Decision |
|-------|----------|
| **Rail** | One **Maintenance** leaf + badge (total row-level issues); replaces **Health** |
| **Lanes** | **`UiTabRow`** like Collection **All / Complete / …** — `?lane=` (+ optional `?release=`), counts, disable at 0 |
| **Header** | `UiPageHeader`: **Maintenance**, actions **Past reports** + **Scan again** |
| **Summary** | `UiSummaryStrip`: **To fix** · **Agree** · **Bulk** (counts from last scan) |
| **Lists** | Release-style rows: cover, artist—title, one meta line, `UiPill`, trailing button |
| **Bulk plan tab** | **`UiSettingsRow`** layout for **Apply** (plan already from scan — no second “write report” step) |
| **Feedback** | Row leaves list on success; brief `actionLine` optional |
| **Empty / busy** | `UiEmptyState`, `UiProgress`, cooperative **Stop** on scan (from enrich today) |

**Not:** Needs-you rail lanes, segmented panel, issue cards, hub footnotes, per-scan Save button.

## Engine & safety (unchanged invariants)

- **One command** returns full maintenance DTO (audit + folder findings + run report).
- Row APIs unchanged: rename, write tag, file local, delete untracked (confirm).
- **Apply** re-reads the report written at scan end; deletes only listed paths; **never renames files**.
- **Cancel** during scan: no report, no apply.

## Key decisions

- **Entry:** Library → **Maintenance** (`library-maintenance` route).
- **Release check:** Same page with `?release=` (from Release page).
- **Reports:** `kind: maintenance` only in UI; auto-save on **completed** scan; **Past reports** on hub.
- **Legacy files:** List **maintenance-*** only (this app never shipped separate health/cleanup products).
- **Settings:** Remove enrich scan/apply; keep folder tools; **Open Maintenance** link.

## Resolved questions

- One hub, one scan, one report kind — full merge, not UI-only.
- **UiTabRow** for lanes (Collection pattern).
- Report always saved when scan finishes.
- Release scope via query.
- No legacy report labels in UI.

## Open for plan (implementation detail only)

- Exact route shape: `/library/maintenance` + `lane` query vs path segment.
- Rust type names and IPC command surface (wrap vs replace `library_health` / `enrich_library`).
- Report retention cap (default: keep **Clear all** as today).
- Phase order: engine + IPC before Vue swap recommended.

## Next steps

→ **`/workflows:plan`** — phased: core scan → API/DTO → MaintenancePage → Settings shrink → tests on `just dev-health-demo`.

Ship: rewrite help **library-health-vs-tools** when live.