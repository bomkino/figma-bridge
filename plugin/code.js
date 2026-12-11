// The canvas API lives in this sandbox. The panel owns the local connection.

const methods = {
  FRAME: 'createFrame', RECTANGLE: 'createRectangle', ELLIPSE: 'createEllipse',
  LINE: 'createLine', POLYGON: 'createPolygon', STAR: 'createStar', TEXT: 'createText',
  STICKY:'createSticky', SHAPE_WITH_TEXT:'createShapeWithText', CONNECTOR:'createConnector',
  COMPONENT: 'createComponent', SECTION: 'createSection', PAGE: 'createPage',
  SLIDE: 'createSlide', SLIDE_ROW: 'createSlideRow', VECTOR: 'createVector'
};
const writable = new Set((
  'name x y rotation opacity visible locked fills strokes strokeWeight strokeAlign strokeCap strokeJoin ' +
  'dashPattern cornerRadius topLeftRadius topRightRadius bottomRightRadius bottomLeftRadius ' +
  'effects blendMode clipsContent constraints layoutMode layoutWrap itemSpacing counterAxisSpacing ' +
  'paddingTop paddingRight paddingBottom paddingLeft primaryAxisSizingMode counterAxisSizingMode ' +
  'primaryAxisAlignItems counterAxisAlignItems layoutAlign layoutGrow layoutPositioning layoutSizingHorizontal ' +
  'layoutSizingVertical minWidth maxWidth minHeight maxHeight characters fontName fontSize textAlignHorizontal ' +
  'textAlignVertical textAutoResize lineHeight letterSpacing paragraphSpacing textDecoration textCase ' +
  'vectorPaths pointCount innerRadius'
).split(/\s+/));
const readable = new Set(Array.from(writable).concat(['id','type','width','height','absoluteBoundingBox','absoluteTransform','componentProperties','textStyleId','fillStyleId','strokeStyleId','effectStyleId']));
function assert(condition, message) { if (!condition) throw Error(message); }
function summary(n) { return {id:n.id, type:n.type, name:n.name}; }
const version='7.1.0';
function meta() { let fileKey=null;try {fileKey=figma.fileKey || null;} catch {}
  return {name:figma.root.name, editor:figma.editorType, page:figma.currentPage.name,version,fileKey}; }
