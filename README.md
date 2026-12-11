# pitch.dog bridge

Edit Figma Design files, Slides decks and FigJam boards from Codex, Claude, or a local CLI on macOS. Open the bridge in up to 32 files at once. Each file gets its own queue, so agents can work in parallel across files. The plugin talks directly to the Figma Plugin API. Agent clients connect through a local stdio adapter or the CLI.

## Release 7.1

**Switch a deck in one action.** Open **Slide tools** to check how many attached posters are showing. Choose **Show stills** for review or **Show videos** before presenting. The bridge skips hidden and locked branches, instances, and incomplete pairs. It preserves unrelated fills and reports playback settings that Figma cannot verify. Poster switching remains independent of play and pause.

**Keep the slide count unchanged.** Select objects on a slide and choose **Use selected objects**, or send an ordered list through `revealGuide`. The panel selects each real layer in turn. Set its entrance in Figma’s **Animate → Object animations** sidebar. The existing `build` command still creates staged copies when you explicitly want that approach.

**Also fixed** slide focus from grid view. File tools now explain how to change access and move the current file to trash from its title menu. The bridge leaves sharing and trash decisions in Figma.

**Update** with `git pull` and `./Install.command`. Close and reopen the plugin in each file and start a fresh Codex or Claude chat.

[Deck tools guide](COMMANDS.md#deck-tools) · [GitHub release](https://github.com/bomkino/figma-bridge/releases/tag/v7.1.0)

## Release 7.0

**32 simultaneous files and 100 placements per call.** Use `pitchdog_media` with `items` to place or swap a batch in one undo step. Files stream to the panel one at a time. Still WebP, transparent images and hardlinked local files work without a separate conversion step. New unpositioned frames arrange themselves in a grid.

**Review every slide.** Find layers by position with `locate`, save a named version before edits with `version`, and get a local PNG proof for each affected slide. The panel has a live mini view, a GitHub version link, file tools and a poster picker.

**What Figma controls.** Swaps capture playback settings before replacing a fill and report what the editor confirms. Check `playback.applied` before presenting. Posters switch between video and still on the same layer. They do not automatically follow pause. Optional builds create extra slides with Smart Animate. Sharing permissions and moving files to trash still require Figma.

**Upgrade** with `git pull` and `./Install.command`, then reopen the bridge in each file. Start a fresh Codex or Claude conversation to load the new tool options. Video placement requires a paid Figma plan.

[Batch examples](COMMANDS.md#production-batches) · [Slide workflows and limits](COMMANDS.md#slide-production) · [GitHub release](https://github.com/bomkino/figma-bridge/releases/tag/v7.0.0)

## Release 6.0

**Motion media in one call.** `pitchdog_media` takes a local MP4, MOV, WebM or GIF and places it into a frame, a shape, a slide, or a new frame sized to the clip. The media is framed and stretches with its frame, and it requests autoplay, looping and mute where supported. Placing again into the same layer swaps it in place. The same call changes fit, focus, crop, filters, playback and click-to-play. The panel has a **Place video or GIF** picker that also takes a dropped file. Files up to 100 MB stream to Figma as raw bytes. [Motion media guide](COMMANDS.md#motion-media)

To upgrade, update the checkout, run `./Install.command`, then reopen the plugin in each open file. Start a fresh agent session to load `pitchdog_media`. Placing video needs a paid Figma plan.

## Release 5.0

Select something in Figma and ask your agent about it. The agent knows which file is open and what you selected, and it can look at it. [v5 command guide](COMMANDS.md) · [Release audit](SCORECARD.md#version-50)

- **Point, then ask.** The panel shows your selection and agents read it live. `$selection` works in any command. With one file open, no ID is needed. Short IDs such as `#3f2a91c0`, `name:` and `key:` targets resolve, and a reopened panel keeps the old ID working.
- **The agent can see.** `pitchdog_view` renders the selection, or up to four layers, as images the model reads directly.
- **Deck QA in one call.** Audits check font families, text styles, minimum size, WCAG contrast against the real backdrop, and leftover placeholder copy. Each audit reports what it could not verify, such as text over an image.
- **Fix, not just find.** Bulk edits bind raw colors to tokens (`fillToken`) and change font size, stroke color and corner radius. Copy edits keep bold, italic and links inside the changed text.
- **Handoff with the style.** Fills, strokes, type, spacing, effects, component properties, and token and style names with their CSS code syntax.
- **Undo from the canvas.** When an agent applies a bulk edit, Figma shows a toast with a **Revert** button.
- **Pairing by code.** The panel shows a six-character code. Approve it on this Mac with `pitchdog approve CODE`. A page that only knows the file's name can no longer get approved.
- **Prompts.** MCP prompts for an audit, deck QA, a handoff, color fixes and a critique. Claude Code lists them as slash commands.
- **A panel in the studio's own type.** PD Body and PD Eyebrow from the pitch.dog type system v13.1.1, light and dark, with motion that respects reduced-motion settings.

To upgrade from 4.0, update the checkout, run `./Install.command`, then close and reopen the plugin in each open file. Start a fresh agent session to load `pitchdog_view` and the prompts. Pairing and project pins carry forward.

## Install on macOS

You'll need Figma Desktop, Python 3, and Node.js 20 or newer. Keep this checkout somewhere permanent because Figma remembers the manifest path.

1. Clone this repository or download and extract the source. In its folder, run `./Install.command`. The installer starts a per-user launch agent, installs `~/.local/bin/pitchdog`, and registers the bridge with the Codex and Claude clients it finds.
2. Open a file in Figma Desktop. Choose **Plugins → Development → Import plugin from manifest** and select [plugin/manifest.json](plugin/manifest.json).
3. Run **Plugins → Development → pitch.dog bridge**. The panel shows a code such as `K7Q-4MX`. Run `~/.local/bin/pitchdog approve K7Q-4MX`, or select **Copy command** and paste it into Terminal. You can also double-click **Pair Figma.command** and type its eight digits into the panel. Figma remembers the pairing for later files.
4. Leave the panel open and select **Test connection**. A successful check shows the round trip through the service to the canvas. Start a new Codex or Claude Code session, or restart Claude Desktop, to load the registered tools.

## Your first edit

Select a frame or slide and ask your agent:

> Look at my selection. Find the text containing “Draft” and preview replacing it with “Final”.

The agent reads your selection from the bridge. With several files open, name the file or click **Copy target** and paste it into the chat.

Open **Review bulk edits** in Figma to see the affected layers and their before-and-after values. Apply the preview there or ask the agent to apply it. You can revert a specific bulk edit while its receipt is still available. If a targeted value changed in the meantime, the bridge reports the conflict. Unapplied previews last 15 minutes. Eligible applied receipts use a seven-day window with local size and count limits.

Open the plugin in a second file to work across documents. For example, ask your agent to find all headings containing “Launch” across the connected files. Both clients can call the same seven tools: `pitchdog_files`, `pitchdog_find`, `pitchdog_inspect`, `pitchdog_view`, `pitchdog_edit`, `pitchdog_jobs` and `pitchdog_guide`. [Command reference and examples](COMMANDS.md)

## Local connections and VPNs

Agents reach the service over a private Unix socket. Figma connects to `http://localhost:47831`. A VPN that permits loopback traffic can stay on. Run the following command to verify each connected file from outside Figma:

```sh
~/.local/bin/pitchdog check
```

If a VPN policy blocks local connections, open **Clipboard commands** in the target file, paste a command array, and press ⌘Enter. This runs the commands directly in Figma. The result appears separately, and your draft stays available to edit or rerun. To end a live session, close the panel or select **Disconnect**.

## Development and tests

The source runs directly from the checkout and uses Node.js built-ins. The Figma plugin lives in [plugin](plugin), the local service and agent clients in [bridge](bridge), and the integration suite in [test](test).

```sh
node --test test/verify.mjs
```

The integration suite starts an isolated local service and runs the production plugin scripts against simulated Design and Slides editors. It covers pairing, 32 concurrent files, queued writes, conflict detection, retry behavior, clipboard editing, and every v5 feature against a richer simulated canvas. `node test/live-v5.mjs` checks v5 in a real scratch Design file and removes what it made. The benchmark guide documents a live Design run and identifies which Slides checks used a simulator. [Benchmarks and methodology](SCORECARD.md)

## Jobs and history

Pause one file from its panel while the other files continue. Open **Job history** to see who requested an edit, what it did, when it ran, and how it ended. Search by agent or task, cancel queued work, or copy a job ID for your agent. The timeline keeps up to seven days of activity, and exact results are available for 15 minutes. Select **Review edit** in a bulk job to open its receipt and revert individual layers.

For a long edit, ask Codex or Claude to submit it as a detached job and give it a short task title. You can close the chat and retrieve the result later. If you get stuck connecting, run `~/.local/bin/pitchdog doctor` or ask an agent to diagnose the connection. It identifies pairing, paused files, outdated panels and canvases that did not answer.

## What changed from v2

| Workflow | v2 Python bridge | v3.1 bridge |
| --- | --- | --- |
| Recovery | Heartbeats recover running jobs. New work waits for a global settling period after a helper crash. | The helper records which file owns each dispatched job. Other open files can immediately accept new work. A lost result acknowledgement is retryable. |
| Sharing a file | Per-file pause, chat name and elapsed time. | Per-file pause, named jobs, cancellation before execution, searchable history, and a panel for reviewing or reverting guarded bulk edits. |
| Scripts and assets | Native scripts, named local attachments, file URLs and project targeting. Attachments accompany every submission. | Native scripts, named attachments cached by content, Figma URL and branch-key targeting, project pins, and one-command export. |
| Client support | Python CLI and scripting. | Codex and Claude tools, macOS CLI, Design and Slides, and an offline clipboard workflow for typed commands. |

Existing Python integrations can continue to use the [v2 branch](https://github.com/bomkino/figma-bridge/tree/legacy-v2). For v3.1 script examples, job commands and exact retention limits, see the [command guide](COMMANDS.md). The [performance audit](SCORECARD.md) includes the recovery and attachment comparisons.

## Panel type

The panel uses PD Body and PD Eyebrow from [the pitch.dog type system](https://github.com/bomkino/pitchdog-type-system) at v13.1.1 (commit `318e6ff`). The role stylesheet in [plugin/ui.html](plugin/ui.html) is `dist/pitchdog-ui.css` from that commit, unchanged. The helper serves the two font files unchanged from [bridge/fonts](bridge/fonts), and the tests check their hashes. Without the helper, the panel falls back to system fonts. The font files are CC0.

## License

The project is dedicated to the public domain under **CC0 1.0 Universal**, including the project authors’ work in the original v2 bridge. You can copy, change, and redistribute it, including commercially. [License text](LICENSE) · [Creative Commons summary](https://creativecommons.org/publicdomain/zero/1.0/)

One exception: the type-system role stylesheet, `bridge/fonts/pitchdog-ui.css` and its copy inside `plugin/ui.html`, is pitch.dog's all-rights-reserved material and is not covered by this dedication. The two font files beside it are CC0 under their own [font licence](bridge/fonts/FONT-LICENSE.md).
