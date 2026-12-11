# Editing through pitch.dog bridge

The bridge runs commands inside Figma Design files, Slides decks and FigJam boards that have the pitch.dog bridge panel open. Codex and Claude call seven tools: `pitchdog_files`, `pitchdog_view`, `pitchdog_find`, `pitchdog_inspect`, `pitchdog_edit`, `pitchdog_jobs` and `pitchdog_guide`. On this Mac the CLI is `~/.local/bin/pitchdog`. Each section below is a topic: an agent can read one with `pitchdog_guide` and `{"topic":"bulk-edits"}`, or the CLI with `pitchdog guide bulk-edits`.

## Start here

The fast loop for an agent is look, plan, check and apply.

1. `pitchdog_files` lists open files with the page and the layers the designer has selected right now. With one open file, every `file` argument is optional.
2. `pitchdog_view` renders the selection as images. Look before and after visual work.
3. `pitchdog_find` and `pitchdog_inspect` read with exact counts and compact samples. Use `limit: 0` for counts only.
4. `pitchdog_edit` runs 1–100 commands as one Figma undo step. For a change across many layers, `plan` it, check it with `inspectPlan`, then `apply`. Every bulk edit keeps a per-layer revert.

```json
[{"op":"plan","root":"$selection","where":{"type":"TEXT","textContains":"draft"},"change":{"replaceText":{"from":"Draft","to":"Final"}},"visual":true}]
```

Five prompts ship as slash commands in Claude Code and as prompts in other clients: `audit`, `deck-qa`, `handoff`, `fix-colors` and `critique`. In Claude Code they appear as `/mcp__pitch-dog-bridge__audit` and so on.

## Targets

A `file` can be:

- omitted, when exactly one file is open;
- a connection ID or its first 8 characters, as shown in the panel (`#3f2a9c1d`);
- `name:Title`, matched exactly first, then as a unique case-insensitive part of the name;
- `key:FILE_KEY`, or a Figma Design, Slides, FigJam or branch URL (a branch URL selects the branch key);
- `.` in the CLI, for the file pinned in this project folder.

A reopened panel gets a new connection ID. The previous ID keeps resolving to the reopened panel when Figma supplies a file key, so an agent's earlier target still works. Closing the plugin frees its slot at once. If a panel vanished without closing, its file reconnects after five seconds without a poll. Duplicate names produce an error that lists the open files. If Figma withholds the file key, use **Copy target**.

In a project folder, `pitchdog pin FILE_ID` writes a private `.figma-bridge.json`. Use `.` as the CLI target from that folder or a subfolder. The pin uses a stable key when available, otherwise the current connection ID. The CLI also understands v2 project files with `key` or `file`.

Inside a batch, `$page` is the active page and `$selection` is the single selected layer. As a `root`, `$selection` scans the descendants of the selected container. Assign a node result an `as` name and refer to it with `@name` later in the same batch.

## Look

`pitchdog_view` renders the current selection, or up to four `ids`, so the longest side fits `maxSize` pixels (default 1024, 64–2,048). With nothing selected in Slides it renders the focused slide. It returns images plus each layer's ID, type, name and bounds. The CLI equivalent is `pitchdog view [FILE] [out.png] [maxSize]`. The same render is available inside a batch as `{"op":"view"}`.

```json
[
  {"op":"context"},
  {"op":"children","id":"$page","offset":0,"limit":40,"fields":["x","y","width","height"]}
]
```

- `context` returns the file, editor, current page, available pages, and selection.
- `children` returns a paged list of immediate children and their total count. Use a child ID to drill down. The limit defaults to 100 and tops out at 1,000.
- `read` accepts `id` and optional `fields`. Set `childCount` to false to skip counting children. Fields include editable properties, position, size, absolute bounds, transform, style IDs and `componentProperties`. Mixed values appear as `{"mixed":true}`.
- `fonts` lists available fonts with a case-insensitive `family` filter and a `limit`.
- `slides` returns the deck in row order.
- `export` takes `id`, `format` (PNG, JPG, SVG or PDF) and either a raster `scale` up to 4 or `maxSize` in pixels. Agent tools show raster exports as images. `pitchdog export FILE NODE out.png` writes a new file and never overwrites one.

