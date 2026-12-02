/** Session-gated audio preview (daemon GET /library/audio). */
export const libraryAudioUrl = (path: string): string => `/library/audio?path=${encodeURIComponent(path)}`;
