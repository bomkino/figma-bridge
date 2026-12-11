# Editing through pitch.dog bridge

Run `pitchdog files` or call `pitchdog_files` and match the file name and editor. Click the short ID in the panel to copy the full connection ID. The file list includes the last verified canvas round trip, page and timestamp. Use `pitchdog check` or call `pitchdog_files` with `{"verify":true}` for a fresh read from every connected file. You can also send a Figma URL or an exact key or name as described below. A reopened panel receives a new ID. Use `pitchdog run FILE_ID @batch.json`, pipe JSON to `pitchdog run FILE_ID -`, or call `pitchdog_edit` with `file` and `commands`. On this Mac the CLI is at `~/.local/bin/pitchdog`.

Each request contains 1–100 commands. Independent files execute concurrently. Batches in the same file execute in arrival order. The panel accepts up to 16 waiting batches per file. Queue time is limited to 60 seconds. Once acknowledged, an ordinary batch has 60 seconds and a custom script has 10 minutes by default. Set `timeoutMs` from 1,000 through 3,600,000 for a different run limit. Use short batches on large files. Disconnecting after dispatch can leave an edit applied. Inspect the affected file after an uncertain result.

Assign a node result an `as` name, then refer to it using `@name` in the same batch. `$page` means the active page. Every result includes `ok` and `results`. Failed batches stop on the first error and normally report its zero-based `failedIndex`. Earlier edits and some properties of the failing update can already be applied. The plugin marks each modifying batch as one Figma undo step when edits reach the canvas.

For edits based on an earlier read, use `expect` on an update, move, or delete. For example, `{"op":"update","id":"1:2","expect":{"name":"Draft"},"props":{"name":"Final"}}` fails if someone has renamed the layer. To retry an identical request, supply a unique `requestId` to the tool or as the last CLI argument. The helper matches the file, request ID and command contents. Within the receipt window an identical retry returns the original result, and a conflicting retry is refused.

## v4 workflows

| Task | Entry point |
| --- | --- |
| Prepare a code handoff for the selected layer | `pitchdog handoff .` |
| Find local tokens or collections and their native IDs | `pitchdog catalog . '{"kind":"variable","search":"brand"}'` |
| Review design-system violations | `pitchdog audit . @rules.json` |
| Save a scoped handoff and compare revisions offline | `pitchdog snapshot . '$selection' before.json`, then capture the same root again and run `pitchdog diff before.json after.json` |
| Inspect multiple explicit targets from Codex or Claude | `pitchdog_inspect` with `files`, `op` and `options` |

**Audit a selection.** Choose a frame, then give the CLI this options file. Replace the sample IDs with values from `catalog`. Each rule applies to matching nodes in the root and its descendants. First inspect the totals with `limit: 0`, then request a page of findings with native IDs. The CLI exits with 0 for a clean audit, 2 for failed or unmatched rules, and 1 for an execution error.

```json
{
  "root": "$selection",
  "rules": [
    {"kind":"solidFillToken","where":{"type":"RECTANGLE"},"variableId":"VariableID:example"},
    {"kind":"component","where":{"name":"Button"},"key":"published-component-key"},
    {"kind":"mode","where":{"name":"Header"},"collectionId":"VariableCollectionId:example","modeId":"example-mode"},
    {"kind":"binding","where":{"name":"Card"},"field":"itemSpacing","variableId":"VariableID:spacing"}
  ],
  "limit": 20
}
```

`solidFillToken` checks visible solid paint entries on matching layers. Omit `variableId` to accept any bound color token. Mixed fills require inspection. Component checks compare an instance’s actual main component key. A similarly named handmade frame fails. Mode checks use the resolved collection mode, including inheritance. Binding checks examine the selected native property. Each report contains matched and failed counts per rule. An empty match cannot pass. Audit, catalog and handoff are read-only.