// The helper learns the live selection, so an agent knows what the designer means by "this".
function live() {
  const selected=figma.currentPage.selection;
  return Object.assign(meta(),{selection:{count:selected.length,layers:selected.slice(0,20).map(summary)}});
}
function notify(text,options) {
  if (typeof figma.notify!=='function') return null;
  try {return figma.notify(text,options);} catch (error) {return null;}
}
function integer(val, fallback, min, max) {
  if (val === undefined) return fallback;
  assert(Number.isInteger(val) && val >= min && val <= max, 'Expected an integer between ' + min + ' and ' + max);
  return val;
}
async function lookup(ref, refs) {
  if (ref === '$page') return figma.currentPage;
  if (ref === '$selection') {
    const selected=figma.currentPage.selection;
    assert(selected.length===1,'$selection needs exactly one selected layer. '+selected.length+' are selected.');
    return selected[0];
  }
  assert(typeof ref === 'string' && ref, 'A node ID or batch reference is required');
  const id = ref[0] === '@' ? refs.aliases.get(ref.slice(1)) : ref;
  assert(id, 'Unknown node reference ' + ref);
  let node = refs.nodes.get(id);
  if (!node) {
    node = await figma.getNodeByIdAsync(id);
    if (node) refs.nodes.set(id,node);
  }
  assert(node && !node.removed, 'Node no longer exists: ' + ref);
  return node;
}
const textProperties = new Set(['characters','fontName','fontSize','lineHeight','letterSpacing','textDecoration','textCase','paragraphSpacing','textAutoResize']);
const loadedFonts = new Map();
function loadFont(font) {
  const key = JSON.stringify(font);
  let ready = loadedFonts.get(key);
  if (!ready) {
    ready = figma.loadFontAsync(font).catch(error => {
      loadedFonts.delete(key);
      throw error;
    });
    loadedFonts.set(key,ready);
  }
  return ready;
}
async function loadFonts(node, props) {
  if (node.type !== 'TEXT' || !Object.keys(props).some(k => textProperties.has(k))) return;
  const current = node.fontName;
  const fonts = current === figma.mixed ? Array.from(node.getRangeAllFontNames(0,node.characters.length)) : [current];
  if (props.fontName) fonts.push(props.fontName);
  await Promise.all(fonts.map(loadFont));
}
async function applyProps(node, props) {
  props = props || {};
  const keys = Object.keys(props);
  for (const k of keys) {
    if (k === 'width' || k === 'height') {
      assert(typeof node.resize === 'function' && Number.isFinite(props[k]) && props[k] > 0, 'Invalid dimension ' + k);
    } else {
      assert(writable.has(k) && k in node, 'Unsupported property ' + k + ' on ' + node.type);
    }
  }
  await loadFonts(node,props);
  if ('fontName' in props) node.fontName = props.fontName;
  for (const k of keys) {
    if (!['fontName','width','height'].includes(k)) node[k] = props[k];
  }
  if ('width' in props || 'height' in props) node.resize(props.width || node.width, props.height || node.height);
}
function place(node, parent, index) {
  if (!parent) return;
  assert(typeof parent.appendChild === 'function','Parent cannot contain layers');
  if (index === undefined) parent.appendChild(node);
  else parent.insertChild(integer(index,0,0,parent.children.length),node);
}
function record(node, fields, childCount = true) {
  const result = summary(node);
  for (const key of fields || []) {
    assert(readable.has(key), 'Unsupported read property ' + key);
    if (key in node) result[key] = node[key] === figma.mixed ? {mixed:true} : node[key];
  }
  if (childCount && 'children' in node) result.childCount = node.children.length;
  return result;
}
// File-local previews keep the large target list out of the agent conversation.
const previews = new Map();
const previewTTL = 15 * 60 * 1000;
const maxMatches = 1000;
const filterKeys = new Set(['type','name','nameContains','textContains','fillColor']);
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function checkFilter(where) {
  assert(object(where),'where must be a filter object');
  for (const key of Object.keys(where)) {
    assert(filterKeys.has(key),'Unknown filter: '+key);
    assert(typeof where[key]==='string' && where[key].length>0 && where[key].length<=2048,'Invalid filter value for '+key);
  }
  if (where.fillColor!==undefined) assert(/^#[0-9a-f]{6}$/i.test(where.fillColor),'fillColor filters take a #RRGGBB color');
}
function hex(color) {
  return '#'+['r','g','b'].map(k=>Math.round(Math.max(0,Math.min(1,color[k]))*255).toString(16).padStart(2,'0')).join('').toUpperCase();
}
function hasFill(node,wanted) {
  const paints='fills' in node ? node.fills : null;
  return Array.isArray(paints) && paints.some(p=>p.type==='SOLID' && p.visible!==false && hex(p.color)===wanted.toUpperCase());
}
function matches(node,where) {
  if (where.type && (where.type.indexOf('|')<0 ? node.type!==where.type : where.type.split('|').indexOf(node.type)<0)) return false;
  if (where.fillColor && !hasFill(node,where.fillColor)) return false;
  if (where.name && node.name!==where.name) return false;
  if (where.nameContains && !node.name.toLowerCase().includes(where.nameContains.toLowerCase())) return false;
  if (where.textContains && (node.type!=='TEXT' || !node.characters.toLowerCase().includes(where.textContains.toLowerCase()))) return false;
  return true;
}
function scan(root,where,onMatch,skipInstances) {
  assert('children' in root && root.type!=='DOCUMENT','Choose a page or layer container as root');
  const stack=[{items:root.children,index:0}];
  let visited=0, total=0, skippedInstances=0;
  while (stack.length) {
    const level=stack[stack.length-1];
    if (level.index===level.items.length) {stack.pop();continue;}
    const node=level.items[level.index++];
    assert(++visited<=20000,'Scan exceeded 20,000 layers. Choose a smaller root.');
    if (matches(node,where)) {onMatch(node,total);total++;}
    if (skipInstances && node.type==='INSTANCE') {skippedInstances++;continue;}
    if ('children' in node) stack.push({items:node.children,index:0});
  }
  return {visited,total,skippedInstances};
}
async function scope(id,refs) {
  if (id==='$selection') {
    const selected=figma.currentPage.selection;
    assert(selected.length===1 && 'children' in selected[0],'Select one frame, slide or other container');
    return selected[0];
  }
  const root=await lookup(id,refs);
  if (root.type==='PAGE') await root.loadAsync();
  return root;
}
async function queryLayers(c,refs) {
  const where=c.where || {};
  checkFilter(where);
  const offset=integer(c.offset,0,0,20000), limit=integer(c.limit,20,0,500);
  assert(!c.fields || (Array.isArray(c.fields) && c.fields.every(k=>readable.has(k))),'Unsupported query field');
  const root=await scope(c.root || '$page',refs), nodes=[];
  const counts=scan(root,where,(node,index)=>{
    if (index<offset || nodes.length===limit) return;
    const item=record(node,c.fields,false);
    item.parentId=node.parent.id;
    nodes.push(item);
  },c.skipInstances===true);
  return Object.assign({root:root.id,offset,nodes},counts);
}
function validateChange(change) {
  assert(object(change) && Object.keys(change).length===1,'Supply exactly one change');
  const property=Object.keys(change)[0], value=change[property];
  if (property==='opacity') assert(Number.isFinite(value) && value>=0 && value<=1,'Opacity must be 0–1');
  else if (property==='visible') assert(typeof value==='boolean','visible must be true or false');
  else if (property==='name') assert(typeof value==='string' && value.length<=1024 && value.length,'Invalid layer name');
  else if (property==='fillColor' || property==='strokeColor') assert(typeof value==='string' && /^#[0-9a-f]{6}$/i.test(value),property+' takes a #RRGGBB color');
  else if (property==='cornerRadius') assert(Number.isFinite(value) && value>=0 && value<=100000,'cornerRadius must be 0 or more');
  else if (property==='fontSize') assert(Number.isFinite(value) && value>=1 && value<=1000,'fontSize must be 1–1,000');
  else if (property==='fillToken') assert(typeof value==='string' && value.length>0 && value.length<=200,'fillToken takes a color variable ID from catalog');
  else if (property==='replaceText') {
    assert(object(value) && typeof value.from==='string' && typeof value.to==='string' && value.from.length && value.to.length,'Supply nonempty from and to strings');
    assert(value.from.length<=2048 && value.to.length<=2048 && !/[\r\n]/.test(value.from+value.to),'Supply single-line replacement strings up to 2,048 characters');
  } else throw Error('Unsupported bulk property: '+property);
  return property;
}
const styleFields=['fontName','fontSize','textStyleId','fillStyleId','fills','fontWeight','textDecoration','textDecorationStyle','textDecorationOffset','textDecorationThickness','textDecorationColor','textDecorationSkipInk','textCase','lineHeight','letterSpacing','listOptions','listSpacing','indentation','paragraphIndent','paragraphSpacing','hyperlink','boundVariables','textStyleOverrides','openTypeFeatures'];
const changeFields={fillColor:'fills',strokeColor:'strokes',fillToken:'fills',replaceText:'characters'};
const radiusFields=['cornerRadius','topLeftRadius','topRightRadius','bottomRightRadius','bottomLeftRadius'];
function propertyValue(node,property) {
  const field=changeFields[property] || property;
  assert(field in node,'Unsupported '+property+' on '+node.id);
  const references=node.componentPropertyReferences;
  assert(!references || !references[field],'Component-property binding on '+node.id);
  if (property==='fillToken') {
    // A token binding replaces the paint's raw color with a variable. The original paint is kept for an exact revert.
    const paints=node.fills;
    assert(Array.isArray(paints) && paints.length===1 && paints[0].type==='SOLID' && !node.fillStyleId,'Expected one unstyled solid fill on '+node.id+'. Narrow the scope with where.fillColor.');
    const alias=paints[0].boundVariables && paints[0].boundVariables.color;
    return {color:paints[0].color,variable:alias ? alias.id : null,paint:paints[0]};
  }
  const bound=node.boundVariables;
  for (const key of property==='cornerRadius' ? radiusFields : [field])
    assert(!(bound && bound[key] && (!Array.isArray(bound[key]) || bound[key].length)),'Variable-bound '+key+' on '+node.id);
  if (property==='fillColor' || property==='strokeColor') {
    const fill=property==='fillColor', paints=node[field], style=fill ? node.fillStyleId : node.strokeStyleId;
    assert((!fill || node.type!=='TEXT') && Array.isArray(paints) && paints.length===1 && paints[0].type==='SOLID' && !style,'Expected one unstyled solid '+(fill?'shape fill':'stroke')+' on '+node.id);
    assert(!paints[0].boundVariables || !paints[0].boundVariables.color,'Variable-bound '+(fill?'fill':'stroke')+' on '+node.id);
    return paints[0].color;
  }
  if (property==='cornerRadius') {
    assert(typeof node.cornerRadius==='number','Mixed corner radii on '+node.id);
    return node.cornerRadius;
  }
  if (property==='fontSize') {
    assert(node.type==='TEXT','fontSize requires text layers');
    assert(typeof node.fontSize==='number','Mixed font sizes on '+node.id+'. Edit its ranges individually.');
    // Changing the size of styled text detaches the style, and a revert could not reattach it.
    assert(!node.textStyleId,'Text style on '+node.id+'. Change the style itself, or detach it in Figma first.');
    return node.fontSize;
  }
  if (property==='replaceText') {
    assert(node.type==='TEXT','replaceText requires text layers');
    return node.characters;
  }
  if (property==='name' && node.type==='TEXT') return {name:node.name,autoRename:node.autoRename};
  return node[field];
}
function nextValue(node,property,change,original,context) {
  const value=change[property];
  if (property==='fillToken') {
    if (original.variable===value) return original;
    const paint=figma.variables.setBoundVariableForPaint(original.paint,'color',context.variable);
    return {color:original.color,variable:value,name:context.variable.name,paint};
  }
  if (property==='fillColor' || property==='strokeColor') {
    const number=parseInt(value.slice(1),16);
    return {r:((number>>16)&255)/255,g:((number>>8)&255)/255,b:(number&255)/255};
  }
  if (property==='replaceText') {
    if (!original.includes(value.from) || value.from===value.to) return original;
    const parts=original.split(value.from);
    assert(original.length+(parts.length-1)*(value.to.length-value.from.length)<=65000,'Resulting text exceeds 65,000 characters on '+node.id);
    return parts.join(value.to);
  }
  if (property==='name' && node.type==='TEXT') return value===original.name ? original : {name:value,autoRename:false};
  return value;
}
function equivalent(property,a,b) {
  if (property==='fillColor' || property==='strokeColor') return ['r','g','b'].every(k=>Math.abs(a[k]-b[k])<0.000001);
  if (property==='fillToken') return (a.variable || null)===(b.variable || null) &&
    (!!a.variable || ['r','g','b'].every(k=>Math.abs(a.color[k]-b.color[k])<0.000001));
  if (property==='opacity' || property==='fontSize' || property==='cornerRadius') return Math.abs(a-b)<0.000001;
  if (property==='name' && object(a)) return a.name===b.name && a.autoRename===b.autoRename;
  return a===b;
}
function writeValue(node,property,value,entry,change) {
  if (property==='fillColor') node.fills=[Object.assign({},node.fills[0],{color:value})];
  else if (property==='strokeColor') node.strokes=[Object.assign({},node.strokes[0],{color:value})];
  else if (property==='fillToken') node.fills=[value.paint];
  else if (property==='name' && node.type==='TEXT') {
    node.name=value.name;
    if (node.autoRename!==value.autoRename) node.autoRename=value.autoRename;
  } else if (property==='replaceText') setText(node,value,entry,change);
  else node[property]=value;
}
function occurrences(text,from) {
  const starts=[];
  for (let i=text.indexOf(from);i>=0;i=text.indexOf(from,i+from.length)) starts.push(i);
  return starts;
}
function runsUniform(node,starts,length) {
  return starts.every(i=>node.getStyledTextSegments(styleFields,i,i+length).length===1);
}
// Native insertion after a run, with the style BEFORE it, inherits that run's styling, including links and text styles.
function swapRun(node,at,oldText,newText) {
  node.insertCharacters(at+oldText.length,newText,'BEFORE');
  try {node.deleteCharacters(at,at+oldText.length);}
  catch (error) {node.deleteCharacters(at+oldText.length,at+oldText.length+newText.length);throw error;}
}
// Replace from the last run so earlier offsets stay valid. On failure, put completed runs back.
function rewriteRuns(node,starts,oldText,newText) {
  const done=[];
  try {
    for (let m=starts.length-1;m>=0;m--) {swapRun(node,starts[m],oldText,newText);done.push(m);}
  } catch (error) {
    const low=done.length ? done[done.length-1] : 0, shift=newText.length-oldText.length;
    for (const m of done) swapRun(node,starts[m]+(m-low)*shift,newText,oldText);
    throw error;
  }
}
function textPlan(node,target,entry,change) {
  const current=node.characters, spec=change && change.replaceText;
  if (!spec || !entry) return null;
  const starts=occurrences(entry.before,spec.from), shift=spec.to.length-spec.from.length;
  if (current===entry.before && target===entry.after) return {starts,oldText:spec.from,newText:spec.to};
  if (current===entry.after && target===entry.before) return {starts:starts.map((s,m)=>s+m*shift),oldText:spec.to,newText:spec.from};
  return null;
}
function checkText(node,target,entry,change) {
  if (node.characters===target) return;
  const plan=textPlan(node,target,entry,change);
  if (plan) assert(runsUniform(node,plan.starts,plan.oldText.length),'Conflict on '+node.id+'. A replaced run now has mixed styling.');
  else uniformText(node);
}
function setText(node,target,entry,change) {
  if (node.characters===target) return;
  const plan=textPlan(node,target,entry,change);
  if (plan) return rewriteRuns(node,plan.starts,plan.oldText,plan.newText);
  // Receipts saved before 5.0 replace the whole text. Preflight requires one styling run.
  const old=node.characters;
  node.insertCharacters(0,target,'AFTER');
  try {node.deleteCharacters(target.length,target.length+old.length);}
  catch (error) {node.deleteCharacters(0,target.length);throw error;}
}
function uniformText(node) {
  assert(node.getStyledTextSegments(styleFields).length===1,'Mixed text styling on '+node.id+'. Use a narrower scope or edit its ranges individually.');
}
function sampleValue(value) {
  if (typeof value==='string' && value.length>100) return value.slice(0,97)+'…';
  return value;
}
// Token receipts keep whole paints for an exact revert. Readers get the color, variable and name.
function shown(property,value) {
  if (property==='fillToken' && object(value)) return {color:hex(value.color),variable:value.variable,name:value.name};
  return sampleValue(value);
}
// Durable guard data stays on this installation. Keys include the exact Figma file key.
const receiptDays = 7 * 24 * 60 * 60 * 1000;
const savedReceipts = new Map();
function receiptKey(p) {
  return ['pitchdog4', p.createdAt, encodeURIComponent(meta().fileKey), p.id].join('|');
}
async function receiptKeys() {
  const storage = figma.clientStorage;
  const keys = (await storage.keysAsync()).filter(k => k.startsWith('pitchdog4|'));
  keys.sort((a,b) => Number(b.split('|')[1]) - Number(a.split('|')[1]) || a.localeCompare(b));
  const kept = [];
  for (const key of keys) {
    if (kept.length < 32 && Number(key.split('|')[1]) + receiptDays > Date.now()) kept.push(key);
    else await storage.deleteAsync(key);
  }
  return kept;
}
async function restoreReceipts() {
  const fileKey = meta().fileKey;
  if (!fileKey) return;
  for (const key of await receiptKeys()) {
    if (key.split('|')[2] !== encodeURIComponent(fileKey)) continue;
    const item = await figma.clientStorage.getAsync(key);
    if (item && item.fileKey === fileKey && item.until > Date.now()) savedReceipts.set(item.id,item);
  }
}
async function storeReceipt(p) {
  const fileKey = meta().fileKey;
  if (!fileKey) return 'Session only. Figma did not supply a file key.';
  const item = {
    fileKey, id:p.id, createdAt:p.createdAt, until:p.createdAt + receiptDays,
    property:p.property, change:p.change, rootId:p.root.id, rootName:p.rootName, state:p.state,
    matched:p.matched, visual:p.visual, changes:p.changed.map(e => ({
      id:e.id, parent:e.parent, name:e.node.removed ? null : e.node.name,
      before:e.before, after:e.after, applied:e.applied, undone:!!e.undone
    }))
  };
  // Bound each record and the shared store. Screenshots are optional before sacrificing guard data.
  const bytes = value => encodeURIComponent(JSON.stringify(value)).replace(/%[0-9A-F]{2}/g,'x').length;
  let warning;
  try {
    if (bytes(item) > 96*1024 && item.visual) {delete item.visual;warning='Saved layer values. Images stay in this panel.';}
    if (bytes(item) > 96*1024) return 'Session only. Layer values exceed the 96 KiB receipt limit.';
    await figma.clientStorage.setAsync(receiptKey(p),item);
    const kept = await receiptKeys();
    if (!kept.includes(receiptKey(p))) return 'Session only. The receipt retention window has closed.';
    const keepSet = new Set(kept);
    for (const [id,old] of savedReceipts) if (!keepSet.has(receiptKey(old))) savedReceipts.delete(id);
    savedReceipts.set(item.id,item);
    p.until=item.until;
    return warning;
  } catch (error) {return 'Session only. Receipt storage unavailable: '+String(error.message || error);}
}
function receiptHistory() {
  forgetExpired();
  const all = new Map();
  for (const [id,p] of savedReceipts) {
    if (p.until <= Date.now()) {savedReceipts.delete(id);continue;}
    all.set(id,{id,createdAt:p.createdAt,state:p.state,rootName:p.rootName,property:p.property,
      matched:p.matched,changed:p.changes.length,expiresAt:p.until});
  }
  for (const [id,p] of previews) all.set(id,previewInfo(p));
  return Array.from(all.values()).sort((a,b)=>b.createdAt-a.createdAt);
}
async function hydrateReceipt(id,refs) {
  const existing=previews.get(id);
  if (existing && existing.until>Date.now()) return existing;
  const saved=savedReceipts.get(id);
  assert(saved && saved.fileKey===meta().fileKey && saved.until>Date.now(),'Unknown or expired preview in this file');
  const root=await figma.getNodeByIdAsync(saved.rootId);
  assert(root && !root.removed,'The receipt root was removed');
  const changed=await Promise.all(saved.changes.map(async e=>{
    const node=await figma.getNodeByIdAsync(e.id);
    return Object.assign({},e,{node:node || {removed:true}});
  }));
  return Object.assign({},saved,{root,changed,entries:[],matched:saved.matched});
}
async function thumbnail(node) {
  try {
    assert(node.type!=='PAGE' && typeof node.exportAsync==='function','Choose a frame, slide or other exportable layer for images.');
    const bytes=await node.exportAsync({format:'PNG',constraint:{type:'SCALE',value:Math.min(1,320/Math.max(1,node.width,node.height))}});
    assert(bytes.length<=64000,'Preview image exceeds 64 KB.');
    return {png:figma.base64Encode(bytes)};
  } catch(error) {return {error:String(error.message || error)};}
}
async function revealLayers(ids,refs) {
  assert(Array.isArray(ids) && ids.length>0 && ids.length<=100,'Choose 1–100 layer IDs to reveal');
  const nodes=await Promise.all(ids.map(id=>lookup(id,refs)));
  function pageOf(node) {
    for (let n=node;n;n=n.parent) if (n.type==='PAGE') return n;
  }
  const page=pageOf(nodes[0]);
  assert(page && nodes.every(n=>pageOf(n).id===page.id && n.type!=='PAGE'),'Choose layers on one page');
  if (figma.currentPage.id!==page.id) await figma.setCurrentPageAsync(page);
  figma.currentPage.selection=nodes;
  figma.viewport.scrollAndZoomIntoView(nodes);
  return nodes.map(summary);
}

// Read one scoped snapshot, keeping the response bounded independently of file size.
async function reviewRoot(ref,refs) {
  if (ref==='$selection' || ref===undefined) {
    const nodes=figma.currentPage.selection;
    assert(nodes.length===1,'Select exactly one layer or supply a root ID.');
    return nodes[0];
  }
  return scope(ref,refs);
}
function walkReview(root,visit) {
  let index=0;
  visit(root,index++);
  if ('children' in root) scan(root,{},node=>visit(node,index++),false);
  return index;
}
function tokenIds(node,field) {
  const bound=node.boundVariables && node.boundVariables[field];
  const refs=(Array.isArray(bound)?bound:[bound]).filter(Boolean);
  return refs.map(ref=>ref.id).filter(Boolean);
}
async function componentIdentity(node) {
  if (node.type!=='INSTANCE') return null;
  const main=await node.getMainComponentAsync();
  return main ? {id:main.id,key:main.key,name:main.name} : null;
}
// Compact, implementation-ready values. Defaults are omitted so a layer costs only what it says.
const round=(n,d)=>Math.round(n*Math.pow(10,d || 2))/Math.pow(10,d || 2);
function paintText(p) {
  if (p.type==='SOLID') return hex(p.color)+(p.opacity!==undefined && p.opacity<1 ? '/'+Math.round(p.opacity*100) : '');
  return p.type.toLowerCase().replace(/_/g,'-');
}
function paintList(list) {
  if (list===figma.mixed) return 'mixed';
  if (!Array.isArray(list)) return undefined;
  const shown=list.filter(p=>p.visible!==false);
  return shown.length ? shown.map(paintText) : undefined;
}
function lengthText(v) {
  if (v===figma.mixed) return 'mixed';
  if (!v) return undefined;
  if (v.unit==='AUTO') return 'auto';
  if (!v.value) return 0;
  return v.unit==='PERCENT' ? round(v.value)+'%' : round(v.value);
}
function effectText(e) {
  if (e.type==='DROP_SHADOW' || e.type==='INNER_SHADOW') {
    const a=e.color.a===undefined ? 1 : e.color.a;
    return (e.type==='INNER_SHADOW'?'inset ':'')+[e.offset.x,e.offset.y,e.radius,e.spread || 0].map(n=>round(n)).join(' ')+' '+hex(e.color)+(a<1?'/'+Math.round(a*100):'');
  }
  return e.type.toLowerCase().replace(/_/g,'-')+' '+round(e.radius || 0);
}
function field(node,key) { try {return node[key];} catch (error) {return undefined;} }
function styleOf(node,ids) {
  const out={}, mixed=v=>v===figma.mixed ? 'mixed' : v;
  if (node.visible===false) out.hidden=true;
  if (typeof node.opacity==='number' && node.opacity<1) out.opacity=round(node.opacity,3);
  if (node.rotation) out.rotation=round(node.rotation);
  const blend=field(node,'blendMode');
  if (blend && blend!=='NORMAL' && blend!=='PASS_THROUGH') out.blend=blend;
  if ('fills' in node && node.type!=='PAGE') {const fill=paintList(node.fills);if (fill) out.fill=fill;}
  if ('strokes' in node) {
    const stroke=paintList(node.strokes);
    if (stroke) out.stroke={paint:stroke,weight:mixed(node.strokeWeight),align:node.strokeAlign};
  }
  if ('cornerRadius' in node) {
    if (node.cornerRadius===figma.mixed) out.radius=[node.topLeftRadius,node.topRightRadius,node.bottomRightRadius,node.bottomLeftRadius];
    else if (node.cornerRadius) out.radius=node.cornerRadius;
  }
  if (Array.isArray(node.effects)) {const effects=node.effects.filter(e=>e.visible!==false).map(effectText);if (effects.length) out.effects=effects;}
  const auto=node.layoutMode && node.layoutMode!=='NONE', inAuto=node.parent && node.parent.layoutMode && node.parent.layoutMode!=='NONE';
  if (auto) {
    const padding=[node.paddingTop,node.paddingRight,node.paddingBottom,node.paddingLeft];
    if (padding.some(Boolean)) out.padding=padding;
    out.gap=node.primaryAxisAlignItems==='SPACE_BETWEEN' ? 'auto' : node.itemSpacing;
    out.align=[node.primaryAxisAlignItems,node.counterAxisAlignItems];
    if (node.layoutWrap==='WRAP') out.wrap=true;
  }
  if (auto || inAuto) {
    const h=field(node,'layoutSizingHorizontal'), v=field(node,'layoutSizingVertical');
    if (h || v) out.sizing=[h,v];
    if (inAuto && field(node,'layoutPositioning')==='ABSOLUTE') out.absolute=true;
  }
  if (node.type==='TEXT') {
    const name=node.fontName;
    const font={family:name===figma.mixed?'mixed':name.family,style:name===figma.mixed?'mixed':name.style,size:mixed(node.fontSize)};
    const weight=field(node,'fontWeight');if (weight!==undefined) font.weight=mixed(weight);
    const line=lengthText(node.lineHeight);if (line!==undefined) font.lineHeight=line;
    const tracking=lengthText(node.letterSpacing);if (tracking) font.letterSpacing=tracking;
    const align=field(node,'textAlignHorizontal');if (align && align!=='LEFT') font.align=align;
    const textCase=field(node,'textCase');if (textCase && textCase!=='ORIGINAL') font.case=mixed(textCase);
    const decoration=field(node,'textDecoration');if (decoration && decoration!=='NONE') font.decoration=mixed(decoration);
    out.font=font;
  }
  const styles={};
  for (const [key,name] of [['text','textStyleId'],['fill','fillStyleId'],['stroke','strokeStyleId'],['effect','effectStyleId']]) {
    const id=field(node,name);
    if (id===figma.mixed) styles[key]='mixed';
    else if (typeof id==='string' && id) {styles[key]=id;ids.styles.add(id);}
  }
  if (Object.keys(styles).length) out.styles=styles;
  return out;
}
// Resolve each referenced variable and style once per page of results.
async function dictionaries(ids) {
  const variables={}, styles={};
  await Promise.all(Array.from(ids.variables).slice(0,300).map(async id=>{
    try {
      const v=figma.variables && await figma.variables.getVariableByIdAsync(id);
      if (!v) return;
      variables[id]={name:v.name,type:v.resolvedType};
      if (v.codeSyntax && v.codeSyntax.WEB) variables[id].web=v.codeSyntax.WEB;
    } catch (error) {/* An inaccessible library variable keeps its ID. */}
  }));
  await Promise.all(Array.from(ids.styles).slice(0,300).map(async id=>{
    try {const st=typeof figma.getStyleByIdAsync==='function' && await figma.getStyleByIdAsync(id);if (st) styles[id]={name:st.name,type:st.type};}
    catch (error) {/* Keep the ID. */}
  }));
  return {variables,styles};
}
async function handoff(c,refs) {
  const root=await reviewRoot(c.root,refs);
  const limit=integer(c.limit,40,0,200), offset=integer(c.offset,0,0,20000), styled=c.style!==false;
  const nodes=[], types=Object.create(null), ids={variables:new Set(),styles:new Set()};
  const total=walkReview(root,(node,i)=>{
    types[node.type]=(types[node.type] || 0)+1;
    if (i>=offset && nodes.length<limit) nodes.push(node);
  });
  const layers=await Promise.all(nodes.map(async node=>{
    const item=Object.assign(summary(node),{parent:node.parent && node.parent.id});
    if (Number.isFinite(node.width)) item.bounds=[node.x,node.y,node.width,node.height];
    if (node.type==='TEXT') {item.text=node.characters.slice(0,240);if (node.characters.length>240) item.textTruncated=true;}
    if (node.layoutMode && node.layoutMode!=='NONE') item.layout=node.layoutMode;
    if (node.type==='INSTANCE') {
      item.component=await componentIdentity(node);
      const props=styled && field(node,'componentProperties');
      if (props && Object.keys(props).length) {item.props={};for (const key of Object.keys(props)) item.props[key]=props[key].value;}
    }
    if (node.boundVariables) {
      const tokens=Object.create(null);
      for (const key of Object.keys(node.boundVariables)) {
        const found=tokenIds(node,key);
        if (found.length) {tokens[key]=found;found.forEach(id=>ids.variables.add(id));}
      }
      if (Object.keys(tokens).length) item.tokens=tokens;
    }
    if (styled) Object.assign(item,styleOf(node,ids));
    return item;
  }));
  const result={file:meta(),root:summary(root),total,types,offset,next:offset+layers.length<total && limit?offset+layers.length:null,layers};
  if (styled) Object.assign(result,await dictionaries(ids));
  return result;
}
async function catalog(c,refs) {
  const limit=integer(c.limit,20,0,100), offset=integer(c.offset,0,0,20000);
  const query=String(c.search || '').toLowerCase(), items=[];
  const kind=c.kind || 'variable';
  assert(['variable','collection','component','font','style'].includes(kind),'Choose variable, collection, style, component or font');
  let total=0;
  function add(value) {
    if (!value.name.toLowerCase().includes(query)) return;
    if (total++>=offset && items.length<limit) items.push(value);
  }
  if (kind==='component') {
    const root=await reviewRoot(c.root || '$page',refs);
    walkReview(root,n=>{if (n.type==='COMPONENT' || n.type==='COMPONENT_SET') add(Object.assign(summary(n),{key:n.key}));});
  } else if (kind==='font') {
    // Fonts in use, most used first. A deck's brand pair is usually the top two.
    const root=await reviewRoot(c.root || '$page',refs), counts=new Map();
    walkReview(root,n=>{
      if (n.type!=='TEXT') return;
      const fonts=n.fontName!==figma.mixed ? [n.fontName] : n.getRangeAllFontNames(0,n.characters.length);
      const seen=new Set();
      for (const f of fonts) {const k=f.family+'\u0000'+f.style;if (!seen.has(k)) {seen.add(k);counts.set(k,(counts.get(k) || 0)+1);}}
    });
    Array.from(counts).sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0])).forEach(([k,layers])=>{
      const [family,style]=k.split('\u0000');add({name:family+' '+style,family,style,layers});
    });
  } else if (kind==='style') {
    for (const [type,method] of [['TEXT','getLocalTextStylesAsync'],['PAINT','getLocalPaintStylesAsync'],['EFFECT','getLocalEffectStylesAsync'],['GRID','getLocalGridStylesAsync']]) {
      if (typeof figma[method]!=='function') continue;
      for (const st of await figma[method]()) {
        const item={id:st.id,key:st.key,name:st.name,type};
        if (type==='TEXT' && st.fontName) item.font=st.fontName.family+' '+st.fontName.style+' '+st.fontSize;
        if (type==='PAINT') item.paints=paintList(st.paints);
        add(item);
      }
    }
  } else {
    assert(figma.variables,'This editor does not expose local variables');
    if (kind==='variable') {
      const values=await figma.variables.getLocalVariablesAsync();
      const collections=new Map((await figma.variables.getLocalVariableCollectionsAsync()).map(col=>[col.id,col]));
      for (const v of values) {
        const col=collections.get(v.variableCollectionId), raw=col && v.valuesByMode ? v.valuesByMode[col.defaultModeId] : undefined;
        const item={id:v.id,key:v.key,name:v.name,type:v.resolvedType,collectionId:v.variableCollectionId};
        if (col) item.collection=col.name;
        if (raw && raw.type==='VARIABLE_ALIAS') item.value={alias:raw.id};
        else if (raw && v.resolvedType==='COLOR') item.value=hex(raw)+(raw.a!==undefined && raw.a<1 ? '/'+Math.round(raw.a*100) : '');
        else if (raw!==undefined) item.value=raw;
        if (v.codeSyntax && v.codeSyntax.WEB) item.web=v.codeSyntax.WEB;
        add(item);
      }
    } else {
      const collections=await figma.variables.getLocalVariableCollectionsAsync();
      for (const v of collections) add({id:v.id,key:v.key,name:v.name,modes:v.modes,defaultModeId:v.defaultModeId});
    }
  }
  return {kind,total,offset,items};
}
function auditRule(rule) {
  assert(object(rule),'Each rule must be an object');
  checkFilter(rule.where || {});
  const needed={solidFillToken:[],binding:['field'],component:['key'],mode:['collectionId','modeId'],fontFamily:[],textStyle:[],minFontSize:[],contrast:[],absent:[]};
  assert(Object.prototype.hasOwnProperty.call(needed,rule.kind),'Unknown audit rule '+rule.kind+'. Rules: '+Object.keys(needed).join(', '));
  for (const k of needed[rule.kind]) assert(typeof rule[k]==='string' && rule[k].length,'Missing audit rule field '+k);
  if (rule.variableId!==undefined) assert(typeof rule.variableId==='string' && rule.variableId,'Invalid variable ID');
  if (rule.kind==='fontFamily') assert(Array.isArray(rule.families) && rule.families.length>0 && rule.families.length<=50 &&
    rule.families.every(f=>typeof f==='string' && f.length),'fontFamily needs families, for example ["Inter","Söhne"]');
  if (rule.kind==='minFontSize') assert(Number.isFinite(rule.size) && rule.size>0,'minFontSize needs a size in px');
  if (rule.kind==='contrast') for (const k of ['min','largeMin']) assert(rule[k]===undefined || (Number.isFinite(rule[k]) && rule[k]>=1 && rule[k]<=21),k+' must be a ratio from 1 to 21');
  if (rule.kind==='textStyle' && rule.styleId!==undefined) assert(typeof rule.styleId==='string' && rule.styleId,'Invalid text style ID');
  if (rule.kind==='absent') assert(Object.keys(rule.where || {}).length,'absent needs a where filter, for example {"textContains":"lorem"}');
}
const textRules=new Set(['fontFamily','textStyle','minFontSize','contrast']);
function families(node) {
  const fonts=node.fontName!==figma.mixed ? [node.fontName] : node.getRangeAllFontNames(0,node.characters.length);
  return Array.from(new Set(fonts.map(f=>f.family)));
}
function smallest(node) {
  return node.fontSize!==figma.mixed ? node.fontSize : Math.min.apply(null,node.getStyledTextSegments(['fontSize']).map(s=>s.fontSize));
}
// WCAG 2 contrast against what is painted behind the text box. Images, gradients and partial cover are reported as unverified, not passed.
function luminance(c) {
  const ch=v=>v<=0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055,2.4);
  return 0.2126*ch(c.r)+0.7152*ch(c.g)+0.0722*ch(c.b);
}
function mix(top,alpha,under) { return {r:top.r*alpha+under.r*(1-alpha),g:top.g*alpha+under.g*(1-alpha),b:top.b*alpha+under.b*(1-alpha)}; }
function covers(outer,inner) {
  return !!outer && outer.x<=inner.x+0.5 && outer.y<=inner.y+0.5 &&
    outer.x+outer.width>=inner.x+inner.width-0.5 && outer.y+outer.height>=inner.y+inner.height-0.5;
}
function backdrop(text) {
  const box=text.absoluteBoundingBox;
  if (!box) return {unknown:'no bounds'};
  const layers=[];
  let budget=400;
  // Paints of one layer, topmost first. True once an opaque paint completes the stack.
  function own(node,paints) {
    if (paints===figma.mixed) return 'mixed fill';
    if (!Array.isArray(paints)) return false;
    const alpha=typeof node.opacity==='number' ? node.opacity : 1;
    for (let k=paints.length-1;k>=0;k--) {
      const p=paints[k];
      if (p.visible===false || p.opacity===0) continue;
      if (p.type!=='SOLID') return p.type.indexOf('GRADIENT')===0 ? 'gradient' : p.type.toLowerCase();
      const a=(p.opacity===undefined ? 1 : p.opacity)*alpha;
      layers.push({color:p.color,alpha:a});
      if (a>=0.999) return true;
    }
    return false;
  }
  function under(node) {
    if (--budget<0) return 'too many layers';
    if (node.visible===false || !covers(node.absoluteBoundingBox,box)) return false;
    if ('children' in node) for (let k=node.children.length-1;k>=0;k--) {const r=under(node.children[k]);if (r) return r;}
    return 'fills' in node ? own(node,node.fills) : false;
  }
  let found=false;
  for (let child=text;child.parent && child.parent.type!=='DOCUMENT' && !found;child=child.parent) {
    const parent=child.parent, siblings=parent.children;
    for (let k=siblings.indexOf(child)-1;k>=0 && !found;k--) found=under(siblings[k]);
    if (found) break;
    if (parent.type==='PAGE') found=own(parent,parent.backgrounds);
    else if (covers(parent.absoluteBoundingBox,box) && 'fills' in parent) found=own(parent,parent.fills);
  }
  if (typeof found==='string') return {unknown:found};
  if (!found) return {unknown:'no opaque background'};
  let color=layers[layers.length-1].color;
  for (let k=layers.length-2;k>=0;k--) color=mix(layers[k].color,layers[k].alpha,color);
  return {color};
}
function contrastOf(node) {
  const paints=node.fills;
  if (!Array.isArray(paints)) return {unknown:'mixed text color'};
  const shown=paints.filter(p=>p.visible!==false && p.opacity!==0);
  if (shown.length!==1 || shown[0].type!=='SOLID') return {unknown:shown.length ? 'text paint' : 'no text fill'};
  const behind=backdrop(node);
  if (behind.unknown) return behind;
  const alpha=(shown[0].opacity===undefined ? 1 : shown[0].opacity)*(typeof node.opacity==='number' ? node.opacity : 1);
  const fg=mix(shown[0].color,alpha,behind.color), a=luminance(fg), b=luminance(behind.color);
  return {ratio:round((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)),text:hex(fg),background:hex(behind.color)};
}
async function audit(c,refs) {
  const root=await reviewRoot(c.root,refs);
  const rules=c.rules || [{kind:'solidFillToken'}];
  assert(Array.isArray(rules) && rules.length && rules.length<=16,'Choose 1–16 audit rules');
  rules.forEach(auditRule);
  const offset=integer(c.offset,0,0,320016), limit=integer(c.limit,20,0,200);
  const checks=rules.map((r,index)=>({index,kind:r.kind,matched:0,failed:0})), findings=[];
  let total=0;
  function finding(i,node,actual) {
    checks[i].failed++;
    if (total++>=offset && findings.length<limit) findings.push({rule:i,node:summary(node),actual});
  }
  const candidates=[];
  const visited=walkReview(root,node=>{
    for (let i=0;i<rules.length;i++) {
      const rule=rules[i];
      if (!matches(node,rule.where || {})) continue;
      if (textRules.has(rule.kind) && node.type!=='TEXT') continue;
      if (rule.kind==='absent') {checks[i].matched++;finding(i,node,node.type==='TEXT' ? sampleValue(node.characters) : node.name);continue;}
      if (rule.kind==='fontFamily') {
        checks[i].matched++;
        const off=families(node).filter(f=>rule.families.indexOf(f)<0);
        if (off.length) finding(i,node,off);
        continue;
      }
      if (rule.kind==='textStyle') {
        checks[i].matched++;
        const id=node.textStyleId;
        if (id===figma.mixed) finding(i,node,'mixed');
        else if (!id) finding(i,node,null);
        else if (rule.styleId && id!==rule.styleId) finding(i,node,id);
        continue;
      }
      if (rule.kind==='minFontSize') {
        checks[i].matched++;
        const size=smallest(node);
        if (size<rule.size) finding(i,node,size);
        continue;
      }
      if (rule.kind==='contrast') {
        checks[i].matched++;
        const r=contrastOf(node);
        if (r.unknown) {
          checks[i].unverified=(checks[i].unverified || 0)+1;
          const reasons=checks[i].reasons || (checks[i].reasons={});
          reasons[r.unknown]=(reasons[r.unknown] || 0)+1;
          continue;
        }
        const size=smallest(node), weight=typeof node.fontWeight==='number' ? node.fontWeight : 400;
        const large=size>=24 || (size>=18.66 && weight>=700);
        r.needed=large ? (rule.largeMin || 3) : (rule.min || 4.5);
        if (r.ratio<r.needed) finding(i,node,r);
        continue;
      }
      if (rule.kind==='solidFillToken') {
        if (!('fills' in node)) continue;
        const paints=node.fills;
        if (paints===figma.mixed) {checks[i].matched++;finding(i,node,'mixed fills');continue;}
        const solids=Array.isArray(paints)?paints.filter(p=>p.type==='SOLID' && p.visible!==false):[];
        if (!solids.length) continue;
        checks[i].matched++;
        if (!solids.every(p=>p.boundVariables && p.boundVariables.color &&
            (!rule.variableId || p.boundVariables.color.id===rule.variableId))) finding(i,node,'missing or different fill token');
      } else {
        checks[i].matched++;
        if (rule.kind==='component') {
          if (node.type==='INSTANCE') candidates.push({i,node});
          else finding(i,node,node.type);
        } else if (rule.kind==='binding') {
          const ids=tokenIds(node,rule.field);
          if (!(rule.variableId?ids.includes(rule.variableId):ids.length)) finding(i,node,ids);
        } else {
          const mode=node.resolvedVariableModes && node.resolvedVariableModes[rule.collectionId];
          if (mode!==rule.modeId) finding(i,node,mode || null);
        }
      }
    }
  });
  // Resolve each instance once, in bounded groups. Report in deterministic traversal order within this phase.
  const keys=new Map();
  for (let n=0;n<candidates.length;n+=32) {
    const group=candidates.slice(n,n+32);
    for (const {node} of group) if (!keys.has(node.id)) keys.set(node.id,componentIdentity(node));
    const identities=await Promise.all(group.map(({node})=>keys.get(node.id)));
    group.forEach(({i,node},j)=>{
      const actual=identities[j];
      if (!actual || actual.key!==rules[i].key) finding(i,node,actual && actual.key);
    });
  }
  return {root:summary(root),visited,passed:checks.every(r=>r.kind==='absent' ? !r.failed : r.matched>0 && !r.failed),
    checks,total,offset,findings,next:limit && offset+findings.length<total?offset+findings.length:null};
}
let selectionTicket=null;
let pickToast=null;
function askForSelection(ticket,actor,hint) {
  if (pickToast) pickToast.cancel();
  pickToast=notify((hint ? hint+' ' : '')+(actor || 'Your agent')+' asks: '+ticket.prompt,{timeout:Math.max(1000,ticket.expires-Date.now()),
    button:{text:'Use selection',action:()=>{pickToast=null;answerSelection({id:ticket.id,accept:true});}}});
}
function selectionRequest(c,refs) {
  if (selectionTicket && selectionTicket.state==='waiting' && selectionTicket.expires<=Date.now()) selectionTicket.state='expired';
  if (c.op==='selectionStatus') {
    assert(selectionTicket && selectionTicket.id===c.id,'Unknown selection request in this panel');
    return selectionTicket;
  }
  assert(!selectionTicket || selectionTicket.state!=='waiting','A selection request is already waiting');
  assert(typeof c.prompt==='string' && c.prompt.trim() && c.prompt.length<=240,'Supply a short selection prompt');
  selectionTicket={id:'pick-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2),
    prompt:c.prompt,state:'waiting',expires:Date.now()+120000,actor:refs.actor || null};
  figma.ui.postMessage({type:'pick',ticket:selectionTicket});
  askForSelection(selectionTicket,refs.actor);
  return selectionTicket;
}
function answerSelection(msg) {
  if (!selectionTicket || selectionTicket.id!==msg.id || selectionTicket.state!=='waiting') return;
  if (Date.now()>=selectionTicket.expires) selectionTicket.state='expired';
  else if (!msg.accept) selectionTicket.state='cancelled';
  else {
    const nodes=figma.currentPage.selection;
    if (!nodes.length || nodes.length>100) {
      figma.ui.postMessage({type:'pick',ticket:selectionTicket,error:'Select 1–100 layers first.'});
      askForSelection(selectionTicket,selectionTicket.actor,'Select 1–100 layers first.');
      return;
    }
    selectionTicket.page=summary(figma.currentPage);
    selectionTicket.layers=nodes.map(summary);
    selectionTicket.state='confirmed';
  }
  if (pickToast) {pickToast.cancel();pickToast=null;}
  figma.ui.postMessage({type:'pick',ticket:selectionTicket});
}
// A cursor belongs to exactly one observation interval on one page.
let watch=null;
function stopWatch() {
  if (watch) {watch.page.off('nodechange',watch.listener);watch=null;}
}
function startWatch() {
  stopWatch();
  const page=figma.currentPage;
  assert(typeof page.on==='function','This editor does not expose page change events.');
  const stream={id:'watch-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2),
    page,events:[],cursor:0};
  stream.listener=event=>{
    for (const change of event.nodeChanges) {
      stream.events.push({cursor:++stream.cursor,id:change.id || (change.node && change.node.id),kind:change.type,
        properties:change.properties || []});
    }
    if (stream.events.length>256) stream.events=stream.events.slice(-256);
  };
  page.on('nodechange',stream.listener);
  watch=stream;
}
function changeFeed(c) {
  if (!watch) return {active:false};
  const after=integer(c.after,0,0,Number.MAX_SAFE_INTEGER);
  if (c.stream!==undefined) assert(c.stream===watch.id,'Observation restarted. Read the new stream from its beginning.');
  assert(!after || c.stream===watch.id,'A cursor requires its stream ID');
  assert(after<=watch.cursor,'Cursor is beyond this stream');
  const first=watch.events.length?watch.events[0].cursor:1;
  const events=watch.events.filter(e=>e.cursor>after).slice(0,integer(c.limit,50,1,256));
  return {active:true,stream:watch.id,page:summary(watch.page),gap:after<first-1,events,
    next:events.length?events[events.length-1].cursor:after,latest:watch.cursor};
}

