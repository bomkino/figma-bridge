// pitch.dog Figma Bridge __VERSION__: runs scripts that Claude chats on this Mac queue for this file.
// The window (ui.html) talks to the helper. This side tells the window which file it is in, and runs
// a job only when the job names this file.
figma.showUI(__html__, { width: 300, height: 128, title: 'pitch.dog Figma Bridge', themeColors: true });

var MAX_RESULT = 30e6;   // characters: at most 90 MB as UTF-8, under the helper's 96 MB
var AsyncFunction = null;
try { AsyncFunction = Object.getPrototypeOf(async function () {}).constructor; } catch (e) {}

function fileInfo() {
  var key = null;
  try { key = figma.fileKey || null; } catch (e) {}   // needs enablePrivatePluginApi; the name is enough without it
  return { name: figma.root.name, key: key, editor: figma.editorType };
}

function isThisFile(target, me) {
  if (!target) return false;
  if (target.key && me.key) return target.key === me.key;
  return !!target.name && target.name === me.name;
}

// `bridge` in a job: bridge.file(name) gives an attached file's bytes, bridge.image(name) a Figma Image.
function makeBridge(files) {
  var cache = {};
  function file(name) {
    if (!files || !Object.prototype.hasOwnProperty.call(files, name)) throw new Error('no attached file "' + name + '"');
    if (!cache[name]) cache[name] = figma.base64Decode(files[name]);
    return cache[name];
  }
  return { file: file, image: function (name) { return figma.createImage(file(name)); }, names: Object.keys(files || {}) };
}

// Figma's sandbox leaves the message out of e.stack, so put "Error: message" first, then the stack.
function describe(e) {
  var msg = String(e), stack = e && e.stack ? String(e.stack) : '';
  return stack.indexOf(msg) === 0 ? stack : msg + (stack ? '\n' + stack : '');
}

async function run(code, bridge) {
  if (AsyncFunction) return await (new AsyncFunction('figma', 'bridge', code))(figma, bridge);
  return await eval('(async (bridge) => {' + code + '\n})')(bridge);
}

figma.ui.onmessage = async function (msg) {
  if (!msg) return;
  if (msg.type === 'whoami') { figma.ui.postMessage({ type: 'whoami', file: fileInfo() }); return; }
  if (msg.type !== 'job') return;
  var me = fileInfo(), out;
  if (!isThisFile(msg.target, me)) {
    var t = msg.target || {};
    var want = t.key && me.key ? 'file key ' + t.key : '"' + (t.name || '?') + '"';
    var here = t.key && me.key ? '"' + me.name + '" (key ' + me.key + ')' : '"' + me.name + '"';
    out = { ok: false, error: 'wrong file: this job is for ' + want + ' but this window is in ' + here + '. Not run.' };
  } else {
    try {
      var r = await run(msg.code, makeBridge(msg.files));
      out = { ok: true, result: r === undefined ? null : r };
    } catch (e) {
      out = { ok: false, error: describe(e) };
    }
    // Send a plain-JSON copy: functions, nodes and the like would make postMessage throw and leave the job hanging.
    try {
      var text = JSON.stringify(out);
      if (text.length > MAX_RESULT) {
        out = { ok: false, error: 'the script ran, but its result is too large to send back (' + Math.round(text.length / 1e6) +
                ' MB). Return less, or export images over several jobs.' };
      } else out = JSON.parse(text);
    } catch (e) {
      out = { ok: false, error: 'the script ran, but its return value is not JSON (' + e + '). Return plain data.' };
    }
  }
  try { figma.ui.postMessage({ type: 'done', id: msg.id, out: out }); }
  catch (e) { figma.ui.postMessage({ type: 'done', id: msg.id, out: { ok: false, error: 'the result could not be sent back (' + e + ')' } }); }
};