**Search.** `query` inside a batch, and `pitchdog_find` across files, take the same filters. `root` defaults to `$page`. Use `$selection` for the descendants of the single selected container in each file, or a node ID in a single file. The root itself is excluded. All supplied filters must match.

| Filter | Matches |
| --- | --- |
| `type` | Exact node type. Separate alternatives with `\|`, as in `RECTANGLE\|ELLIPSE`. |
| `name` / `nameContains` | Exact name, or a case-insensitive part of it. |
| `textContains` | A case-insensitive part of a text layer's characters. |
| `fillColor` | Any visible solid fill of this `#RRGGBB`. |

`offset` and `limit` page through results in layer order. Use `limit: 0` for counts only. Scans stop with an error above 20,000 visited layers. Use a smaller frame or slide to narrow the search. Queries include instance children unless `skipInstances` is true.

```sh
~/.local/bin/pitchdog find '{"where":{"type":"TEXT","textContains":"launch"},"limit":3,"fields":["characters"]}'
```

`pitchdog_find` searches every open file concurrently by default. Each result identifies its file with a total and a sample. An empty result and a disconnected file are reported separately.

## Edit

Each request contains 1–100 commands. Independent files execute concurrently. Batches in the same file execute in arrival order. Failed batches stop on the first error and report its zero-based `failedIndex`. Earlier edits and some properties of the failing update can already be applied. Each modifying batch is one Figma undo step.

| Operation | Arguments |
| --- | --- |
| create | type, optional parent, index, props, as. Types: FRAME, RECTANGLE, ELLIPSE, LINE, POLYGON, STAR, TEXT, COMPONENT, SECTION, PAGE, SLIDE, SLIDE_ROW, VECTOR, and in FigJam STICKY, SHAPE_WITH_TEXT and CONNECTOR. |
| update | id, props, optional expect |
| move | id, parent, optional index and expect |
| clone / instance | source id, optional parent, index, props and as. instance takes a component. |
| setProperties | instance id and `properties`, for example `{"Size":"Large","Label#2:0":"Book a call"}`. Loads the fonts inside first. |
| delete | layer id, optional expect |
| svg | svg markup, optional parent, index, props and as |
| imageFill | id and a registered `asset` SHA, or base64 bytes; optional scaleMode |
| select | ids array and optional zoom |
| reveal | 1–100 layer IDs on one page; selects them and scrolls them into view |
| focus | page, slide or scene node id |

Properties use Figma Plugin API values. Supported fields include names, positions, dimensions, rotation, fills, strokes, corners, effects, opacity, visibility, locking, constraints, auto layout and child sizing, typography, vector paths and polygon/star settings. Colors use channels between 0 and 1. The canvas loads fonts before editing text, including mixed-font text. Supply a font available in the file. Setting `characters` on mixed-style text restyles it from the first character: use a `replaceText` bulk edit to keep bold and italic runs.

For edits based on an earlier read, add `expect`. `{"op":"update","id":"1:2","expect":{"name":"Draft"},"props":{"name":"Final"}}` fails if someone has renamed the layer. To retry an identical request, supply a unique `requestId` to the tool or as the last CLI argument. Within the receipt window an identical retry returns the original result, and a conflicting retry is refused.

```json
[
  {"op":"create","type":"FRAME","as":"card","props":{"name":"Intro card","width":480,"height":240,"fills":[{"type":"SOLID","color":{"r":0.06,"g":0.12,"b":0.11}}]}},
  {"op":"create","type":"TEXT","parent":"@card","as":"title","props":{"name":"Heading","fontName":{"family":"Inter","style":"Bold"},"fontSize":40,"characters":"Welcome","x":32,"y":28,"fills":[{"type":"SOLID","color":{"r":1,"g":1,"b":1}}]}},
  {"op":"select","ids":["@card"],"zoom":true}
]
```

Run a batch with `pitchdog run FILE @batch.json`, pipe JSON to `pitchdog run FILE -`, or call `pitchdog_edit` with `commands`. Once acknowledged, an ordinary batch has 60 seconds and a custom script has 10 minutes by default. Set `timeoutMs` from 1,000 through 3,600,000 for a different run limit. Disconnecting after dispatch can leave an edit applied. Inspect the affected file after an uncertain result.

