/** What the Sources sheet is showing: the whole release, or one track in it. */
export type SourceScope = { kind: "release" } | { kind: "track"; index: number; position: string };
