// The canvas API lives in this sandbox. The panel owns the local connection.

const methods = {
  FRAME: 'createFrame', RECTANGLE: 'createRectangle', ELLIPSE: 'createEllipse',
  LINE: 'createLine', POLYGON: 'createPolygon', STAR: 'createStar', TEXT: 'createText',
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
  return {name:figma.root.name, editor:figma.editorType, page:figma.currentPage.name,fileKey}; }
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
  if (previews.size>=16) {
    const oldestDisposable=Array.from(previews.values()).find(item=>item.state!=='applied');
    previews.delete(oldestDisposable ? oldestDisposable.id : previews.keys().next().value);
  }
  const id='edit-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  const p={id,createdAt:Date.now(),property,root,rootName:root.name,where:c.where,entries,changed,state:'planned',until:Date.now()+previewTTL};
  previews.set(id,p);
  announceEdit(p);
  return {id,state:p.state,property,root:summary(root),matched:entries.length,changed:changed.length,skippedInstances:counts.skippedInstances,
    sample:changed.slice(0,3).map(e=>({id:e.id,before:sampleValue(e.before),after:sampleValue(e.after)}))};
}
function previewById(id,refs) {
  forgetExpired();
  const resolved=typeof id==='string' && id[0]==='@' ? refs.aliases.get(id.slice(1)) : id;
  const p=previews.get(resolved);
  assert(p,'Unknown or expired preview in this file');
  return p;
}
function previewInfo(p) {
  return {id:p.id,createdAt:p.createdAt,state:p.state,rootName:p.rootName,property:p.property,matched:p.entries.length,changed:p.changed.length,expiresAt:p.until};
}
function inspectPreview(c,refs) {
  const p=previewById(c.id,refs), offset=integer(c.offset,0,0,maxMatches),limit=integer(c.limit,25,1,100);
  return Object.assign(previewInfo(p),{offset,changes:p.changed.slice(offset,offset+limit).map(e=>({id:e.id,name:e.node.removed?null:e.node.name,before:e.before,after:e.after}))});
}
function conflict(entry) { throw Error('Conflict on '+entry.id+'. Canvas values or placement changed. Inspect the file before retrying.'); }
function validateTargets(p,forward) {
  assert(!p.root.removed,'The preview root was removed');
  for(let ancestor=p.root;ancestor && ancestor.type!=='DOCUMENT';ancestor=ancestor.parent)
    assert(ancestor.type!=='INSTANCE','The preview root moved inside an instance');
  if (forward) {
    const seen=new Set();
    scan(p.root,p.where,node=>seen.add(node.id),true);
    assert(seen.size===p.entries.length && p.entries.every(e=>seen.has(e.id)),'Conflict: the set of matching layers changed. Create a fresh preview.');
  }
  for (const entry of forward?p.entries:p.changed) {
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
  const p=previewById(c.id,refs), id=p.id, forward=c.op==='apply';
  const complete=forward?'applied':'reverted', required=forward?'planned':'applied';
  if (c.expectCount!==undefined) assert(c.expectCount===p.changed.length,'Expected changed layer count differs from the preview');
  if (p.state===complete) return {id,state:complete,changed:p.changed.length,repeated:true};
  assert(p.state===required,'Preview is '+p.state);
  if (p.property==='replaceText') {
    await Promise.all(p.changed.map(e=>loadFonts(e.node,{characters:true})));
    for (const entry of p.changed) uniformText(entry.node);
  }
  // No await between the last preflight read and the final assignment.
  validateTargets(p,forward);
  const touched=[];
  try {
    for (const e of p.changed) {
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
    if (unrestored.length) {refs.modified=true;p.state='partial';announceEdit(p);throw Error('Partial change; inspect '+unrestored.join(', ')+'. '+error.message);}
    throw error;
  }
  p.state=complete;
  p.until=Date.now()+previewTTL;
  if (p.changed.length) refs.modified=true;
  announceEdit(p);
  return {id,state:complete,changed:p.changed.length};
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
  if (c.op === 'history') {forgetExpired();return Array.from(previews.values()).reverse().map(previewInfo);}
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
  try {
    assert(Array.isArray(commands) && commands.length && commands.length <= 100,'Expected 1–100 commands');
    for (const command of commands) {
      const alias = command.as;
      if (alias !== undefined) assert(typeof alias === 'string' && /^[\w-]{1,64}$/.test(alias) && !refs.aliases.has(alias),'Invalid or duplicate alias');
      modifying = modifying || mutations.has(command.op);
      const value = await execute(command, refs);
      results.push(value);
      if (alias) { assert(value && value.id,'Only a node result can have an alias'); refs.aliases.set(alias,value.id); }
    }
    return {ok:true, results};
  } catch (error) {
    return {ok:false, results, failedIndex:results.length, error:String(error.message || error)};
  } finally { if (modifying || refs.modified) figma.commitUndo(); }
}
let serial = Promise.resolve();
figma.ui.onmessage = async msg => {
  if (!msg || typeof msg !== 'object') return;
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
  }
};
figma.on('currentpagechange', () => figma.ui.postMessage({type:'meta',meta:meta()}));

async function openPanel() {
  let key = null;
  try { key = await figma.clientStorage.getAsync('paired-device') || null; } catch (error) { /* Session pairing is still available. */ }
  const boot = JSON.stringify({meta:meta(),key:key}).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
  const html = __html__.replace('/* BRIDGE_BOOT */ null', () => boot);
  figma.showUI(html, {width:356,height:297,themeColors:true});
}
openPanel();