function forgetExpired() {
  for (const [id,p] of previews) if (p.until<Date.now()) previews.delete(id);
}
async function planEdit(c,refs) {
  assert(typeof c.root==='string','A bulk edit needs an explicit root ID');
  checkFilter(c.where);
  assert(Object.keys(c.where).length,'Specify at least one filter for the bulk edit');
  const property=validateChange(c.change), root=await scope(c.root,refs), context={};
  for(let n=root;n && n.type!=='DOCUMENT';n=n.parent) assert(n.type!=='INSTANCE','Bulk edits require a root outside component instances');
  if (property==='fillToken') {
    assert(figma.variables && typeof figma.variables.setBoundVariableForPaint==='function','This editor cannot bind color variables');
    context.variable=await figma.variables.getVariableByIdAsync(c.change.fillToken);
    assert(context.variable && context.variable.resolvedType==='COLOR','fillToken needs a color variable ID. Find one with catalog kind variable.');
  }
  let size=0;
  const entries=[], changed=[];
  const counts=scan(root,c.where,node=>{
    assert(entries.length<maxMatches,'More than 1,000 targets. Narrow the scope.');
    const before=propertyValue(node,property);
    const after=nextValue(node,property,c.change,before,context);
    const entry={node,id:node.id,parent:node.parent.id,before,after};
    size+=JSON.stringify([before,after]).length+100;
    assert(size<=500000,'Preview exceeds its memory budget. Narrow the scope.');
    entries.push(entry);
    if (!equivalent(property,before,after)) {
      if (property==='replaceText') assert(runsUniform(node,occurrences(before,c.change.replaceText.from),c.change.replaceText.from.length),
        'Mixed styling inside "'+c.change.replaceText.from+'" on '+node.id+'. Each replaced run needs one style.');
      changed.push(entry);
    }
  },true);
  forgetExpired();
  const id='edit-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  const p={id,createdAt:Date.now(),property,change:c.change,root,rootName:root.name,where:c.where,entries,matched:entries.length,changed,state:'planned',until:Date.now()+previewTTL};
  if (c.visual===true) p.visual={before:await thumbnail(root)};
  rememberPreview(p);
  announceEdit(p);
  return {id,state:p.state,property,root:summary(root),matched:entries.length,changed:changed.length,skippedInstances:counts.skippedInstances,
    sample:changed.slice(0,3).map(e=>({id:e.id,before:shown(property,e.before),after:shown(property,e.after)}))};
}
function rememberPreview(p) {
  if (!previews.has(p.id) && previews.size>=16) {
    const oldestDisposable=Array.from(previews.values()).find(item=>item.state!=='applied');
    previews.delete(oldestDisposable ? oldestDisposable.id : previews.keys().next().value);
  }
  previews.set(p.id,p);
}
async function previewById(id,refs) {
  forgetExpired();
  const resolved=typeof id==='string' && id[0]==='@' ? refs.aliases.get(id.slice(1)) : id;
  return hydrateReceipt(resolved,refs);
}
function previewInfo(p) {
  return {id:p.id,createdAt:p.createdAt,state:p.state,rootName:p.rootName,property:p.property,matched:p.matched,changed:p.changed.length,expiresAt:p.until};
}
async function inspectPreview(c,refs) {
  const id=typeof c.id==='string' && c.id[0]==='@'?refs.aliases.get(c.id.slice(1)):c.id;
  const offset=integer(c.offset,0,0,maxMatches),limit=integer(c.limit,25,1,100);
  const saved=savedReceipts.get(id);
  if (!previews.has(id) && saved && saved.until>Date.now()) {
    // Review remains available even when a collaborator has deleted the original layers.
    return {id,state:saved.state,rootName:saved.rootName,property:saved.property,matched:saved.matched,
      changed:saved.changes.length,createdAt:saved.createdAt,expiresAt:saved.until,offset,visual:c.visual?saved.visual:undefined,
      changes:saved.changes.slice(offset,offset+limit).map(e=>({id:e.id,name:e.name,before:shown(saved.property,e.before),after:shown(saved.property,e.after),restored:e.undone}))};
  }
  const p=await previewById(c.id,refs);
  return Object.assign(previewInfo(p),{visual:c.visual?p.visual:undefined,offset,changes:p.changed.slice(offset,offset+limit).map(e=>({id:e.id,name:e.node.removed?null:e.node.name,before:shown(p.property,e.before),after:shown(p.property,e.after),restored:!!e.undone}))});
}
const propertyNames={opacity:'opacity',visible:'visibility',name:'layer names',fillColor:'fill color',strokeColor:'stroke color',
  cornerRadius:'corner radius',fontSize:'font size',fillToken:'color token',replaceText:'copy'};
