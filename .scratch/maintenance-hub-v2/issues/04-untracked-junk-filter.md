# 04: Untracked junk filter (no junk lane)

**What to build:** Folder scan excludes covers, dotfiles, SMB temp/partial names, and non-audio extensions from **untracked** findings. Mele-scale libraries no longer list 126 cover/temp files as untracked. No separate junk tab.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Core rules classify junk vs library audio
- [ ] Untracked DTO only includes audio the user might file or delete
- [ ] Unit tests: junk names excluded; real flac/mp3 kept