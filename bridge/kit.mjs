// Agent-facing text and transforms: the always-loaded instructions, guide topics, slash-command prompts and images.
import fs from 'node:fs';

export const instructions = [
  'pitch.dog bridge edits Figma Design files, Slides decks and FigJam boards that are open with the pitch.dog bridge panel.',
  'Start with pitchdog_files: it lists open files and the layers the designer has selected right now. With one open file, every `file` argument is optional.',
  'Look before and after visual work with pitchdog_view. It returns the selection, or the IDs you pass, as images.',
  'Read with pitchdog_find (search with counts) and pitchdog_inspect (handoff with styles and tokens, design audits, catalogs of tokens, styles and fonts). Write with pitchdog_edit.',
  'For a change across many layers, use plan, review with inspectPlan, then apply. It writes nothing until applied and keeps a per-layer revert. Supported bulk changes: opacity, visible, name, fillColor, strokeColor, cornerRadius, fontSize, fillToken (bind to a color variable) and replaceText (keeps bold and italic runs).',
  'Use pitchdog_media for local video, GIF or stills including WebP. Send items for up to 100 placements. Check playback.applied. Slide edits return PNG paths. Manage posters with posterStatus and switchPosters. Use locate to find a layer by position, version to save a named checkpoint before edits and revealGuide for native setup. Only use build for extra staged slides. See deck-tools and production-batches.',
  'Use `$selection` as an id or root for what the designer selected. Add `expect` to an update based on an earlier read. Each batch is one Figma undo step.',
  'pitchdog_guide with a topic returns exact command shapes. Ask the designer before applying a bulk edit you planned yourself.'
].join(' ');