function revertFromToast(id) {
  const run=async()=>{
    const r=await batch([{op:'revert',id}]);
    notify(r.ok ? 'Reverted '+r.results[0].changed+' layer'+(r.results[0].changed===1?'':'s') : r.error,{error:!r.ok,timeout:6000});
  };
  serial=serial.then(run,run);
}
function conflict(entry) { throw Error('Conflict on '+entry.id+'. Canvas values or placement changed. Inspect the file before retrying.'); }
function validateTargets(p,forward,targets) {
  assert(!p.root.removed,'The preview root was removed');
  for(let ancestor=p.root;ancestor && ancestor.type!=='DOCUMENT';ancestor=ancestor.parent)
    assert(ancestor.type!=='INSTANCE','The preview root moved inside an instance');
  if (forward) {
    const seen=new Set();
    scan(p.root,p.where,node=>seen.add(node.id),true);
    assert(seen.size===p.entries.length && p.entries.every(e=>seen.has(e.id)),'Conflict: the set of matching layers changed. Create a fresh preview.');
  }
  for (const entry of forward?p.entries:targets) {
    const node=entry.node;
    if (node.removed || !node.parent || node.parent.id!==entry.parent) conflict(entry);
    if (!forward) {
      let parent=node.parent;
      while(parent && parent!==p.root && parent.id!==p.root.id && parent.type!=='INSTANCE') parent=parent.parent;
      if (!parent || parent.id!==p.root.id) conflict(entry);
    }
    const expected=forward?entry.before:entry.applied;
    if (!equivalent(p.property,propertyValue(node,p.property),expected)) conflict(entry);
  }
}
function announceEdit(p) {
  figma.ui.postMessage({type:'bulkActivity',id:p.id,rootName:p.rootName,property:p.property,state:p.state,count:p.changed.length,until:p.until});
}
async function finishEdit(c,refs) {
  const p=await previewById(c.id,refs), id=p.id, forward=c.op==='apply';
  const complete=forward?'applied':'reverted', required=forward?'planned':'applied';
  if (c.expectCount!==undefined) assert(c.expectCount===p.changed.length,'Expected changed layer count differs from the preview');
  let targets=p.changed;
  if (c.ids!==undefined) {
    assert(!forward && Array.isArray(c.ids) && c.ids.length>0 && c.ids.length<=maxMatches,'Choose layer IDs for a revert');
    const ids=new Set(c.ids);
    targets=targets.filter(e=>ids.has(e.id));
    assert(targets.length===ids.size,'A selected layer is outside this receipt');
  }
  if (p.state===complete) return {id,state:complete,changed:p.changed.length,repeated:true};
  assert(p.state===required || (!forward && p.state==='partiallyReverted'),'Preview is '+p.state);
  if (!forward) {
    targets=targets.filter(e=>!e.undone);
    if (!targets.length && p.changed.length) return {id,state:p.state,changed:0,repeated:true};
  }
  if (p.property==='replaceText' || p.property==='fontSize') {
    for (const entry of targets) assert(!entry.node.removed,'A target was removed');
    await Promise.all(targets.map(e=>loadFonts(e.node,{characters:true})));
  }
  // Retire an older on-disk revert before mutation. A terminated VM cannot replay that obsolete state.
  const previous=savedReceipts.get(p.id);
  if (previous) {
    validateTargets(p,forward,targets);
    await figma.clientStorage.setAsync(receiptKey(p),Object.assign({},previous,{state:'interrupted'}));
    rememberPreview(p);
  }
  const touched=[];
  try {
    validateTargets(p,forward,targets);
    if (p.property==='replaceText') for (const e of targets) checkText(e.node,forward?e.after:e.before,e,p.change);
    for (const e of targets) {
      touch(e.node,refs);touched.push(e);
      writeValue(e.node,p.property,forward?e.after:e.before,e,p.change);
      const actual=propertyValue(e.node,p.property);
      assert(equivalent(p.property,actual,forward?e.after:e.before),'Figma normalized '+e.id+' to a different value');
      if (forward) e.applied=actual;
    }
  } catch(error) {
    const unrestored=[];
    for (const e of touched.reverse()) {
      const saved=forward?e.before:e.applied;
      try {
        if (!equivalent(p.property,propertyValue(e.node,p.property),saved)) writeValue(e.node,p.property,saved,e,p.change);
        if (!equivalent(p.property,propertyValue(e.node,p.property),saved)) unrestored.push(e.id);
      } catch (ignored) {unrestored.push(e.id);}
    }
    if (unrestored.length) {refs.modified=true;p.state='partial';await storeReceipt(p);announceEdit(p);throw Error('Partial change; inspect '+unrestored.join(', ')+'. '+error.message);}
    if (previous) await storeReceipt(p);
    throw error;
  }
  if (!forward) for (const entry of targets) entry.undone=true;
  p.state=(!forward && p.changed.some(e=>!e.undone))?'partiallyReverted':complete;
  p.until=Date.now()+previewTTL;
  if (targets.length) refs.modified=true;
  if (forward && p.visual) p.visual.after=await thumbnail(p.root);
  const warning=await storeReceipt(p);
  announceEdit(p);
  // The designer sees an agent's bulk change on the canvas and can take it back in one click.
  if (forward && targets.length && refs.actor) notify(refs.actor+' changed '+(propertyNames[p.property] || p.property)+' on '+targets.length+' layer'+(targets.length===1?'':'s'),
    {timeout:12000,button:{text:'Revert',action:()=>{revertFromToast(id);}}});
  return {id,state:p.state,changed:targets.length,warning};
}

