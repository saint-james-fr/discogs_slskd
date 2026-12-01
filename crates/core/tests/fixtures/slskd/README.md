# slskd payloads

slskd 0.26.2, `/api/v0`.

Recorded from the pinned binary, logged out (no Soulseek account), 2026-11-17:

- `server_logged_out.json`: `GET /server`.
- `start_search_logged_out_409.json`: the body of `POST /searches` answered 409 while logged out.
- `search_refused_logged_out.json`: `GET /searches/{id}` right after that refusal. slskd keeps the refused search
  as `Completed, Errored`, so it has to be deleted.
- `start_search_blank_400.json`: `POST /searches` with an empty `searchText` (400).
- `start_search_reused_id_500.json`: `POST /searches` with an id slskd already holds (500).

Unknown ids answer 404 with an empty body on `GET`, `PUT` and `DELETE /searches/{id}` and on `/responses`.
Stopping a finished search answers 200; deleting answers 204.

Built to the shape confirmed on a real search (`docs/plans/slskd-api-notes.md`, 2026-10-20), because a logged-out
slskd finds nothing:

- `responses.json`: two peers. The FLAC files have an empty `extension` and a null `bitRate`, as recorded then;
  one file comes in `lockedFiles`; one is not audio. Paths keep each peer's own separators.
- `search_in_progress.json`, `search_completed.json`, `server_logged_in.json`.
