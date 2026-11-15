import { readBuildInfo } from "../build-info.ts";

export const appVersion = (): string => readBuildInfo().version;

// Wave-1 install migrations (redis + docker-off) gate on the package version of the release that ships them.
// `yarn build` bumps package.json via versio — that bumped version is what upgraders must cross. When you add a
// later migration, give it its own literal `introducedIn` in the registry; do not change these ids' gate.
export const waveOneInstallMigrationsIntroducedIn = (): string => readBuildInfo().version;

// Ships with the release that locks parallel searches at two slots (removes the settings row).
export const dropSearchConcurrencyMigrationIntroducedIn = "1.0.65";