// Agents look at their work. Render up to four layers so the longest side fits maxSize.
function fitScale(node,max) { return Math.min(4,max/Math.max(1,node.width || 1,node.height || 1)); }
async function view(c,refs) {
  const max=integer(c.maxSize,1024,64,2048);
  let nodes;
  if (c.ids!==undefined && c.ids!==null) {
    assert(Array.isArray(c.ids) && c.ids.length>=1 && c.ids.length<=4,'Choose 1–4 layer IDs to view');
    nodes=await Promise.all(c.ids.map(id=>lookup(id,refs)));
  } else {
    nodes=figma.currentPage.selection.slice(0,4);
    if (!nodes.length && figma.editorType==='slides' && figma.currentPage.focusedSlide) nodes=[figma.currentPage.focusedSlide];
    assert(nodes.length,'Nothing is selected. Ask the designer to select a layer, or pass ids.');
  }
  const views=[];
  let budget=16000000;
  for (const node of nodes) {
    const item=summary(node);
    if (Number.isFinite(node.width)) item.bounds=[node.x,node.y,node.width,node.height];
    try {
      assert(node.type!=='PAGE' && typeof node.exportAsync==='function','This layer cannot be rendered. View a frame, slide or other layer.');
      const scale=fitScale(node,max);
      const bytes=await node.exportAsync({format:'PNG',constraint:{type:'SCALE',value:scale}});
      assert(bytes.length<=budget,'Images exceed the reply budget. Use a smaller maxSize.');
      budget-=bytes.length;
      Object.assign(item,{format:'PNG',scale:Math.round(scale*1000)/1000,base64:figma.base64Encode(bytes)});
    } catch (error) {item.error=String(error.message || error);}
    views.push(item);
  }
  const selected=figma.currentPage.selection.length;
  return {page:summary(figma.currentPage),selected,views,more:c.ids?undefined:Math.max(0,selected-4) || undefined};
}

