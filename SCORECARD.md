# What “100×” means for pitch.dog bridge

## Version 5.0

Version 5 is about the journey before and after an edit: pointing at the work, letting the agent see it, checking a deck, fixing what the check finds, and undoing from the canvas. Everything below passed against the production panel and canvas scripts with simulated editors (`node --test test/verify.mjs`, 46 tests). **None of it has run in a live Figma editor yet.** Run `node test/live-v5.mjs` in a scratch Design file before release; it checks text runs, variable binding, rendering, contrast and selection events natively and removes what it made.

| Designer or agent task | v4 | v5 | Evidence (simulated editors) |
| --- | --- | --- | --- |
| Tell the agent what to work on | Copy a target JSON into the chat | The agent reads the live selection. `$selection` works in any command. With one open file, no ID is needed. | Selection reaches the helper within one debounce. `$selection` refuses zero or several layers with a plain message. |
| Keep working after reopening the plugin | Old ID fails, and the new panel waited up to 32 s for its slot | The old ID resolves to the new connection. A silent panel is replaced after 5 s. | Reopen, stale replacement and ambiguous `name:` targets tested against a real helper process. |
| Let the agent look | Base64 text inside JSON | `pitchdog_view` returns image blocks, sized to a pixel budget | PNG export and size cap checked. Images leave the JSON as MCP image content. |
| Read the guide | One 21,384-byte document per call | A 1,642-byte topic index, then one topic of 2–4 KB | Measured from `COMMANDS.md`: **13× smaller** for the index, 5–9× for a topic. |
| QA a deck | Token and component rules | Adds font family, text style, minimum size, WCAG contrast and placeholder rules | A seeded slide produced the expected failure for each rule. Contrast over an image is counted as unverified instead of passed. |
| Fix colors after an audit | Manual | `fillToken` binds exact raw colors to a variable, with revert to the raw paint | Bound variable, preserved opacity and exact revert checked. |
| Edit copy with bold or italic inside | Refused | Each replaced run keeps its own style. A match across two styles is refused. | Mixed runs survived apply, a reopened panel and revert. |
| Hand off to engineering | Structure, layout and bindings | Adds fills, strokes, type, spacing, effects, component properties, and token and style names with code syntax | Styled fixture round-trip. |
| Undo without opening the panel | Panel only | A Figma toast with **Revert** after any agent bulk edit | The toast's revert restored every layer. |
| Pair a new file | Approve by file name, which another local page could copy | The helper picks a code the panel shows. Approval needs that code. | A second request gets a different code. An unknown code is refused. |

**Panel.** Rebuilt on the pitch.dog type system v13.1.1 roles and fonts, in light and dark themes. Every element ID and behaviour the tests use is unchanged. It was rendered in Chromium at 2× in connected, working, pairing, review, job history, disconnected and helper-down states (fonts load from the helper; the helper-down state falls back to system fonts). Figma's own iframe and its handling of fonts loaded from localhost are not covered by that render.

**Still open.** Installation is macOS only. Clipboard-mode edits bypass job history. Contrast ignores ancestor opacity and partial overlaps. Twelve unanswered pairing requests block new approvals until they expire; the 8-digit code still works.

## Version 4.0

On 11 December 2026, the count-only audit identified all 1,000 unbound solid fills in a live scratch Design frame. Two existing layer-query pages returned **258,116 bytes**. The audit reply returned **264 bytes**, a **977.7× reduction in serialized response data** for the same count. Both used the installed v4 transport. The baseline uses the typed layer query available in v3.1. A custom v3.1 script could also aggregate inside Figma. This measures response size for this specific workflow. It establishes neither a latency multiplier nor a speed comparison with another product.

Repeat with `node test/audit-benchmark.mjs CONNECTION_ID` in an editable scratch Design file. It creates 1,000 swatches, runs both approaches, checks the counts and removes its temporary frame. IDs and serialized sizes vary between runs. The isolated fixture independently measured 134,007 bytes versus 230 bytes for the same count.

