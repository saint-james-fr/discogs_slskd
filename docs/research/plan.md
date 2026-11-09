# darksoulseek, second pass

A vision for the interface, written against the code as it stands and the data on this machine:
**2,029 records owned** — 858 already in the library, 354 never hunted, 136 in flight, 73 with a
copy found, 179 stopped, 429 with no copy found.

Nothing in this document is implemented. It is a direction, a copy deck, and ten screens drawn in
static HTML under `drafts/`.

| Draft | Demonstrates |
| --- | --- |
| [`drafts/00-foundations.html`](./drafts/00-foundations.html) | Every token and component, and what the kit deliberately has no class for |
| [`drafts/01-shell.html`](./drafts/01-shell.html) | The window on both platforms, the rail, the transport, the status bar, the keyboard map |
| [`drafts/02-collection.html`](./drafts/02-collection.html) | Library rows at both densities, exclusive filters against additive facets, index spine, selection |
| [`drafts/03-review.html`](./drafts/03-review.html) | The decision screen: written verdicts, per-track lists, size checks, best-of-each |
| [`drafts/04-needs-you.html`](./drafts/04-needs-you.html) | Five queues, ordered by cost of inaction, with 179 stoppages grouped into six reasons |
| [`drafts/05-transfers.html`](./drafts/05-transfers.html) | Two search slots and 111 waiting; batches in waves; 23 transfers in a dense table |
| [`drafts/06-first-run.html`](./drafts/06-first-run.html) | Readiness checks instead of a five-step form |
| [`drafts/07-settings.html`](./drafts/07-settings.html) | Six sections, each a rule with its control and its "when this applies" beside it |
| [`drafts/08-search.html`](./drafts/08-search.html) | Manual search: release or track, alternatives, earlier searches |
| [`drafts/09-diagnostics.html`](./drafts/09-diagnostics.html) | Batches with cancel, the search slots by name, the activity log |

Open the index: `open docs/research/drafts/index.html`.

---

## 1. What we actually built

Reading the views in order tells you what the app thinks it is:

```
Collection · Waiting · Downloads · Failed · Manual search · Monitor · Settings
```

Seven peers in one flat nav. Each one is named after a **table or a job in the server**, not after
a thing the user is doing. `Waiting` is not a thing anyone wants ("waiting for what?"). `Failed` is the
place where the app's own vocabulary leaks: 179 rows, grouped by `FailureKind` — `download` and
`search` — two labels that describe which subsystem wrote the row, not the situation, and 106 of those
179 say the same thing: `fetch failed`.

And the strongest part of the product is buried: `ReleasePanel.vue` (674 lines, the biggest component in
the tree) is a right-hand drawer containing the *actual* decision this whole app exists to make — which
peer's copy of the album to take — rendered as a table of ranks and badges behind a `list` icon.

Three structural facts came out of reading the code, and they drive everything below:

**a. The pipeline is the product.** `ReleaseStatus` is nine values, and they are a lifecycle, not
categories: `not_searched → search_queued → searching → candidates_found → queued → downloading →
downloaded`, with `no_good_match` and `failed` as exits. The UI currently splits that one lifecycle across
four pages (`Collection` filters, `Waiting` groups, `Downloads` table, `Failed` groups) and each page
re-slices it differently. `WAITING_STATUSES` on one page, `TRANSFER_STATUSES` on another,
`COLLECTION_STATUSES` on a third.

**b. Only two of the nine states need a person.** Everything else is the machine doing its job.
`candidates_found` needs a *choice*. `failed` / `no_good_match` need a *judgement* (new terms, new
source, or give up). The other seven states need nothing but visibility. So 90% of the screen budget
currently goes to states that require zero decisions, and the two that require one get a drawer and a tab.

**c. The user is a record collector, not an operator.** They have 2,029 records, they care about a
specific pressing of a specific 12". The current copy is written for someone who understands
`below your quality floor`, `hedge`, `match score` and `superseded`. The wizard is the best-written
surface in the app (`SetupWizard.vue` explains port forwarding in five real steps) — which proves the
team can write for humans. That voice just never reached the working screens.

## 2. The thesis

> **The app's job is to close the gap between the records you own and the files you have.
> Every screen should answer one of three questions: what do I own, what is hunting, what needs me.**