// The helper stages content by digest. The panel transfers only missing bytes.
const assetCache=new Map();
let assetBytes=0;
function stageAssets(incoming,required) {
  const pinned=new Set(required || []);
  for (const id of Object.keys(incoming || {})) {
    if (!pinned.has(id) || assetCache.has(id)) continue;
    const value=incoming[id],bytes=figma.base64Decode(typeof value==='string'?value:value.original);
    const image=typeof value==='string'?null:figma.createImage(value.png);
    assetCache.set(id,{bytes,image});assetBytes+=bytes.length;
  }
  for (const id of pinned) {
    const item=assetCache.get(id);
    assert(item,'A required asset was evicted. Retry before editing.');
    assetCache.delete(id);assetCache.set(id,item);
  }
  for (const [id,item] of assetCache) {
    if (assetBytes<=24*1024*1024 && assetCache.size<=128) break;
    if (!pinned.has(id)) {assetCache.delete(id);assetBytes-=item.bytes.length;}
  }
}
// Motion media. One command places a video or GIF, swaps one that is already there, or adjusts it.
// The helper streams raw bytes once per file; after that only the Figma hash is kept.
const mediaHashes=new Map();
const fits={cover:'FILL',fill:'FILL',contain:'FIT',fit:'FIT',crop:'CROP',tile:'TILE',FILL:'FILL',FIT:'FIT',CROP:'CROP',TILE:'TILE'};
const focusPoints={center:[.5,.5],top:[.5,0],bottom:[.5,1],left:[0,.5],right:[1,.5],'top-left':[0,0],'top-right':[1,0],'bottom-left':[0,1],'bottom-right':[1,1]};
const mediaContainers=new Set(['FRAME','COMPONENT','COMPONENT_SET','SECTION','SLIDE','GROUP']);
const filterNames=['exposure','contrast','saturation','temperature','tint','highlights','shadows'];
function mediaPaint(node) {
  if (!('fills' in node) || node.fills===figma.mixed) return -1;
  return node.fills.findIndex(p=>p.type==='VIDEO' || p.type==='IMAGE');
}
function sniffKind(bytes) {
  const b=bytes;
  if (b[0]===0x47 && b[1]===0x49 && b[2]===0x46) return 'image';
  if (b[0]===0x89 && b[1]===0x50 && b[2]===0x4e) return 'image';
  if (b[0]===0xff && b[1]===0xd8) return 'image';
  return 'video';
}
async function mediaSource(c,refs) {
  let known=mediaHashes.get(c.media);
  if (known) {mediaHashes.delete(c.media);mediaHashes.set(c.media,known);return known;}
  const bytes=refs.media && refs.media[c.media];
  assert(bytes && bytes.length,'Media bytes were not staged. Retry the command.');
  const kind=sniffKind(bytes);
  if (kind==='image') known={kind,hash:figma.createImage(bytes).hash};
  else {
    assert(typeof figma.createVideoAsync==='function','This Figma version cannot place video from plugins. Update Figma.');
    try {known={kind,hash:(await figma.createVideoAsync(bytes)).hash};}
    catch (error) {
      throw Error('Figma refused the video: '+String(error.message || error)+'. Placing video needs a paid Figma plan (Professional, Organization or Education) and an MP4, MOV or WebM file under 100 MB.');
    }
  }
  mediaHashes.set(c.media,known);
  if (mediaHashes.size>256) mediaHashes.delete(mediaHashes.keys().next().value);
  return known;
}
function cropFor(node,source,focus,rotation) {
  let mw=source && source.width, mh=source && source.height;
  if (!mw || !mh || !node.width || !node.height) return null;
  if (rotation===90 || rotation===270) [mw,mh]=[mh,mw];
  const point=Array.isArray(focus)?focus:object(focus)?[focus.x,focus.y]:focusPoints[focus];
  assert(point && point.every(v=>Number.isFinite(v) && v>=0 && v<=1),'focus is center, top, bottom, left, right, a corner like top-left, or {x,y} from 0 to 1');
  const a=node.width/node.height, m=mw/mh;
  let w=1,h=1;
  if (m>a) w=a/m; else h=m/a;
  return [[w,0,(1-w)*point[0]],[0,h,(1-h)*point[1]]];
}
function buildPaint(c,old,known,node,source) {
  const paint=old ? JSON.parse(JSON.stringify(old)) : {};
  const transform=paint.videoTransform || paint.imageTransform;
  delete paint.videoTransform;delete paint.imageTransform;
  if (known) {
    paint.type=known.kind==='video'?'VIDEO':'IMAGE';
    delete paint.videoHash;delete paint.imageHash;
    paint[known.kind==='video'?'videoHash':'imageHash']=known.hash;
  }
  const transformKey=paint.type==='VIDEO'?'videoTransform':'imageTransform';
  if (transform) paint[transformKey]=transform;
  if (c.fit!==undefined) {
    assert(fits[c.fit],'fit is cover, contain, crop or tile');
    paint.scaleMode=fits[c.fit];
  }
  if (!paint.scaleMode) paint.scaleMode='FILL';
  if (c.rotation!==undefined) {
    assert([0,90,180,270].includes(c.rotation),'rotation is 0, 90, 180 or 270');
    paint.rotation=c.rotation;
  }
  if (c.crop!==undefined) {
    assert(object(c.crop) && ['x','y','width','height'].every(k=>Number.isFinite(c.crop[k])) && c.crop.width>0 && c.crop.height>0,'crop is {x,y,width,height} as fractions of the media, from 0 to 1');
    paint.scaleMode='CROP';paint[transformKey]=[[c.crop.width,0,c.crop.x],[0,c.crop.height,c.crop.y]];
  } else if (c.focus!==undefined && c.focus!=='center' && paint.scaleMode==='FILL') {
    const t=cropFor(node,source,c.focus,paint.rotation || 0);
    if (t) {paint.scaleMode='CROP';paint[transformKey]=t;}
  }
  if (paint.scaleMode!=='CROP') delete paint[transformKey];
  if (c.tileScale!==undefined) {
    assert(Number.isFinite(c.tileScale) && c.tileScale>0 && c.tileScale<=10,'tileScale is above 0 and at most 10');
    paint.scaleMode='TILE';paint.scalingFactor=c.tileScale;
  }
  if (paint.scaleMode!=='TILE') delete paint.scalingFactor;
  if (c.opacity!==undefined) {
    assert(Number.isFinite(c.opacity) && c.opacity>=0 && c.opacity<=1,'opacity is 0 to 1');
    paint.opacity=c.opacity;
  }
  if (c.filters!==undefined) {
    assert(object(c.filters),'filters is an object like {"exposure":0.1,"saturation":-0.2}');
    const filters=Object.assign({},paint.filters);
    for (const key of Object.keys(c.filters)) {
      assert(filterNames.includes(key),'Filters are '+filterNames.join(', '));
      assert(Number.isFinite(c.filters[key]) && c.filters[key]>=-1 && c.filters[key]<=1,'Filter values are -1 to 1');
      filters[key]=c.filters[key];
    }
    paint.filters=filters;
  }
  if (c.blendMode!==undefined) paint.blendMode=c.blendMode;
  if (c.visible!==undefined) paint.visible=!!c.visible;
  return paint;
}
// Autoplay, loop and mute have no documented plugin API. Feature-detect the editor's property and read it back.
function setPlayback(node,c) {
  const want={};
  for (const key of ['autoplay','loop','muted']) if (c[key]!==undefined) want[key]=!!c[key];
  const manual='Set Autoplay, Loop and Mute in the Prototype panel, under Video.';
  let current;
  try {current=node.playbackSettings;} catch (error) {current=undefined;}
  if (!object(current)) return Object.keys(want).length?{applied:false,requested:want,note:'This Figma version gives plugins no playback setting. '+manual}:undefined;
  if (Object.keys(want).length) {
    try {node.playbackSettings=Object.assign({},current,want);}
    catch (error) {return {applied:false,requested:want,note:String(error.message || error)+'. '+manual};}
  }
  let after={};
  try {after=node.playbackSettings || {};} catch (error) {}
  const result={applied:Object.keys(want).every(k=>after[k]===want[k])};
  for (const key of ['autoplay','loop','muted']) if (after[key]!==undefined) result[key]=after[key];
  if (!result.applied) Object.assign(result,{requested:want,note:'Figma did not keep these. '+manual});
  return result;
}
const clickActions={'play-pause':'TOGGLE_PLAY_PAUSE',play:'PLAY',pause:'PAUSE',mute:'TOGGLE_MUTE_UNMUTE'};
async function setClick(node,choice) {
  assert(choice==='none' || clickActions[choice],'onClick is play-pause, play, pause, mute or none');
  if (typeof node.setReactionsAsync!=='function') return {applied:false,note:'This editor has no prototype interactions.'};
  const mine=r=>r.trigger && r.trigger.type==='ON_CLICK' && (r.actions || []).some(a=>a.type==='UPDATE_MEDIA_RUNTIME');
  const keep=(node.reactions || []).filter(r=>!mine(r));
  if (choice!=='none') keep.push({trigger:{type:'ON_CLICK'},actions:[{type:'UPDATE_MEDIA_RUNTIME',destinationId:node.id,mediaAction:clickActions[choice]}]});
  try {await node.setReactionsAsync(keep);return {applied:true,onClick:choice};}
  catch (error) {return {applied:false,note:String(error.message || error)};}
}
function boundsOf(node) {
  const b=node.absoluteBoundingBox;
  return b?{x:Math.round(b.x),y:Math.round(b.y),width:Math.round(b.width),height:Math.round(b.height)}:{x:node.x,y:node.y,width:node.width,height:node.height};
}
function sourceInfo(c) {
  const s=object(c.source)?c.source:{};
  const out={};
  for (const key of ['width','height','duration']) if (Number.isFinite(s[key]) && s[key]>0) out[key]=s[key];
  if (typeof s.name==='string') out.name=s.name.slice(0,120);
  return out;
}
async function placeMedia(c,refs) {
  assert(c.media===undefined || /^[a-f0-9]{64}$/.test(c.media),'media is a SHA-256 from pitchdog_media');
  assert(c.mode===undefined || ['auto','swap','layer','fill','frame'].includes(c.mode),'mode is auto, swap, layer, fill or frame');
  const source=sourceInfo(c), mode=c.mode || 'auto';
  let target=c.into!==undefined?await lookup(c.into,refs):null;
  if (!target && mode!=='frame' && figma.editorType==='slides') {
    target=figma.currentPage.focusedSlide;
    assert(target,'Open a slide or pass into with a slide ID');
  }
  if (target && target.type==='TEXT') throw Error('Text cannot hold video. Pass a frame, shape, slide or section as into.');
  if (target) assert(target.type!=='PAGE' && target.type!=='DOCUMENT','into takes a layer, not a page');
  const known=c.media?await mediaSource(c,refs):null;
  const poster=c.poster ? await mediaSource({media:c.poster},refs) : null;
  assert(!poster || poster.kind==='image','Poster must be a still image');
  let holder, placed, posterInfo, prior={}, previousVideo=false;
  if (!known) {
    assert(target,'Pass media to place, or into with the layer whose media to adjust');
    holder=mediaPaint(target)>=0?target:('children' in target ? target.children.find(n=>n.getPluginData && n.getPluginData('pitchdogMedia')==='1' && mediaPaint(n)>=0) || target.children.find(n=>mediaPaint(n)>=0) : null);
    assert(holder,'No video or image in this layer to adjust. Pass media to place one.');
    placed='adjusted';
  } else if (!target || mode==='frame') {
    const w0=source.width || 1280, h0=source.height || 720, wide=c.width!==undefined?c.width:Math.min(w0,1920);
    assert(Number.isFinite(wide) && wide>=1 && wide<=10000,'width is 1 to 10000');
    holder=figma.createFrame();
    holder.resize(Math.round(wide),Math.max(1,Math.round(wide*h0/w0)));
    if (target && 'appendChild' in target) target.appendChild(holder);
    if (Number.isFinite(c.x) && Number.isFinite(c.y)) {holder.x=c.x;holder.y=c.y;}
    else if (!target) {
      const center=figma.viewport.center;
      if (refs.grid) {
        const g=refs.grid;
        if (g.column===g.columns) {g.y+=g.height+48;g.x=0;g.height=0;g.column=0;}
        holder.x=Math.round(center.x+g.x);holder.y=Math.round(center.y+g.y);
        g.column++;g.x+=holder.width+48;g.height=Math.max(g.height,holder.height);
      } else {holder.x=Math.round(center.x-holder.width/2);holder.y=Math.round(center.y-holder.height/2);}
    }
    holder.fills=[];holder.clipsContent=true;
    placed='frame';
  } else if (mode==='swap' || (mode==='auto' && mediaPaint(target)>=0)) {
    assert(mediaPaint(target)>=0,'swap needs a layer that already holds a video or image');
    holder=target;placed='swap';
  } else if (mode==='layer' || (mode==='auto' && mediaContainers.has(target.type))) {
    assert(mediaContainers.has(target.type),'layer mode needs a frame, component, section, group or slide');
    const existing='children' in target ? target.children.find(n=>n.getPluginData && n.getPluginData('pitchdogMedia')==='1') : null;
    if (existing && c.replace!==false) {holder=existing;placed='swap';}
    else {
      holder=figma.createRectangle();
      if (target.type==='GROUP') {target.insertChild(0,holder);holder.x=target.x;holder.y=target.y;}
      else {
        target.insertChild(c.front?target.children.length:0,holder);
        if (target.layoutMode && target.layoutMode!=='NONE') holder.layoutPositioning='ABSOLUTE';
        holder.x=0;holder.y=0;
      }
      holder.resize(Math.max(0.01,target.width),Math.max(0.01,target.height));
      if ('constraints' in holder && target.type!=='GROUP') holder.constraints={horizontal:'STRETCH',vertical:'STRETCH'};
      if ('cornerRadius' in target && typeof target.cornerRadius==='number' && target.cornerRadius>0 && !target.clipsContent) holder.cornerRadius=target.cornerRadius;
      holder.setPluginData('pitchdogMedia','1');
      placed='layer';
    }
  } else {
    assert('fills' in target,'This layer cannot hold a fill. Pass a frame, shape or slide.');
    holder=target;placed='fill';
  }
  try {
    if (c.matchAspect && source.width && source.height) {
      const box=placed==='layer' || (placed==='swap' && holder!==target && target) ? target : holder;
      if (box.type!=='SLIDE' && typeof box.resize==='function') box.resize(box.width,Math.max(1,Math.round(box.width*source.height/source.width)));
    }
    const index=mediaPaint(holder), fills=index>=0 || placed==='fill' ? (holder.fills===figma.mixed?[]:holder.fills.slice()) : [];
    const old=index>=0?fills[index]:null;
    previousVideo=!!old && old.type==='VIDEO';
    if (previousVideo) prior=readPlayback(holder,old.visible!==false);
    const paint=buildPaint(c,old,known,holder,source.width?source:holder.getPluginData && holder.getPluginData('pitchdogSource')?JSON.parse(holder.getPluginData('pitchdogSource')):source);
    if (index>=0) fills[index]=paint;
    else if (placed==='fill' && c.replaceFills===false) fills.push(paint);
    else fills.splice(0,fills.length,paint);
    // Keep the still as an alternate fill on this layer. Never obscure playback
    // unless the caller explicitly chooses the still.
    const saved=holder.getPluginData && holder.getPluginData('pitchdogPoster');
    const slot=index>=0?index:Math.max(0,fills.length-1);
    const existing=saved && fills[slot+1] && fills[slot+1].imageHash===saved ? fills[slot+1] : null;
    assert((!poster && c.showPoster===undefined) || paint.type==='VIDEO','A poster needs a video');
    const posterHash=paint.type==='VIDEO' && c.poster!==null && (poster?poster.hash:existing && saved);
    assert(c.showPoster!==true || posterHash,'Attach a poster first');
    if (existing) fills.splice(slot+1,1);
    if (posterHash) {
      const show=c.showPoster===undefined ? !!(existing && existing.visible!==false) : !!c.showPoster;
      const still=buildPaint({},paint,{kind:'image',hash:posterHash},holder,{});
      still.visible=show;paint.visible=!show;
      fills.splice(slot+1,0,still);
      posterInfo={mode:'alternate-fill',showing:show?'poster':'video'};
    } else if (existing) paint.visible=true;
    if (JSON.stringify(fills)!==JSON.stringify(holder.fills)) holder.fills=fills;
    if ((saved || posterHash) && holder.setPluginData) holder.setPluginData('pitchdogPoster',posterHash || '');
    if (known && holder.setPluginData) holder.setPluginData('pitchdogSource',JSON.stringify(source));
    if (c.name!==undefined || placed==='frame' || placed==='layer') holder.name=String(c.name || source.name || (known && known.kind==='image'?'Image':'Video')).slice(0,200);
  } catch (error) {
    if (placed==='frame' || placed==='layer') holder.remove();
    throw error;
  }
  refs.nodes.set(holder.id,holder);
  const isVideo=holder.fills!==figma.mixed && holder.fills.some(p=>p.type==='VIDEO');
  // New motion behaves like motion on the web: it plays, loops and stays silent unless asked otherwise.
  const desired=previousVideo?prior:{autoplay:true,loop:true,muted:true};
  for (const key of ['autoplay','loop','muted']) if (c[key]!==undefined) desired[key]=!!c[key];
  const playback=isVideo?setPlayback(holder,desired) || {applied:false,note:'Playback flags unavailable. Verify in Prototype → Video.'}:undefined;
  if (isVideo && holder.setPluginData) holder.setPluginData('pitchdogPlayback',JSON.stringify(desired));
  const click=isVideo && c.onClick!==undefined?await setClick(holder,c.onClick):undefined;
  if (c.reveal) {figma.currentPage.selection=[holder];figma.viewport.scrollAndZoomIntoView([holder]);}
  const paint=holder.fills.find(p=>p.type==='VIDEO' || p.type==='IMAGE');
  const out=Object.assign(summary(holder),{placed,kind:paint.type==='VIDEO'?'video':'image',fit:Object.keys(fits).find(k=>fits[k]===paint.scaleMode),bounds:boundsOf(holder)});
  if (holder.parent) out.parent=summary(holder.parent);
  if (Object.keys(source).length) out.media=source;
  if (posterInfo) out.poster=posterInfo;
  if (playback) out.playback=playback;
  if (click) out.click=click;
  for (const key of ['rotation','opacity','filters','scalingFactor']) if (paint[key]!==undefined) out[key]=paint[key];
  return out;
}
function nativeAsset(id) {
  const a=assetCache.get(id);assert(a,'Missing staged asset');return a;
}
function nativeImage(id) {
  const a=nativeAsset(id);
  if (!a.image) a.image=figma.createImage(a.bytes);
  return a.image;
}
function scriptText(bytes) {
  // Figma's plugin VM does not provide TextDecoder on all desktop versions.
  let parts=[];
  for (let i=0;i<bytes.length;i+=4096) parts.push(String.fromCharCode.apply(null,bytes.subarray(i,i+4096)));
  return decodeURIComponent(parts.join('').replace(/[\x80-\xff%]/g,c=>'%'+c.charCodeAt(0).toString(16).padStart(2,'0')));
}
async function nativeScript(c,refs) {
  const src=nativeAsset(c.source);
  assert(src.bytes.length<=512*1024,'Script exceeds 512 KiB');
  if (!src.run) {
    const code=scriptText(src.bytes);
    // Source is explicitly registered by a local client and runs in Figma's plugin sandbox.
    const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
    src.run=typeof AsyncFunction==='function'?new AsyncFunction('figma','bridge','args',code):
      eval('(async function(figma, bridge, args){'+code+'\n})');
  }
  const files=c.attachments || {};
  function attachment(name) {assert(Object.prototype.hasOwnProperty.call(files,name),'Unknown attachment '+name);return files[name];}
  const bridge={touch:node=>touch(node,refs),names:Object.keys(files),file:name=>nativeAsset(attachment(name)).bytes.slice(),image:name=>nativeImage(attachment(name))};
  const page=figma.currentPage,observe=figma.editorType==='slides' && page.on && page.off;
  const changed=event=>{for (const change of event.nodeChanges) if (change.node && !change.node.removed) touch(change.node,refs);};
  let result;
  let watching=false;
  if (observe) try {page.on('nodechange',changed);watching=true;} catch { /* bridge.touch() remains available. */ }
  try {
    result=await src.run(figma,bridge,c.args===undefined?null:c.args);
    if (watching && typeof setTimeout==='function') await new Promise(done=>setTimeout(done,0));
  } finally {if (watching) page.off('nodechange',changed);}
  if (result===undefined) return null;
  const plain=JSON.stringify(result);
  assert(plain && plain.length<10000000,'Script returned too much data or a non-JSON value');
  return JSON.parse(plain);
}