**Handoff and snapshots.** `handoff` returns bounded text excerpts (240 characters), layout mode, geometry, parent IDs, available variable references and main component identity. The default scope is one selected layer. Supply `root:"$page"` or a stable node ID to change it. The page size defaults to 40 and caps at 200. Counts cover the whole scoped traversal. `catalog` supports `variable`, `collection` and `component`. Components are searched in the specified scope, variables and collections across the local file. `pitchdog_inspect` runs these checks across explicitly listed files with separate error results. Node IDs and stream cursors require a single target.

`snapshot` saves all handoff pages with a capture start/end time and exact root ID, in a new private local file. It refuses duplicate layers or a changed node count while paging. Capture a settled canvas when comparing revisions. `diff` lists added and removed layer IDs and before/after values for changed handoff fields. Both snapshots must identify the same file and root. Without a Figma file key they must come from the same connection. This compares handoff fields, including text excerpts. Use PNG export or the visual receipt for appearance, and full text reads for changes beyond the excerpt.

**Review from history.** A completed typed edit can reveal its referenced layers from Job history. A bulk job links to the guarded receipt. Its detail view offers per-layer reveal and revert and a full-batch action. For a frame or slide, pass `visual:true` on `plan` to capture before-and-after thumbnails. Retrieve the images with `inspectPlan` and `visual:true`. Images use PNG and fit within 320 pixels on their longest side. Large or unsupported images report the reason. Captures show the scope at the two capture times and can include unrelated concurrent edits. Scripts can touch arbitrary layers and appear as untracked. Failed batches report the completed typed operations. A partially executed failing command may also have changed the canvas.

```json
[{"op":"revert","id":"edit-example","ids":["12:34","12:35"]}]
```

Applied edits with a stable file key can survive a panel restart. Receipts expire seven days after preview creation. The local Figma installation saves at most 32 records, each up to 96 KiB. It drops images first when a receipt is large. Oversize values, missing file keys, and unavailable storage use session-only recovery and return a warning. Unapplied previews remain session-only for 15 minutes and the running panel caches 16 receipts. A saved receipt with an interrupted reversal requires manual inspection. Revert checks the original root, parent, binding and current property before writing. You can revert unaffected IDs while a conflicting layer stays intact.

**Ask the designer to point.** Send `{"op":"requestSelection","prompt":"Which card should I revise?"}`. The panel gives the designer two minutes to select 1–100 layers and confirm or cancel. The command returns a ticket immediately and frees the file queue. Poll `selectionStatus` with its `id` for the confirmed page and layer IDs. An open request cannot be replaced. The next request replaces the completed ticket.

**Catch up on a page.** The designer enables **Record changes on this page** in the plugin. Read `changes` or `pitchdog changes .` for the stream ID and cursor. Fetch subsequent entries with `{"op":"changes","stream":"watch-example","after":12}`. The panel holds the latest 256 native page events in memory. A gap flag tells the reader when older events rolled off. Changing pages, stopping recording or closing the panel ends the stream. Figma can group subtree changes and omit categories of events. The feed reports the observed node and property names. Authorship is unknown.

**FigJam.** Run the bridge in a board and connect using its copied target or Figma board URL. This batch places two sticky notes and connects them. `SHAPE_WITH_TEXT` also accepts `text`. Use Design and Slides for operations specific to those editors.

```json
[
  {"op":"create","type":"STICKY","text":"Brief","as":"brief","props":{"x":0,"y":0}},
  {"op":"create","type":"STICKY","text":"Review","as":"review","props":{"x":400,"y":0}},
  {"op":"create","type":"CONNECTOR","from":"@brief","to":"@review"}
]
```


## File targets, jobs and history

Use an exact connection ID, a Figma Design or Slides URL, `key:FILE_KEY`, or `name:Exact title`. Duplicate names produce an error. A branch URL selects the branch key. If Figma withholds the file key, use **Copy target**. In a project folder, `pitchdog pin FILE_ID` writes a private `.figma-bridge.json`. Use `.` as the CLI target from that folder or a subfolder. The pin uses a stable key when available, otherwise the current connection ID. The CLI also understands v2 project files with `key` or `file`.

