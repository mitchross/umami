# Fork: Umami with replay and provisioning additions

This branch (`homelab`) is upstream Umami plus eight changes. Each is meant to go upstream as
its own pull request against `dev`.

| Change | Where |
|---|---|
| Replay list: first-frame thumbnail, entry page, page count, search by path | `ReplaysTable.tsx`, `ReplayThumbnail.tsx`, `getSessionReplays.ts` |
| Replay player: URL bar that follows the page during playback | `ReplayPlayer.tsx`, `getReplayPages.ts`, `lib/replay.ts` |
| Replay list: select replays and delete them permanently (Postgres only; events stay) | `ReplaysDataTable.tsx`, `ReplaysDeleteButton.tsx`, `api/websites/[websiteId]/replays/delete` |
| Websites by hostname (`data-website-id="auto"`) and `WEBSITES_CONFIG` | `lib/website-config.ts`, `lib/website-provision.ts`, `instrumentation.ts` |
| Optional link beside a session's Distinct ID (`DISTINCT_ID_LINK_URL` with `{id}`, `DISTINCT_ID_LINK_LABEL`) | `DistinctIdLink.tsx`, one line in `SessionInfo.tsx`, two in `lib/config.ts` |
| Recorder `minimal` mask level (unmasks non-password inputs while keeping passwords masked) | `src/recorder/index.js`, `lib/recorder.ts`, `WebsiteReplaySettings.tsx` |
| Lists: page-size picker (20, 50, 100, All; All asks for 10,000 rows) | `Pager.tsx`, `DataGrid.tsx`, `usePagedQuery.ts`, `lib/paging.ts` |
| Replay limits: per-visit storage cap, retention, thumbnail chunk cap | `lib/replay-limits.ts`, `lib/replay-retention.ts`, `api/record/route.ts` |

## Websites config

Set `WEBSITES_CONFIG` to a YAML or JSON file. The server reads it at startup.

```yaml
mode: create          # create: add missing websites only. manage: also update listed ones.
defaults:
  owner: admin        # or team: <team UUID>
  replay: {enabled: true, sampleRate: 1, maskLevel: moderate}
auto:
  domains: [example.com]   # unknown hosts equal to or under these get a website on first visit
  max: 100
websites:
  - domain: docs.example.com
    name: Docs              # id is optional; the default is a UUIDv5 of the domain
```

Trackers then use `data-website-id="auto"`. Hosts outside `auto.domains` must be listed or
already exist. Nothing is ever deleted.

## Replay limits

| Variable | Default | Effect |
|---|---|---|
| `REPLAY_MAX_VISIT_CHUNKS` | `1000` | `/api/record` drops further chunks for a visit once it has this many. |
| `REPLAY_MAX_VISIT_MB` | `50` | Same, for the visit's total uncompressed size in MB (1 MB = 1,000,000 bytes). |
| `REPLAY_RETENTION_DAYS` | `30` | Each server deletes replay chunks stored more than this many days ago, hourly. Saved replays are kept. Postgres only. |

`0` turns a limit off. Dropped chunks get `200 {"ok":false,"reason":"replay_limit"}`, which the
recorder treats as delivered, so it does not retry them. On Postgres each server recounts after the
insert and removes a chunk that took the visit over, so concurrent uploads cannot leave a visit over the limits;
on ClickHouse the check is best-effort. List thumbnails read at most 10 chunks.

The first retention run, five minutes after start, deletes every unsaved replay older than the
limit. Set `REPLAY_RETENTION_DAYS=0` before upgrading to keep them.

There is no rate limit on `/api/record`; put one at the proxy if needed.

## Releases

Versions are `<upstream version>-homelab.<N>`, for example `3.5.0-homelab.1`.
`N` goes up with each fork release and resets to 1 after a rebase onto a new upstream release.

1. Run `pnpm test` and `pnpm lint`.
2. Run `git tag 3.5.0-homelab.2 && git push origin 3.5.0-homelab.2`.
3. The `homelab image` workflow publishes `ghcr.io/mitchross/umami:3.5.0-homelab.2`.

The tag must match `package.json`'s version, or the workflow fails. Tags have no `v` prefix,
so upstream's release workflow does not run.

To follow a new upstream release, rebase `homelab` onto its tag, then release `<new>-homelab.1`.
