---
name: xhs-platform
description: "Xiaohongshu Browser Workspace posting and creator-manager assets."
---

# Xiaohongshu

Use the current WebHelm Skill for caller-owned browser Sessions. The
`actions/` directory contains the canonical migrated mechanics used by
`skills/post`; posting-domain validation and publish semantics remain in `post`.


## Browser research (`research` Action)

Use `webhelm platform run xhs research --session-id SESSION_ID --config /path/to/options.json` in an **owned** signed-in browser Session. This is separate from creator `manage`: it reads **my saved posts** (not my posts or likes), or the visible note catalog of an explicitly named followed author, and can retrieve a specific note from either source by `note_id` or `note_url`. Never writes comments, changes likes/saves, or posts.

Example `options.json`: `{"operation":"collections","scan_limit":20,"min_comments_exclusive":1000,"comment_limit":50}`; `operation:"post"` requires `note_id` or `note_url`. For a single post, `scan_limit` is only used for initial collection discovery. If a post is not in the loaded 60 collection cards, the action returns `not_found` instead of assuming it is absent from all saved posts.

For author research, first list the author's visible posts with
`{"operation":"author","author_name":"Exact followed display name","scan_limit":20}`.
Then select a returned note ID and run
`{"operation":"post","author_name":"Exact followed display name","note_id":"<note ID>","comment_limit":10}`.
The action resolves the exact name through the signed-in account's following
list and verifies the author's profile and selected note identity. Author navigation stays in the existing leased tab; no popup, tab activation or focus restoration is required. It returns
only observed cards, not an exhaustive author history; `collected:null` means
collection membership was not verified. Ambiguous or unavailable authors
fail closed. If the identified post's text loads but comment metrics do not,
the author-post response is `partial` with observed detail and missing
metrics left null. The existing saved-post comment-threshold contract is unchanged.
Video transcription and scene analysis remain separate Work Node steps, not
claims made by the Action itself.

### Research modes and learning targets

Use the same `xhs research` Action for one note or a bounded creator study:

| `operation` | Purpose | Minimum selector |
| --- | --- | --- |
| `collections` (default) | Examine own saved notes and comment threshold | signed-in profile |
| `author` | List visible posts by an exact **followed** author | `author_name` |
| `post` | Research one note; **direct share URL** does not require it to be saved | `note_url` (including query token), or existing `note_id` lookup |
| `study` (also `batch`) | Inspect a bounded set of one followed/public creator's posts | `author_name` **or** `account_url` |

When using `note_url`, pass the **full original XHS share URL** privately in
the configuration; an `xsec_token` may be needed to load the note. The Action
verifies the exact note ID against `window.__INITIAL_STATE__`, then reads
observed DOM text/comment evidence. Only the short, canonical post URL appears
in output. The browser may have no `<video>` tag even when the verified note
contains `video.media.stream.EF4` or `mediaV2` candidates. Never interpret
missing DOM video as proof that the post is an image.

**Editing learning example — 南门录像厅-阿浪 (exact followed name):**

```json
{
  "operation": "study", "author_name": "南门录像厅-阿浪",
  "learning_focus": "editing", "scan_limit": 20,
  "study_limit": 5, "comment_limit": 8,
  "download_media": true, "download_limit": 3
}
```

**Vlog learning example — 秋拾Studio:**

```json
{
  "operation": "study", "author_name": "秋拾Studio",
  "learning_focus": "vlog", "scan_limit": 20,
  "study_limit": 5, "download_media": true, "download_limit": 3
}
```

For an account not in the followed list, supply its exact
`https://www.xiaohongshu.com/user/profile/ACCOUNT_ID` as `account_url` instead
of `author_name`. No account search or automatic follow action is performed.
Only the observed first `scan_limit` cards are candidates; at most
`study_limit` (1–12, default 5) are researched. Cards are ranked by **title
keyword matches** for the `editing` or `vlog` goal (or existing order for
`general`). Each post receives `study.observed_text_signals` from its title
and visible description; these are **research leads, not video editing,
shot-by-shot or storytelling findings**. The response includes a study
summary, partial-result blockers, and file receipts when requested. It does
not invent narrative, hooks, shot sequences or voiceover from post titles.

For opt-in media downloads, set `download_media:true` (default false).
`download_limit` caps attempted downloads per batch (default 2, max 8),
`max_media_mb` caps each media file (default 250 MiB, max 1024 MiB), and
`output_dir` optionally chooses an absolute directory outside Git; by default
files go under `~/Downloads/XHS-Research/NOTE_ID/media.mp4` with a validated
`receipt.json`. Research prefers declared audio-bearing streams, then smaller resolutions; distinct master renditions precede backup URLs. Audio-less MP4s cannot satisfy research downloads. Existing files are reused only after size, receipt and actual audio-stream checks; use a new output directory for an old silent download.
The result reports the saved file, SHA-256, `ffprobe` duration and audio
presence. It does not return, write or log signed media URLs, cookies or
headers; native JavaScript streams the bounded HTTPS response into a private file, rejects redirects and partial responses, and verifies both video and audio with ffprobe. A failed note does not fail the entire
study; per-post `status` and blockers stay explicit. Neither the original
watermark state nor source copyright are inferred from a download.

