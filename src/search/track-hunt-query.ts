export const trackHuntQuery = (artist: string, trackTitle: string): string =>
  `${artist} ${trackTitle}`.replace(/\s+/g, " ").trim();