The three counts overlap on purpose, and that is the point: on today's data, **Library = 2,029**,
**Hunt = 136** (in flight: 111 queued for search, 2 searching, 9 queued at a peer, 14 downloading),
**Needs you = 252** (73 with a copy found + 179 stopped). The 429 with no copy found are
deliberately *not* in the Needs-you count — there is nothing to decide about a record nobody is
sharing today, and a badge that counts them never goes down. The same records seen
through three lenses — what exists, what is moving, what is stuck on me. V1 answered the middle one with
two pages called `Waiting` and `Downloads` and the last one with `Failed`, so a single record could appear
on two pages under two different names with no stated relationship between them.

That gives four places, not seven:

| | Where it goes | What it owns |
| --- | --- | --- |
| **Library** | was `Collection` | The catalogue as a catalogue. Search, filter, sort, see status at a glance |
| **Hunt** | was `Waiting` + `Downloads` + `Monitor` (partly) | One board of everything in flight, by stage. The transport is chrome, not a page |
| **Needs you** | was `Failed` + `candidates_found` review + `ResolutionModal` | One inbox. Decisions first, then stoppages with a fix attached |
| **Search** | was `Manual search` | On-demand lookup for a record you don't own |

`Settings` stays. `Monitor` stops being a page and becomes **Diagnostics**, a tab inside Settings,
because per-`AGENTS.md` it is the log and the queue dump — diagnostic, not a daily destination.

This is not a rename exercise. Four things change materially:

- **Transfers become a persistent bar, not a page.** Files are always moving; you should never
  navigate to find out. A 40px transport strip under the rail shows the active releases and their rate,
  and the row expands in place. `DownloadTable.vue`'s columns (peer, queue, reason) become the row's
  *second line*, which is where they belong — they are the same fact at two levels of detail.
- **Candidate comparison becomes a screen.** `ResolutionModal` today asks the user to compare three
  candidates by reading badges. It becomes a side-by-side with the one thing that decides it:
  **what each copy is missing**.
- **Quality floor stops being a threshold and becomes a preference.** `isBelowFloor` currently means
  "Download best will skip these" — a silent failure mode with its own tab. Instead: every candidate
  carries a verdict sentence, and the floor only changes the default the "take the best copy" button
  picks, never what the app refuses to do.
- **The wizard stops being a form.** Five steps with a Continue button is a server config wizard.
  First run should be a **readiness check with one screen that tells you the truth**: Docker, engine,
  reachability, account — each with a state and a fix, and the ability to keep going while engine
  images download.

## 3. Design language

The current UI is a light web page in an Electron window: `page-bg: #f7f9fc`, `system-ui`, 1280px
max-width, pill tabs, blue accent. It reads as "local admin panel". That is fine for a debug tool and
wrong for something a person opens every evening to look at records.

**Target: a dark, quiet instrument. A record room, not a dashboard.**

Why dark: the app runs in the evening next to a music player; 2,000 rows of white is glare; and album
art at 42px reads far better on a dark ground (this is why every music client is dark). It also
matches what a Windows-first desktop app looks like today, which matters for the `--win nsis` build
planned in the README.

```
--bg       #0b0c0f   window ground
--chrome   #111318   title bar, rail, status bar — the frame is darker than the content
--panel    #161a21   cards, rows
--accent   #6ea8e8   primary action on dark; #2f63b8, the logo blue, on light
--fg-3     #7d8699   tertiary text — 4.8:1 on --panel, the lowest value that passes AA
--ok       #6fd39a   in library / connected
--warn     #f0c05a   needs a look
--bad      #ff8178   stopped
--info     #9fb2da   in motion, nothing to do
```

Both palettes are declared once at the top of the stylesheet and then pointed at by neutral names.
Nothing below that block names a hex value, so light cannot drift away from dark on the first edit
— the earlier drafts wrote the light palette three times.

Rules that keep it from becoming a neon dashboard:

1. **One accent, one meaning.** Accent marks *the thing to do next*: the primary button, the
   selected view, the count that needs you. Never a status. Never decoration. Status is always
   grey, green, amber, red or blue-grey, each with exactly one meaning.
2. **Counts are facts, not alarms.** A nav count is grey. Only the `Needs you` count carries a live
   dot, because it is the only one that changes anything if you ignore it.
