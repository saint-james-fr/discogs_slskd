---
date: 2026-10-21
topic: download-source-failover
---

# Download Source Failover: Peer Memory and Hedged Requests

## What We're Building

Downloads that stall or fail should move to another source quickly, without waiting on dead or slow peers.
Two additions to the current failover (which already moves failed files to other candidates of the same search):

1. **Peer memory.** The app remembers each peer's recent state across releases. Peers that answered "offline" are skipped for an hour. Peers whose queued files kept expiring rank lower.
2. **Hedged request.** A file is sent to its best peer. If that peer hasn't started it after about 45 seconds, the same file is also sent to the second-best peer. Whichever starts first wins, and the other transfer is cancelled.

## Why This Approach

- Measured data: most files start within a minute, but about 14% of starts took longer than the current 5-minute limit. Repeat offenders (offline or slow peers) cost time on every release.
- Peer memory alone (Approach B) still waits on the slow tail. A full race (Approach C) doubles peer load on every file.
- A hedge only fires for the slow tail, so extra load stays small while the stall time shrinks.

## Key Decisions

- **Offline peer:** a 404 "appears to be offline" skips that peer across all releases for a configurable time (setting, default 60 minutes). The skip clock runs while the app is running, whether or not slskd is connected, and whether or not the user is at the screen. The clock pauses only when the app is not running (for example, the computer is off). The time already counted is kept, so the skip resumes where it stopped. A fresh search response from the peer clears the skip, since the peer answered.
- **slskd reconnect:** when our connection to slskd drops and recovers, clear all offline skips, because our observations may be stale.
- **Queue wait:** if a second peer exists, the hedge covers the wait. If there is no second peer, keep the 5-minute limit as it is today. The UI shows a countdown for each queued file so the user can see how long it will wait before it moves on.
- **Live updates (plan scope):** replace the app's polling with one shared websocket, so the queue, countdowns, and status changes reach the UI from one place. This is a larger change than the failover itself and needs its own plan step.
- **Hedge trigger:** about 45 seconds without a start on the first peer. Only then is the second peer asked.
- **Winner and loser:** the first transfer to reach "InProgress" wins. The loser is cancelled in slskd, and its download row is marked `superseded`, which does not count as a failure.
- **Both finish:** keep one copy, cancel or drop the other, and record the drop in the activity log.
- **Last resort:** when no untried peer is left for a release, parked offline peers are retried after their hour.
- **Peer load guard:** no hedge to a peer with no free upload slot.

## Open Questions

- Exact numbers (60-minute offline skip, 45-second hedge, 15-minute cap) are first guesses. They should be checked against the activity log after one week of use.
- Detecting a slskd reconnect: the app needs a signal for it. The API notes show slskd does reconnect on its own, but I have not verified which endpoint reports connection state. (Decided: a reconnect clears all skips.)
- Two formats of the same track (for example FLAC and AIFF) from one peer: the planner must not hedge them as two different tracks. Currently each track is planned once.
- Peer etiquette: a hedge doubles the queue slot used on a peer for those files. Confirm that is acceptable for the peers we use.

## Next Steps

Two plans, in this order:

1. **Live-updates plan (first):** replace the app's polling with one shared websocket, so queue state, countdowns, and status changes reach the UI from one place. Its own brainstorm and plan, done before the failover work.
2. **Failover plan (second):** `/workflows:plan` for implementation details (schema for peer status and `superseded` state, the offline clock with heartbeat, the hedge and cancel logic, tests with the fake slskd). The countdown in the UI comes from the websocket plan.
