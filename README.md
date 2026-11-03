# pitch.dog Figma Bridge

Lets Claude chats run Figma plugin-API scripts in your open Figma files, without Figma's MCP rate limits. One helper on this Mac, one plugin, and any number of chats and files at the same time.

Version 2.0.0, 3 November 2026. It replaced the per-project bridges that earlier projects each ran on port 38711; "Moving a project over" covers any copy still in use.

## Set it up once (Kay)

1. Start the helper once, so it writes the plugin folder: `python3 ~/Projects/figma-bridge/figrun.py --start`.
2. In the Figma desktop app: **Plugins → Development → Import plugin from manifest…**, then pick `~/Projects/figma-bridge/plugin/manifest.json`.
3. In every file Claude should work in: **Plugins → Development → pitch.dog Figma Bridge**. Keep its small window open; it can sit behind other windows. After Figma restarts, open it again in each file. **⌥⌘P** reruns the last plugin you used, but only if that was the bridge.

Figma runs one plugin per file at a time, so running another plugin in that file closes the bridge there. Reopen it afterwards; the chats are told the file isn't open in the meantime.

The window shows the file's name, what it's doing ("Running a job from Acme deck · 12 s"), the last job, and a **Pause** button. Pause holds jobs for that file at once. Jobs that are already queued wait 30 seconds, then fail with a note telling their chat you paused it.

You don't need to keep a terminal open. The first chat that sends a job starts the helper if it isn't running.

## For chats

```bash
python3 ~/Projects/figma-bridge/figrun.py --status
```
```bash
python3 ~/Projects/figma-bridge/figrun.py --file "[Acme] Pitch Deck v1.0" --as "Acme deck" script.js
```

- **Name the file, exactly as Figma shows it.** You can use `--key URL` instead (or as well), with the file's Figma link. The key wins when the file has been renamed. To avoid repeating it, put `{"file": "…", "key": "…", "client": "…"}` in `.figma-bridge.json` at the project's root; figrun finds it from any folder below. A job with no target never runs.
- **`--as` names your chat.** The name shows in the Figma window and in `--status`, so Kay can tell who is doing what.
- **Check `--status` first.** It lists the open files, what each one is running and for how long (a stuck job is flagged), the queue, and recent jobs with their errors.
- **Write scripts like `use_figma` scripts.** They use top-level `await` and `return` plain data. Use the async APIs (`getNodeByIdAsync`, `loadFontAsync`, `setCurrentPageAsync`). Never call `figma.closePlugin()`: it closes the bridge window in Kay's file.
- **Send a local file with `--attach NAME=PATH`.** In the script, `bridge.file(NAME)` gives its bytes and `bridge.image(NAME)` gives a Figma Image ready for an `IMAGE` paint. `figimg.py` wraps the common case of putting a picture into a node.
- **To get images back,** return `{pngs: {"/abs/path.png": figma.base64Encode(bytes)}}`. They are written only under the working folder, an `--into DIR`, or the file a `--shot NODE_ID out.png [WIDTH]` names. Any other path is listed under `refused`.
- **Output is always one JSON object.** Results over 30,000 characters are saved to a file, and the printed object gives its path (`saved`). `--out FILE` saves it anywhere.
- **Exit status:**
  - 0: the script ran and returned.
  - 1: it ran and threw. The file may hold part of its work.
  - 2: it did not run, or the bridge can't tell. When the error says "may or may not have run", look at the file before sending it again.
- **Timeouts.** `--timeout` (default 600 s) is how long a script may run. A running job can't be stopped, so split long work into several jobs. `--wait-open` (default 30 s) is how long a job waits for its file to open the plugin.
- **From Python:** `sys.path.insert(0, os.path.expanduser('~/Projects/figma-bridge')); from figrun import call; call(code, file="…", client="…")`. It returns `{'ok': True, 'result': …}` or `{'ok': False, 'error': …}`, plus `job` and `state`.
- **Two chats on one file:** their jobs take turns, one whole job at a time. Each job runs without interruption, but another chat's job can land between two of yours.

## How it behaves

- **Right file only.** A job goes only to a window whose file matches it: by key when both have one, otherwise by exact name. The plugin checks again before it runs anything. If two open files could both be the target (same name, different files), jobs that name it are refused; target by key instead.
- **Files in parallel, one job at a time per file.** Each file runs its jobs one at a time, oldest first.
- **At most once.** A window must acknowledge a job before running it. A job it doesn't acknowledge within 15 s goes back to the queue, and if the late window acknowledges afterwards, it's told not to run it.
- **Nothing runs late.** A queued job fails if its file isn't open (or stays paused) for 30 s. It also expires if its chat stops asking for 60 s, so a chat that dies leaves nothing behind.
- **No silent hangs.** Every wait has a deadline.
  - While running, a window sends a heartbeat every 5 s. It comes from a small Worker, so a hidden tab should keep pace; where Figma slows it, it drops to once a minute.
  - A window that stays quiet for 2 minutes mid-job fails that job with "may have partly run". A job past its timeout fails the same way.
  - Either way, the window shows as **stuck** in `--status` while its script is still going. If the window starts beating again, its file is held again, so nothing else runs there until the script ends.
- **Closing the plugin.** Closing the plugin mid-job fails that job at once with "may have partly run". A reopened window takes over straight away.
- **Lost answers.** A window that never heard "go" for a job says so on its next poll, and the job goes back in line. A window that couldn't hand a result over sends it with its next poll.
- **Restarts.** If the helper restarts, plugin windows reconnect on their own.
  - A job still running in Figma is picked back up at that window's next heartbeat. A chat still waiting gets the real result, and the file stays busy until the job ends.
  - After a crash the helper waits 65 s before handing out new jobs, so windows in hidden tabs (one beat a minute) can check in first. After a clean stop there's no wait.
  - Jobs that were only queued are lost. Their chats are told "may or may not have run" after 75 s.
  - Nothing is ever re-sent automatically.

