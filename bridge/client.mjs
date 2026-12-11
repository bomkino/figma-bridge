import {capture,compare} from './snapshot.mjs';
import fs from 'node:fs';
import {dirname,join,resolve,basename,extname} from 'node:path';
import {createHash} from 'node:crypto';
import { createInterface } from 'node:readline';
import { agent, version, uploadMedia } from './shared.mjs';
import { probeFile, listMedia, mediaLimit } from './media.mjs';
import { instructions, loadGuide, extractImages, promptList, getPrompt } from './kit.mjs';

const guide = loadGuide(new URL('../COMMANDS.md',import.meta.url));
const fileTarget={type:'string',description:'Optional with one open file. Otherwise a connection ID or its first 8 characters, name:Title, key:FILE_KEY, or a Figma file URL.'};
const batchTool = {
  name:'pitchdog_edit',title:'Edit a Figma file',
  description:'Run 1–100 commands in one open file as a single Figma undo step. Ops: posterStatus (scan deck), switchPosters (show stills or videos), revealGuide (ordered ids for native in-slide animation setup), version (save title before editing), locate (root,x,y,tolerance), build (staged reveal slides), fileLink, context, read, children, query, create, update, move, clone, instance, setProperties, delete, svg, imageFill, select, focus, export, view, plan, inspectPlan, apply, revert, history, reveal, requestSelection, selectionStatus, slides, transition, fonts, script. For repeated changes use plan, then apply, then revert if needed. Use pitchdog_guide for shapes.',
  inputSchema:{type:'object',properties:{file:fileTarget,commands:{type:'array',minItems:1,maxItems:100,items:{type:'object',properties:{op:{type:'string'}},required:['op'],additionalProperties:true}},requestId:{type:'string',description:'Optional unique batch key; reuse only for identical commands'}},required:['commands'],additionalProperties:false},
  annotations:{destructiveHint:true,idempotentHint:false,openWorldHint:false}
};
const tools = [
  {name:'pitchdog_files',title:'Open Figma files',description:'List open Design, Slides and FigJam files with each one\'s page and current selection. Set verify for a fresh canvas round trip, or diagnose for setup problems.',inputSchema:{type:'object',properties:{diagnose:{type:'boolean',description:'Check service, pairing and panel health with a two-second canvas probe'},verify:{type:'boolean',description:'Perform a fresh round-trip check of each file'}},additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}},
  {name:'pitchdog_guide',title:'Command guide',description:'Read the command reference. With no topic it lists topics; pass a topic for exact command shapes, or "all".',inputSchema:{type:'object',properties:{topic:{type:'string',description:'One of: '+guide.topics.map(t=>t.slug).join(', ')+', or all'}},additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}},
  batchTool,
  {name:'pitchdog_view',title:'See the canvas',description:'Render the current selection, or chosen layer IDs, as images (up to 4, longest side maxSize px). Use it to look before and after visual edits. Slides fall back to the focused slide.',
    inputSchema:{type:'object',properties:{file:fileTarget,ids:{type:'array',minItems:1,maxItems:4,items:{type:'string'}},maxSize:{type:'integer',minimum:64,maximum:2048,description:'Longest side in pixels. Default 1024.'}},additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}}
];
const findTool={
  name:'pitchdog_find',title:'Search open files',
  description:'Search layers across open files concurrently. Returns exact counts and compact samples per file. Defaults to the active page. limit 0 returns counts only.',
  inputSchema:{type:'object',properties:{
    files:{type:'array',minItems:1,maxItems:256,uniqueItems:true,items:{type:'string'},description:'Optional file targets. Defaults to every open file.'},
    root:{type:'string',description:'Defaults to $page. Use $selection for each selected container, or a node ID for one file.'},
    where:{type:'object',properties:{type:{type:'string',description:'Exact node type. Separate alternatives with |, e.g. RECTANGLE|ELLIPSE'},name:{type:'string'},nameContains:{type:'string'},textContains:{type:'string'},fillColor:{type:'string',description:'#RRGGBB of any visible solid fill'}},additionalProperties:false},
    fields:{type:'array',items:{type:'string'}},offset:{type:'integer',minimum:0,maximum:20000},
    limit:{type:'integer',minimum:0,maximum:500},skipInstances:{type:'boolean'}
  },additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}
};
tools.push(findTool);
const inspectionOps=['handoff','audit','catalog','changes','selectionStatus','inspectPlan'];
const inspectTool={
  name:'pitchdog_inspect',title:'Inspect and audit',
  description:'Read-only. handoff: layers with layout, colors, typography, effects, tokens and component props. audit: count raw colors, detached text styles, off-brand fonts, small type, low contrast, placeholder copy, component identity, bindings and modes. catalog: variables with values, collections, local styles, components, or fonts in use. Also change streams, selection tickets and bulk-edit receipts. Runs across several files at once.',
  inputSchema:{type:'object',properties:{
    files:{type:'array',minItems:1,maxItems:256,uniqueItems:true,items:{type:'string'},description:'Optional. Defaults to every open file, or the only one when options name a node.'},
    op:{enum:inspectionOps},options:{type:'object',description:'Operation options including root, rules, kind, offset and limit. See pitchdog_guide topics handoff and audit.'}
  },required:['op'],additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}
};
tools.push(inspectTool);
async function inspectFiles({files,op,options={}}) {
  if (!inspectionOps.includes(op) || !options || Array.isArray(options) || typeof options!=='object') throw Error('Choose a read-only inspection and supply its options');
  const single=options.id || options.stream || (options.root && !['$page','$selection'].includes(options.root));
  if (files===undefined) {
    const open=(await agent('/files')).files.map(f=>f.id);
    if (!open.length) throw Error('No Figma file is connected. Open pitch.dog bridge in the file.');
    if (single && open.length>1) throw Error('These options name a node in one file. Pass files with that file.');
    files=open;
  }
  if (!Array.isArray(files) || !files.length || files.length>256 || files.some(f=>typeof f!=='string')) throw Error('Choose explicit file targets');
  if (files.length>1 && single) throw Error('An ID or stream belongs to a single file');
  const {capacity}=await agent('/files');
  if (files.length>capacity) throw Error('Too many file targets');
  const targets=await Promise.all(files.map(async file=>{
    try {return {file,id:(await agent('/resolve',{file})).id};} catch(error) {return {file,error:error.message};}
  }));
  const ids=targets.filter(t=>t.id).map(t=>t.id);
  if (new Set(ids).size!==ids.length) throw Error('Choose each connected file once');
  const results=await Promise.all(targets.map(async target=>{
    if (target.error) return target;
    try {
      const r=await agent('/run',{file:target.id,commands:[{...options,op}]});
      if (!r.ok) throw Error(r.error);
      return {...target,result:r.results[0]};
    } catch(error) {return {...target,error:error.message};}
  }));
  return {ok:results.every(row=>!row.error),files:results};
}

