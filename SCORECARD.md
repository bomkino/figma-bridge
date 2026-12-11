# What “100×” means for pitch.dog bridge

The unit of work is a designer’s request, such as “change these 500 markers to half opacity and let me undo just that change.” The comparison uses the existing bridge’s batched commands. Command size, elapsed time, correctness and recovery are measured independently.

## Acceptance criteria and results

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