3. **Three text weights.** Primary (`--fg`), secondary (`--fg-2`), tertiary (`--fg-3`). Every
   `--fg-3` string is removable without losing the ability to act.
4. **Numbers are monospaced and tabular.** Speeds, sizes, queue depths, counts. Anything that changes
   must not reflow.
5. **No pill tabs.** Tabs are pills today (`border-radius: 999px`); pills read as filters, and then
   every filter also became a pill. Replacement: a **segmented control** for exclusive state (stage
   filters) and **inline chips** for additive facets (genre, decade), visually distinct.
6. **Motion exists only to explain.** 120ms on hover, 180ms on a lane change, nothing that loops.
   The countdown keeps ticking because it is information.
7. **The window is a window.** Title bar with traffic lights (right-side controls on Windows), a
   status bar with real facts, a fixed frame and nothing scrolling the frame itself.

Type: the system UI stack (`Segoe UI Variable` in the list for Windows), 12.5px base — 11.5px for
metadata, 15px for page and section titles, 25px only on the gallery page. No display font: this
app has no marketing surface. Numbers are tabular everywhere they can be compared. **There is no
uppercase-and-letterspaced label style**, because it is the fastest way to make an app look like a
dashboard template and it helps nobody read.

Geometry: 4px grid, 28px controls, 52px rows (36px compact), rail 216px (56px collapsed under
1180px), radius 5/8/12. The breakpoints come from the Electron window itself: `minWidth: 900`,
default `1280 × 860`.

## 4. Navigation and the window

```
┌───────────────────────────────────────────────────────────────────────────┐
│ ● ● ●   darksoulseek      / Hunt                                      ⌘K  │
├───────────────┬───────────────────────────────────────────────────────────┤
│ COLLECTION    │  Hunt                                                     │
│ Library   2029│  ───────────────────────────────────────────────────────  │
│ Hunt       136│  Searching          2 at a time — everything else waits   │
│ Needs you ●252│  ┌───────────────────────────────────────────────────┐    │
│ Search        │  │ SLOT 1  Kerri Chandler — Atmosphere   14s · 38    │    │
│               │  │ SLOT 2  Maurizio — M-Series            6s · 11    │    │
│               │  │ 111 records waiting · timeout 15 s                │    │
│               │  └───────────────────────────────────────────────────┘    │
│               │  ● Running  1990s · House  ■■■░░░ 48 of 140  wave 2/6     │
│ THIS MACHINE  │                                                           │
│ ┌───────────┐ │  Transferring                      All 23 │ ↓14 │ wait 9  │
│ │ ● Engine  │ │  ┌───────────────────────────────────────────────────┐    │
│ │  online   │ │  │ Innerzone Orchestra — Programmed  5/8  2.1 MB/s   │    │
│ │ port open │ │  │   freejazz_78 · free slot · about 4 min left      │    │
│ └───────────┘ │  └───────────────────────────────────────────────────┘    │
│ Settings      │                                                           │
├───────────────┴───────────────────────────────────────────────────────────┤
│ ● connected · engine up 3h 12m │ searching 2 of 2 │ 14 · 6.4 MB/s │ ⌘K    │
└───────────────────────────────────────────────────────────────────────────┘
```

- **Rail** holds four destinations and two utilities. `Library`, `Hunt`, `Needs you` carry counts;
  `Search` does not (nothing accumulates there).
- **Engine block** at the bottom of the rail is the *one* place connectivity lives. Today
  `slskdConfigured`, `LiveStatus` and the port check are spread across Settings, a header badge and
  the wizard. One dot, one sentence, expand for the three checks.
- **Status bar** carries the three facts that are always true: link, throughput, keyboard hint.
- **⌘K / Ctrl-K** opens a command palette: jump to a release, start a hunt, open settings, run a
  diagnostic. This is what lets the nav stay at four items.

Nav copy:

| Old | New | Why |
| --- | --- | --- |
| Collection | **Library** | It *is* your library; "collection" is Discogs's word for the same thing, and the page is the app's own catalogue |
| Waiting | **Hunt** (in flight) | Nobody wants to wait. You are hunting |
| Downloads | *(transport bar)* | Files moving is a status, not a destination |
| Failed | **Needs you** | Names the reader's job, not the system's outcome |
| Manual search | **Search** | One search in the app, not two kinds |
| Monitor | **Diagnostics** (in Settings) | It is a log |
| Settings | Settings | — |