async function searchFiles(args) {
  const {files:connected,capacity}=await agent('/files');
  const ids=args.files===undefined ? connected.map(f=>f.id) : args.files;
  if (!Array.isArray(ids) || ids.length>capacity || new Set(ids).size!==ids.length || ids.some(id=>typeof id!=='string')) throw Error('Choose up to '+capacity+' unique connection IDs');
  if (args.root && !['$page','$selection'].includes(args.root) && ids.length!==1) throw Error('A node ID root requires exactly one file');
  const {where,root,fields,limit,offset,skipInstances}=args;
  const commands=[{op:'query',where,root,fields,limit,offset,skipInstances}];
  const files=await Promise.all(ids.map(async id=>{
    let f=connected.find(item=>item.id===id);
    if (!f) {
      try {const match=await agent('/resolve',{file:id});f=connected.find(item=>item.id===match.id);} catch(error) {return {file:id,error:error.message};}
    }
    if (!f) return {file:id,error:'File is disconnected'};
    const identity={file:f.id,name:f.name,editor:f.editor};
    try {
      const result=await agent('/run',{file:f.id,commands});
      if (!result.ok) throw Error(result.error);
      return {...identity,...result.results[0]};
    } catch(error) {return {...identity,error:error.message};}
  }));
  return {ok:files.every(f=>!f.error),files};
}
const actorLabel={type:'string',description:'Chat or task label shown in Figma, up to 80 characters'};
Object.assign(batchTool.inputSchema.properties,{
  actor:actorLabel,label:{type:'string',description:'Short task title shown in history'},detach:{type:'boolean',description:'Return a job ID immediately. Inspect it with pitchdog_jobs.'},
  timeoutMs:{type:'integer',minimum:1000,maximum:3600000}
});
batchTool.inputSchema.properties.file.description='Connection ID, exact name:Title, key:KEY, or Figma file URL';
const jobsTool={name:'pitchdog_jobs',title:'Jobs and history',description:'List recent jobs, search the seven-day timeline, read a result, cancel a queued job, or pause/resume dispatch in one file.',
  inputSchema:{type:'object',additionalProperties:false,properties:{action:{enum:['list','history','get','cancel','pause','resume']},file:{type:'string'},id:{type:'string'},search:{type:'string'},offset:{type:'integer',minimum:0}},required:['action']},
  annotations:{destructiveHint:false,openWorldHint:false}};
