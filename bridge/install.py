"""Install the local bridge and register clients present on this Mac."""
import json
import os
import plistlib
import shlex
import shutil
import subprocess
import tempfile
from pathlib import Path
from time import sleep

os.umask(0o077)
source = Path(__file__).resolve().parents[1]
user = Path.home()
support = user / "Library/Application Support/pitch.dog bridge"
runtime = support / "runtime"
label = "dog.pitch.bridge"
tool_name = "pitch-dog-bridge"
domain = "gui/" + str(os.getuid())

def binary(name, *fallbacks):
    for candidate in (shutil.which(name), *fallbacks):
        if candidate and os.access(str(candidate), os.X_OK):
            return str(candidate)

def atomic_write(path, content, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(content)
        os.fchmod(tmp.fileno(), mode)
    os.replace(tmp.name, path)

def run(args, **kwargs):
    return subprocess.run([str(arg) for arg in args], check=True, **kwargs)

node = binary("node", "/Applications/ChatGPT.app/Contents/Resources/node", "/opt/homebrew/bin/node", "/usr/local/bin/node")
if not node:
    raise SystemExit("Install Node.js 20 or later and run Install.command again.")
if int(subprocess.check_output([node, "-p", "process.versions.node.split('.')[0]"])) < 20:
    raise SystemExit("Node.js 20 or later is required.")
runtime.mkdir(parents=True, exist_ok=True)
service_changed = False
for item in ["shared.mjs", "storage.mjs", "server.mjs", "snapshot.mjs", "kit.mjs", "media.mjs", "client.mjs"]:
    installed = runtime / "bridge" / item
    content = (source / "bridge" / item).read_bytes()
    if not installed.is_file() or installed.read_bytes() != content:
        atomic_write(installed, content)
        if item in ("shared.mjs", "storage.mjs", "server.mjs", "media.mjs"):
            service_changed = True
for item in ["pd-body-roman.woff2", "pd-eyebrow-site.woff2", "FONT-LICENSE.md", "type-system.json"]:
    installed = runtime / "bridge/fonts" / item
    content = (source / "bridge/fonts" / item).read_bytes()
    if not installed.is_file() or installed.read_bytes() != content:
        atomic_write(installed, content)
atomic_write(runtime / "COMMANDS.md", (source / "COMMANDS.md").read_bytes())
cli = user / ".local/bin/pitchdog"
if cli.exists() and "# pitch.dog bridge launcher" not in cli.read_text():
    raise SystemExit("An unrelated pitchdog command already exists at " + str(cli))
client = runtime / "bridge/client.mjs"
launcher = '#!/bin/sh\n# pitch.dog bridge launcher\nexec ' + shlex.quote(node) + ' ' + shlex.quote(str(client)) + ' "$@"\n'
atomic_write(cli,launcher.encode(),0o755)
plist = user / "Library/LaunchAgents" / (label + ".plist")
if plist.exists() and str(runtime / "bridge/server.mjs") not in plistlib.loads(plist.read_bytes()).get("ProgramArguments", []):
    raise SystemExit("A different service already uses " + label)
logs = user / "Library/Logs/pitch.dog bridge"
logs.mkdir(parents=True, exist_ok=True)
config = dict(Label=label, ProgramArguments=[node, str(runtime / "bridge/server.mjs")], RunAtLoad=True,
              KeepAlive=True, ThrottleInterval=10, StandardErrorPath=str(logs/"service.log"))
same_config = plist.exists() and plistlib.loads(plist.read_bytes()) == config
atomic_write(plist,plistlib.dumps(config))
service = domain + "/" + label
loaded = subprocess.run(["launchctl","print",service],capture_output=True).returncode == 0
if loaded and same_config:
    if service_changed:
        run(["launchctl","kickstart","-k",service])
else:
    if loaded:
        run(["launchctl","bootout",service])
    # launchd can briefly retain the job name after bootout returns.
    for attempt in range(12):
        bootstrap = subprocess.run(["launchctl","bootstrap",domain,str(plist)],capture_output=True,text=True)
        if bootstrap.returncode == 0:
            break
        if bootstrap.returncode != 5 or attempt == 11:
            raise SystemExit(bootstrap.stderr.strip() or "Could not register the bridge service.")
        sleep(0.25)
for attempt in range(30):
    if subprocess.run([cli,"files"],capture_output=True).returncode==0:
        break
    sleep(0.2)
else:
    raise SystemExit("Bridge did not start. Check " + str(logs/"service.log"))
print("Local bridge is running.")

# Merge only the bridge entry. Keep the prior file as a private, adjacent backup.
desktop = user / "Library/Application Support/Claude/claude_desktop_config.json"
if desktop.exists() or Path("/Applications/Claude.app").exists():
    before = desktop.read_bytes() if desktop.exists() else None
    cfg = json.loads(before) if before is not None else {}
    servers = cfg.setdefault("mcpServers",{})
    entry = {"command":str(cli),"args":["stdio"]}
    if servers.get(tool_name) not in (None,entry):
        raise SystemExit("Claude Desktop already has a different entry named " + tool_name)
    if servers.get(tool_name) != entry:
        servers[tool_name]=entry
        if before is not None:
            backup=desktop.with_suffix(".before-pitchdog.json")
            if not backup.exists():
                atomic_write(backup,before)
            if desktop.read_bytes()!=before:
                raise SystemExit("Claude config changed during setup. Rerun Install.command.")
        atomic_write(desktop,(json.dumps(cfg,indent=2,ensure_ascii=False)+"\n").encode())
    print("Claude Desktop configured. Its next launch will load the bridge.")

codex = binary("codex","/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex")
if codex:
    result = subprocess.run([codex,"mcp","get",tool_name,"--json"],capture_output=True,text=True)
    if result.returncode:
        run([codex,"mcp","add",tool_name,"--",cli,"stdio"])
    else:
        transport=json.loads(result.stdout).get("transport",{})
        if transport.get("command")!=str(cli) or transport.get("args")!=["stdio"]:
            raise SystemExit("Codex already has a different bridge entry.")
claude = binary("claude",user/".local/bin/claude")
if claude:
    result=subprocess.run([claude,"mcp","get",tool_name],capture_output=True,text=True)
    if result.returncode:
        run([claude,"mcp","add","--scope","user",tool_name,"--",cli,"stdio"])
    elif str(cli) not in result.stdout or "stdio" not in result.stdout:
        raise SystemExit("Claude Code already has a different bridge entry.")
print("CLI:",cli)
print("Import this manifest in Figma Desktop:",source/"plugin/manifest.json")
