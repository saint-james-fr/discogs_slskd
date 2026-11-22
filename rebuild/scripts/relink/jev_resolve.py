#!/usr/bin/env python3
"""Let Jev resolve the relink rows: which file is this track, and is it already filed elsewhere?

The judgment is Jev's; the action is code's. For each undecided row with candidates, one typed `choice`
question asks which candidate file is the audio of the track, with the owner of any already-filed file in
the option label. Code then:

  * an unowned file, confident          -> Accept (relink)
  * a file already filed under another  -> Skip (duplicate release; do not link one file twice)
  * a file already filed in this release-> Skip (duplicate position; needs a move/review)
  * "none", confident                   -> Skip (no file is this track)
  * low confidence                      -> leave undecided for a person
  * no candidates                       -> Skip (nothing to choose)

It POSTs the decisions to the running relink page (`/api/decision`); it never writes the store itself.
The page's Apply button remains the only write. Rows with an existing decision are left alone, so manual
work is safe.

    python3 jev_resolve.py --dry-run --only-release 336
    python3 jev_resolve.py --dry-run
    python3 jev_resolve.py

The API key is read from `TYPESAFE_API_KEY` (or the repo `.env`) and never printed. What is sent: release
artist/album, track positions/titles, library filenames, candidate filenames/folders and owner positions.
No audio is uploaded.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from collections import defaultdict
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from server import connect_ro, title_score  # noqa: E402

DEFAULT_SERVER = "http://127.0.0.1:8765"
DEFAULT_BASE = "https://api.typesafe.ai"
DEFAULT_MODEL = "jev-latest"
ACCEPT_CONFIDENCE = 0.75
DUPLICATE_CONFIDENCE = 0.60
NONE_CONFIDENCE = 0.70


def load_key() -> str:
    key = os.environ.get("TYPESAFE_API_KEY")
    if key:
        return key
    for candidate in (Path(__file__).resolve().parents[3] / ".env", Path.cwd() / ".env"):
        if not candidate.exists():
            continue
        for line in candidate.read_text(encoding="utf-8").splitlines():
            if line.startswith("TYPESAFE_API_KEY="):
                return line.split("=", 1)[1].strip()
    raise SystemExit("TYPESAFE_API_KEY is not set and no .env carries it")


def request_json(url: str, body: dict[str, Any] | None = None, headers: dict[str, str] | None = None, timeout: int = 120):
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=headers or {})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.load(response)


def get_state(server: str) -> dict[str, Any]:
    return request_json(f"{server}/api/state", timeout=60)


def post_decision(server: str, key: str, action: str, path: str | None) -> None:
    body = {"key": key, "action": action}
    if path is not None:
        body["path"] = path
    request_json(
        f"{server}/api/decision",
        body,
        {"Content-Type": "application/json"},
        timeout=60,
    )


def ask_jev(
    base: str,
    key: str,
    model: str,
    state: dict[str, Any],
    questions: dict[str, Any],
) -> dict[str, Any]:
    body = {"model": model, "state": state, "questions": questions}
    attempt = 0
    while True:
        request = urllib.request.Request(
            f"{base}/v1/systemone",
            data=json.dumps(body).encode("utf-8"),
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code == 429 or 500 <= error.code < 600:
                attempt += 1
                if attempt <= 3:
                    time.sleep(2 * attempt)
                    continue
            detail = error.read().decode("utf-8", "replace")[:400]
            raise RuntimeError(f"TypeSafe HTTP {error.code}: {detail}") from error
        except urllib.error.URLError as error:
            attempt += 1
            if attempt <= 2:
                time.sleep(2 * attempt)
                continue
            raise RuntimeError(f"TypeSafe unreachable: {error}") from error


def tracklist(conn, release_id: int) -> dict[str, Any]:
    release = conn.execute(
        "SELECT artist, title, discogs_id FROM releases WHERE id = ?", (release_id,)
    ).fetchone()
    tracks = [
        {
            "position": row[0],
            "title": row[1],
            "outcome": row[2],
            "file_name": os.path.basename(row[3]) if row[3] else None,
        }
        for row in conn.execute(
            "SELECT position, title, outcome, filed_path FROM tracks WHERE release_id = ? ORDER BY ordinal",
            (release_id,),
        )
    ]
    albums = {
        row[0]: row[1]
        for row in conn.execute("SELECT id, title FROM releases")
    }
    return {"release": release, "tracks": tracks, "albums": albums}


def build_release_questions(
    rows: list[dict[str, Any]], info: dict[str, Any]
) -> tuple[dict[str, Any], dict[str, list[dict[str, Any]]]]:
    artist, album, _discogs = info["release"]
    files = {}
    for row in rows:
        for candidate in row["candidates"]:
            files[candidate["path"]] = {
                "name": candidate["name"],
                "folder": candidate["folder"],
                "already_filed": candidate.get("claimed_by"),
            }
    state = {
        "release": {"artist": artist, "album": album},
        "files": list(files.values()),
        "tracklist": [
            {
                "position": track["position"],
                "title": track["title"],
                "status": track["outcome"],
                "file": track["file_name"],
            }
            for track in info["tracks"]
        ],
    }
    questions: dict[str, Any] = {}
    choices: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        candidates = row["candidates"]
        if not candidates:
            continue
        question_id = f"relink_{row['release_id']}_{row['position']}".replace(" ", "_")
        criteria: dict[str, str] = {}
        for index, candidate in enumerate(candidates):
            label = f"{candidate['name']} — in folder {candidate['folder']}"
            owner = candidate.get("claimed_by")
            if owner:
                owner_album = info["albums"].get(owner["release_id"], "")
                label += (
                    f" — already filed under release {owner['release_id']}"
                    f"{f' ({owner_album})' if owner_album else ''}"
                    f" position {owner['position']} '{owner['title']}'"
                )
            criteria[f"file_{index}"] = label
        criteria["none"] = "No file here is this track"
        old = row.get("old_name") or "unknown"
        instructions = (
            f"Release: {artist} — {album}. Track {row['position']} is titled {row['title']!r}. "
            f"Its old library file was named {old!r}. Which of these files is the audio of this track? "
            "Choose none if none is."
        )
        questions[question_id] = {
            "type": "choice",
            "instructions": instructions,
            "criteria": criteria,
        }
        choices[question_id] = candidates
    return {"state": state, "questions": questions}, choices


def decide(row: dict[str, Any], answer: dict[str, Any], candidates: list[dict[str, Any]]) -> tuple[str, str | None, str]:
    """Truth table: Jev judges, code acts. Returns (action, path, reason)."""
    kind = answer.get("type")
    if kind != "choice":
        return "leave", None, f"Jev answered {kind!r}"
    choice = answer.get("choice")
    confidence = float(answer.get("confidence") or 0.0)
    if choice == "none" or choice is None:
        if confidence >= NONE_CONFIDENCE:
            return "skip", None, f"Jev: no file matches (confidence {confidence:.2f})"
        return "leave", None, f"Jev unsure: no file (confidence {confidence:.2f})"
    try:
        index = int(str(choice).split("_", 1)[1])
    except (IndexError, ValueError):
        return "leave", None, f"Jev chose unknown option {choice!r}"
    if index < 0 or index >= len(candidates):
        return "leave", None, f"Jev chose out-of-range option {choice!r}"
    candidate = candidates[index]
    owner = candidate.get("claimed_by")
    if owner:
        # Skipping a duplicate is low-stakes, but only when the already-filed track really is this title.
        # A confident pick of a differently-titled file is a mapping question, not a duplicate.
        if title_score(row["title"], owner["title"]) < 0.60:
            return (
                "leave",
                None,
                f"Jev picked a file filed as {owner['title']!r}, a different title; needs review "
                f"(confidence {confidence:.2f})",
            )
        if confidence < DUPLICATE_CONFIDENCE:
            return "leave", None, f"Jev unsure about a duplicate {choice} (confidence {confidence:.2f})"
        if owner["release_id"] == row["release_id"]:
            return (
                "skip",
                None,
                f"duplicate position: same file already filed at {owner['position']} "
                f"'{owner['title']}' (confidence {confidence:.2f})",
            )
        return (
            "skip",
            None,
            f"duplicate release: file already filed under release {owner['release_id']} "
            f"position {owner['position']} '{owner['title']}' (confidence {confidence:.2f})",
        )
    if confidence < ACCEPT_CONFIDENCE:
        return "leave", None, f"Jev unsure about {choice} (confidence {confidence:.2f})"
    return "accept", candidate["path"], f"Jev picked {candidate['name']} (confidence {confidence:.2f})"


def main() -> int:
    global ACCEPT_CONFIDENCE, DUPLICATE_CONFIDENCE
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", default=DEFAULT_SERVER)
    parser.add_argument("--base", default=os.environ.get("TYPESAFE_BASE_URL", DEFAULT_BASE))
    parser.add_argument("--model", default=os.environ.get("TYPESAFE_MODEL", DEFAULT_MODEL))
    parser.add_argument("--db", default=os.path.expanduser("~/Library/Application Support/com.darksoulseek.rebuild/app.db"))
    parser.add_argument("--dry-run", action="store_true", help="ask Jev and write the report, but post no decisions")
    parser.add_argument("--only-release", type=int, action="append", default=None, help="limit to these release ids")
    parser.add_argument("--limit-releases", type=int, default=None)
    parser.add_argument("--skip-no-candidate", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--report", default=str(Path(__file__).with_name("jev-report.md")))
    parser.add_argument("--min-confidence", type=float, default=ACCEPT_CONFIDENCE)
    parser.add_argument("--duplicate-confidence", type=float, default=DUPLICATE_CONFIDENCE)
    args = parser.parse_args()

    ACCEPT_CONFIDENCE = args.min_confidence
    DUPLICATE_CONFIDENCE = args.duplicate_confidence

    state = get_state(args.server)
    rows = state["rows"]
    pending = [
        row
        for row in rows
        if not row.get("applied")
        and row.get("decision") is None
        and (args.only_release is None or row["release_id"] in args.only_release)
    ]
    by_release: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for row in pending:
        by_release[row["release_id"]].append(row)
    release_ids = sorted(by_release)
    if args.limit_releases is not None:
        release_ids = release_ids[: args.limit_releases]

    key = load_key()
    conn = connect_ro(args.db)
    results: list[dict[str, Any]] = []
    counts = {"accept": 0, "skip": 0, "leave": 0}
    decisions: list[tuple[str, str, str | None]] = []

    for index, release_id in enumerate(release_ids, start=1):
        release_rows = by_release[release_id]
        with_candidates = [row for row in release_rows if row["candidates"]]
        no_candidates = [row for row in release_rows if not row["candidates"]]
        if args.skip_no_candidate:
            for row in no_candidates:
                counts["skip"] += 1
                results.append(
                    {
                        **row,
                        "action": "skip",
                        "reason": "no candidate file on disk",
                        "confidence": None,
                    }
                )
                decisions.append((row["key"], "skip", None))
        info = tracklist(conn, release_id)
        payload, choices = build_release_questions(with_candidates, info)
        answers: dict[str, Any] = {}
        if payload["questions"]:
            print(
                f"[{index}/{len(release_ids)}] release {release_id}: "
                f"{len(payload['questions'])} question(s)",
                flush=True,
            )
            try:
                response = ask_jev(args.base, key, args.model, payload["state"], payload["questions"])
                answers = response.get("answers", {})
            except RuntimeError as error:
                print(f"  {error}", file=sys.stderr, flush=True)
                for row in with_candidates:
                    counts["leave"] += 1
                    results.append(
                        {**row, "action": "leave", "reason": f"Jev error: {error}", "confidence": None}
                    )
                continue
            time.sleep(0.25)
        for question_id, candidates in choices.items():
            row = next(
                (
                    item
                    for item in with_candidates
                    if f"relink_{item['release_id']}_{item['position']}".replace(" ", "_") == question_id
                ),
                None,
            )
            if row is None:
                continue
            answer = answers.get(question_id)
            if not answer:
                counts["leave"] += 1
                results.append(
                    {**row, "action": "leave", "reason": "no Jev answer", "confidence": None}
                )
                continue
            action, path, reason = decide(row, answer, candidates)
            confidence = answer.get("confidence")
            choice = answer.get("choice")
            counts[action] += 1
            results.append({**row, "action": action, "path": path, "reason": reason, "confidence": confidence, "choice": choice})
            if action in ("accept", "skip"):
                decisions.append((row["key"], action, path))

    if not args.dry_run:
        posted = 0
        for key, action, path in decisions:
            try:
                post_decision(args.server, key, action, path)
                posted += 1
            except Exception as error:  # noqa: BLE001 - one place to report a refused decision
                print(f"  refused {key}: {error}", file=sys.stderr)

    lines = [
        "# Jev relink decisions",
        "",
        f"Generated {time.strftime('%Y-%m-%d %H:%M:%S')} · model `{args.model}` · "
        f"accept floor {ACCEPT_CONFIDENCE:.2f} · duplicate floor {DUPLICATE_CONFIDENCE:.2f}",
        "",
        "Jev judged; the code applied the truth table. Nothing was written to the store — "
        "the page's Apply button is still the only write.",
        "",
        "| Action | Rows |",
        "|---|---|",
        f"| accept | {counts['accept']} |",
        f"| skip | {counts['skip']} |",
        f"| leave for a person | {counts['leave']} |",
        "",
        "| Release | Pos | Track | Action | Choice / reason | Confidence |",
        "|---|---|---|---|---|---|",
    ]
    for result in sorted(results, key=lambda item: (item["release_id"], item["position"])):
        confidence = f"{result['confidence']:.2f}" if result.get("confidence") is not None else "—"
        lines.append(
            f"| {result['release_id']} — {result['artist']} — {result['album']} | {result['position']} "
            f"| {result['title']} | {result['action']} | {result['reason']} | {confidence} |"
        )
    Path(args.report).write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"report: {args.report}")
    print(f"counts: {counts} · posted: {0 if args.dry_run else len(decisions)}")
    conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