// Position is the top-left of the visual bounds, relative to the slide unless
// space is "page". A tie is never silently resolved by document order.
async function locate(c,refs) {
  const root=c.root ? await lookup(c.root,refs) : figma.currentPage.focusedSlide || figma.currentPage;
  assert('children' in root && Number.isFinite(c.x) && Number.isFinite(c.y),'locate needs a container and numeric x and y');
  const where=c.where || {}, tolerance=c.tolerance===undefined?128:c.tolerance;
  checkFilter(where);
  assert(Number.isFinite(tolerance) && tolerance>=0 && tolerance<=4096,'tolerance is 0–4096 px');
  assert(!c.space || c.space==='page' || c.space==='local','space is page or local');
  const base=c.space==='page' || root.type==='PAGE'?{x:0,y:0}:root.absoluteBoundingBox;
  assert(base,'Root has no visible bounds');
  const found=[],stack=root.children.slice();
  while (stack.length) {
    const n=stack.pop();
    if (n.visible===false) continue;
    if (n.children && c.deep!==false) for (const child of n.children) stack.push(child);
    if (!matches(n,where)) continue;
    const b=n.absoluteBoundingBox;
    if (!b) continue;
    const x=b.x-base.x,y=b.y-base.y,dx=x-c.x,dy=y-c.y;
    const distance=Math.sqrt(dx*dx+dy*dy);
    if (distance>tolerance) continue;
    const score=distance+(Number.isFinite(c.width)?Math.abs(c.width-b.width):0)+(Number.isFinite(c.height)?Math.abs(c.height-b.height):0);
    found.push(Object.assign(summary(n),{x,y,width:b.width,height:b.height,dx,dy,distance,score}));
  }
  found.sort((a,b)=>a.score-b.score);
  const out={root:root.id,count:found.length,matches:found.slice(0,integer(c.limit,5,1,100))};
  if (found.length && (found.length===1 || found[1].score-found[0].score>0.5)) out.id=found[0].id;
  else if (found.length) out.ambiguous=true;
  return out;
}
async function namedVersion(c) {
  assert(typeof c.title==='string' && c.title.trim() && c.title.length<=200,'Give this version a title of 1–200 characters');
  assert(typeof figma.saveVersionHistoryAsync==='function','Version history is unavailable in this editor. Use File → Save to version history.');
  const saved=await figma.saveVersionHistoryAsync(c.title.trim(),String(c.description || '').slice(0,2000));
  assert(saved && saved.id,'Figma did not confirm this version. Save it manually before continuing.');
  return {versionId:saved.id,title:c.title.trim()};
}
// A poster is an adjacent VIDEO/IMAGE pair created by this plugin. Never
// infer the user's intent from an unrelated image or reorder existing fills.
function pairedFills(node) {
  if (!node.getPluginData || !('fills' in node)) return null;
  const id=node.getPluginData('pitchdogPoster');
  if (!id) return null;
  const fills=node.fills;
  if (!Array.isArray(fills)) return {invalid:true};
  const i=fills.findIndex((p,i)=>p.type==='VIDEO' && fills[i+1] && fills[i+1].type==='IMAGE' && fills[i+1].imageHash===id);
  if (i<0 || fills.filter(p=>p.type==='VIDEO').length!==1 ||
      (fills[i].visible!==false)===(fills[i+1].visible!==false)) return {invalid:true};
  return {i,fills,still:fills[i+1].visible!==false};
}
function readPlayback(node,includeLive=true) {
  const flags={};
  try {
    const saved=JSON.parse(node.getPluginData('pitchdogPlayback') || '{}');
    for (const k of ['autoplay','muted','loop']) if (typeof saved[k]==='boolean') flags[k]=saved[k];
  } catch {}
  if (includeLive) try {
    const live=node.playbackSettings;
    if (live) for (const k of ['autoplay','muted','loop']) if (typeof live[k]==='boolean') flags[k]=live[k];
  } catch {}
  return flags;
}
async function deckPosters(c,refs) {
  const writing=c.op==='switchPosters';
  if (writing) assert(c.show==='stills' || c.show==='videos','Choose stills or videos');
  const still=c.show==='stills',stack=[];
  if (c.root) {
    const root=await lookup(c.root,refs);
    assert(root.type!=='DOCUMENT','Choose a slide, frame or page');
    if (root.type==='PAGE') await root.loadAsync();
    for (let p=root.parent;p && p.type!=='PAGE' && p.type!=='DOCUMENT';p=p.parent)
      assert(!p.locked && p.visible!==false && p.type!=='INSTANCE','Choose an unlocked, visible root outside an instance');
    stack.push(root);
  } else {
    assert(figma.editorType==='slides','Provide a root in Design, or use this command in Slides');
    for (const row of figma.getSlideGrid()) for (const slide of row) stack.push(slide);
  }
  const result={pairs:0,stills:0,videos:0,skipped:0,broken:0,issues:[]},targets=[];
  while (stack.length) {
    const n=stack.pop();
    if (n.locked || n.visible===false || n.type==='INSTANCE') {result.skipped++;continue;}
    if ('children' in n) for (const child of n.children) stack.push(child);
    const pair=pairedFills(n);
    if (!pair) continue;
    if (pair.invalid) {
      result.broken++;
      if (result.issues.length<20) result.issues.push(summary(n));
      continue;
    }
    result.pairs++;result[pair.still?'stills':'videos']++;
    if (writing && pair.still!==still) targets.push({node:n,pair});
  }
  if (!writing) return result;
  if (c.expectCount!==undefined) assert(c.expectCount===targets.length,'The number of switches changed. Scan the deck again.');
  const done=[],unverified=[];
  try {
    for (const entry of targets) {
      const {node,pair}=entry,i=pair.i,fills=pair.fills.slice();
      entry.flags=readPlayback(node,!pair.still);
      entry.saved=node.getPluginData('pitchdogPlayback');
      fills[i]=Object.assign({},fills[i],{visible:!still});
      fills[i+1]=Object.assign({},fills[i+1],{visible:still});
      done.push(entry);
      node.fills=fills;
      const actual=pairedFills(node);
      assert(actual && !actual.invalid && actual.still===still,'Figma rejected the switch on '+node.id);
      if (Object.keys(entry.flags).length) node.setPluginData('pitchdogPlayback',JSON.stringify(entry.flags));
      if (!still) {
        const state=setPlayback(node,entry.flags);
        if (!state || !state.applied || Object.keys(entry.flags).length!==3) unverified.push(node.id);
      }
    }
  } catch (error) {
    const failed=[];
    for (const entry of done.reverse()) {
      try {
        entry.node.fills=entry.pair.fills;
        entry.node.setPluginData('pitchdogPlayback',entry.saved);
        if (!entry.pair.still) setPlayback(entry.node,entry.flags);
      } catch {failed.push(entry.node.id);touch(entry.node,refs);}
    }
    throw Error(String(error.message || error)+(failed.length?' Check rollback on '+failed.join(', '):' Previous fills restored.'));
  }
  const changed=done.map(e=>e.node.id);
  for (const entry of done) touch(entry.node,refs);
  if (done.length) refs.modified=true;
  result.stills+=still?done.length:-done.length;
  result.videos=result.pairs-result.stills;
  return Object.assign(result,{changed:changed.length,ids:changed.slice(0,100),unverified:unverified.length,checkPlayback:unverified.slice(0,100)});
}