| Task | CLI | Agent tool |
| --- | --- | --- |
| Diagnose pairing and connectivity | `pitchdog doctor` | `pitchdog_files` with `{"diagnose":true}` |
| Submit and leave the chat | `pitchdog submit . @batch.json my-request-id` | `pitchdog_edit` with `detach:true`, an optional `requestId`, `actor` and a short `label` |
| Get active and recent jobs | `pitchdog jobs .` | `pitchdog_jobs` with `action:"list"` |
| Retrieve a job result | `pitchdog job JOB_ID` | `pitchdog_jobs` with `action:"get"` and `id` |
| Pause or resume dispatch in one file | `pitchdog pause .` / `pitchdog resume .` | `pitchdog_jobs` with `action:"pause"` or `"resume"` and `file` |
| Cancel a waiting job | `pitchdog cancel JOB_ID` | `pitchdog_jobs` with `action:"cancel"` and `id` |
| Search the timeline | `pitchdog history . "Copy chat"` | `pitchdog_jobs` with `action:"history"`, optional `file`, `search`, and `offset` |

A job is queued, then offered to its panel. The panel must acknowledge that offer before making edits. You can cancel while a job is queued or offered. Pausing a file lets an acknowledged job finish. Other files keep working. On helper restart, an open panel can return the result of work already running. Work still waiting for acknowledgement is recorded as cancelled. If the plugin closes after acknowledging a job or the running job exceeds its deadline, inspect the affected layers before repeating it.

**Job history** in the panel shows the agent, task, outcome, time and duration. Filter by task, agent or outcome. You can cancel a waiting job or copy its ID to retrieve a result. Metadata for the latest 1,000 completed jobs across the Mac is retained for up to seven days. Reopened panels reconnect to their timeline by Figma file key when available. Without a key, history is scoped to the connection ID. Use `pitchdog history` without a file to browse across sessions. Unkeyed read-only probes do not fill the timeline. Choose **Review edit** on a bulk job to open its before-and-after values and selective revert controls.

Up to 2,048 job receipts retain results for 15 minutes after completion. Larger results share a private 128 MiB on-disk budget. If that budget is full, the job state remains available and the receipt explains that its result could not be saved. Unapplied preview IDs live in the running plugin panel. Eligible applied receipts persist on this installation. The result of a native script does not establish a selectively reversible bulk edit.

## Custom scripts, attachments and export

Use a trusted JavaScript file that calls the Figma Plugin API. It runs inside the Figma plugin with the current user's editing access. Supply local files explicitly with named attachments. For example, save this as `selection.js`:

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

`bridge.file(name)` returns the attachment's bytes. `bridge.image(name)` returns a native Figma image. Use `--detach`, `--id REQUEST_ID`, or `--timeout-ms MILLISECONDS` for long jobs. Export accepts PNG, JPG, SVG, or PDF and creates a new output file. An existing path is preserved.

Codex and Claude can use the same registered script or image from `pitchdog_edit`. Run `pitchdog asset PATH` to register it and get its SHA-256. Send `{"op":"script","source":"SCRIPT_SHA","attachments":{"logo":"IMAGE_SHA"},"args":{}}`, or use `{"op":"imageFill","id":"NODE_ID","asset":"IMAGE_SHA"}`. The helper caches up to 64 MiB locally. A single attachment can be up to 6 MiB. A script can be up to 512 KiB, with up to 32 assets totaling 12 MiB per batch. A running panel caches up to 24 MiB of decoded assets. When an asset is evicted, registering its source file restores the same ID.

## Search across files