## Bulk edits

Use one preview for a change across many layers. The preview makes zero writes. It returns an ID, the scope, exact match and change counts, and up to three sample changes.

```json
[{"op":"plan","root":"$selection","where":{"type":"RECTANGLE","name":"Accent"},"change":{"fillColor":"#476731"},"visual":true}]
```

| Change | Supported targets |
| --- | --- |
| `{"opacity":0.5}` or `{"visible":false}` | Unbound layers supporting that property |
| `{"name":"Final"}` | Named layers. Text-layer reverts also restore automatic naming where applicable. |
| `{"fillColor":"#D4FA75"}` | Non-text shapes with one unstyled, unbound solid fill. The paint keeps its opacity and other attributes. |
| `{"strokeColor":"#192115"}` | Layers with one unstyled, unbound solid stroke |
| `{"cornerRadius":12}` | Layers with one uniform, unbound radius |
| `{"fontSize":14}` | Text with one size and no text style. A styled layer is refused, because the change would detach its style. |
| `{"fillToken":"VariableID:1:2"}` | Layers, text included, with one unstyled solid fill. Binds the fill to a color variable and keeps the paint's opacity. Revert restores the original paint. |
| `{"replaceText":{"from":"Draft","to":"Final"}}` | Text layers. Replaces case-sensitive, nonempty, single-line literals. Each replaced run keeps its own styling, so bold, italic, links and mixed fonts survive. A match that spans two styles is refused. |

Combine `fillToken` with a `fillColor` filter to bind exact raw colors to their token:

```json
[{"op":"plan","as":"lime","root":"$page","where":{"fillColor":"#D4FA75"},"change":{"fillToken":"VariableID:1:2"}},
 {"op":"inspectPlan","id":"@lime","limit":5}]
```

Bulk editing walks up to 1,000 matching descendants and skips children of component instances. The preview reports the number of skipped instance subtrees. An unsupported target or binding fails the preview before any edits.

**Inspect, apply, revert.** `inspectPlan` with the ID, an `offset` and a `limit` of 1–100 returns each difference: the layer ID, its current name, and its original and proposed values. Pass `visual:true` on `plan` for before-and-after thumbnails of a frame or slide, and `visual:true` on `inspectPlan` to receive them. `apply` takes the ID and an optional `expectCount`. When the scope and count are known, name the preview with `as` and apply it by alias in the same batch:

```json
[
  {"op":"plan","as":"markers","root":"$selection","where":{"type":"RECTANGLE","name":"Marker"},"change":{"opacity":0.5}},
  {"op":"apply","id":"@markers","expectCount":500}
]
```

The bridge checks the target set, original values and parent IDs before writing, and reads each changed property back. A mismatch at preflight leaves the canvas untouched. If a native setter fails partway, the bridge restores every touched value and reports any layer it could not restore. Repeating a completed apply or revert returns its previous state.

`{"op":"revert","id":"PREVIEW_ID"}` reverts the whole edit. Add `"ids":["12:34"]` to revert chosen layers. Another person's change to a targeted property blocks that layer's revert; edits to unrelated properties are preserved. When an agent applies a bulk edit, the designer sees a Figma toast with a **Revert** button. `history` lists recent preview IDs, creation times and states. The panel's **Review bulk edits** shows the same receipts with per-layer reveal and revert.

**Retention.** Unapplied previews last 15 minutes in the running panel, which caches 16. Applied receipts with a Figma file key persist on this installation for seven days after the preview was created: at most 32 records, each up to 96 KiB, with images dropped first when a receipt is large. Oversize values, missing file keys and unavailable storage fall back to session-only recovery with a warning. A saved receipt with an interrupted reversal requires manual inspection. Figma's standard Undo remains available subject to the editor's undo history.

## Audit

`audit` counts rule violations under a root and returns pages of findings with native IDs. Start with `limit: 0` for totals. The CLI exits with 0 for a clean audit, 2 for failed rules, and 1 for an execution error. Audit is read-only.