## 5. Screen by screen

### 5.1 Library — `02-collection.html`

Keeps everything `Collection` does (URL-held filters, virtual rows, decade/genre/style facets) and
changes what a row *says*, not how it is laid out. Today a row is: checkbox, 40px cover,
`Artist — Title`, a metadata line, genre text, then fixed slots holding a pill, a button and an
icon button.

**The fixed slots stay.** They are the single thing the current UI gets most right: with 2,000
rows, a shared right edge is the difference between a list you can scan and a ragged column of
buttons. The drafts make them explicit — `--col-check`, `--col-cover`, `--col-state`, `--col-act`,
declared once so the header, the rows and the footer line up — and the last of them is sized to the
widest button in the set rather than to the longest one in any given row.

What changes is the content of the two middle tracks:

```
[ ] [art]  Innerzone Orchestra — Programmed     ● Copy ready          [ Take it ]
           Planet E · EP · 1999 · 2×12"           FLAC · complete · 8 files
```

- The status is said **once**: a coloured dot, a short phrase, and a second line of evidence. Not a
  coloured phrase plus a pill repeating it plus a button naming it again, which is what the first
  draft did and what makes a long list unreadable.
- Tags remain, but only for *evidence* that survives a state change — `FLAC`, `Size checks out`,
  `Possible transcode`, `Missing 1 track` — never for status.
- The action track holds exactly one action, matching the sentence. A settled row has **no button**
  rather than a disabled one: a list where every row ends in a control teaches you to stop reading
  the controls.
- Thumbnails stay. They are the fastest recognition path for a record collector; `SHOW_ROW_THUMBS`
  stays `true`.
- The facets keep their rows but lose the "More filters" hiding: a **filter bar** with three inline
  chip groups (decade, genre, style) inside one 44px band, plus a count on each. `letter` becomes an
  index strip on the left edge — a collection navigation, not a filter.
- The bulk action moves from a bottom floating bar into the **toolbar**: `12 selected · Hunt 12` /
  `Take best copy of 12`. Selection state is a sticky toolbar, so nothing new appears at the bottom of
  a window that already has a status bar.

Copy: `Search all 2,029` becomes **`Hunt everything shown`** with the count and the two real limits
as a sub-line: it is sent in waves of 25, and a single hunt stops at 2,000. Asking about the whole
2,029-record collection in one press is the only case that hits the cap, and the sentence says so
rather than failing after the press.

### 5.2 Review — `03-review.html`

The core screen, currently hidden inside a drawer. Two panes: the copies, and the consequence.

Each candidate is a card, and the card's job is one sentence:

> **#1 · 44.1 kHz FLAC, 8 files —** complete, from a peer with a free slot. **Take this one.**
> **#2 · 320 kbps MP3, 9 files —** complete, but the peer has 12 people queued ahead.
> **#3 · 44.1 kHz FLAC, 7 files —** **missing "Bug in the Bassbin"**, which #1 has.

That last line is the entire reason `ResolutionModal` exists, said out loud. Today it is computed
(`hasContestedCandidates`) and shown as an amber pill with a tooltip.

