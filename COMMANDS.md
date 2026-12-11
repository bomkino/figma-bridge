# Editing through pitch.dog bridge

Run `pitchdog files` or call `pitchdog_files` and match the file name and editor. Click the short ID in the panel to copy the full connection ID. The file list includes the last verified canvas round trip, page and timestamp. Use `pitchdog check` or call `pitchdog_files` with `{"verify":true}` for a fresh read from every connected file. Always send the full ID. A reopened panel receives a new ID. Use `pitchdog run FILE_ID @batch.json`, pipe JSON to `pitchdog run FILE_ID -`, or call `pitchdog_edit` with `file` and `commands`. On this Mac the CLI is at `~/.local/bin/pitchdog`.

Each request contains 1–100 commands. Independent files execute concurrently. Batches in the same file execute in arrival order. The panel accepts up to 16 waiting batches per file. The deadline is 60 seconds including queue time. Use short batches on large files. Disconnecting after dispatch can leave an edit applied. Inspect the affected file after an uncertain result.

Assign a node result an `as` name, then refer to it using `@name` in the same batch. `$page` means the active page. Every result includes `ok` and `results`. Failed batches stop on the first error and normally report its zero-based `failedIndex`. Earlier edits and some properties of the failing update can already be applied. The plugin marks each modifying batch as one Figma undo step when edits reach the canvas.

For edits based on an earlier read, use `expect` on an update, move, or delete. For example, `{"op":"update","id":"1:2","expect":{"name":"Draft"},"props":{"name":"Final"}}` fails if someone has renamed the layer. To retry an identical request, supply a unique `requestId` to the tool or as the last CLI argument. The running service retains up to 256 recent receipts for five minutes within a 24 MiB cache. Large results keep a compact receipt. After a restart or cache expiry, inspect the file before resubmitting.

## Search across files

Use `pitchdog_find` to search up to four open files concurrently. Each result identifies the file and includes a total and a sample of matching layers. Pass `files` to choose exact connection IDs. An empty search result and a disconnected file are reported separately. The CLI accepts the same arguments.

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

Use `{"op":"revert","id":"PREVIEW_ID"}` or the panel’s **Revert** button for the most recent bulk edit. Revert checks all affected layers first. Another person’s change to the targeted property blocks the revert. Edits to unrelated properties are preserved. This targeted reversal is available while the receipt remains in the running panel. Each file holds up to 16 receipts, with a 15-minute lifetime after preview or successful apply/revert. A panel reload clears its receipts. Figma’s standard Undo remains available subject to the editor’s undo history.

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