Actual editing/Vlog technique learning needs further **video/vision review**
and speech transcription on downloaded teaching clips. These steps are separate
from browser metadata; the `study_overview.next_step` describes the handoff.

The result distinguishes three engagement metrics: `likes`, `saves`, and **comments**. A confirmed comments metric comes only from the detail page's labelled `共 N 条评论`, not the card's like count or the number of loaded comments. `raw` is preserved and approximate Chinese/K suffixes are identified. When detail data is loading, blocked, or unavailable, the action returns a specific blocker and does not set comment count to zero or declare qualification. Sampled comment texts and reply flags are read from visible DOM only, without claiming exhaustive or unbiased coverage. Never store comment text in Git or expose access tokens. No publication authorization is inferred.

### Full post research / video speech transcription

The ChatGPT command **`research <XHS post>`** is a higher-level *workflow*, not an alias for this single WebHelm Action. It should use `xhs research` for signed-in page metadata, **post正文**, comment count, collection/like totals, and visible comment replies, then hand verified media to the Neo Research Agent for **Markcut Vision** using the built-in prototype profile (local STT on Worknode). Do not describe UI captions or webpage text as STT. The browser research part remains read-only; with `download_media:true` it may
save verified media using an ordinary HTTPS request to XHS CDN. It does not
post or react. Without that opt-in it **does not transcribe audio** or save videos; its `media` field identifies a playable XHS video (when visible), duration if available, and `stt.status=not_transcribed` with next-step guidance. When the calling workflow can securely transfer the authorized video source to Work Node, it can explicitly request `include_media_url:true` (the result then contains a potentially signed, time-limited media URL: keep it private, never commit it or log it). The end-to-end ChatGPT response should combine observed post metadata, video/audio transcript with timestamps, frames/scene cues where obtained, and uncertainties; do not claim an STT transcript until actually produced.

For single-post video research, set `media_wait_ms:6000` (0–15000 ms;
defaults to 6000 when `include_media_url:true` for a post). Comment
readiness and player readiness are separate. The result's `media.status`,
`source_kind`, `ready_state`, and `document_visibility` identify a late
or unready player, a browser-only blob stream, or an observed direct HTTPS
source. Metadata `status:complete` is not evidence of a download or STT.
The Action does not activate background tabs, bypass player restrictions,
or retrieve hidden media URLs.

Once authorized media is available, transfer independent working copies to the
authorized inference host and invoke Markcut Vision (local STT on Worknode):

```sh
markcut vision ./media --profile prototype --vtt-sample-interval 60 \
  --instruct "Describe observable teaching demonstrations and spoken content"
```

Read the resulting metadata and referenced WebVTT as research evidence.
No XHS-specific media interpretation, transcription or Python script is
needed. Separate tracks are not automatically acquired; if no complete
audio-bearing media candidate is available, report the acquisition blocker.
Do not upload third-party media to inference providers without source-specific
authorization.

### Network Monitor research boundary

WebHelm 1.0.56 allows a reviewed local `network_monitor` user helper to read
**sanitized, bounded metadata** from the Session's selected tab. This is
useful to differentiate observed `Media` resource types, media-like MIME types,
HTTP `200`/`206` statuses, and possible separate audio/video responses. It
cannot expose full source URLs, request/response headers, media payloads,
segment bodies or download permissions; browser network events are not
transferable file artifacts. A `200` response alone is not proof of a full
file. A `206` response is partial. Even a `video/mp4` MIME may come from a
non-player request (our local synthetic `<img>` fixture proved that), so only
report a **media candidate**, not a verified playing video.

A `blob:` media URL may be a Media Source Extensions playback handle. Do not
attempt to use it as an HTTP download URL or infer one complete media file.
The Action's `media.source_kind`, `ready_state`, `network_state` and
`document_visibility` are player metadata, separate from media transport
observations. Neither type of evidence establishes that an original XHS post
can be downloaded. For source acquisition, use the platform's authorized save
flow, or a legitimate media file supplied independently; otherwise mark
`source_unavailable` and continue with metadata-only research.

Offline JavaScript tests exercise HTTPS response validation, bounded streaming,
FFmpeg-generated media, silent-video rejection and receipt reuse. Real site
downloads are verified separately; this Action never runs STT.