tools.push(jobsTool);
const mediaTool={name:'pitchdog_media',title:'Place video and GIFs',
  description:'Place or swap a video, GIF, PNG, JPEG or still WebP. Supply a local path and optional into layer or slide ID. Omit path to adjust. Use items for 1–100 placements in a single undo step. Poster is an alternate image fill, showPoster switches it. Inspect playback.applied before assuming mute, autoplay or loop. Slides batches include local PNG proof paths.',
  inputSchema:{type:'object',additionalProperties:false,properties:{
    file:fileTarget,
    path:{type:'string',description:'Local media file, up to 100 MB. Omit to adjust the media already in into.'},
    list:{type:'string',description:'A folder. Returns its media with size, width, height and duration, and places nothing.'},
    into:{type:'string',description:'Layer ID, "selection", or a slide ID. Omit for a new frame.'},
    mode:{enum:['auto','swap','layer','fill','frame'],description:'auto (default) picks swap, layer or fill from the target. fill puts the media on into itself; frame always makes a new frame (inside into if given).'},
    fit:{enum:['cover','contain','crop','tile'],description:'cover (default) fills and crops, contain shows it whole, crop uses crop, tile repeats.'},
    focus:{description:'With cover: the part to keep in frame. center, top, bottom, left, right, top-left, top-right, bottom-left, bottom-right, or {x,y} from 0 to 1.'},
    crop:{type:'object',description:'{x,y,width,height} as fractions of the media, 0 to 1.',properties:{x:{type:'number'},y:{type:'number'},width:{type:'number'},height:{type:'number'}}},
    matchAspect:{type:'boolean',description:'Resize the frame or layer height to the media aspect ratio. Not for slides.'},
    width:{type:'number',description:'New frame width. Default: the clip width up to 1920.'},
    x:{type:'number'},y:{type:'number'},
    name:{type:'string',description:'Layer name. Default: the file name.'},
    autoplay:{type:'boolean'},loop:{type:'boolean'},muted:{type:'boolean',description:'Default true for new video: browsers block autoplay with sound.'},
    onClick:{enum:['play-pause','play','pause','mute','none'],description:'Prototype click on the video'},
    rotation:{enum:[0,90,180,270]},opacity:{type:'number',minimum:0,maximum:1},tileScale:{type:'number'},
    filters:{type:'object',description:'-1 to 1 each: exposure, contrast, saturation, temperature, tint, highlights, shadows'},
    front:{type:'boolean',description:'Put a new media layer in front of the frame contents instead of behind'},
    view:{type:'boolean',description:'Return an image of the result. Default true.'},
    actor:actorLabel
  }},annotations:{destructiveHint:false,openWorldHint:false}};
