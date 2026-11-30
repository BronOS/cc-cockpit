---
worth: yes
where: src/main/plugins/plugin-protocol.ts:83
added: 2026-11-30
---
# local pages in the browser panel cannot play audio or video files

`CONTENT_TYPES` (shared by `cc-plugin` and the browser panel's `cc-preview`, through `contentTypeOf`) has no audio or
video types, so a `.wav`, `.mp3`, `.m4a`, `.ogg`, `.mp4` or `.webm` next to a page is served as
`application/octet-stream` and an `<audio>`/`<video>` element never plays: the play button greys out and nothing
happens. Hit on 2026-11-30 with a page of voice samples for Speak opened by `ccc browser open` (worked around by
embedding the sound as `data:` URIs, which the CSP allows). Seeking in a longer file would also want `Range` support,
which the protocol handlers do not answer today; a small file plays without it. The fix is the table's entries (plus a
check that a plugin page's media keep the same CSP), and a test that a sample file gets its type.