// A guide only selects the next real object. Native Slides animation settings
// remain under the designer's control in the Animate sidebar.
function revealParent(node) {
  let slide=node;
  while (slide && slide.type!=='SLIDE') {
    assert(slide.type!=='INSTANCE' || slide===node,'Select the instance instead of a layer inside it');
    assert(slide.visible!==false && !slide.locked,'A reveal target is hidden or locked');
    slide=slide.parent;
  }
  assert(slide && slide!==node && !slide.locked && slide.visible!==false,'Select objects on a single visible slide');
  return slide;
}
async function revealGuide(c,refs) {
  assert(figma.editorType==='slides','Open a slide deck to prepare native animations');
  const ids=c.ids===undefined?figma.currentPage.selection.map(n=>n.id):c.ids;
  assert(Array.isArray(ids) && ids.length && ids.length<=100,'Choose 1–100 objects on one slide');
  const steps=[],seen=new Set();
  let slide;
  for (const id of ids) {
    const node=await lookup(id,refs),owner=revealParent(node);
    assert(!slide || owner.id===slide.id,'Choose objects from the same slide');
    assert(!seen.has(node.id),'Each object can appear once');
    slide=owner;seen.add(node.id);
    const bounds=node.absoluteBoundingBox || node;
    steps.push(Object.assign(summary(node),{x:bounds.x,y:bounds.y}));
  }
  if (c.ids===undefined) steps.sort((a,b)=>a.y-b.y || a.x-b.x);
  const guide={slide:summary(slide),steps,mode:'guided',requires:'Animate → Object animations'};
  figma.ui.postMessage({type:'revealGuide',guide});
  return guide;
}
async function selectReveal(c,refs) {
  assert(figma.editorType==='slides','Open a slide deck');
  const node=await lookup(c.id,refs),slide=revealParent(node);
  assert(slide.id===c.slide,'That object moved. Prepare the guide again.');
  if (figma.viewport.slidesView!=='single-slide' || figma.currentPage.focusedSlide!==slide) {
    figma.viewport.slidesView='single-slide';
    figma.currentPage.focusedSlide=slide;
  }
  figma.currentPage.selection=[node];
  return summary(node);
}
function fileLink() {
  const key=meta().fileKey;
  assert(key && /^[\w-]+$/.test(key),'This file has no accessible key. Use Share in Figma.');
  const kind=({slides:'slides',figjam:'board',figma:'design'})[figma.editorType];
  return {url:'https://www.figma.com/'+kind+'/'+key,share:'Open Share to change access.',trash:'Open the menu beside the file name, choose Trash and check the file name before confirming.'};
}
function touch(node,refs) {
  if (figma.editorType!=='slides' || !node || node.removed) return;
  for (let p=node;p;p=p.parent) {
    if (p.type==='SLIDE') {refs.touched.set(p.id,p);break;}
    if (p.type==='PAGE') break;
  }
}
// The public Slides API exposes transitions between slides. Create progressively
// revealed copies BEFORE the original, preserving its content and outgoing transition.
async function buildSteps(c,refs) {
  assert(figma.editorType==='slides','Builds require a Slides deck');
  const slide=await lookup(c.id,refs),row=slide.parent;
  assert(slide.type==='SLIDE' && row && typeof row.insertChild==='function','Choose a slide in a row');
  assert(Array.isArray(c.steps) && c.steps.length && c.steps.length<=30,'Provide 1–30 steps of layer IDs');
  assert(c.effect===undefined || ['fade','rise'].includes(c.effect),'Build effect must be fade or rise');
  const duration=c.duration===undefined?0.35:c.duration;
  assert(Number.isFinite(duration) && duration>=0.01 && duration<=5,'duration is 0.01–5 seconds');
  const used=new Set(),steps=[];
  for (const step of c.steps) {
    const paths=[];
    for (const ref of (Array.isArray(step)?step:[step])) {
      let n=await lookup(ref,refs);
      assert(n!==slide && !used.has(n.id) && 'opacity' in n && n.visible!==false,'Use each visible slide layer once');
      used.add(n.id);
      const path=[];
      while (n!==slide) {
        const parent=n.parent;
        assert(parent && parent.children && parent.type!=='INSTANCE','Pick editable layers in this slide');
        path.unshift(parent.children.indexOf(n));n=parent;
      }
      paths.push(path);
    }
    assert(paths.length,'Each step needs at least one layer');steps.push(paths);
  }
  const copies=[];
  try {
    for (let i=0;i<steps.length;i++) {
      const copy=slide.clone();copies.push(copy);
      row.insertChild(row.children.filter(n=>n.id!==copy.id).findIndex(n=>n.id===slide.id),copy);
      copy.name=slide.name+' · '+(i+1)+'/'+(steps.length+1);
      for (const group of steps.slice(i)) for (const path of group) {
        const layer=path.reduce((n,j)=>n.children[j],copy);
        layer.opacity=0;
        if (c.effect==='rise') layer.y+=24;
      }
      copy.setSlideTransition({style:'SMART_ANIMATE',duration,curve:'EASE_OUT',timing:{type:'ON_CLICK'}});
    }
  } catch (error) {
    for (const n of copies.reverse()) if (!n.removed) n.remove();
    throw error;
  }
  for (const n of copies) touch(n,refs);
  return {id:slide.id,mode:'staged-slides',created:copies.map(summary)};
}
async function execute(c, refs) {
  if (c.op==='locate') return locate(c,refs);
  if (c.op==='version') return namedVersion(c);
  if (c.op==='fileLink') return fileLink();
  if (c.op==='posterStatus' || c.op==='switchPosters') return deckPosters(c,refs);
  if (c.op==='revealGuide') return revealGuide(c,refs);
  if (c.op==='selectReveal') return selectReveal(c,refs);
  if (c.op==='build') return buildSteps(c,refs);
  assert(c && typeof c.op === 'string','Each command needs an op');
  if (c.op === 'script') return nativeScript(c,refs);
  if (c.op === 'query') return queryLayers(c,refs);
  if (c.op === 'history') return receiptHistory();
  if (c.op === 'audit') return audit(c,refs);
  if (c.op === 'catalog') return catalog(c,refs);
  if (c.op === 'handoff') return handoff(c,refs);
  if (c.op === 'changes') return changeFeed(c);
  if (c.op === 'requestSelection' || c.op === 'selectionStatus') return selectionRequest(c,refs);
  if (c.op === 'view') return view(c,refs);
  if (c.op === 'reveal') return revealLayers(c.ids,refs);
  if (c.op === 'inspectPlan') return inspectPreview(c,refs);
  if (c.op === 'plan') return planEdit(c,refs);
  if (c.op === 'apply' || c.op === 'revert') return finishEdit(c,refs);
  if (c.op === 'context') return {file:meta(), page:summary(figma.currentPage), pages:figma.root.children.map(summary), selection:figma.currentPage.selection.map(summary)};
  if (c.op === 'slides') {
    assert(figma.editorType === 'slides','Open a Slides deck for this command');
    return figma.getSlideGrid().map(row => row.map(summary));
  }
  if (c.op === 'fonts') {
    const fonts = await figma.listAvailableFontsAsync();
    const q = String(c.family || '').toLowerCase();
    return fonts.filter(f => f.fontName.family.toLowerCase().includes(q)).slice(0,integer(c.limit,100,1,1000)).map(f=>f.fontName);
  }
  if (c.op === 'read' || c.op === 'children') {
    const n = await lookup(c.id || '$page',refs);
    if (c.op === 'read') return record(n,c.fields,c.childCount);
    if (n.type === 'PAGE') await n.loadAsync();
    assert('children' in n, 'Node has no children');
    const all = n.children, offset = integer(c.offset,0,0,1000000), limit = integer(c.limit,100,1,1000);
    return {total:all.length, nodes:all.slice(offset,offset+limit).map(child=>record(child,c.fields))};
  }
  if (c.op === 'media') return placeMedia(c,refs);
  if (c.op === 'create' || c.op === 'clone' || c.op === 'svg' || c.op === 'instance') {
    let parent = c.parent ? await lookup(c.parent,refs) : null;
    if (parent && parent.type === 'PAGE') await parent.loadAsync();
    if (figma.editorType === 'slides' && !['SLIDE','SLIDE_ROW'].includes(c.type) && !parent && c.op !== 'clone') {
      parent = figma.currentPage.focusedSlide;
      assert(parent, 'Supply a slide ID as parent in grid view');
    }
    let node;
    if (c.op === 'create') {
      assert(Object.prototype.hasOwnProperty.call(methods,c.type), 'Unsupported node type: ' + c.type);
      if (['SLIDE','SLIDE_ROW'].includes(c.type)) assert(figma.editorType === 'slides','This node requires Slides');
      if (['STICKY','SHAPE_WITH_TEXT','CONNECTOR'].includes(c.type)) assert(figma.editorType==='figjam','This node requires FigJam');
      node = figma[methods[c.type]]();
    } else if (c.op === 'svg') {
      assert(typeof c.svg === 'string' && c.svg.length <= 2000000,'Supply SVG markup up to 2 MB');
      node = figma.createNodeFromSvg(c.svg);
    } else {
      const source = await lookup(c.id,refs);
      node = c.op === 'instance' ? source.createInstance() : source.clone();
    }
    try {
      place(node,parent,c.index);
      await applyProps(node,c.props);
      if (c.text!==undefined) {
        assert((node.type==='STICKY' || node.type==='SHAPE_WITH_TEXT') && typeof c.text==='string','text requires a FigJam sticky or shape');
        if (node.text.fontName!==figma.mixed) await loadFont(node.text.fontName);
        node.text.characters=c.text;
      }
      if (c.from!==undefined || c.to!==undefined) {
        assert(node.type==='CONNECTOR','Endpoints require a connector');
        const from=await lookup(c.from,refs), to=await lookup(c.to,refs);
        node.connectorStart={endpointNodeId:from.id,magnet:'AUTO'};
        node.connectorEnd={endpointNodeId:to.id,magnet:'AUTO'};
      }
      refs.nodes.set(node.id,node);
      return summary(node);
    } catch (error) { node.remove(); throw error; }
  }
  if (c.op === 'select') {
    assert(Array.isArray(c.ids),'Supply node IDs in ids');
    const nodes = await Promise.all(c.ids.map(id => lookup(id,refs)));
    figma.currentPage.selection = nodes;
    if (nodes.length && c.zoom) figma.viewport.scrollAndZoomIntoView(nodes);
    return nodes.map(summary);
  }
  const node = await lookup(c.id,refs);
  if (mutations.has(c.op)) touch(node,refs);
  if (c.expect) {
    for (const key of Object.keys(c.expect)) {
      assert(readable.has(key) && key in node, 'Unknown precondition ' + key);
      assert(JSON.stringify(node[key]) === JSON.stringify(c.expect[key]), 'Conflict: ' + key + ' changed. Read this node again.');
    }
  }
  if (c.op === 'setProperties') {
    assert(node.type==='INSTANCE','setProperties needs a component instance');
    assert(object(c.properties) && Object.keys(c.properties).length,'Supply properties, for example {"Size":"Large","Label#2:0":"Buy"}');
    // Text properties rewrite text inside the instance, which needs its fonts.
    const texts=[];
    scan(node,{type:'TEXT'},n=>{if (texts.length<500) texts.push(n);},false);
    await Promise.all(texts.map(t=>loadFonts(t,{characters:true})));
    node.setProperties(c.properties);
    const values={}, props=node.componentProperties || {};
    for (const key of Object.keys(props)) values[key]=props[key].value;
    return Object.assign(summary(node),{properties:values});
  }
  if (c.op === 'update') await applyProps(node,c.props);
  else if (c.op === 'move') place(node, await lookup(c.parent,refs), c.index);
  else if (c.op === 'imageFill') {
    assert('fills' in node && (c.asset || typeof c.base64 === 'string'),'Expected a fillable node and base64 image data');
    const image = c.asset ? nativeImage(c.asset) : figma.createImage(figma.base64Decode(c.base64));
    node.fills = [{type:'IMAGE',imageHash:image.hash,scaleMode:c.scaleMode || 'FILL'}];
  } else if (c.op === 'export') {
    const format = c.format || 'PNG';
    assert(['PNG','JPG','SVG','PDF'].includes(format),'Unsupported export format');
    const opts = {format};
    if (format === 'PNG' || format === 'JPG') {
      const scale = c.maxSize !== undefined ? fitScale(node,integer(c.maxSize,1024,16,8192)) : c.scale === undefined ? 1 : c.scale;
      assert(Number.isFinite(scale) && scale > 0 && scale <= 4, 'Scale must be between 0 and 4');
      opts.constraint = {type:'SCALE',value:scale};
    }
    const bytes = await node.exportAsync(opts);
    assert(bytes.length < 8000000,'Export too large. Use a smaller scale or node.');
    return {format,base64:figma.base64Encode(bytes)};
  } else if (c.op === 'delete') {
    assert(node.type !== 'DOCUMENT' && node.type !== 'PAGE','Delete targets a layer');
    const removed = summary(node);
    node.remove();
    return removed;
  } else if (c.op === 'focus') {
    if (node.type === 'PAGE') await figma.setCurrentPageAsync(node);
    else if (node.type === 'SLIDE') {figma.viewport.slidesView = 'single-slide'; figma.currentPage.focusedSlide = node;}
    else figma.viewport.scrollAndZoomIntoView([node]);
  } else if (c.op === 'transition') {
    assert(node.type === 'SLIDE', 'Expected a slide ID');
    node.setSlideTransition(c.transition);
  } else throw Error('Unknown command: ' + c.op);
  return summary(node);
}
const mutations = new Set(['create','clone','svg','instance','update','move','imageFill','delete','transition','script','setProperties','media','build']);
async function batch(commands,context) {
  const refs = {touched:new Map(),aliases:new Map(), nodes:new Map(), actor:context && typeof context.actor==='string' ? context.actor.slice(0,80) : null, media:context && context.media}, results = [];
  let modifying = false;
  const review={layers:[],receipts:[],opaque:false};
  const report=()=>{
    const out=review.layers.length || review.receipts.length || review.opaque ? {review} : {};
    const slides=Array.from(refs.touched.values()).filter(n=>!n.removed).map(summary);
    if (slides.length) out.proofTargets=slides;
    return out;
  };
  try {
    assert(Array.isArray(commands) && commands.length && commands.length <= 100,'Expected 1–100 commands');
    const frames=commands.filter(c=>c.op==='media' && c.mode==='frame' && !c.into && c.x===undefined && c.y===undefined).length;
    if (frames>1) refs.grid={columns:Math.ceil(Math.sqrt(frames)),column:0,height:0,x:0,y:0};
    for (const command of commands) {
      assert(command.op!=='version' || !modifying && !refs.modified,'Save the named version before the first edit in a batch.');
      const alias = command.as;
      if (alias !== undefined) assert(typeof alias === 'string' && /^[\w-]{1,64}$/.test(alias) && !refs.aliases.has(alias),'Invalid or duplicate alias');
      modifying = modifying || mutations.has(command.op);
      if (command.op==='script') review.opaque=true;
      const value = await execute(command, refs);
      if (mutations.has(command.op) && value && value.id && command.op!=='script' && command.op!=='delete')
        touch(refs.nodes.get(value.id),refs);
      if (command.op==='switchPosters') {
        for (const id of value.ids) if (!review.layers.some(n=>n.id===id)) review.layers.push({id,op:command.op});
      } else if (['plan','apply','revert'].includes(command.op)) {
        if (!review.receipts.includes(value.id)) review.receipts.push(value.id);
      } else if (command.op!=='script' && mutations.has(command.op) && value && value.id && !review.layers.some(n=>n.id===value.id)) {
        review.layers.push({id:value.id,op:command.op});
      }
      results.push(value);
      if (alias) { assert(value && value.id,'Only a node result can have an alias'); refs.aliases.set(alias,value.id); }
    }
    return Object.assign({ok:true, results},report());
  } catch (error) {
    return Object.assign({ok:false, results, failedIndex:results.length, error:String(error.message || error)},report());
  } finally { if (modifying || refs.modified) figma.commitUndo(); }
}
let serial = Promise.resolve();
figma.ui.onmessage = async msg => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type==='answerSelection') answerSelection(msg);
  if (msg.type==='watchPage') {
    try {if (msg.enabled) startWatch();else stopWatch();figma.ui.postMessage({type:'watchStatus',active:!!watch});}
    catch(error) {figma.ui.postMessage({type:'watchStatus',active:false,error:String(error.message || error)});}
  }
  if (msg.type === 'paired') await figma.clientStorage.setAsync('paired-device',msg.key);
  if (msg.type === 'status') figma.ui.postMessage({type:'meta', meta:live()});
  if (msg.type==='recentFiles' && figma.openExternal) figma.openExternal('https://www.figma.com/files/recents-and-sharing');
  if (msg.type==='release' && figma.openExternal) figma.openExternal('https://github.com/bomkino/figma-bridge/releases/tag/v'+version);
  if (msg.type==='size' && Number.isFinite(msg.height)) {
    if (msg.mini) figma.ui.resize(192,52);
    else figma.ui.resize(356,Math.max(200,Math.min(720,Math.ceil(msg.height))));
  }
  if (msg.type === 'run') {
    const run = async () => {
      let result;
      try {
        if (msg.stage) {
          await mediaSource({media:msg.stage},{media:msg.media});
          result={ok:true};
        } else if (msg.probe) result={ok:true,missing:msg.probe.filter(id=>!assetCache.has(id)),missingMedia:(msg.probeMedia || []).filter(id=>{
          const known=mediaHashes.get(id);
          if (known) {mediaHashes.delete(id);mediaHashes.set(id,known);}
          return !known;
        })};
        else {stageAssets(msg.incoming,msg.required);result=await batch(msg.commands,{actor:msg.actor,media:msg.media});}
      } catch (error) {result={ok:false,error:String(error.message || error)};}
      figma.ui.postMessage({type:'result',request:msg.request,result});
    };
    serial = serial.then(run,run);
    return serial;
  }
};
figma.on('currentpagechange', () => {
  if (watch) {stopWatch();figma.ui.postMessage({type:'watchStatus',active:false});}
  figma.ui.postMessage({type:'meta',meta:live()});
});
figma.on('selectionchange', () => figma.ui.postMessage({type:'meta',meta:live()}));

async function openPanel() {
  let key = null;
  try { key = await figma.clientStorage.getAsync('paired-device') || null; } catch (error) { /* Session pairing is still available. */ }
  try {await restoreReceipts();} catch (error) {console.warn('Could not restore bridge receipts',String(error));}
  const boot = JSON.stringify({meta:live(),key:key,saved:savedReceipts.size}).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
  const html = __html__.replace('/* BRIDGE_BOOT */ null', () => boot);
  figma.showUI(html, {width:356,height:297,themeColors:true});
}
openPanel();
