# pitch.dog bridge

Edit Figma Design files, Slides decks and FigJam boards from Codex, Claude, or a local CLI on macOS. Open the bridge in up to six files at once. Each file gets its own queue, so agents can work in parallel across files. The plugin talks directly to the Figma Plugin API. Agent clients connect through a local stdio adapter or the CLI.

## Release 4.0

Select a frame and ask Codex or Claude to **audit its color tokens**, **verify its component instances**, or **prepare a handoff for engineering**. Bulk jobs link to exact layer differences, optional before-and-after images, and per-layer reversal. You can reopen a file and recover eligible receipts for up to seven days. [v4 workflows and examples](COMMANDS.md#v4-workflows) · [Release audit and measurements](SCORECARD.md#version-40)

To upgrade v3.1, update the checkout at the path you originally imported, run `./Install.command`, then close and rerun the bridge in each open Figma file. Start a fresh agent session to load the new inspection tool. Existing pairing and project pins carry forward. If you use the older v2 Python helper, install v4 in a separate folder to keep the generated v2 device secret private.

## Install on macOS

You'll need Figma Desktop, Python 3, and Node.js 20 or newer. Keep this checkout somewhere permanent because Figma remembers the manifest path.

1. Clone this repository or download and extract the source. In its folder, run `./Install.command`. The installer starts a per-user launch agent, installs `~/.local/bin/pitchdog`, and registers the bridge with the Codex and Claude clients it finds.
2. Open a file in Figma Desktop. Choose **Plugins → Development → Import plugin from manifest** and select [plugin/manifest.json](plugin/manifest.json).
3. Run **Plugins → Development → pitch.dog bridge**. Double-click **Pair Figma.command** in the checkout, then type the eight digits into **Pair this Mac** in the panel. Figma remembers the pairing for later files.
4. Leave the panel open and select **Test connection**. A successful check shows the round trip through the service to the canvas. Start a new Codex or Claude Code session, or restart Claude Desktop, to load the registered tools.

## Your first edit

Select a frame or slide, click **Copy target**, and paste it into your agent chat with a request like this:

> Find the text layers in this selection containing “Draft”. Preview replacing “Draft” with “Final”.

Open **Review bulk edits** in Figma to see the affected layers and their before-and-after values. Apply the preview there or ask the agent to apply it. You can revert a specific bulk edit while its receipt is still available. If a targeted value changed in the meantime, the bridge reports the conflict. Unapplied previews last 15 minutes. Eligible applied receipts use a seven-day window with local size and count limits.

Open the plugin in a second file to work across documents. For example, ask your agent to find all headings containing “Launch” across the connected files. Both clients can call the same six tools, `pitchdog_files`, `pitchdog_find`, `pitchdog_inspect`, `pitchdog_edit`, `pitchdog_jobs`, and `pitchdog_guide`. [Command reference and examples](COMMANDS.md)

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

The integration suite starts an isolated local service and runs the production plugin scripts against simulated Design and Slides editors. It covers pairing, four concurrent files, queued writes, conflict detection, retry behavior, and clipboard editing. The benchmark guide documents a live Design run and identifies which Slides checks used a simulator. [Benchmarks and methodology](SCORECARD.md)

## Jobs and history

Pause one file from its panel while the other five continue. Open **Job history** to see who requested an edit, what it did, when it ran, and how it ended. Search by agent or task, cancel queued work, or copy a job ID for your agent. The timeline keeps up to seven days of activity, and exact results are available for 15 minutes. Select **Review edit** in a bulk job to open its receipt and revert individual layers.

For a long edit, ask Codex or Claude to submit it as a detached job and give it a short task title. You can close the chat and retrieve the result later. If you get stuck connecting, run `~/.local/bin/pitchdog doctor` or ask an agent to diagnose the connection. It identifies pairing, paused files, outdated panels and canvases that did not answer.

## What changed from v2

| Workflow | v2 Python bridge | v3.1 bridge |
| --- | --- | --- |
| Recovery | Heartbeats recover running jobs. New work waits for a global settling period after a helper crash. | The helper records which file owns each dispatched job. Other open files can immediately accept new work. A lost result acknowledgement is retryable. |
| Sharing a file | Per-file pause, chat name and elapsed time. | Per-file pause, named jobs, cancellation before execution, searchable history, and a panel for reviewing or reverting guarded bulk edits. |
| Scripts and assets | Native scripts, named local attachments, file URLs and project targeting. Attachments accompany every submission. | Native scripts, named attachments cached by content, Figma URL and branch-key targeting, project pins, and one-command export. |
| Client support | Python CLI and scripting. | Codex and Claude tools, macOS CLI, Design and Slides, and an offline clipboard workflow for typed commands. |

Existing Python integrations can continue to use the [v2 branch](https://github.com/bomkino/figma-bridge/tree/legacy-v2). For v3.1 script examples, job commands and exact retention limits, see the [command guide](COMMANDS.md). The [performance audit](SCORECARD.md) includes the recovery and attachment comparisons.

## License

The project is dedicated to the public domain under **CC0 1.0 Universal**, including the project authors’ work in the original v2 bridge. You can copy, change, and redistribute it, including commercially. [License text](LICENSE) · [Creative Commons summary](https://creativecommons.org/publicdomain/zero/1.0/)
