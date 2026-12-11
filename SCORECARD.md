# What “100×” means for pitch.dog bridge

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