const mediaOptions=mediaTool.inputSchema.properties;
mediaOptions.poster={type:['string','null'],description:'Local PNG, JPEG or WebP poster path. Pass null to detach.'};
mediaOptions.showPoster={type:'boolean',description:'Show the attached still instead of the video. False restores video.'};
const {file:ignoredTarget,list:ignoredList,actor:ignoredActor,view:ignoredView,...placement}=mediaOptions;
mediaOptions.items={type:'array',minItems:1,maxItems:100,items:{type:'object',additionalProperties:false,properties:placement},description:'Placements in order. Give each a destination or use mode frame.'};
mediaOptions.requestId={type:'string',description:'Stable ID for retrying the same batch without repeating edits.'};
tools.push(mediaTool);
function hashFile(path) {
  return new Promise((ok,fail)=>{
    const hash=createHash('sha256');
    fs.createReadStream(path).on('data',c=>hash.update(c)).on('error',fail).on('end',()=>ok(hash.digest('hex')));
  });
}
const mediaKeys=['mode','fit','focus','crop','matchAspect','width','x','y','name','autoplay','loop','muted','onClick','rotation','opacity','tileScale','filters','front','showPoster'];
async function media(args={}) {
  if (args.list) {const folder=resolve(args.list);return {folder,media:listMedia(folder)};}
  const items=args.items===undefined?[args]:args.items;
  if (!Array.isArray(items) || !items.length || items.length>100) throw Error('Use 1–100 placements per batch');
  const files=new Map();
  function describe(name,poster=false) {
    const path=resolve(name);
    if (!files.has(path)) files.set(path,{path,info:probeFile(path)});
    const entry=files.get(path);
    if (entry.info.bytes>mediaLimit) throw Error('Media exceeds 100 MB, the Figma limit. Export a smaller file.');
    if (poster && (entry.info.kind!=='image' || entry.info.format==='gif')) throw Error('Choose a PNG, JPEG or WebP poster');
    return entry;
  }
  const prepared=items.map(item=>{
    if (!item || (!item.path && !item.into)) throw Error('Pass path to place media, list to browse or into to adjust.');
    if (items.length>1 && !item.into && item.mode!=='frame') throw Error('Give each placement a destination or use mode frame.');
    return {item,clip:item.path?describe(item.path):null,still:item.poster!=null?describe(item.poster,true):null};
  });
  if ([...files.values()].reduce((sum,f)=>sum+f.info.bytes,0)>1024**3) throw Error('Split this batch into groups of at most 1 GiB.');
  const queue=[...files.values()];
  async function upload() {
    while (queue.length) {
      const f=queue.shift();
      f.sha=await hashFile(f.path);
      if (!(await uploadMedia(f.path,f.sha,0)).present) await uploadMedia(f.path,f.sha,f.info.bytes);
    }
  }
  await Promise.all(Array.from({length:Math.min(queue.length,4)},upload));
  const commands=prepared.map(({item,clip,still},i)=>{
    const c={op:'media',as:'m'+i};
    for (const key of mediaKeys) if (item[key]!==undefined) c[key]=item[key];
    if (item.into!==undefined) c.into=['selection','$selection'].includes(item.into)?'$selection':item.into;
    if (clip) {
      const {width,height,duration,format}=clip.info;
      c.media=clip.sha;c.source={width,height,duration,format,name:basename(clip.path,extname(clip.path))};
    }
    if (item.poster!==undefined) c.poster=still?still.sha:null;
    return c;
  });
  const label=args.items?'Place '+items.length+' media files':commands[0].source?'Place '+commands[0].source.name:'Adjust media';
  if (!args.items && args.view!==false) commands.push({op:'view',ids:['@m0'],maxSize:768});
  const reply=await agent('/run',{file:args.file,requestId:args.requestId,actor:args.actor || peerName,label,commands});
  if (!reply.ok || args.items) return reply;
  const out=reply.results[0];
  if (reply.results[1]) out.view=reply.results[1].views;
  if (reply.proofs) out.proofs=reply.proofs;
  if (reply.proofErrors) out.proofErrors=reply.proofErrors;
  return out;
}
async function manage({action,file,id,search,offset}) {
  if (action==='history') return agent('/history',{file,search,offset});
  if (action==='list') return agent('/jobs',{file});
  if (action==='get' || action==='cancel') return agent(action==='get'?'/job':'/cancel',{id});
  if (action==='pause' || action==='resume') return agent('/pause',{file,paused:action==='pause'});
  throw Error('Unknown job action');
}
async function register(path) {
  const st=fs.statSync(path);
  if (!st.isFile() || st.size>6*1024*1024) throw Error('Choose a regular file up to 6 MiB');
  const bytes=fs.readFileSync(path),sha=createHash('sha256').update(bytes).digest('hex');
  const known=await agent('/asset',{sha});
  if (known.present) return known;
  return agent('/asset',{sha,base64:bytes.toString('base64')});
}
async function localScript(file,filename,options) {
  if (!file || !filename) throw Error('Usage: pitchdog script FILE script.js [--attach name=path] [--args JSON] [--as LABEL] [--id ID] [--detach]');
  const attachments=Object.create(null),command={op:'script',attachments};
  const job={file,commands:[command],actor:process.env.PITCHDOG_ACTOR || 'CLI'};
  for (let i=0;i<options.length;i++) {
    const flag=options[i];
    if (flag==='--detach') {job.detach=true;continue;}
    const value=options[++i];
    if (value===undefined) throw Error('Missing value for '+flag);
    if (flag==='--attach') {
      const j=value.indexOf('='),name=value.slice(0,j);
      if (j<=0 || !/^[A-Za-z0-9_.-]{1,80}$/.test(name) || Object.hasOwn(attachments,name)) throw Error('Expected a unique name=path');
      attachments[name]=(await register(value.slice(j+1))).sha;
    } else if (flag==='--args') command.args=JSON.parse(value);
    else if (flag==='--as') job.actor=value;
    else if (flag==='--id') job.requestId=value;
    else if (flag==='--timeout-ms') job.timeoutMs=Number(value);
    else throw Error('Unknown option '+flag);
  }
  if (fs.statSync(filename).size>512*1024) throw Error('Script exceeds 512 KiB');
  command.source=(await register(filename)).sha;
  return agent('/run',job);
}
async function doctor() {
  let state;
  try {state=await agent('/doctor');} catch(error) {return {ok:false,service:'offline',next:'Run Install.command on this Mac.',error:error.message};}
  const pending=(await agent('/pending')).requests;
  const report={service:'online',clientVersion:version,helperVersion:state.version || 'older',capacity:state.capacity,files:state.files,pairing:pending.map(p=>({id:p.id,name:p.name}))};
  report.ok=report.helperVersion===report.clientVersion && state.files.every(f=>f.version===report.clientVersion) && state.files.length>0 && state.files.every(f=>['verified','busy'].includes(f.health));
  report.next=report.helperVersion!==report.clientVersion?'Run Install.command to update the local helper.':
    state.files.some(f=>f.version!==report.clientVersion)?'Close and rerun the development plugin in the files showing an older panel.':pending.length?'A panel is waiting for approval. Run pitchdog approve CODE with the code shown in that Figma panel.':
    !state.files.length?'Open pitch.dog bridge in the Figma file and leave the panel open.':
    state.files.some(f=>!f.protocol || f.protocol<2)?'Reopen the updated development plugin to use job and asset features.':
    state.files.some(f=>f.paused)?'Resume edits in the paused file when ready.':
    state.files.some(f=>f.health==='unverified')?'The canvas did not answer within two seconds. Check the panel and local VPN policy.':
    state.files.some(f=>f.health==='busy')?'Use pitchdog jobs to inspect active work.':'The open canvases answered. Copy a target and start editing.';
  return report;
}