| User task and benchmark | v4 implementation | Acceptance evidence |
| --- | --- | --- |
| Inspect an agent edit from history, as in Figwright | Bulk job → receipt → individual layer. Optional before/after thumbnails. Typed writes record their layer IDs. | Live Design returned both images and linked the job to its receipt. A native-script job is marked untracked. |
| Undo after another person edits the same file | Conflict checks, per-layer reversal and bounded receipts tied to the Figma file key | Live Design preserved a newer opacity of 0.75 while restoring two other layers to 1. A fresh simulated plugin VM recovered a six-day-old receipt, rejected another file key, and enforced seven-day expiry. The configured window grew from 15 minutes to seven days, **672× for eligible receipts** before eviction. |
| Verify tokens and components, as in Southleft and the deterministic CLI tools | Explicit rules for visible solid paint tokens, native component identity, property binding and resolved variable modes. Each rule counts missing matches. | Seeded violations included a look-alike, wrong main component, wrong mode and unbound spacing. Correct bindings passed. The 1,000-layer count was checked separately on a live canvas. |
| Hand an implementation to the next agent, as in Figma MCP and Figbridge | Paged handoff with stable IDs, hierarchy, text excerpts, layout, bindings and component identity. Private CLI snapshots and offline field diffs. | Real Design and Slides canvas reads. A 226-layer fixture crossed a page boundary and identified the exact renamed layer. |
| Ask a designer to point at the intended target, as in Clovis | Two-minute selection request with explicit confirmation or cancellation. The queue remains available while the designer chooses. | Fixture exercised empty selection, confirmation, another read while waiting and timeout. |
| Catch up on intervening canvas work, as in DESIGN:OS | Designer-enabled page feed with a cursor, 256-entry retention, gap reporting and no inferred author. | A 300-event fixture exposed the gap, returned the next cursor and rejected an old stream after a page switch. |
| Move between editors or agents | Design, Slides and native FigJam notes/shapes/connectors. One read-only inspection tool across explicitly chosen files. Version diagnostics for helper and panels. | Installed Design and Slides panels each answered over the VPN with a 5 ms check. Native Codex discovered six tools and queried the live canvas. Two independent stdio clients exercised the same inspection entry point. FigJam and six-file concurrency used simulated editors. |

### Release scope

