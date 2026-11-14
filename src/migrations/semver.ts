// Minimal x.y.z compare for install migration gating. No npm semver dependency.

export const compareSemver = (a: string, b: string): number => {
  const parse = (value: string): [number, number, number] => {
    const parts = value.trim().split(".");
    const major = Number(parts[0] ?? 0);
    const minor = Number(parts[1] ?? 0);
    const patch = Number(parts[2] ?? 0);
    if (![major, minor, patch].every(Number.isFinite)) return [0, 0, 0];
    return [major, minor, patch];
  };
  const left = parse(a);
  const right = parse(b);
  for (let index = 0; index < 3; index += 1) {
    const l = left[index] ?? 0;
    const r = right[index] ?? 0;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
};

export const shouldRunMigration = (previous: string, current: string, introducedIn: string): boolean =>
  compareSemver(previous, introducedIn) < 0 && compareSemver(current, introducedIn) >= 0;