```json
{
  "root": "$selection",
  "rules": [
    {"kind":"solidFillToken","where":{"type":"RECTANGLE"}},
    {"kind":"textStyle"},
    {"kind":"fontFamily","families":["Inter","Söhne"]},
    {"kind":"minFontSize","size":12},
    {"kind":"contrast","min":4.5},
    {"kind":"absent","where":{"textContains":"lorem"}},
    {"kind":"component","where":{"name":"Button"},"key":"published-component-key"},
    {"kind":"mode","where":{"name":"Header"},"collectionId":"VariableCollectionId:example","modeId":"example-mode"},
    {"kind":"binding","where":{"name":"Card"},"field":"itemSpacing","variableId":"VariableID:spacing"}
  ],
  "limit": 20
}
```

| Rule | Fails when |
| --- | --- |
| `solidFillToken` | A visible solid paint has no color variable, or a different one than `variableId`. Mixed fills fail for inspection. |
| `textStyle` | A text layer has no text style, a mixed one, or a different one than `styleId`. |
| `fontFamily` | A text layer uses a family outside `families`. The finding lists the offending families. |
| `minFontSize` | Any range of a text layer is smaller than `size` px. |
| `contrast` | Text falls below `min` (default 4.5) against the solid color painted behind it, or `largeMin` (default 3) for text 24 px and up, or 18.66 px and up at weight 700. |
| `absent` | Anything matches its `where`. Use it for placeholder copy such as `lorem`, `TK` or `XX`. |
| `component` | A matching layer is not an instance of the main component with `key`. A look-alike frame fails. |
| `mode` | The resolved mode for `collectionId`, including inheritance, is not `modeId`. |
| `binding` | The native property `field` has no variable, or a different one than `variableId`. |

Each check reports `matched` and `failed`. A rule that matches nothing fails, except `absent`, which passes. Contrast is computed from the text color and the solid layers behind its bounds, with opacity blended. Text over an image or gradient, a mixed text color, or a backdrop it cannot resolve counts as `unverified` with a tally of `reasons`, never as a pass. It ignores ancestor opacity and partial overlap.

## Handoff and snapshots

`handoff` returns paged layers under a root (default the selection; `$page` or a node ID also work). Page size defaults to 40 and caps at 200. Counts cover the whole scoped traversal. Each layer carries what an engineer needs, with defaults omitted:

| Field | Content |
| --- | --- |
| `id`, `type`, `name`, `parent`, `bounds` | Stable identity and geometry |
| `text`, `textTruncated` | The first 240 characters |
| `fill`, `stroke`, `radius`, `opacity`, `effects`, `blend`, `rotation`, `hidden` | Paints as `#RRGGBB` or `#RRGGBB/alpha%`, `gradient-linear`, `image`. Effects as `x y blur spread #color/alpha`. |
| `font` | Family, style, size, weight, line height (`auto`, px or %), letter spacing, alignment, case, decoration |
| `layout`, `padding`, `gap`, `align`, `wrap`, `sizing`, `absolute` | Auto layout and child sizing (`FIXED`, `HUG`, `FILL`) |
| `tokens`, `styles` | Bound variable IDs by property, and text, fill, stroke and effect style IDs |
| `component`, `props` | Main component identity and an instance's property values |

Each page also returns `variables` (name, type and web code syntax) and `styles` (name and type) for every referenced ID. Pass `style:false` for the identity, text and token fields alone.

`catalog` lists `variable` (with the default-mode value as hex and web code syntax), `collection`, `style` (local text, paint, effect and grid styles), `component` (in a root) and `font` (families and styles in use under a root, most used first). Use `search`, `offset` and `limit`. `pitchdog_inspect` runs handoff, audit and catalog across several files with separate error results. Node IDs and stream cursors require a single target.

`pitchdog snapshot . '$selection' before.json` saves every handoff page, with start and end times, the exact root ID, and the token and style names, in a new private file. It refuses duplicate layers or a changed node count while paging. Capture a settled canvas. `pitchdog diff before.json after.json` lists added and removed layer IDs and before/after values for every changed field, so a color, type or spacing change shows by name. Both snapshots must identify the same file and root. Comparing with a v4 snapshot uses the fields both formats share. Use `view` or a visual receipt for appearance beyond these fields.

