# Discogs payloads

- `release_<id>.json`: recorded from `GET https://api.discogs.com/releases/<id>` without a token (2026-11-17).
- `release_edited_headings_index_blank.json`: release 367133 as recorded, edited to add two headings, an index
  entry with sub-tracks and tracks without a position. No recorded release had all three.
- `collection_page_1.json`, `wants_page_1.json`: built to the documented page shape, with each item's
  `basic_information` taken from the recorded releases (item 900001 is invented, for an artist join). Collection
  endpoints need a token, so none were recorded.
- `identity.json`: the documented `GET /oauth/identity` answer.
