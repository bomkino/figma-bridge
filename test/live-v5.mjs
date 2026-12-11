// Opt-in live check of v5 in a real Figma editor. The simulator in verify.mjs cannot prove native behaviour:
// text runs, variable binding, rendering, contrast on a real canvas, selection events and toasts.
// Open a scratch Design file, run the plugin, then: node test/live-v5.mjs [CONNECTION_ID]
// It builds its own frame and variable collection, checks each feature, and removes everything it made.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {agent, atLeast} from '../bridge/shared.mjs';

const wanted = process.argv[2];
const open = (await agent('/files', {verify:true})).files.filter(f => f.editor === 'figma' && f.verified);
const target = wanted ? open.find(f => f.id === wanted || f.id.startsWith(wanted.replace(/^#/, ''))) : open.length === 1 ? open[0] : null;
assert.ok(target, 'Open one scratch Design file with the bridge running, or pass its connection ID.');
assert.ok(atLeast(target.version, '5.0.0'), 'Reopen the plugin in that file so it runs v5. It reports ' + target.version + '.');
const file = target.id, marker = 'pitch.dog v5 live ' + randomUUID().slice(0, 8);
const results = [];
async function run(...commands) {
  const reply = await agent('/run', {file, commands, actor:'v5 live check'});
  assert.ok(reply.ok, reply.error);
  return reply.results;
}
async function script(source, args = {}) {
  const bytes = Buffer.from(source), sha = createHash('sha256').update(bytes).digest('hex');
  await agent('/asset', {sha, base64:bytes.toString('base64')});
  return (await run({op:'script', source:sha, args}))[0];
}
async function check(name, fn) {
  const started = performance.now();
  try {await fn();results.push({name, ok:true, ms:Math.round(performance.now() - started)});}
  catch (error) {results.push({name, ok:false, error:error.message});}
}
const sleep = ms => new Promise(done => setTimeout(done, ms));

const made = await script(`
  await figma.loadFontAsync({family:'Inter',style:'Regular'});
  await figma.loadFontAsync({family:'Inter',style:'Bold'});
  const frame = figma.createFrame();
  frame.name = args.marker; frame.resize(480, 270);
  frame.fills = [{type:'SOLID', color:{r:.1, g:.1, b:.1}}];
  figma.currentPage.appendChild(frame);
  const text = figma.createText();
  frame.appendChild(text);
  text.fontName = {family:'Inter', style:'Regular'};
  text.characters = 'Season 2 starts in Bombay';
  text.setRangeFontName(0, 8, {family:'Inter', style:'Bold'});
  text.fontSize = 12; text.x = 24; text.y = 24;
  text.fills = [{type:'SOLID', color:{r:.27, g:.27, b:.27}}];
  const chip = figma.createRectangle();
  frame.appendChild(chip);
  chip.name = 'Chip'; chip.resize(120, 32); chip.x = 24; chip.y = 80; chip.cornerRadius = 4;
  chip.fills = [{type:'SOLID', color:{r:1, g:0, b:0}}];
  const collection = figma.variables.createVariableCollection(args.marker);
  const lime = figma.variables.createVariable('brand/lime', collection, 'COLOR');
  lime.setValueForMode(collection.modes[0].modeId, {r:212/255, g:250/255, b:117/255, a:1});
  lime.setVariableCodeSyntax('WEB', 'var(--brand-lime)');
  return {frame:frame.id, text:text.id, chip:chip.id, variable:lime.id, collection:collection.id};
`, {marker});

try {
  await check('selection reaches the helper and $selection resolves', async () => {
    await run({op:'select', ids:[made.frame]});
    let seen;
    for (let i = 0; i < 20 && !seen; i++) {
      await sleep(150);
      seen = (await agent('/files', {})).files.find(f => f.id === file)?.selection;
      if (seen && !seen.layers?.some(n => n.id === made.frame)) seen = null;
    }
    assert.ok(seen, 'The helper never saw the new selection.');
    const [context] = await run({op:'read', id:'$selection'});
    assert.equal(context.id, made.frame);
  });
  await check('view renders the frame within the size budget', async () => {
    const [view] = await run({op:'view', ids:[made.frame], maxSize:256});
    const png = Buffer.from(view.views[0].base64, 'base64');
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.ok(png.readUInt32BE(16) <= 256 && png.readUInt32BE(20) <= 256, 'Rendered larger than maxSize');
  });
  await check('replaceText keeps the bold run and reverts exactly', async () => {
    const [plan] = await run({op:'plan', root:made.frame, where:{type:'TEXT'}, change:{replaceText:{from:'Season 2', to:'Season 3'}}});
    await run({op:'apply', id:plan.id, expectCount:1});
    const after = await script(`const t = await figma.getNodeByIdAsync(args.id);
      return {text:t.characters, runs:t.getStyledTextSegments(['fontName']).map(s => [s.characters, s.fontName.style])};`, {id:made.text});
    assert.equal(after.text, 'Season 3 starts in Bombay');
    assert.deepEqual(after.runs, [['Season 3', 'Bold'], [' starts in Bombay', 'Regular']]);
    await run({op:'revert', id:plan.id});
    const back = await script(`return (await figma.getNodeByIdAsync(args.id)).characters;`, {id:made.text});
    assert.equal(back, 'Season 2 starts in Bombay');
  });
  await check('fillToken binds an exact raw color and reverts to the raw paint', async () => {
    const [plan] = await run({op:'plan', root:made.frame, where:{fillColor:'#FF0000'}, change:{fillToken:made.variable}});
    assert.equal(plan.changed, 1);
    await run({op:'apply', id:plan.id, expectCount:1});
    const bound = await script(`const n = await figma.getNodeByIdAsync(args.id); return n.fills[0].boundVariables?.color?.id || null;`, {id:made.chip});
    assert.equal(bound, made.variable);
    await run({op:'revert', id:plan.id});
    const raw = await script(`const n = await figma.getNodeByIdAsync(args.id); const f = n.fills[0]; return {bound:!!f.boundVariables?.color, r:f.color.r};`, {id:made.chip});
    assert.deepEqual(raw, {bound:false, r:1});
  });
  await check('fontSize and cornerRadius apply and revert', async () => {
    const [size] = await run({op:'plan', root:made.frame, where:{type:'TEXT'}, change:{fontSize:16}});
    const [radius] = await run({op:'plan', root:made.frame, where:{type:'RECTANGLE'}, change:{cornerRadius:12}});
    await run({op:'apply', id:size.id, expectCount:1}, {op:'apply', id:radius.id, expectCount:1});
    const applied = await script(`return [(await figma.getNodeByIdAsync(args.text)).fontSize, (await figma.getNodeByIdAsync(args.chip)).cornerRadius];`, made);
    assert.deepEqual(applied, [16, 12]);
    await run({op:'revert', id:size.id}, {op:'revert', id:radius.id});
    const reverted = await script(`return [(await figma.getNodeByIdAsync(args.text)).fontSize, (await figma.getNodeByIdAsync(args.chip)).cornerRadius];`, made);
    assert.deepEqual(reverted, [12, 4]);
  });
  await check('deck audit finds small, low-contrast, unstyled text', async () => {
    const [report] = await run({op:'audit', root:made.frame, rules:[{kind:'minFontSize', size:14}, {kind:'contrast', min:4.5}, {kind:'textStyle'}], limit:10});
    assert.deepEqual(report.checks.map(c => c.failed), [1, 1, 1]);
    const contrast = report.findings.find(f => f.rule === 1);
    assert.ok(contrast && contrast.actual.ratio < 2, 'Expected about 1.6:1 for #444444 on #1A1A1A');
  });
  await check('handoff carries fills, type, radius and token names', async () => {
    await run({op:'plan', root:made.frame, where:{fillColor:'#FF0000'}, change:{fillToken:made.variable}, as:'bind'}, {op:'apply', id:'@bind'});
    const [handoff] = await run({op:'handoff', root:made.frame});
    const chip = handoff.layers.find(n => n.id === made.chip), text = handoff.layers.find(n => n.id === made.text);
    assert.ok(chip.radius === 4 && chip.fill, 'Chip style missing');
    assert.equal(text.font.family, 'Inter');
    assert.equal(handoff.variables[made.variable].name, 'brand/lime');
    assert.equal(handoff.variables[made.variable].web, 'var(--brand-lime)');
  });
  await check('catalog lists the variable with its value and code syntax', async () => {
    const [catalog] = await run({op:'catalog', kind:'variable', search:'brand/lime', limit:5});
    const lime = catalog.items.find(v => v.id === made.variable);
    assert.ok(lime, 'Variable missing from the catalog');
    assert.equal(String(lime.value).toUpperCase(), '#D4FA75');
  });
} finally {
  await script(`
    (await figma.getNodeByIdAsync(args.frame))?.remove();
    (await figma.variables.getVariableCollectionByIdAsync(args.collection))?.remove();
    return true;`, made).catch(error => results.push({name:'cleanup', ok:false, error:error.message}));
}
for (const r of results) console.log((r.ok ? 'pass  ' : 'FAIL  ') + r.name + (r.ok ? '  ' + r.ms + ' ms' : '\n      ' + r.error));
console.log('\nThe agent toasts and the panel redesign need a person: watch for the Revert toast after each apply above.');
process.exitCode = results.every(r => r.ok) ? 0 : 1;