async function view({file,ids,maxSize}={}) {
  const reply=await agent('/run',{file,actor:peerName,commands:[{op:'view',ids,maxSize}]});
  if (!reply.ok) throw Error(reply.error);
  return reply.results[0];
}
let peerName='Agent';
const supported = ['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
async function rpc(msg) {
  if (msg.jsonrpc !== '2.0' || msg.id === undefined) return;
  const reply = {jsonrpc:'2.0',id:msg.id};
  try {
    if (msg.method === 'initialize') {peerName=String(msg.params?.clientInfo?.name || 'Agent').slice(0,80);reply.result = {protocolVersion:supported.includes(msg.params?.protocolVersion)?msg.params.protocolVersion:supported[0],capabilities:{tools:{},prompts:{}},serverInfo:{name:'pitch.dog bridge',title:'pitch.dog bridge',version},instructions};}
    else if (msg.method === 'ping') reply.result = {};
    else if (msg.method === 'tools/list') reply.result = {tools};
    else if (msg.method === 'prompts/list') reply.result = {prompts:promptList()};
    else if (msg.method === 'prompts/get') reply.result = getPrompt(msg.params?.name,msg.params?.arguments);
    else if (msg.method === 'tools/call') {
      const {name,arguments:args={}} = msg.params;
      try {
        let value;
        if (name==='pitchdog_files') value=args.diagnose?await doctor():await agent('/files',{verify:args.verify===true});
        else if (name==='pitchdog_inspect') value=await inspectFiles(args);
        else if (name==='pitchdog_find') value=await searchFiles(args);
        else if (name==='pitchdog_guide') value=guide.read(args.topic);
        else if (name==='pitchdog_jobs') value=await manage(args);
        else if (name==='pitchdog_edit') value=await agent('/run',{...args,actor:args.actor || peerName});
        else if (name==='pitchdog_view') value=await view(args);
        else if (name==='pitchdog_media') value=await media(args);
        else throw Error('Unknown tool');
        const content=typeof value==='string'?[]:extractImages(value);
        content.unshift({type:'text',text:typeof value==='string'?value:JSON.stringify(value)});
        reply.result={content,isError:value?.ok===false};
      } catch(error) {reply.result={content:[{type:'text',text:error.message}],isError:true};}
    } else reply.error = {code:-32601,message:'Method not found'};
  } catch(error) {reply.error={code:-32602,message:error.message};}
  process.stdout.write(JSON.stringify(reply)+'\n');
}
const help=`pitch.dog bridge ${version}

FILE is a connection ID or its first 8 characters, name:Title, key:FILE_KEY, a Figma URL,
or . for the file pinned in this project folder.

Connect     files · check · doctor · pair · pending · approve CODE · pin FILE · version
Look        view [FILE] [out.png] [maxSize] · export FILE NODE out.png [scale]
            find [JSON] · handoff|audit|catalog|changes FILE [JSON | @options.json]
            snapshot FILE ROOT out.json · diff before.json after.json
Edit        run FILE [JSON | @batch.json | -] [REQUEST_ID] · submit FILE @batch.json [ID]
            script FILE script.js [--attach name=path] [--args JSON] [--as LABEL] [--detach]
            asset PATH
Media       media FILE PATH [--into ID|selection] [--fit cover|contain|crop|tile] [--focus top]
                  [--no-loop] [--no-autoplay] [--sound] [--click play-pause] [--aspect] [--width N]
            media FILE --batch items.json [--id ID]\n            media FILE --into ID [--poster PNG] [--show-poster|--show-video]  (adjust placed media) · media list FOLDER
Jobs        jobs [FILE] · history [FILE] [SEARCH] · job ID · cancel ID · pause FILE · resume FILE
Reference   guide [TOPIC | all]
Agents      stdio  (Model Context Protocol server for Codex and Claude)`;
const [command,rawTarget,input,requestId] = process.argv.slice(2);
let file=rawTarget;
function projectTarget() {
  for (let dir=process.cwd();;dir=dirname(dir)) {
    const path=join(dir,'.figma-bridge.json');
    if (fs.existsSync(path)) {
      const cfg=JSON.parse(fs.readFileSync(path,'utf8'));
      if (cfg.key) return cfg.key.startsWith('https://')?cfg.key:'key:'+cfg.key;
      if (cfg.connection) return cfg.connection;
      if (cfg.file) return 'name:'+cfg.file;
      throw Error('Project target needs a key, connection, or file.');
    }
    if (dir===dirname(dir)) throw Error('Run pitchdog pin FILE_ID in your project first.');
  }
}
try {
  if (file==='.' && ['run','submit','script','export','pause','resume','jobs','history','audit','handoff','catalog','changes','snapshot','view'].includes(command)) file=projectTarget();
  if (command==='pin') {
    const target=(await agent('/files')).files.find(f=>f.id===file);
    if (!target) throw Error('Choose an exact connection ID from pitchdog files.');
    const path=resolve('.figma-bridge.json');
    const targetData=target.fileKey?{file:target.name,key:target.fileKey}:{file:target.name,connection:target.id};
    fs.writeFileSync(path,JSON.stringify(targetData,null,2)+'\n',{flag:'wx',mode:0o600});
    console.log(path);
  } else if (command==='stdio') {
    createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',line=>{
      try {void rpc(JSON.parse(line));}
      catch {process.stdout.write('{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}\n');}
    });
  } else if (['jobs','job','cancel','pause','resume','history'].includes(command)) {
    console.log(JSON.stringify(await manage({action:({jobs:'list',job:'get'})[command] || command,file,id:file,search:input}),null,2));
  } else if (command==='doctor') {
    const report=await doctor();console.log(JSON.stringify(report,null,2));if (!report.ok) process.exitCode=1;
  } else if (command==='asset') console.log(JSON.stringify(await register(file)));
  else if (command==='script') {
    const value=await localScript(file,input,process.argv.slice(5));
    console.log(JSON.stringify(value,null,2));if (value.ok===false) process.exitCode=1;
  } else if (command==='export') {
    if (!file || !input || !requestId) throw Error('Usage: pitchdog export FILE NODE OUTPUT.png [scale]');
    const format=({JPEG:'JPG'})[requestId.split('.').pop().toUpperCase()] || requestId.split('.').pop().toUpperCase();
    const reply=await agent('/run',{file,actor:'CLI export',commands:[{op:'export',id:input,format,scale:Number(process.argv[6] || 1)}]});
    if (!reply.ok) throw Error(reply.error);
    fs.writeFileSync(requestId,Buffer.from(reply.results[0].base64,'base64'),{flag:'wx'});
    console.log(requestId);
  } else if (['handoff','audit','catalog','changes'].includes(command)) {
    const raw=input?.startsWith('@')?fs.readFileSync(input.slice(1),'utf8'):input;
    const report=await inspectFiles({files:[file],op:command,options:raw?JSON.parse(raw):{}});
    if (!report.ok) throw Error(report.files[0].error);
    const result=report.files[0].result;
    console.log(JSON.stringify(result,null,2));
    if (command==='audit' && !result.passed) process.exitCode=2;
  } else if (command==='snapshot') console.log(JSON.stringify(await capture(file,input,requestId)));
  else if (command==='diff') console.log(JSON.stringify(compare(file,input),null,2));
  else if (command==='find') {
    const result=await searchFiles(JSON.parse(file || '{}'));
    console.log(JSON.stringify(result,null,2));if (!result.ok) process.exitCode=1;
  } else if (command==='guide') console.log(guide.read(file));
  else if (command==='version' || command==='--version') console.log(version);
  else if (command==='media') {
    // pitchdog media FILE PATH [options], pitchdog media FILE --into ID [options], pitchdog media list FOLDER
    if (file==='list') console.log(JSON.stringify(await media({list:input || '.'}),null,2));
    else {
      const args={file:file==='-'?undefined:file==='.'?projectTarget():file,view:false};
      const rest=process.argv.slice(4);
      if (input && !input.startsWith('--')) args.path=input; else if (input) rest.unshift(input);
      for (let i=0;i<rest.length;i++) {
        const flag=rest[i], next=()=>{const v=rest[++i];if (v===undefined) throw Error('Missing value for '+flag);return v;};
        if (flag==='--batch') args.items=JSON.parse(fs.readFileSync(next(),'utf8'));
        else if (flag==='--poster') args.poster=next();
        else if (flag==='--show-poster') args.showPoster=true;
        else if (flag==='--show-video') args.showPoster=false;
        else if (flag==='--remove-poster') args.poster=null;
        else if (flag==='--id') args.requestId=next();
        else if (flag==='--into') args.into=next();
        else if (flag==='--fit') args.fit=next();
        else if (flag==='--focus') args.focus=next();
        else if (flag==='--mode') args.mode=next();
        else if (flag==='--name') args.name=next();
        else if (flag==='--width') args.width=Number(next());
        else if (flag==='--opacity') args.opacity=Number(next());
        else if (flag==='--rotation') args.rotation=Number(next());
        else if (flag==='--click') args.onClick=next();
        else if (flag==='--filters') args.filters=JSON.parse(next());
        else if (flag==='--aspect') args.matchAspect=true;
        else if (flag==='--front') args.front=true;
        else if (flag==='--no-loop') args.loop=false;
        else if (flag==='--loop') args.loop=true;
        else if (flag==='--no-autoplay') args.autoplay=false;
        else if (flag==='--autoplay') args.autoplay=true;
        else if (flag==='--sound') args.muted=false;
        else if (flag==='--muted') args.muted=true;
        else throw Error('Unknown option '+flag);
      }
      const result=await media(args);
      console.log(JSON.stringify(result,null,2));
      if (result.ok===false) process.exitCode=1;
    }
  }
  else if (command==='view') {
    // pitchdog view [FILE] [out.png] [maxSize]. Without an output path it prints the layer summary.
    const result=await view({file:file==='-'?undefined:file,maxSize:requestId?Number(requestId):undefined});
    const out=input && input!=='-'?input:null;
    result.views.forEach((v,i)=>{
      if (!out || !v.base64) return;
      const path=result.views.length>1?out.replace(/(\.png)?$/i,'-'+(i+1)+'.png'):out;
      fs.writeFileSync(path,Buffer.from(v.base64,'base64'),{flag:'wx'});v.saved=path;
    });
    for (const v of result.views) delete v.base64;
    console.log(JSON.stringify(result,null,2));
  }
  else if (command==='check') {
    const result=await agent('/files',{verify:true});
    console.log(JSON.stringify(result,null,2));
    if (!result.files.length || result.files.some(file=>!file.verified)) process.exitCode=1;
  }
  else if (command==='approve') {
    if (!file) throw Error('Usage: pitchdog approve CODE (the code shown in the Figma panel)');
    console.log(JSON.stringify(await agent('/approve',{id:file})));
  }
  else if (['files','pair','pending'].includes(command)) console.log(JSON.stringify(await agent('/'+command),null,2));
  else if (command==='run' || command==='submit') {
    if (!file) throw Error('Expected a file connection ID');
    const raw=(!input || input==='-')?fs.readFileSync(0,'utf8'):input.startsWith('@')?fs.readFileSync(input.slice(1),'utf8'):input;
    const result=await agent('/run',{file,commands:JSON.parse(raw),requestId,actor:process.env.PITCHDOG_ACTOR || 'CLI',detach:command==='submit'});
    console.log(JSON.stringify(result,null,2));
    if (result.ok===false) process.exitCode=1;
  } else console.log(help);
} catch(error) {console.error(error.message);process.exitCode=1;}