## Slides

Use an explicit slide ID as the parent for slide content. In grid view this is required. `create` accepts `SLIDE_ROW`. Move existing slides with `move` plus a row ID and zero-based `index`. `transition` accepts a slide ID and a Figma slide-transition object.

```json
[
  {"op":"create","type":"SLIDE","as":"intro","props":{"name":"Introduction"}},
  {"op":"create","type":"TEXT","parent":"@intro","props":{"name":"Title","characters":"What we learned","fontSize":76,"x":100,"y":120}},
  {"op":"focus","id":"@intro"}
]
```

To make a variant of a template slide, clone it and scope the copy edit to the clone:

```json
[
  {"op":"clone","id":"SOURCE_SLIDE_ID","as":"variant","props":{"name":"Launch variant"}},
  {"op":"plan","as":"copy","root":"@variant","where":{"type":"TEXT","name":"Title"},"change":{"replaceText":{"from":"Draft","to":"Launch"}}},
  {"op":"apply","id":"@copy","expectCount":1},
  {"op":"view","ids":["@variant"],"maxSize":800}
]
```

If the count differs, the clone still exists and the guarded copy change stops. The earlier result identifies the clone for inspection.

## FigJam

Run the bridge in a board and connect using its copied target or board URL. `STICKY` and `SHAPE_WITH_TEXT` accept `text`. A `CONNECTOR` takes `from` and `to`. Use Design and Slides for operations specific to those editors.

```json
[
  {"op":"create","type":"STICKY","text":"Brief","as":"brief","props":{"x":0,"y":0}},
  {"op":"create","type":"STICKY","text":"Review","as":"review","props":{"x":400,"y":0}},
  {"op":"create","type":"CONNECTOR","from":"@brief","to":"@review"}
]
```

## Selection requests and change feed

**Ask the designer to point.** Send `{"op":"requestSelection","prompt":"Which card should I revise?"}`. Figma shows a toast with **Use selection**, and the panel shows the prompt. The designer has two minutes to select 1–100 layers and confirm or cancel. The command returns a ticket immediately and frees the file queue. Poll `selectionStatus` with its `id` for the confirmed page and layer IDs. An open request cannot be replaced. The next request replaces a completed ticket. Often you can skip the ask: `pitchdog_files` already shows the live selection.

**Catch up on a page.** The designer enables **Record changes on this page** in the panel. Read `changes` or `pitchdog changes .` for the stream ID and cursor, then fetch later entries with `{"op":"changes","stream":"watch-example","after":12}`. The panel holds the latest 256 native page events. A `gap` flag tells the reader when older events rolled off. Changing pages, stopping recording or closing the panel ends the stream. Figma can group subtree changes and omit categories of events. The feed reports node and property names. Authorship is unknown.

## Jobs and history

| Task | CLI | Agent tool |
| --- | --- | --- |
| Diagnose pairing and connectivity | `pitchdog doctor` | `pitchdog_files` with `{"diagnose":true}` |
| Submit and leave the chat | `pitchdog submit . @batch.json my-request-id` | `pitchdog_edit` with `detach:true`, an optional `requestId`, `actor` and a short `label` |
| Active and recent jobs | `pitchdog jobs .` | `pitchdog_jobs` with `action:"list"` |
| Retrieve a job result | `pitchdog job JOB_ID` | `pitchdog_jobs` with `action:"get"` and `id` |
| Pause or resume one file | `pitchdog pause .` / `pitchdog resume .` | `pitchdog_jobs` with `action:"pause"` or `"resume"` and `file` |
| Cancel a waiting job | `pitchdog cancel JOB_ID` | `pitchdog_jobs` with `action:"cancel"` and `id` |
| Search the timeline | `pitchdog history . "Copy chat"` | `pitchdog_jobs` with `action:"history"`, optional `file`, `search` and `offset` |

