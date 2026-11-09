# Scale — designing for the numbers the app really produces

An early version of these drafts was written for **clarity** and tested against five rows. The
app produces **2,029 records, waves of 25, two searches at a time, and dozens of simultaneous
transfers**. At that volume the first drafts read like a toy. This is what changed, and why.

## What the server actually does

| Knob | Default | Range | What it means for the screen |
| --- | ---: | --- | --- |
| `search_concurrency` | **2** | 1–8 | Two searches run at a time. Everything else waits. |
| `batch_size` | 25 | 1–200 | One press of *Hunt everything shown* is sent in waves of 25. |
| `search_timeout_ms` | 15000 | — | A search that no peer answers in 15 s is over. |
| `MATCH_LIMIT` | 2000 | — | A single hunt will not queue more than 2,000 records. |
| `page_size` | 100 | 25/50/100/200 | The Library list pages; the transfer list does not. |
| Batches | queued | — | A second batch waits for the first. |

**The concurrency default is the fact that reshaped the design.** An earlier Hunt draft showed
"50 searching" as a wall of parallel cards. The app cannot do that, and the Soulseek network
would not tolerate it. Searching is a **two-slot queue with 111 records behind it**. Transfers
are the thing that really runs dozens at a time, and they get the wide table.

## What was wrong at volume

1. **Kanban columns of illustrated cards.** Fine for a blog post, unusable at 50 + 50 + 70. Every
   cover, pill and countdown multiplies chrome against zero extra information.
2. **KPI tiles.** Four rounded cards for counts that are already in the rail. They are one line of
   text on Diagnostics now.
3. **Centred empty states with icon circles.** The reader's eye is at the left edge where the list
   was. One left-aligned line is enough.
4. **An essay per row.** Right for the Review screen, where one record gets the page. Wrong for 14
   identical downloading rows.
5. **Three to nine rows per list.** Density is the whole question, and a draft that never shows 13
   rows cannot answer it.
6. **A ragged right edge.** Right-aligned buttons of different widths meant no two rows ended in
   the same place. The fix was to make the action column a fixed track.

## The rules the drafts now follow

**One list, grouped by stage.** The same row component everywhere, with a compact variant at 36px
that drops the second line and keeps all five tracks. Mono for files, speed and queue position.
The Compact control on `02-collection.html` is live: clicking it takes the same window from 8
visible rows to 13.

**A batch is a banner, not a column.** One line: what it is hunting, wave *n* of *N*, how many
answered, how many failed, and a cancel. Fifty records is two waves, not fifty cards.

**Hunt is machine work; Needs you is human work.** Hunt shows searching, queued and transferring.
Needs you shows what is waiting on a decision. The same 73 records are not drawn twice — Hunt
links to Needs you with a count.

**The transport strip is an aggregate** (`14 transfers · 6.4 MB/s`) that expands into the *same*
table the Hunt board uses, not a second visual language for the same data.

**Review is allowed to breathe.** One release, four copies, a written verdict each, per-track
lists. That screen is the exception that proves the density rule.

**179 stopped downloads are six reasons.** 106 from one engine outage, 38 peers offline, 12
already in progress, 9 unfilable, and 14 across two smaller reasons. One row and one action each,
not 179 rows with 179 Retry buttons.

## Where the drafts prove it

| Screen | What it demonstrates |
| --- | --- |
| [`02-collection.html`](./drafts/02-collection.html) | 13 rows covering every state, both densities, paging, the 2,000 cap |
| [`05-transfers.html`](./drafts/05-transfers.html) | Two search slots, 111 waiting, two batches, 23 transfers in a dense table |
| [`04-needs-you.html`](./drafts/04-needs-you.html) | 179 stopped grouped into six reasons; 54 under the cutoff as one queue |
| [`09-diagnostics.html`](./drafts/09-diagnostics.html) | Batch history and the log, where the raw numbers belong |