## Security

- The helper listens on 127.0.0.1 only, and refuses any request whose Host isn't localhost, which blocks DNS rebinding.
- Queuing jobs, reading results and `--status` need the token in `state/token` (mode 600). They also refuse any request a web page makes.
- The plugin routes need the plugin secret that start-up writes into `plugin/ui.html`, and they accept only Figma's sandboxed window (Origin `null`) or no Origin. The secret goes in the query string and is checked before any body is read. A web page can't pose as a Figma window.
- A result is accepted once, and only from the window running that job.
- `state/bridge.log` records who ran a job, in which file, when, and how long it took. It never records code, attachments, results or script errors.
- Anything running as you on this Mac can read the token and the plugin folder, as with the old bridges. Don't put secrets in scripts.

## Limits

- **The plugin has to be open in each file,** and it stops when Figma quits or the Mac sleeps. Queued jobs then fail after 30 s and say so; the chat can retry once the plugin is back.
- **File keys** come from `figma.fileKey`, which needs `enablePrivatePluginApi` in the manifest. It works for this development plugin (checked on 3 November 2026). If Figma ever refuses to import the manifest because of it, delete that line from `plugin-src/manifest.json` and restart the helper. Routing then uses names only, which is still safe; duplicate names are refused.
- **Renaming a file:** its window reports the new name within about 20 s, so a job sent right after a rename may wait that long.
- **A script's return value travels as JSON.** Functions, nodes and the like are dropped, so return plain data (ids, names, numbers). The limit is 30 million characters, about 22 MB of images; over that, the job comes back as an error saying so. Export big batches over several jobs.
- **What has been tested** (3 November 2026):
  - In the Figma desktop app, in a client deck file:
    - Figma imported the manifest and gave the plugin the file key.
    - Jobs found the file by name, by key and by link, and a job for a file that isn't open failed at once.
    - Reading the file, a script error, a 12 s job with heartbeats, and short jobs followed by idle time all behaved as described here.
    - Two bugs turned up there and were fixed. Script errors had lost their message line, because Figma's `e.stack` leaves it out. A stray heartbeat timer after short jobs could also mark an idle window stuck.
  - The plugin's own code (`ui.html` and `code.js`) in a browser harness that stands in for Figma: jobs, errors, attachments, Pause, renames, closing, and a helper crash mid-job.
  - The helper and figrun: 83 checks against fake windows, under Python 3.9 and 3.15.
  - Two independent reviews. Each bug they found was reproduced with a script, fixed, and then turned into a test.
  - A randomized soak: about 600 jobs with misbehaving windows and a crash, checked against what actually ran.

  Pause, a helper crash mid-job and two files open at once have been tested in the harness only, not yet in Figma.

## Files

| File | What it is |
|---|---|
| `server.py` | The helper. Endpoints: `/enqueue`, `/result`, `/status`, `/cancel` and `/stop` for chats (token), and `/plugin/*` for the plugin window (secret). |
| `figrun.py` | The client: the command line above, and `call()` for Python. |
| `figimg.py` | Puts a local image into a node: `figimg.py --file "…" NODE_ID img.png [--mode FILL\|FIT\|CROP] [--cx --cy --zoom] [--name] [--resize-to-image W]`. |
| `plugin-src/` | The plugin's source. The helper writes `plugin/` from it at start-up, with the port, version and secret filled in. Edit here, never in `plugin/`. |
| `plugin/` | What Figma imports. Generated; private (it holds the secret). |
| `state/` | Token, plugin secret, lock, `bridge.log`, and `helper.out`. Private. |
| `tests/test_bridge.py` | `python3 tests/test_bridge.py`: 83 checks against fake windows, using a temporary helper (about 45 s). |
| `tests/soak_bridge.py` | `python3 tests/soak_bridge.py [SECONDS]`: misbehaving windows, busy chats and a helper crash. Every promise is checked against what the fake windows actually ran. |
| `tests/harness.html` | Stands in for Figma to test the real `code.js` and `ui.html` in a browser. Instructions are inside. |

The source lives in the private repo `bomkino/figma-bridge`, cloned at `~/Projects/figma-bridge`. `state/` and `plugin/` hold the token and secret, so git ignores them; the helper re-creates both on start-up.

Settings, as environment variables (rarely needed): `FIGMA_BRIDGE_PORT` (default 38700), `FIGMA_BRIDGE_HOME` (where `state/` and `plugin/` live), `FIGMA_BRIDGE_NO_AUTOSTART=1`, and `FIGMA_BRIDGE_PLUGIN_ORIGINS`.

## Moving a project over

1. **Kay:** open "pitch.dog Figma Bridge" in the project's file. The old plugin can stay open too, since it talks to the old port.
2. **The project's chat:**
   - Add `.figma-bridge.json` at the project root, with the file's exact name and key.
   - Call `~/Projects/figma-bridge/figrun.py` instead of the project's own copy.
   - Python scripts that did `from figrun import call` should put `~/Projects/figma-bridge` first on `sys.path`. `call(code)` then picks the file up from `.figma-bridge.json`.
3. When nothing uses the old helper on 38711 any more, stop it and close the old plugin.

Commands:
- `figrun.py --start`
- `--stop` (refuses while jobs are queued or running; `--force` stops it anyway)
- `--restart` (after an update to `server.py` or `plugin-src/`; then reopen the plugin in each file)