A job is queued, then offered to its panel. The panel acknowledges the offer before making edits. You can cancel while a job is queued or offered. Pausing a file lets an acknowledged job finish while other files keep working. The panel accepts up to 16 waiting batches per file, and queue time is limited to 60 seconds. On helper restart, an open panel can return the result of work already running. Work still waiting for acknowledgement is recorded as cancelled. If the plugin closes after acknowledging a job or the job exceeds its deadline, inspect the affected layers before repeating it.

**Job history** in the panel shows the agent, task, outcome, time and duration. Filter by task, agent or outcome, cancel a waiting job, or copy its ID. A completed typed edit can reveal its layers; a bulk job links to its receipt. Native scripts appear as untracked. Metadata for the latest 1,000 completed jobs across the Mac is kept for up to seven days. Reopened panels reconnect to their timeline by file key when available. Use `pitchdog history` without a file to browse across sessions. Unkeyed read-only probes do not fill the timeline.

Up to 2,048 job receipts keep results for 15 minutes after completion. Larger results share a private 128 MiB on-disk budget. If it is full, the job state remains and the receipt explains that its result could not be saved.

## Scripts, attachments and export

Use a trusted JavaScript file that calls the Figma Plugin API. It runs inside the plugin with the current user's editing access. Supply local files explicitly as named attachments. For example, `selection.js`:

```js
return {
  selected: figma.currentPage.selection.map(node => ({id: node.id, name: node.name})),
  logoBytes: bridge.file('logo').length,
  note: args.note
};
```

```sh
pitchdog script . selection.js --attach logo=./brand.png --args '{"note":"Review"}' --as "Design review"
pitchdog export . NODE_ID preview.png
```

`bridge.file(name)` returns the attachment's bytes. `bridge.image(name)` returns a native Figma image. Use `--detach`, `--id REQUEST_ID`, or `--timeout-ms MILLISECONDS` for long jobs. Export accepts PNG, JPG (or .jpeg), SVG, or PDF and never overwrites a file.

Codex and Claude use the same scripts and images through `pitchdog_edit`. Run `pitchdog asset PATH` to register a file and get its SHA-256. Send `{"op":"script","source":"SCRIPT_SHA","attachments":{"logo":"IMAGE_SHA"},"args":{}}`, or `{"op":"imageFill","id":"NODE_ID","asset":"IMAGE_SHA"}`. The helper caches up to 64 MiB. One attachment can be up to 6 MiB and a script up to 512 KiB, with up to 101 assets totaling 48 MiB per batch. A running panel caches up to 24 MiB of decoded assets. When an asset is evicted, registering its source file again restores the same ID.

## Motion media

One call places a video or GIF, framed and playing. Agents use `pitchdog_media`. Do not build `VIDEO` fills by hand.

```json
{"path":"/Users/em/Reels/teaser.mp4","into":"selection"}
```

The helper reads the file's size and duration itself, uploads it once (up to 100 MB, the Figma limit), and places it.

| Target (`into`) | What happens |
|---|---|
| Nothing | A new frame at the clip's aspect ratio, centered in view. Width is the clip's, up to 1920, or `width`. In Slides, the media fills the open slide. |
| A frame, component, section, group or slide | A media layer at the back that fills it and stretches with it. The layer keeps the frame's corner radius and works inside auto layout. Placing again swaps that layer and does not stack another. |
| A layer that already holds video or an image | Swapped in place, preserving fit, crop, filters and accessible playback flags. |
| A rectangle, ellipse or other shape | The media becomes its fill. |
| Text | Refused, with what to pass instead. |

New video **requests autoplay, looping and mute** unless you pass `autoplay`, `loop` or `muted`. Browsers block autoplay with sound. Other options:

- `fit`: `cover` (default), `contain`, `crop` or `tile`.
- `focus`: with `cover`, the part to keep in frame: `top`, `bottom`, `left`, `right`, a corner such as `top-left`, or `{"x":0.5,"y":0.2}`.
- `crop`: `{"x","y","width","height"}` as fractions of the media.
- `matchAspect`: set the frame's height to the clip's aspect ratio.
- `onClick`: `play-pause`, `play`, `pause`, `mute` or `none`. This adds a prototype click.
- `rotation` (0, 90, 180 or 270), `opacity`, `tileScale`, and `filters` (`exposure`, `contrast`, `saturation`, `temperature`, `tint`, `highlights`, `shadows`, each -1 to 1).
- `mode`: `swap`, `layer`, `fill` or `frame` to override the choice above. `front` puts a new layer in front of the frame's content.
- `name`, `x`, `y`, `width`.