// The command guide splits at second-level headings. An agent can read one topic instead of the whole file.
export function loadGuide(url) {
  const text = fs.readFileSync(url, 'utf8');
  const parts = text.split(/^## /m);
  const intro = parts.shift().trim();
  const topics = parts.map(part => {
    const title = part.slice(0, part.indexOf('\n')).trim();
    const body = part.slice(part.indexOf('\n') + 1).trim();
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const first = body.split('\n').find(line => line.trim() && !line.startsWith('|') && !line.startsWith('```')) || '';
    return {slug, title, body, summary: first.replace(/\*\*/g, '').split(/(?<=\.)\s/)[0].slice(0, 160)};
  });
  return {
    text, topics,
    read(topic) {
      if (!topic) return intro + '\n\nTopics. Call pitchdog_guide with one of these, or "all":\n' + topics.map(t => '- ' + t.slug + ': ' + t.summary).join('\n');
      if (topic === 'all') return text;
      const wanted = String(topic).toLowerCase();
      const match = topics.find(t => t.slug === wanted) || topics.find(t => t.slug.includes(wanted) || t.title.toLowerCase().includes(wanted));
      if (!match) throw Error('Unknown guide topic. Choose one of: ' + topics.map(t => t.slug).join(', '));
      return '## ' + match.title + '\n\n' + match.body;
    }
  };
}

// Move rendered images out of JSON text into image content. Base64 in text costs context and the model cannot see it.
export function extractImages(value, limit = 8) {
  const images = [];
  const walk = (item, depth) => {
    if (!item || typeof item !== 'object' || depth > 8) return;
    if (Array.isArray(item)) {item.forEach(v => walk(v, depth + 1)); return;}
    if (typeof item.base64 === 'string' && ['PNG', 'JPG'].includes(item.format)) {
      if (images.length < limit) {
        images.push({type: 'image', data: item.base64, mimeType: item.format === 'PNG' ? 'image/png' : 'image/jpeg'});
        item.image = images.length;
      } else item.omitted = 'Image limit reached. Request fewer images.';
      delete item.base64;
    }
    if (typeof item.png === 'string') {
      if (images.length < limit) {images.push({type: 'image', data: item.png, mimeType: 'image/png'});item.image = images.length;}
      else item.omitted = 'Image limit reached. Request fewer images.';
      delete item.png;
    }
    for (const key of Object.keys(item)) walk(item[key], depth + 1);
  };
  walk(value, 0);
  return images;
}

const scopeArg = {name: 'scope', description: 'selection (default), page, or a node ID', required: false};
const fileArg = {name: 'file', description: 'File name or connection ID, when more than one file is open', required: false};
function scopeOf(args) {
  const scope = String(args.scope || 'selection').trim();
  return scope === 'selection' ? '$selection' : scope === 'page' ? '$page' : scope;
}
function target(args) {
  return args.file ? 'Use the open file "' + args.file + '" (pass it as `file`).' : 'Call pitchdog_files first and confirm which file and selection you are working on.';
}

export const prompts = [
  {
    name: 'audit', title: 'Audit design-system hygiene',
    description: 'Count raw colors, detached text, off-brand fonts, small type, low contrast and placeholder copy, then offer guarded fixes.',
    arguments: [scopeArg, {name: 'fonts', description: 'Comma-separated brand font families', required: false}, fileArg],
    text: args => [
      target(args),
      `Audit root ${JSON.stringify(scopeOf(args))} with pitch.dog bridge. Work count-first and keep replies small.`,
      `1. pitchdog_inspect op catalog with {kind:"font", root} to see the fonts in use, and {kind:"variable"} to see color tokens.`,
      `2. One pitchdog_inspect op audit with limit 0 and these rules: solidFillToken; textStyle; fontFamily with families ${args.fonts ? JSON.stringify(String(args.fonts).split(',').map(s => s.trim()).filter(Boolean)) : 'set to the brand families the catalog suggests (say which you assumed)'}; minFontSize size 12; contrast min 4.5; and absent rules for placeholder copy with where.textContains "lorem", "TK", "XX" and "[".`,
      '3. Report a compact table: rule, matched, failed, unverified. Then fetch up to 20 findings for the worst rule and name the layers.',
      '4. Propose fixes as guarded previews: plan with fillToken for raw colors that exactly match a token, fontSize for small type, replaceText for placeholder copy. Show counts and before/after samples. Do not apply until I say go.'
    ].join('\n')
  },
  {
    name: 'deck-qa', title: 'QA a Slides deck',
    description: 'Check every slide for placeholder copy, off-brand fonts, small type, contrast and raw colors. Shows the worst slides.',
    arguments: [{name: 'fonts', description: 'Comma-separated brand font families', required: false}, {name: 'minSize', description: 'Smallest readable font size in px (default 18)', required: false}, fileArg],
    text: args => [
      target(args),
      'QA this deck with pitch.dog bridge, using root "$page" so every slide is covered.',
      `1. pitchdog_inspect catalog {kind:"font", root:"$page"} and slides via pitchdog_edit [{op:"slides"}] for the slide order.`,
      `2. One audit with limit 0: absent rules for "lorem", "TK", "XX", "TBD", "[" and "Draft"; fontFamily ${args.fonts ? 'with families ' + JSON.stringify(String(args.fonts).split(',').map(s => s.trim()).filter(Boolean)) : 'with the families most of the deck uses'}; minFontSize size ${Number(args.minSize) || 18}; contrast min 4.5; textStyle; solidFillToken.`,
      '3. Page through the findings and group them by slide (use each finding\'s layer ID with pitchdog_inspect handoff or read to find its slide).',
      '4. pitchdog_view the three slides with the most problems and point at what you see.',
      '5. Give me a punch list per slide, worst first. Offer guarded fixes (plan, never apply without my go-ahead).'
    ].join('\n')
  },
  {
    name: 'handoff', title: 'Engineering handoff',
    description: 'Turn the selection into a build-ready spec: structure, tokens with code syntax, text styles, layout, components and a picture.',
    arguments: [scopeArg, fileArg],
    text: args => [
      target(args),
      `Prepare an engineering handoff for root ${JSON.stringify(scopeOf(args))}.`,
      '1. pitchdog_view the root so you and I can see it.',
      '2. pitchdog_inspect handoff with limit 200, following `next` until it is null. Use the `variables` and `styles` dictionaries for token names and code syntax.',
      '3. Write the spec: component tree with stable layer IDs; layout (auto layout direction, padding, gap, sizing); typography by text style; colors by token (code syntax where present); effects and radii; component instances with their properties.',
      '4. Flag risks an engineer will hit: raw colors with no token, detached text, mixed styles, hidden layers, absolute positioning inside auto layout.'
    ].join('\n')
  },
  {
    name: 'fix-colors', title: 'Bind raw colors to tokens',
    description: 'Find solid fills that exactly match a color variable and bind them with reversible, per-layer bulk edits.',
    arguments: [scopeArg, fileArg],
    text: args => [
      target(args),
      `Bind raw colors in root ${JSON.stringify(scopeOf(args))} to the file's color variables.`,
      '1. pitchdog_inspect catalog {kind:"variable"} and keep COLOR variables with their `value` hex.',
      '2. Audit solidFillToken with limit 0 for the starting count.',
      '3. For each token hex, count exact matches with pitchdog_find where {fillColor: HEX}, limit 0.',
      '4. For tokens with matches, plan {change:{fillToken: VARIABLE_ID}, where:{fillColor: HEX}, root, visual:true}. Tokens sharing a hex are ambiguous: list them and skip.',
      '5. Show a table: token, hex, layers, preview ID. Wait for my go-ahead, then apply each with expectCount. Re-run the audit and report before and after.',
      'Raw colors with no exact token: list the top ten by count. Do not guess a nearest token.'
    ].join('\n')
  },
  {
    name: 'critique', title: 'Design critique',
    description: 'Look at the selection and give a studio-grade critique grounded in what is on the canvas.',
    arguments: [scopeArg, fileArg],
    text: args => [
      target(args),
      `Look at root ${JSON.stringify(scopeOf(args))} with pitchdog_view, then read it with pitchdog_inspect handoff (limit 60).`,
      'Critique it like a senior designer: hierarchy, typography, spacing rhythm, alignment, color and contrast, consistency with the rest of the file.',
      'Ground every point in a layer you can name. Lead with the three changes that matter most, each with the exact edit you would make.',
      'Offer to make any of them as a guarded edit. Change nothing until I say so.'
    ].join('\n')
  }
];

export function getPrompt(name, args = {}) {
  const prompt = prompts.find(p => p.name === name);
  if (!prompt) throw Error('Unknown prompt');
  return {description: prompt.description, messages: [{role: 'user', content: {type: 'text', text: prompt.text(args || {})}}]};
}
export const promptList = () => prompts.map(({name, title, description, arguments: args}) => ({name, title, description, arguments: args}));