The side pane lists **what the decision produces**: destination folder, total size, formats, and a
warning when a folder already exists (`libraryFileCount > 0` today says "files from an earlier download
are in the library" — the new wording names the folder and what merging will do).

Actions, one primary: **`Take these 8 files`**. Secondary: `Take a different copy`, `Hunt again`,
`Call it off`. The per-track list stays, with a checkbox per file and the format/size right-aligned, and
missing tracks rendered as red rows so the trade-off is visible without reading.

`ResolutionModal` disappears as a surface. The contested case is not a modal; it is the same screen
with the verdicts saying *why* it is contested. Modals for comparison are a symptom: the drawer was
never big enough to decide in.

### 5.3 Needs you — `04-needs-you.html`

Everything that requires a human, in one list, ordered by cost of inaction. The real counts on this
machine set the scale: **73 with a copy found and 179 stopped — 252 records waiting on a
decision**, with a 179-row `Failed` page as the only place to find any of them. The 429 with
nothing found sit in Library under *No copy*: they are a filter to narrow, not an inbox to clear.

1. **A copy is ready — but "ready" is four different situations.** The most useful number in the whole
   document came out of the database: of the **73** records with candidates, only **2** have an
   uncontested copy above the quality floor. **17** have copies that disagree on quality and completeness
   (`hasContestedCandidates`), and **54** have nothing above the floor at all
   (`allCandidatesBelowFloor`). So V1's `Download best candidates` button would have sent 2 and left 71
   — which is exactly why its handler has to say *"4 are below your floor and stayed in the list to pick by
   hand"* in a toast afterwards. The inbox splits the bucket three ways, each with the bulk action that is
   actually safe for it: `Take both`, `Compare 2` per row, `Hunt again` / `Take anyway` for the floor cases.
2. **Stopped mid-transfer** (179). The first row here is **not a record, it is an incident**: 106 of the
   179 read `fetch failed`, because one engine outage from 13:41 to 13:47 wrote a row per record it was
   touching. That is one thing to fix and one re-hunt, so the inbox groups by cause and offers one action
   for the group. V1 showed 106 identical rows with 106 Retry buttons.
3. **No copy found** (429). The terms editor opens *inline* (as `ManualSearchForm` does today in
   `FailedView`), prefilled with `lastSearchQuery`, with the terms as the editable thing and a
   `Hunt with these terms` button. 429 is not a list to read; it is a filter to narrow.
4. **The library can't be written** (a handful). They block every other download behind them, so they
   sort first regardless of count.

Each row: what happened, in one sentence; what the app suggests; one button. `FailedView`'s two
`FailureKind` tabs become **reason groups** — `fetch failed`, `slskd unreachable`, `already in
progress`, `peer offline`, `could not be moved`, `error for this search` — because "download error" is not
a reason, and the reason is what decides the retry. Today's 179 rows fall into six of them.

### 5.4 Hunt — `05-transfers.html`

**Two machines, two shapes.** An earlier version of this section drew three equal lanes of cards,
which turned out to be wrong for a reason that is in the settings table:
`search_concurrency` defaults to **2**. Searching cannot be a wall of parallel work, and
transferring cannot be three cards.

**Searching is a two-slot queue.** Two named records, the age of each request, and how many
responses have come back — plus the length of the line behind them (111 today) and the 15-second
timeout that ends each one. A batch is a **banner**, not a column: what it is hunting, wave *n* of
*N*, how many answered, how many failed, and a cancel. Fifty records is two waves.

**Transferring is a wide, dense table**, because this is the part that really runs dozens at once.
Columns: record, files with a proportional bar, speed, peer, and the engine's own reason. The
reason strings are slskd's, verbatim — *"Waiting in the peer's upload queue"*, *"Waiting for a
free download slot in slskd"* — promoted from a `title` tooltip to the row's own column, with the
hedge countdown (`tries another peer in 4:31`) beside the ones that are stalling.

Anything that has stopped links out to **Needs you** with a count rather than being re-listed
here. `MonitorView`'s summary chips and its activity log go to `Settings → Diagnostics`.

### 5.5 First run — `06-first-run.html`

Today: five steps, `Continue` disabled until valid, and a final "Restart and open the app" which
exists because the server read `.env` before the wizard wrote it.

New shape: **one page, four checks, no Continue button.**

```
Ready to hunt?                                      [ Checking… ]

● Docker            installed, engine running        ✓
● Soulseek engine   image pulling     [████░░░░ 52%]  …
● Reachable         peers can't reach you yet  → Fix  ★
○ Discogs           optional · + covers & genres     Connect

Your music:   ~/Music/darksoulseek    [ Change… ]
Account:      darksoulseek_2          [ Change… ]

                                    [ Keep going → ]
```

- Each check states a **result**, not a question. The only inputs are the two the app cannot infer
  (folders, account), both collapsed into one line each and editable.
- The port check is not a step, it is a **status with a fix**: `Fix` opens a right-side walkthrough
  (the existing five steps, which are already good copy) while the rest of the app stays usable.
- `Restart and open the app` becomes automatic: the shell owns the server (`electron/server.ts` has
  `restartServer`), so the button just says **`Start hunting`** and the app restarts itself and lands on
  `Library`. `SetupWizard.vue` already calls `bridge.restartServer()`; the copy just admits it.
- "Lowest quality worth downloading" leaves the wizard. It is a preference with a sane default
  (`Anything`), and asking it before the user has seen a single candidate is asking them to price
  something they have never bought.

### 5.6 Settings — `07-settings.html`

Today: eight `<h2>` sections stacked in one 922-line component, with a single Save at the bottom and
per-setting "applies on restart" notes in the save toast.

New: a **left sub-nav** — Connections · Your collection · Hunting rules · Quality · Library files ·
Lists & appearance, with Diagnostics under an *Advanced* divider — and each page saves itself.
Every rule states **when it takes effect, next to the control**, not in a toast afterwards,
because the answer genuinely differs: the quality ranking applies to copies already found, a match
mode applies to the next hunt, and the library folder needs a restart (`[Restart now]`).

"Rules" is the framing change. `match-settings.ts` already models this well (`strict`/`loose`,
`catalogSignal`); the UI should read as sentences:

> **Match** — A peer's folder must contain the artist and the title. *In Strict a catalog number can
> only rank a folder that already matches; in Loose it can pull a near-miss over the line.*
> ○ Strict ● Loose
> **Retry** — If a download stops, try again after `30 min`, doubling each time, up to 5 times.

**Quality is a ranking plus a cutoff, and the draft keeps it that way.** The server stores
`tier_order` — a permutation of `wav, flac, alac, mp3_320, mp3_low, other` — and a `quality_floor`
that points into it. An earlier draft replaced both with a four-way segmented control
(`Anything / MP3+ / 320+ / Lossless`), which silently deleted a setting the app reads. People
genuinely disagree here: plenty of collectors want ALAC above FLAC, or a known-good 320 above a
lossless file that might be a transcode. So the control is six reorderable rows with the cutoff
marked in place, and the sentence beside it says what a cutoff is and is not: *the worst quality
the app will send on its own*, never a filter.

`hedge_enabled` and `offline_skip_minutes` finally get controls (the README says "there is no screen for
them yet"), inside `Hunting rules`. So do `batch_size`, `search_concurrency`, `page_size`, the
Discogs sync and CSV import, the library folder, the cover-art pass and the library tidy — all of
which the server implements and no earlier draft drew.

### 5.7 Search — `08-search.html`

The one destination no earlier draft drew at all, despite `ManualSearchView.vue` existing and
having its own nav entry. It is the answer to *"can I have this one thing I do not own?"*, and it
has a shape the other screens do not: the result is not in your collection and never will be
unless you add it to Discogs yourself.

- **Release or track**, as a segmented control with the difference stated: a release matches whole
  folders, the way an album is shared; a track matches file names, including files inside a folder
  of something else — which is how you find a song nobody uploaded the album of.
- The words you type go to Soulseek **verbatim**. Discogs is asked separately, only to put a name,
  a label and a year on what comes back so the answers can be judged. When Discogs guesses the
  wrong release, *"Not the release you meant?"* lists the alternatives and picking one changes
  what the answers are judged against — not what was searched for.
- **Earlier searches** persist, and the list says plainly that they appear nowhere else in the
  app: not in the Library count, not in a filter, and never in *Hunt everything shown*.

### 5.8 Diagnostics — `09-diagnostics.html`

`MonitorView`, demoted into Settings under an *Advanced* divider, because it is a log. The page
opens by saying you should never need it.

Three blocks: **batches**, including the ones that finished and the one that was cancelled when
the engine went down, each with a cancel or a follow-up; **the two search slots** by name, with the
length of the queue behind them; and **the activity log**, filtered by level and area. The summary
numbers that an earlier draft drew as four gradient KPI tiles are one line of text here.

## 6. Copy deck

The rules: name the user's object, use the user's verb, never name an internal state, and put the
consequence in the same sentence as the action.

| Today | Proposed |
| --- | --- |
| Waiting for download | **Hunt** |
| 0 queued for search, searching, or with candidates to pick from | **73 with copies · 17 need a choice · 54 under your floor** |
| Search all 2,029 | **Hunt everything shown** |
| Download best candidates | **Take both** / **Take best** — scoped to what the group actually contains |
| Download best candidate *(icon button)* | **Take this copy** |
| Choose a candidate *(icon button, `list` glyph)* | **Pick a copy** |
| Search again *(no match)* | **Hunt again** — with the previous terms shown as the default |
| Remove from search | **Call off the hunt** |
| Retry download | **Try another peer** |
| Retry search | **Fix the terms and hunt again** |
| Candidates found | **A copy is ready** |
| No good match | **No copy found** |
| Below your quality floor | **Under your floor — offered, never chosen for you** |
| Candidates disagree on quality and completeness: pick one by hand | **#1 is FLAC but missing a track — #2 is complete at 320** |
| Needs resolution | **Two copies, neither perfect** |
| Failed | **Stopped** |
| Why *(column)* | **Reason** |
| Queued *(download)* | **Waiting for peer** |
| superseded: "Replaced by another peer" | **Gave up, another copy won** |
| Hedge enabled *(setting)* | **Ask a second peer when the first is slow** |
| Offline skip minutes | **Ignore a peer for `60 min` after it goes offline** |
| Restart and open the app | **Start hunting** |
| First-time setup | **Ready to hunt?** |
| It matches 2,029, over the 2,000 limit | **This is more than one hunt can carry — narrow it to 2,000 or fewer, or hunt in two passes** |

Two anti-patterns to retire:

- **Exclamation-free, but also explanation-free.** Every error today is a `statusMessage` string from
  the server, printed verbatim. Errors should be `what happened` + `what it means` + `the action`.
- **Icons as labels.** `ReleaseRow` has an icon-only review button and an icon-only remove button. The
  new row has words for anything that changes state; icons survive only for closing and opening a panel.

## 7. Issue resolution model

Today, resolution is spread over four mechanisms:

| Mechanism | Where |
| --- | --- |
| Quality floor skip | `allCandidatesBelowFloor` → own tab in `Waiting`, own line in `downloadBest` |
| Contested candidates | `hasContestedCandidates` → `ResolutionModal` |
| Download failure | `FailedView` grouping + `retryReleases` |
| Search failure | `FailedView` + `ManualSearchForm` |
| Incomplete library | `libraryFileCount` warning inside the panel |

Five mechanisms, five vocabularies, no shared model. The proposal is one:

**Every release in a non-terminal state has a `Next` — a single sentence plus a single action.** The
server can already compute it from what it has:

```
candidates_found, not contested        → "A copy is ready."            → Take this copy
candidates_found, contested            → "Neither copy is perfect."    → Compare 2 copies
candidates_found, all below floor      → "Only copies under your floor." → Take anyway / Hunt again
searching / queued                     → "Hunting."                    → (no action)
failed (download)                      → "Stopped: <reason>."           → Try another peer
failed (search)                        → "Search stopped: <reason>."    → Fix the terms
no_good_match                          → "No copy found."               → Hunt again with new terms
downloaded with library files          → "In library, 7 of 9 tracks."   → Complete it
```

That is a `NextAction` type returned by the list endpoint, and it collapses the four pages into one
list that can be sorted by "needs me". It also makes the UI honest: a row with no next action shows no
button, which is exactly the distinction `ReleaseRow` cannot currently express (it renders a disabled
button instead).

## 8. Keyboard, density, accessibility

- **⌘K / Ctrl-K** — palette: records, actions, destinations, diagnostics.
- **↑ / ↓** — move the focused row; **Enter** opens review; **Space** toggles selection;
  **⌘A** selects the page; **Esc** clears.
- **⌘1…4** — Library, Hunt, Needs you, Search.
- Density: a `Comfortable / Compact` toggle sits on the Library header itself, with a default in
  Settings → Lists. It drops the row from 52 to 36px and hides the second line, taking an
  860px-tall window from 8 rows to 13. Collectors with 2,000 rows will want it, which is why the
  control lives where the rows are rather than two screens away.
- Contrast: `--fg-3` is `#7d8699`, **4.8:1 on `--panel`** in dark and 4.9:1 in light, past the 4.5:1
  AA asks for body text. The first draft of this palette used `#727c8e` and an earlier version of
  this paragraph claimed 4.6:1; the real figure was 4.14:1, which fails. Compute it, do not
  eyeball it. Status colours are always used with a text label, never colour alone — the current
  `tone-*` pills already do this; keep it.
- Focus: one global `:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }`.
  Today `button` has no focus style in `styles.css` beyond inputs, and an earlier draft of this
  document promised a ring that the drafts did not actually have.
- Virtualization stays (`use-virtual-window-list.ts`); the new row height is a constant the same way
  `VIRTUAL_ROW_HEIGHT` is today.
- Reduced motion: `@media (prefers-reduced-motion: reduce)` already guards the panel; apply it to lane
  transitions and the transport bar.

## 9. Migration path

Ordered so every step ships alone and leaves the app working. No big-bang rewrite.

| Phase | Change | Files | Risk |
| --- | --- | --- | --- |
| 0 | **Design tokens** — replace `:root` in `styles.css` with the dark palette, keep every existing `--text/--muted/--accent-*` name as an alias so no component breaks | `web/src/styles.css` | none; visual only |
| 1 | **`NextAction`** — compute the sentence + action per release in `list-releases.ts`, add to `ReleaseListItem` | `src/releases/*`, tests | low; additive field |
| 2 | **Row anatomy** — rewrite `ReleaseRow` to the two-line form, driven by `NextAction`. **Keep the fixed slots** and make them CSS variables: they are why 2,000 rows read as columns | `ReleaseRow.vue` | medium; touches 3 views |
| 3 | **Nav collapse** — Library / Hunt / Needs you / Search, with `Downloads` folded into Hunt and `Monitor` into Settings → Diagnostics | `route.ts`, `App.vue` | medium; URLs move, so add redirects |
| 4 | **Review screen** — full-page route `/release/:id` replacing the drawer, verdicts first, `ResolutionModal` retired | `ReleasePanel.vue`, `ResolutionModal.vue` | high; the biggest component |
| 5 | **Transport bar** — global active-transfer strip, persistent across views | new component, `App.vue` | low |
| 6 | **Wizard rewrite** — one page of checks, self-restart, no quality question | `SetupWizard.vue` | medium; copy and flow |
| 7 | **Settings sub-nav** — split `SettingsPanel.vue` into six routes plus Diagnostics; settings save individually | `SettingsPanel.vue` (922 lines → 7) | medium |
| 8 | **Search as a destination** — the manual-search view gets the rail slot it has in the drafts, with Discogs alternatives and earlier searches | `ManualSearchView.vue`, `route.ts` | low |

Phase 0 alone changes the whole feel of the app for a one-file diff, which is the cheapest way to
find out whether the direction is right before any structure moves.

## 10. What the current app already does better than the first draft of this plan

A redesign that treats the existing app as uniformly wrong throws away the parts that work. Five
things the current UI gets right, which the drafts keep and in some cases had to put back:

1. **Fixed column slots in `ReleaseRow`.** An earlier version of §9 listed them as a flaw to drop.
   They are the reason 2,000 rows read as columns instead of a ragged edge, and the drafts promote
   them to named CSS variables rather than removing them.
2. **`WaitingView`'s group hints.** Full explanatory sentences — who is in this group and what
   happens if you act on all of them. The first draft compressed them into one-word tab labels,
   which is precisely what makes a bulk action unsafe to press.
3. **Quality as a ranked list plus a cutoff.** Six reorderable tiers, not a four-way switch. See
   §5.6.
4. **The per-setting "when does this apply" note.** The current panel already does this; the
   drafts extend it to every rule rather than dropping it for a cleaner-looking form.
5. **`SetupWizard`'s port-forwarding copy and its step model for required input.** The best
   writing in the app. It moves into the drafts verbatim.

The honest summary is that the current app's *information architecture* is wrong — seven
destinations named after server tables — and its *row-level craft* is largely right. The redesign
should be aggressive about the first and conservative about the second.

## 11. What I deliberately did not change

- **No JS framework change, no component library.** The drafts are plain HTML/CSS because the target
  is a Vue `script setup` app with a hand-written CSS file; adding Tailwind or a kit would be a second
  redesign.
- **No polling.** The live-events invariant in `AGENTS.md` stands; the transport bar subscribes to the
  same socket.
- **The wizard's port-forwarding copy.** It is the best writing in the app. It moves, it is not rewritten.
- **Nothing downloads without a click.** The "explicit confirmation" decision from the original
  brainstorm survives — "Take the best copy" is still a click, and bulk is still a click on a count the
  user has seen.