To adjust media already on the canvas, leave out `path`: `{"into":"FRAME_ID","fit":"contain","loop":false}`. To choose a file first, pass a folder: `{"list":"/Users/em/Reels"}` returns each file's kind, width, height, duration and size.

The result names the layer, how it was placed, its bounds and its playback state, and includes an image of the result. Autoplay, loop and mute have no documented plugin API. The bridge sets them where Figma allows and reports `playback.applied`. When that is `false`, set them in the Prototype panel under Video.

Placing video needs a paid Figma plan: Professional, Organization or Education. On Starter, Figma refuses the upload and the bridge says so.

```sh
pitchdog media . ./teaser.mp4 --into selection --focus top
pitchdog media . ./loop.gif --fit contain --aspect
pitchdog media . --into FRAME_ID --no-loop --sound --click play-pause
pitchdog media list ~/Reels
```

The raw command is `{"op":"media","media":"SHA256","source":{"width":1920,"height":1080},"into":"ID"}` in `pitchdog_edit`. The `media` field is a file uploaded with `pitchdog_media` or `pitchdog media`.

In the panel, **Place media** opens a file picker. You can also drop a file anywhere on the panel. It goes into the selected layer, onto the open slide, or into a new frame.

## Production batches

Use `pitchdog_media` with an `items` array for up to 100 placements in one file. Use separate calls for other files. Up to 32 open panels can work at once. Each item accepts the single-file options above. Give each item a destination, or choose `mode: "frame"` to lay out new frames in a grid. Use a stable `requestId` for transport retries and a new ID for different work.

```json
{"file":"name:Launch","requestId":"launch-a1","items":[
  {"into":"31:7","path":"/Users/em/Film.mov","poster":"/Users/em/Still.webp"},
  {"into":"32:8","path":"/Users/em/Art.webp","fit":"contain"}
]}
```

For the CLI save the array alone in `items.json` and run `pitchdog media FILE --batch items.json --id launch-a1`. Preflight checks the source files before upload. Use up to 100 MB per file and 1 GiB per batch. The helper deduplicates by SHA-256. The panel registers one media file at a time before making edits. As with all edit commands, a failure during placement can leave earlier edits in place. Check `failedIndex` and use Figma Undo when necessary.

Still WebP decodes locally to PNG with alpha. The panel scales images larger than 4096 px on their longest side to fit. Convert animated WebP to video or GIF first. Hardlinked regular files work directly. Script attachments keep the original bytes in `bridge.file(name)` and provide the decoded image in `bridge.image(name)`.

To show an attached poster pass `{"into":"31:7","showPoster":true}`. Pass false to restore the video or `"poster":null` to remove the still. In **Video poster**, choose a still, then choose **Show video** before presenting. These are alternate fills on one layer. Figma's [video paint](https://developers.figma.com/docs/plugins/api/Paint/) has no native pause poster. Check playback after switching. The bridge restores readable playback flags on swaps, records requested flags, and reports any setting it cannot verify.

## Deck tools

In Slides, open **Slide tools**. The scan counts bridge poster pairs separately from unpaired videos. **Show stills** and **Show videos** switch all eligible pairs in one undo step. The count updates after a switch. Refresh it after editing individual fills elsewhere. A video pause event does not activate a poster.

For agents, first run `[{"op":"posterStatus"}]` with `pitchdog_edit`. The response counts `stills`, `videos`, `broken` pairs and `skipped` branches. To prepare a deck with three stills for presenting, send the following command.

```json
[{"op":"switchPosters","show":"videos","expectCount":3}]
```

Use `"show":"stills"` for review. Optional `expectCount` is the number of layers that would change. A mismatch stops the switch. In Design, specify a `root` ID or `"$page"`. In Slides, omit `root` for the deck or provide a slide ID for a narrower pass. Locked and invisible branches, instance contents and damaged poster pairs are left alone. The bridge tries to restore earlier fills if Figma rejects a switch. Review `unverified` and `checkPlayback` when returning to videos.