The local bridge specializes in inspecting and supervising work inside open files. Figma’s hosted server also offers org library search, Code Connect mappings, comments, new files and branches, and live web capture. Those remain distinct integrations. HTML import and re-import, Git-backed token publishing, automatic code generation, pixel-difference heatmaps and attribution of human edits were evaluated and are outside v4. Snapshots compare the documented handoff fields. Visual receipts capture two PNGs for inspection. [Figma MCP tool reference](https://developers.figma.com/docs/figma-mcp-server/tools-and-prompts/) · [HTML import](https://html.to.design/docs/mcp-tab) · [Tokens Studio Git sync](https://docs.tokens.studio/token-storage/remote/sync-git-github)

The reference implementations informed workflow choices and acceptance tests. Competitor performance was not measured. [Figwright](https://github.com/awdr74100/figwright) · [Southleft](https://github.com/southleft/figma-console-mcp) · [Clovis](https://github.com/Clovis500c/figma-bridge) · [DESIGN:OS](https://github.com/jangtrinh/design-os-figma-plugin) · [Silships](https://github.com/silships/figma-cli) · [Figbridge](https://github.com/rudraptpsingh/figbridge)


The unit of work is a designer’s request, such as “change these 500 markers to half opacity and let me undo just that change.” The comparison uses the existing bridge’s batched commands. Command size, elapsed time, correctness and recovery are measured independently.

## v3.1 audit of the original bridge and the editing journey

| User journey | Acceptance target | Observed result |
| --- | --- | --- |
| Resume after a helper crash | At least 100× lower median wait to complete the first fresh job on an already-open, idle canvas against v2. | v2 took **65.164 s** in one baseline trial. v3.1 took **360.9 ms median**, **405.5 ms p95** and **412.4 ms maximum** across 100 abrupt restarts. Median ratio **181×**. |
| Reuse the same attachment | At least 100× fewer encoded attachment bytes for 200 uses in one open file. | A 128 KiB attachment produced **34,952,800** base64 bytes from the v2 client. v3.1 transferred **174,764** attachment bytes to the panel once. The script read the expected bytes on all 200 runs. Payload ratio **200×**. |
| Recover a running edit | One canvas mutation when the helper dies after dispatch, or the result acknowledgement gets lost. | The original caller recovered the clone result. Replaying the same request ID produced the same result. A second file continued editing during recovery. A delayed offer could not run after its replacement was acknowledged. |
| Manage parallel editing | Six panels can edit concurrently, five continue when one pauses, and a seventh receives a capacity error. | Six simulated panels across both editor types created native-model nodes in the correct files. Five completed reads while the sixth was paused. |
| Come back to an edit | See who requested it, find it after reopening the file, cancel waiting work and retrieve a completed result after restart. | Verified file-isolated search, pagination, cancellation in the panel, history after result expiry, and recovery of a 1.2-million-character detached result. |
| Set up or switch projects | Diagnose the connection, pin an exact target, attach a local file, and save an export directly. | The CLI project pin and script ran through the real client entry point. A live desktop Design file ran a UTF-8 script with an attachment, exported a PNG and confirmed a cancelled change had left the layer untouched. |

The restart test kills the isolated helper process with SIGKILL and times the interval through the first successful new command. v2 uses its stock simulated window and production 65-second settling setting. v3.1 uses the production HTML panel and canvas scripts with simulated editors. These figures measure helper recovery on this Mac. Launch-agent scheduling, arbitrary script execution speed, Figma rendering and recovery after powering down the entire machine were outside the measurement.

The attachment comparison counts the base64 field for the reused binary. It excludes the script, hashes, JSON envelopes and protocol overhead. v2 uses the original client serializer with a recording transport. v3.1 counts actual helper-to-panel asset fetches. Reopening a plugin or evicting its asset cache requires another transfer.

To reproduce, clone the original branch into a sibling directory. From the v3.1 checkout run:

```sh
git clone --branch legacy-v2 https://github.com/bomkino/figma-bridge.git ../bridge-v2-baseline
python3 test/legacy-baseline.py ../bridge-v2-baseline --restart
PITCHDOG_CRASH_TRIALS=100 node --test test/verify.mjs
```

## v3.0 canvas benchmarks

| Category | Acceptance criterion | Observed result |
| --- | --- | --- |
| Repetitive edits | Describe the same 500-layer edit with at least 100× less command JSON. | **161× smaller.** Five batches of 100 explicit updates used 27,120 bytes. A preview and guarded apply used 168 bytes in two calls. |
| Discovery | Answer a count-only question with at most 1% of the previous response bytes, with identical results. | **236× smaller.** Enumerating 501 descendants returned 25,745 bytes. In-editor filtering returned 109 bytes and correctly counted the ten matching rectangles. |
| Elapsed time | Preview, apply and verify 500 lightweight property changes in under 100 ms median in a warm, connected Design file. | **49.9 ms** for preview and guarded apply, including native property readback. The explicit five-batch update took **46.3 ms**. |
| Precision | Show the exact change count and let the agent inspect every proposed before/after value. A stale target invalidates the whole apply. | In live Design, a change to target 500 blocked the apply. The other 499 properties kept their original values. |
| Recovery | Restore the original values of all 500 targets. Preserve unrelated edits and reject a conflicting revert. | Verified all 500 opacity values after each revert. In a separate live test, a collaborator’s rename survived a text revert and a conflicting copy change blocked it. |
| Visual fidelity | Preserve the original type and paint settings during supported copy changes. | Live text replacement and reversal preserved the Inter Bold font, size, letter spacing and paint. Solid-color replacement and reversal also ran on 500 native shapes. |
| Collaboration | Search four files in one call, return separate results per file, and prevent duplicate execution within a live receipt. | Four simulated editor panels returned file-specific results. A disconnected file produced its own error. One hundred apply commands against one receipt produced one change and 99 repeat acknowledgments. |
| Agent access and VPN | Read the actual file from Codex with the tunnel active and pass Claude Code’s native connection check. | Codex discovered four tools, ran the new search and read the scratch Design file. Claude Code reported **Connected**. The internet route used the VPN tunnel and the bridge route used loopback. |
| Editor coverage | Exercise the shared workflow in Design and Slides, then confirm native behavior in each editor. | Design passed live. Slides search, text replacement, scoped editing and revert passed with the real plugin scripts running against a simulated Slides API. Native Slides verification remains open. |

## How the live numbers were measured

The benchmark created a temporary frame containing 500 rectangles in a scratch Design file. The baseline already knew every target ID. Each path changed the same property from 1 to 0.5. An independent read verified every value and verified restoration to 1 between trials. The runner alternated execution order, discarded one warm-up per path and reported the median of five measured runs per path.

Bytes are the UTF-8 lengths of compact JSON command arrays or responses. They exclude transport envelopes, model tokens and guide text. The 161× and 236× ratios describe the measured data reductions. The wall-clock timings include bridge dispatch and the Figma reply. Independent test verification and cleanup were outside those timings.

The discovery check used the same frame after adding a text heading and renaming ten rectangles. Both methods counted the same ten matches. The benchmark removed its temporary frame and verified the frame ID no longer existed.

## Repeat the checks

From this folder, run `node --test test/verify.mjs` for the isolated integration suite. It uses actual panel and canvas code with simulated editors and temporary bridge state.

To benchmark live, connect an editable scratch **Design** file and obtain its ID with `~/.local/bin/pitchdog files`. Run `node test/benchmark.mjs FILE_ID` in this folder. This creates, edits, verifies and removes a temporary frame in that file. Layer IDs and timings will vary. Run `~/.local/bin/pitchdog check` for a read-only check of every connected canvas.