Use `pitchdog_find` to search up to six open files by default concurrently. Each result identifies the file and includes a total and a sample of matching layers. Pass `files` to choose exact connection IDs. An empty search result and a disconnected file are reported separately. The CLI accepts the same arguments.

```sh
~/.local/bin/pitchdog find '{"where":{"type":"TEXT","textContains":"launch"},"limit":3,"fields":["characters"]}'
```

Inside a command batch, use `query` with the same filters. `root` defaults to `$page`. Use `$selection` for the descendants of the single selected container in each file, or a specific node ID in a single file. The root itself is excluded. `type` and `name` match exactly. `nameContains` and `textContains` are case insensitive. All supplied filters must match. `offset` and `limit` page through results in layer order. Use `limit: 0` for counts only. Scans stop with an error above 20,000 visited layers. Use a smaller frame or slide to narrow the search.

## Preview, apply, inspect and revert

Use a single preview for repeated opacity, visibility, naming, solid fill color or text changes. For example, the following request previews recoloring rectangles named “Accent” within the selected frame.

```json
[{"op":"plan","root":"$selection","where":{"type":"RECTANGLE","name":"Accent"},"change":{"fillColor":"#476731"}}]
```

The response includes a preview ID, scope, exact match and change counts, and up to three sample changes. A preview makes zero writes. To examine every proposed difference, call `inspectPlan` with the ID, an `offset` and a `limit` of 1–100. Each difference includes the layer ID, its current name when available, and its original and proposed values. Use `history` to recover recent preview IDs, creation times and statuses. The same information is available in the panel under **Review bulk edits**, where you can apply or revert a specific edit.

Pass the returned ID to `apply`. Optionally supply `expectCount` to require an exact number of changed layers. When the scope and expected count are already known, a preview can be named with `as` and applied by alias in the same batch.

```json
[
  {"op":"plan","as":"markers","root":"$selection","where":{"type":"RECTANGLE","name":"Marker"},"change":{"opacity":0.5}},
  {"op":"apply","id":"@markers","expectCount":500}
]
```

The bridge checks the target set, original property values and parent IDs before writing. It reads each changed property back from Figma. A mismatch at preflight leaves the canvas untouched. If a native setter fails partway, the bridge attempts to restore all touched values and reports any layer it could not restore. Repeating a completed apply or revert on the same receipt returns its previous state.

Use `{"op":"revert","id":"PREVIEW_ID"}` or the panel’s **Revert** button for the most recent bulk edit. Revert checks all affected layers first. Another person’s change to the targeted property blocks the revert. Edits to unrelated properties are preserved. Eligible applied receipts persist for up to seven days, subject to the retention limits under v4 workflows. Figma’s standard Undo remains available subject to the editor’s undo history.

| Change | Supported targets |
| --- | --- |
| `{"opacity":0.5}` or `{"visible":false}` | Unbound layers supporting that property |
| `{"name":"Final"}` | Named layers. Text-layer reverts also restore automatic naming where applicable. |
| `{"fillColor":"#D4FA75"}` | Non-text shapes with one unstyled solid fill. The paint keeps its opacity and other attributes. |
| `{"replaceText":{"from":"Draft","to":"Final"}}` | Uniformly styled text. Replaces case-sensitive, nonempty, single-line literals and preserves the text’s styling. |

Bulk editing walks up to 1,000 matching descendants and skips children of component instances. The preview reports the number of skipped instance subtrees. An unsupported target or binding fails the preview before any edits. Queries can include instance children, or set `skipInstances: true` to use the bulk traversal. For a mixed-style text layer, use a range-aware edit in Figma. Existing single-node commands remain available for other native properties.

## Inspect a file

```json
[
  {"op":"context"},
  {"op":"children","id":"$page","offset":0,"limit":40,"fields":["x","y","width","height"]}
]
```