For native reveals on the original slide, select objects and choose **Use selected objects**. The panel orders them from top to bottom, breaking ties by horizontal position. Agents can provide a specific order.

```json
[{"op":"revealGuide","ids":["31:9","31:8","31:10"]}]
```

Choose **Select first**, add the effect in **Animate → Object animations**, then **Select next**. The guide follows up to 100 objects on one slide. It checks the parent slide again before selecting each object. It does not duplicate slides, apply animation settings or claim to verify them. For programmatic selection alone, send `{"op":"selectReveal","slide":"31:7","id":"31:9"}`.

Figma exposes [native object animation controls](https://help.figma.com/hc/en-us/articles/30601608159383-Animate-objects-on-a-slide) in the editor. The [plugin SlideNode API](https://developers.figma.com/docs/plugins/api/SlideNode/) can set transitions between slides. Figma’s [Motion timeline](https://developers.figma.com/docs/plugins/api/figma-motion/) is separate from the Slides animation sequence.

Use **Share** in Figma for [link access](https://help.figma.com/hc/en-us/articles/360040531773-Share-files-and-prototypes). To [move an open file to trash](https://help.figma.com/hc/en-us/articles/360047512294-Delete-and-restore-files), open its title menu and choose Trash. The bridge never shares or trashes a file on your behalf.

## Slide production

Start with a named version. The bridge asks [Figma version history](https://developers.figma.com/docs/plugins/api/properties/figma-saveversionhistoryasync/) to save the file. If the editor refuses or returns no version ID, the batch stops before later commands. Figma may still be syncing recent edits. Restore a saved version from Figma's version history.

```json
[
  {"op":"version","title":"Before launch edits"},
  {"op":"locate","root":"31:7","x":320,"y":210,"tolerance":128,"where":{"type":"RECTANGLE"},"as":"hero"},
  {"op":"update","id":"@hero","expect":{"name":"Hero"},"props":{"name":"Launch hero"}}
]
```

Run `locate` alone to inspect ranked matches, pixel offsets and IDs first. Coordinates are the top left of each bounding box relative to the root, usually the focused slide. Use `"space":"page"` for canvas coordinates, `width` and `height` to refine the match, or `"deep":false` to restrict the search to children. The default radius is 128 px. Near ties and misses have no ID and cannot be used as an alias.

Agent edits return `proofs` with local PNG paths, one per tracked slide at up to 1280 px. Proofs remain on this Mac in the helper's private `state/proofs` folder for up to seven days, subject to a 512 MiB budget. The panel previews the first 12. A rendering failure appears under `proofErrors` and does not mean the edit failed. Deleted slides cannot be rendered. Scripts should call `bridge.touch(node)` for each affected slide, before removing any nodes. Automatic script detection depends on page change events and can miss late events. Local panel edits show previews in the panel.

For click-by-click reveals, `{"op":"build","id":"31:7","steps":["31:8",["31:9","31:10"]],"effect":"rise","duration":0.35}` inserts two progressive copies before the original. Steps accept a layer ID or a group of IDs. The default effect is fade. This uses [slide transitions](https://developers.figma.com/docs/plugins/api/SlideNode/) with Smart Animate and changes the slide count. The original remains the final step. Inspect auto-layout layers and video restarts in presentation mode.

Use `{"op":"fileLink"}` or **File tools → Copy file link** to get a link when a file key is available. Figma controls access. The panel points to Share and opens the file browser for trash actions. No command sends invites or deletes files.


## Clipboard and VPNs

Agents reach the helper over a private Unix socket. Figma connects to `http://localhost:47831`. A VPN that permits loopback traffic can stay on. `pitchdog check` verifies each connected canvas from outside Figma.

If a VPN blocks local connections, paste the same JSON array into **Clipboard commands** in the target panel and select **Run in this file** or press ⌘Enter (Ctrl+Enter also works). The result appears in a separate field with **Copy result**. The draft stays available to edit and rerun. This path works with the helper stopped and before pairing.
