# pitch.dog bridge

Edit Figma Design files and Slides decks from Codex, Claude, or a local CLI on macOS. Open the bridge in up to four files at once. Each file gets its own queue, so agents can work in parallel across files. The plugin talks directly to the Figma Plugin API. Agent clients connect through a local stdio adapter or the CLI.

This is the v3 release. If you already use the v2 Python helper, install v3 in a fresh folder. The old helper generates a private `plugin/` folder containing a device secret. Keeping the checkouts separate lets existing scripts continue using v2.

## Install on macOS

You'll need Figma Desktop, Python 3, and Node.js 20 or newer. Keep this checkout somewhere permanent because Figma remembers the manifest path.

1. Clone this repository or download and extract the source. In its folder, run `./Install.command`. The installer starts a per-user launch agent, installs `~/.local/bin/pitchdog`, and registers the bridge with the Codex and Claude clients it finds.
2. Open a file in Figma Desktop. Choose **Plugins → Development → Import plugin from manifest** and select [plugin/manifest.json](plugin/manifest.json).
3. Run **Plugins → Development → pitch.dog bridge**. Double-click **Pair Figma.command** in the checkout, then type the eight digits into **Pair this Mac** in the panel. Figma remembers the pairing for later files.
4. Leave the panel open and select **Test connection**. A successful check shows the round trip through the service to the canvas. Start a new Codex or Claude Code session, or restart Claude Desktop, to load the registered tools.

## Your first edit

Select a frame or slide, click **Copy target**, and paste it into your agent chat with a request like this:

> Find the text layers in this selection containing “Draft”. Preview replacing “Draft” with “Final”.

Open **Review bulk edits** in Figma to see the affected layers and their before-and-after values. Apply the preview there or ask the agent to apply it. You can revert a specific bulk edit while its receipt is still available. If a targeted value changed in the meantime, the bridge reports the conflict. Each running panel holds up to 16 receipts, each valid for 15 minutes after preview, application, or reversal.

Open the plugin in a second file to work across documents. For example, ask your agent to find all headings containing “Launch” across the connected files. Both clients can call the same four tools, `pitchdog_files`, `pitchdog_find`, `pitchdog_edit`, and `pitchdog_guide`. [Command reference and examples](COMMANDS.md)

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

## What changed from v2

| Workflow | v2 Python bridge | v3 bridge |
| --- | --- | --- |
| Long-running jobs | A job reports heartbeats. A running plugin can reconnect after a helper crash and deliver its result to a waiting client. | A batch has a bounded lifetime. After an uncertain result, inspect the canvas before retrying. |
| Sharing a file between agents | The panel can pause one file, show which chat is working and display elapsed time. | The panel can copy the exact selection, test the connection, show proposed changes, and revert a selected bulk edit. |
| Existing scripts and assets | Run custom Plugin API scripts, attach local files by name, and address files by Figma URL or key. | Codex and Claude share a built-in command set for Design and Slides, including guarded edits, search, image fills, and export. |

The [original v2 source and usage guide](https://github.com/bomkino/figma-bridge/tree/legacy-v2) remain available for existing scripts. Historical v2 commands and file keys belong to that version. For each v3 session, copy a target from the panel or call `pitchdog_files` to get the active connection ID.

## License

The project is dedicated to the public domain under **CC0 1.0 Universal**, including the project authors’ work in the original v2 bridge. You can copy, change, and redistribute it, including commercially. [License text](LICENSE) · [Creative Commons summary](https://creativecommons.org/publicdomain/zero/1.0/)