- `context` returns the file, editor, current page, available pages, and selection.
- `children` returns a paged list of immediate children and their total count. Use a child ID to drill down. The limit defaults to 100 and tops out at 1,000.
- `read` accepts `id` and optional `fields`. Set `childCount` to false to skip counting children. Fields include editable properties, position, size, absolute bounds, and transform. Mixed values appear as `{"mixed":true}`.
- `fonts` accepts a case-insensitive `family` filter and a `limit`.
- `slides` returns the deck in row order.

## Build a Design frame

```json
[
  {"op":"create","type":"FRAME","as":"card","props":{"name":"Intro card","width":480,"height":240,"fills":[{"type":"SOLID","color":{"r":0.06,"g":0.12,"b":0.11}}]}},
  {"op":"create","type":"TEXT","parent":"@card","as":"title","props":{"name":"Heading","fontName":{"family":"Inter","style":"Bold"},"fontSize":40,"characters":"Welcome","x":32,"y":28,"fills":[{"type":"SOLID","color":{"r":1,"g":1,"b":1}}]}},
  {"op":"select","ids":["@card"],"zoom":true}
]
```

## Add an editable slide

```json
[
  {"op":"create","type":"SLIDE","as":"intro","props":{"name":"Introduction"}},
  {"op":"create","type":"TEXT","parent":"@intro","props":{"name":"Title","characters":"What we learned","fontSize":76,"x":100,"y":120}},
  {"op":"focus","id":"@intro"}
]
```

Use an explicit slide ID as the parent for slide content. In grid view this is required. `create` accepts `SLIDE_ROW`. Existing slides can be moved with `move` plus a row ID and zero-based `index`. `transition` accepts a slide ID and a Figma slide-transition object.

## Create a slide variant from a template

Clone the source slide, then scope the copy edit to that clone. Use the original slide ID from `slides`. This example expects one uniformly styled text layer named “Title” containing “Draft”. The final command returns an image for visual review.

```json
[
  {"op":"clone","id":"SOURCE_SLIDE_ID","as":"variant","props":{"name":"Launch variant"}},
  {"op":"plan","as":"copy","root":"@variant","where":{"type":"TEXT","name":"Title"},"change":{"replaceText":{"from":"Draft","to":"Launch"}}},
  {"op":"apply","id":"@copy","expectCount":1},
  {"op":"export","id":"@variant","format":"PNG","scale":0.5}
]
```

If the target count differs, the clone still exists and the guarded copy change stops. The earlier command result identifies the clone for inspection.

## Other canvas commands

| Operation | Arguments |
| --- | --- |
| create | type, optional parent, index, props, as. Types include FRAME, RECTANGLE, ELLIPSE, LINE, POLYGON, STAR, TEXT, COMPONENT, SECTION, PAGE, SLIDE, SLIDE_ROW and VECTOR, subject to editor support. |
| update | id, props, optional expect |
| move | id, parent, optional index and expect |
| clone / instance | source id, optional parent, index, props and as. instance takes a component. |
| delete | layer id, optional expect |
| svg | svg markup, optional parent, index, props and as |
| imageFill | id, base64 image bytes, optional scaleMode |
| select | ids array and optional zoom |
| focus | page, slide or scene node id |
| export | id, optional format (PNG, JPG, SVG or PDF), raster scale up to 4. CLI returns base64 bytes. The local tool displays raster exports as images. |

Properties use Figma Plugin API values. Supported fields include names, positions, dimensions, rotation, fills, strokes, corners, effects, opacity, visibility, locking, constraints, auto layout and child sizing, typography, vector paths and polygon/star settings. Colors use channels between 0 and 1. The canvas loads fonts before editing text, including mixed-font text. Supply a font available in the file.

For a VPN that blocks local connections, paste the same JSON array into **Clipboard commands** in the target panel. Select **Run in this file** or press ⌘Enter (Ctrl+Enter also works) while editing the commands. The result appears in a separate field with **Copy result**. Your command draft stays available to edit and rerun while the panel is open. This path works with the bridge service stopped and before pairing.
