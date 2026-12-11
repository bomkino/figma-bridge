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
const readable = new Set(Array.from(writable).concat(['id','type','width','height','absoluteBoundingBox','absoluteTransform']));
function assert(condition, message) { if (!condition) throw Error(message); }
function summary(n) { return {id:n.id, type:n.type, name:n.name}; }
function meta() { let fileKey=null;try {fileKey=figma.fileKey || null;} catch {}
  return {name:figma.root.name, editor:figma.editorType, page:figma.currentPage.name,version:'4.0.0',fileKey}; }
function integer(val, fallback, min, max) {
  if (val === undefined) return fallback;
  assert(Number.isInteger(val) && val >= min && val <= max, 'Expected an integer between ' + min + ' and ' + max);
  return val;
}
async function lookup(ref, refs) {
  if (ref === '$page') return figma.currentPage;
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
const filterKeys = new Set(['type','name','nameContains','textContains']);
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function checkFilter(where) {
  assert(object(where),'where must be a filter object');
  for (const key of Object.keys(where)) {
    assert(filterKeys.has(key),'Unknown filter: '+key);
    assert(typeof where[key]==='string' && where[key].length>0 && where[key].length<=2048,'Invalid filter value for '+key);
  }
}
function matches(node,where) {
  if (where.type && node.type!==where.type) return false;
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
  else if (property==='fillColor') assert(typeof value==='string' && /^#[0-9a-f]{6}$/i.test(value),'fillColor takes a #RRGGBB color');
  else if (property==='replaceText') {
    assert(object(value) && typeof value.from==='string' && typeof value.to==='string' && value.from.length && value.to.length,'Supply nonempty from and to strings');
    assert(value.from.length<=2048 && value.to.length<=2048 && !/[\r\n]/.test(value.from+value.to),'Supply single-line replacement strings up to 2,048 characters');
  } else throw Error('Unsupported bulk property: '+property);
  return property;
}
const styleFields=['fontName','fontSize','textStyleId','fillStyleId','fills','fontWeight','textDecoration','textDecorationStyle','textDecorationOffset','textDecorationThickness','textDecorationColor','textDecorationSkipInk','textCase','lineHeight','letterSpacing','listOptions','listSpacing','indentation','paragraphIndent','paragraphSpacing','hyperlink','boundVariables','textStyleOverrides','openTypeFeatures'];
function propertyValue(node,property) {
  const field={fillColor:'fills',replaceText:'characters'}[property] || property;
  assert(field in node,'Unsupported '+property+' on '+node.id);
  const references=node.componentPropertyReferences;
  assert(!references || !references[field],'Component-property binding on '+node.id);
  const bound=node.boundVariables;
  assert(!(bound && bound[field] && (!Array.isArray(bound[field]) || bound[field].length)),'Variable-bound '+field+' on '+node.id);
  if (property==='fillColor') {
    const paints=node.fills;
    assert(node.type!=='TEXT' && Array.isArray(paints) && paints.length===1 && paints[0].type==='SOLID' && !node.fillStyleId,'Expected one unstyled solid shape fill on '+node.id);
    assert(!paints[0].boundVariables || !paints[0].boundVariables.color,'Variable-bound fill on '+node.id);
    return paints[0].color;
  }
  if (property==='replaceText') {
    assert(node.type==='TEXT','replaceText requires text layers');
    return node.characters;
  }
  if (property==='name' && node.type==='TEXT') return {name:node.name,autoRename:node.autoRename};
  return node[field];
}
function nextValue(node,property,change,original) {
  const value=change[property];
  if (property==='fillColor') {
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
  if (property==='fillColor') return ['r','g','b'].every(k=>Math.abs(a[k]-b[k])<0.000001);
  if (property==='opacity') return Math.abs(a-b)<0.000001;
  if (property==='name' && object(a)) return a.name===b.name && a.autoRename===b.autoRename;
  return a===b;
}
function writeValue(node,property,value) {
  if (property==='fillColor') node.fills=[Object.assign({},node.fills[0],{color:value})];
  else if (property==='name' && node.type==='TEXT') {
    node.name=value.name;
    if (node.autoRename!==value.autoRename) node.autoRename=value.autoRename;
  } else if (property==='replaceText') {
    // Both values are nonempty, and preflight requires one uniform styling run.
    // Native insertion inherits its style, including a text style or hyperlink.
    const old=node.characters;
    node.insertCharacters(0,value,'AFTER');
    try {node.deleteCharacters(value.length,value.length+old.length);}
    catch (error) {node.deleteCharacters(0,value.length);throw error;}
  } else node[property]=value;
}
function uniformText(node) {
  assert(node.getStyledTextSegments(styleFields).length===1,'Mixed text styling on '+node.id+'. Use a narrower scope or edit its ranges individually.');
}
function sampleValue(value) {
  if (typeof value==='string' && value.length>100) return value.slice(0,97)+'…';
  return value;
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
    property:p.property, rootId:p.root.id, rootName:p.rootName, state:p.state,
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
async function handoff(c,refs) {
  const root=await reviewRoot(c.root,refs);
  const limit=integer(c.limit,40,0,200), offset=integer(c.offset,0,0,20000);
  const nodes=[], types=Object.create(null);
  const total=walkReview(root,(node,i)=>{
    types[node.type]=(types[node.type] || 0)+1;
    if (i>=offset && nodes.length<limit) nodes.push(node);
  });
  const layers=await Promise.all(nodes.map(async node=>{
    const item=Object.assign(summary(node),{parent:node.parent && node.parent.id});
    if (Number.isFinite(node.width)) item.bounds=[node.x,node.y,node.width,node.height];
    if (node.type==='TEXT') {item.text=node.characters.slice(0,240);if (node.characters.length>240) item.textTruncated=true;}
    if (node.layoutMode && node.layoutMode!=='NONE') item.layout=node.layoutMode;
    if (node.type==='INSTANCE') item.component=await componentIdentity(node);
    if (node.boundVariables) {
      const tokens=Object.create(null);
      for (const field of Object.keys(node.boundVariables)) {
        const ids=tokenIds(node,field);
        if (ids.length) tokens[field]=ids;
      }
      if (Object.keys(tokens).length) item.tokens=tokens;
    }
    return item;
  }));
  return {file:meta(),root:summary(root),total,types,offset,next:offset+layers.length<total && limit?offset+layers.length:null,layers};
}
async function catalog(c,refs) {
  const limit=integer(c.limit,20,0,100), offset=integer(c.offset,0,0,20000);
  const query=String(c.search || '').toLowerCase(), items=[];
  const kind=c.kind || 'variable';
  assert(['variable','collection','component'].includes(kind),'Choose variable, collection or component');
  let total=0;
  function add(value) {
    if (!value.name.toLowerCase().includes(query)) return;
    if (total++>=offset && items.length<limit) items.push(value);
  }
  if (kind==='component') {
    const root=await reviewRoot(c.root || '$page',refs);
    walkReview(root,n=>{if (n.type==='COMPONENT' || n.type==='COMPONENT_SET') add(Object.assign(summary(n),{key:n.key}));});
  } else {
    assert(figma.variables,'This editor does not expose local variables');
    if (kind==='variable') {
      const values=await figma.variables.getLocalVariablesAsync();
      for (const v of values) add({id:v.id,key:v.key,name:v.name,type:v.resolvedType,collectionId:v.variableCollectionId});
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
  const needed={solidFillToken:[],binding:['field'],component:['key'],mode:['collectionId','modeId']};
  assert(Object.prototype.hasOwnProperty.call(needed,rule.kind),'Unknown audit rule');
  for (const k of needed[rule.kind]) assert(typeof rule[k]==='string' && rule[k].length,'Missing audit rule field '+k);
  if (rule.variableId!==undefined) assert(typeof rule.variableId==='string' && rule.variableId,'Invalid variable ID');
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
  return {root:summary(root),visited,passed:checks.every(r=>r.matched>0 && !r.failed),
    checks,total,offset,findings,next:limit && offset+findings.length<total?offset+findings.length:null};
}
let selectionTicket=null;
function selectionRequest(c) {
  if (selectionTicket && selectionTicket.state==='waiting' && selectionTicket.expires<=Date.now()) selectionTicket.state='expired';
  if (c.op==='selectionStatus') {
    assert(selectionTicket && selectionTicket.id===c.id,'Unknown selection request in this panel');
    return selectionTicket;
  }
  assert(!selectionTicket || selectionTicket.state!=='waiting','A selection request is already waiting');
  assert(typeof c.prompt==='string' && c.prompt.trim() && c.prompt.length<=240,'Supply a short selection prompt');
  selectionTicket={id:'pick-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2),
    prompt:c.prompt,state:'waiting',expires:Date.now()+120000};
  figma.ui.postMessage({type:'pick',ticket:selectionTicket});
  return selectionTicket;
}
function answerSelection(msg) {
  if (!selectionTicket || selectionTicket.id!==msg.id || selectionTicket.state!=='waiting') return;
  if (Date.now()>=selectionTicket.expires) selectionTicket.state='expired';
  else if (!msg.accept) selectionTicket.state='cancelled';
  else {
    const nodes=figma.currentPage.selection;
    if (!nodes.length || nodes.length>100) {figma.ui.postMessage({type:'pick',ticket:selectionTicket,error:'Select 1–100 layers first.'});return;}
    selectionTicket.page=summary(figma.currentPage);
    selectionTicket.layers=nodes.map(summary);
    selectionTicket.state='confirmed';
  }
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
  const property=validateChange(c.change), root=await scope(c.root,refs);
  for(let n=root;n && n.type!=='DOCUMENT';n=n.parent) assert(n.type!=='INSTANCE','Bulk edits require a root outside component instances');
  let size=0;
  const entries=[], changed=[];
  const counts=scan(root,c.where,node=>{
    assert(entries.length<maxMatches,'More than 1,000 targets. Narrow the scope.');
    const before=propertyValue(node,property);
    const after=nextValue(node,property,c.change,before);
    const entry={node,id:node.id,parent:node.parent.id,before,after};
    size+=JSON.stringify([before,after]).length+100;
    assert(size<=500000,'Preview exceeds its memory budget. Narrow the scope.');
    entries.push(entry);
    if (!equivalent(property,before,after)) {
      if (property==='replaceText') uniformText(node);
      changed.push(entry);
    }
  },true);
  forgetExpired();
  const id='edit-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  const p={id,createdAt:Date.now(),property,root,rootName:root.name,where:c.where,entries,matched:entries.length,changed,state:'planned',until:Date.now()+previewTTL};
  if (c.visual===true) p.visual={before:await thumbnail(root)};
  rememberPreview(p);
  announceEdit(p);
  return {id,state:p.state,property,root:summary(root),matched:entries.length,changed:changed.length,skippedInstances:counts.skippedInstances,
    sample:changed.slice(0,3).map(e=>({id:e.id,before:sampleValue(e.before),after:sampleValue(e.after)}))};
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
      changes:saved.changes.slice(offset,offset+limit).map(e=>({id:e.id,name:e.name,before:e.before,after:e.after,restored:e.undone}))};
  }
  const p=await previewById(c.id,refs);
  return Object.assign(previewInfo(p),{visual:c.visual?p.visual:undefined,offset,changes:p.changed.slice(offset,offset+limit).map(e=>({id:e.id,name:e.node.removed?null:e.node.name,before:e.before,after:e.after,restored:!!e.undone}))});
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
  if (p.property==='replaceText') {
    await Promise.all(targets.map(e=>loadFonts(e.node,{characters:true})));
    for (const entry of targets) {assert(!entry.node.removed,'A target was removed');uniformText(entry.node);}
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
    for (const e of targets) {
      touched.push(e);
      writeValue(e.node,p.property,forward?e.after:e.before);
      const actual=propertyValue(e.node,p.property);
      assert(equivalent(p.property,actual,forward?e.after:e.before),'Figma normalized '+e.id+' to a different value');
      if (forward) e.applied=actual;
    }
  } catch(error) {
    const unrestored=[];
    for (const e of touched.reverse()) {
      const saved=forward?e.before:e.applied;
      try {
        if (!equivalent(p.property,propertyValue(e.node,p.property),saved)) writeValue(e.node,p.property,saved);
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
  return {id,state:p.state,changed:targets.length,warning};
}

// The helper stages content by digest. The panel transfers only missing bytes.
const assetCache=new Map();
let assetBytes=0;
function stageAssets(incoming,required) {
  const pinned=new Set(required || []);
  for (const id of Object.keys(incoming || {})) {
    if (!pinned.has(id) || assetCache.has(id)) continue;
    const bytes=figma.base64Decode(incoming[id]);
    assetCache.set(id,{bytes});assetBytes+=bytes.length;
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
async function nativeScript(c) {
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
  const bridge={names:Object.keys(files),file:name=>nativeAsset(attachment(name)).bytes.slice(),image:name=>nativeImage(attachment(name))};
  const result=await src.run(figma,bridge,c.args===undefined?null:c.args);
  if (result===undefined) return null;
  const plain=JSON.stringify(result);
  assert(plain && plain.length<10000000,'Script returned too much data or a non-JSON value');
  return JSON.parse(plain);
}

async function execute(c, refs) {
  assert(c && typeof c.op === 'string','Each command needs an op');
  if (c.op === 'script') return nativeScript(c);
  if (c.op === 'query') return queryLayers(c,refs);
  if (c.op === 'history') return receiptHistory();
  if (c.op === 'audit') return audit(c,refs);
  if (c.op === 'catalog') return catalog(c,refs);
  if (c.op === 'handoff') return handoff(c,refs);
  if (c.op === 'changes') return changeFeed(c);
  if (c.op === 'requestSelection' || c.op === 'selectionStatus') return selectionRequest(c);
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
  if (c.expect) {
    for (const key of Object.keys(c.expect)) {
      assert(readable.has(key) && key in node, 'Unknown precondition ' + key);
      assert(JSON.stringify(node[key]) === JSON.stringify(c.expect[key]), 'Conflict: ' + key + ' changed. Read this node again.');
    }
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
      const scale = c.scale === undefined ? 1 : c.scale;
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
    else if (node.type === 'SLIDE') {figma.viewport.slidesMode = 'single-slide'; figma.currentPage.focusedSlide = node;}
    else figma.viewport.scrollAndZoomIntoView([node]);
  } else if (c.op === 'transition') {
    assert(node.type === 'SLIDE', 'Expected a slide ID');
    node.setSlideTransition(c.transition);
  } else throw Error('Unknown command: ' + c.op);
  return summary(node);
}
const mutations = new Set(['create','clone','svg','instance','update','move','imageFill','delete','transition','script']);
async function batch(commands) {
  const refs = {aliases:new Map(), nodes:new Map()}, results = [];
  let modifying = false;
  const review={layers:[],receipts:[],opaque:false};
  const report=()=>review.layers.length || review.receipts.length || review.opaque ? {review} : {};
  try {
    assert(Array.isArray(commands) && commands.length && commands.length <= 100,'Expected 1–100 commands');
    for (const command of commands) {
      const alias = command.as;
      if (alias !== undefined) assert(typeof alias === 'string' && /^[\w-]{1,64}$/.test(alias) && !refs.aliases.has(alias),'Invalid or duplicate alias');
      modifying = modifying || mutations.has(command.op);
      if (command.op==='script') review.opaque=true;
      const value = await execute(command, refs);
      if (['plan','apply','revert'].includes(command.op)) {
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
  if (msg.type === 'status') figma.ui.postMessage({type:'meta', meta:meta()});
  if (msg.type === 'size' && Number.isFinite(msg.height)) figma.ui.resize(356,Math.max(200,Math.min(600,Math.ceil(msg.height))));
  if (msg.type === 'run') {
    const run = async () => {
      let result;
      try {
        if (msg.probe) result={ok:true,missing:msg.probe.filter(id=>!assetCache.has(id))};
        else {stageAssets(msg.incoming,msg.required);result=await batch(msg.commands);}
      } catch (error) {result={ok:false,error:String(error.message || error)};}
      figma.ui.postMessage({type:'result',request:msg.request,result});
    };
    serial = serial.then(run,run);
    return serial;
  }
};
figma.on('currentpagechange', () => {
  if (watch) {stopWatch();figma.ui.postMessage({type:'watchStatus',active:false});}
  figma.ui.postMessage({type:'meta',meta:meta()});
});

async function openPanel() {
  let key = null;
  try { key = await figma.clientStorage.getAsync('paired-device') || null; } catch (error) { /* Session pairing is still available. */ }
  try {await restoreReceipts();} catch (error) {console.warn('Could not restore bridge receipts',String(error));}
  const boot = JSON.stringify({meta:meta(),key:key,saved:savedReceipts.size}).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
  const html = __html__.replace('/* BRIDGE_BOOT */ null', () => boot);
  figma.showUI(html, {width:356,height:297,themeColors:true});
}
openPanel();
