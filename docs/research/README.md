# darksoulseek — design research

A rethink of the app's interface, grounded in the code that exists and the data on disk: 2,029
records, 858 of them already in the library; of the 73 with a copy found, only 2 are uncontested
and above the quality cutoff, 17 are contested and 54 are below it; 179 downloads are stopped, 106
of them from a single engine outage.

The single most useful finding: **`Download best candidates` would have sent 2 of those 73.** That
is why "Needs you" splits the ready group three ways instead of offering one bulk button.

Nothing here is wired into `web/`. These are static HTML/CSS drafts and a written direction.

## The drafts

Ten screens. Open the gallery first.

| File | What it is |
| --- | --- |
| [`drafts/index.html`](./drafts/index.html) | Screen gallery — **open this first** |
| [`drafts/notes.html`](./drafts/notes.html) | How to read them: the shared dataset, what was removed, where they stop |
| [`drafts/00-foundations.html`](./drafts/00-foundations.html) | The kit: every token and component, plus what it deliberately has no class for |
| [`drafts/01-shell.html`](./drafts/01-shell.html) | Window chrome on both platforms, rail, transport bar, status bar, keyboard map |
| [`drafts/02-collection.html`](./drafts/02-collection.html) | Library — what you own and what to hunt, at both densities |
| [`drafts/03-review.html`](./drafts/03-review.html) | One record, four copies: the decision screen |
| [`drafts/04-needs-you.html`](./drafts/04-needs-you.html) | Five queues of work only a human can do |
| [`drafts/05-transfers.html`](./drafts/05-transfers.html) | Hunt — two search slots, batches in waves, 23 transfers |
| [`drafts/06-first-run.html`](./drafts/06-first-run.html) | The wizard, split into what the machine settles and what only you can answer |
| [`drafts/07-settings.html`](./drafts/07-settings.html) | Six settings sections, each a rule with its control beside it |
| [`drafts/08-search.html`](./drafts/08-search.html) | Manual search for something you do not own |
| [`drafts/09-diagnostics.html`](./drafts/09-diagnostics.html) | Batches, search slots and the activity log |

## The writing

| File | What it is |
| --- | --- |
| [`plan.md`](./plan.md) | The direction: what changes, why, the information architecture, the copy deck, the migration path |
| [`scale.md`](./scale.md) | Why a card layout fails at 2,029 rows, concurrency 2 and dozens of transfers |
| [`unslop-audit.md`](./unslop-audit.md) | The AI-slop tells found in earlier drafts and how each was removed |

Open any draft directly in a browser:

```bash
open docs/research/drafts/index.html
```

## Constraints these drafts respect

No JavaScript, no build step, no new dependency. One stylesheet
(`drafts/assets/draft.css`), one HTML file per screen, and every state that needs to look
different is done with CSS (`:checked`, `:has()`, `[aria-current]`, sibling selectors). There is
no `style` attribute in any screen file.

They are checked for horizontal overflow at 900 / 940 / 1180 / 1440 px, matching the Electron
window's `minWidth: 900` and its default `1280 × 860`, and the longest real state sentence is
checked to fit its column at every one of them.

Every screen shows the same collection, so the counts reconcile across files. The breakdown is in
[`drafts/notes.html`](./drafts/notes.html); change one number and you have to change the rest.
