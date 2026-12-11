import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { agent } from './shared.mjs';

const guide = fs.readFileSync(new URL('../COMMANDS.md',import.meta.url),'utf8');
const batchTool = {
  name:'pitchdog_edit',
  description:'Run 1–100 commands in an open file. For repeated changes use plan, apply and revert. Use pitchdog_guide for operation shapes. Different files run in parallel. Read before conflicting updates; use expect and a unique requestId for retries.',
  inputSchema:{type:'object',properties:{file:{type:'string',description:'Exact open file connection ID from pitchdog_files'},commands:{type:'array',minItems:1,maxItems:100,items:{type:'object',properties:{op:{type:'string'}},required:['op'],additionalProperties:true}},requestId:{type:'string',description:'Optional unique batch key; reuse only for identical commands'}},required:['file','commands'],additionalProperties:false}
};
const empty = {type:'object',properties:{},additionalProperties:false};
const tools = [
  {name:'pitchdog_files',description:'List connected Design and Slides files. Set verify to true for a fresh read from every open canvas.',inputSchema:{type:'object',properties:{verify:{type:'boolean',description:'Perform a fresh round-trip check of each file'}},additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:'pitchdog_guide',description:'Read the command reference and examples for the local Figma plugin.',inputSchema:empty,annotations:{readOnlyHint:true}},
  batchTool
];
const findTool={
  name:'pitchdog_find',
  description:'Search descendants in connected Figma Design files and Slides decks concurrently. Returns counts and compact samples for each file. Defaults to the active page of each connected file.',
  inputSchema:{type:'object',properties:{
    files:{type:'array',minItems:1,maxItems:4,uniqueItems:true,items:{type:'string'},description:'Optional exact connection IDs'},
    root:{type:'string',description:'Defaults to $page. Use $selection for each selected container, or a node ID for one file.'},
    where:{type:'object',properties:{type:{type:'string'},name:{type:'string'},nameContains:{type:'string'},textContains:{type:'string'}},additionalProperties:false},
    fields:{type:'array',items:{type:'string'}},offset:{type:'integer',minimum:0,maximum:20000},
    limit:{type:'integer',minimum:0,maximum:500},skipInstances:{type:'boolean'}
  },additionalProperties:false},annotations:{readOnlyHint:true}
};
tools.push(findTool);
async function searchFiles(args) {
  const connected=(await agent('/files')).files;
  const ids=args.files===undefined ? connected.map(f=>f.id) : args.files;
  if (!Array.isArray(ids) || ids.length>4 || new Set(ids).size!==ids.length || ids.some(id=>typeof id!=='string')) throw Error('Choose up to four unique connection IDs');
  if (args.root && !['$page','$selection'].includes(args.root) && ids.length!==1) throw Error('A node ID root requires exactly one file');
  const {where,root,fields,limit,offset,skipInstances}=args;
  const commands=[{op:'query',where,root,fields,limit,offset,skipInstances}];
  const files=await Promise.all(ids.map(async id=>{
    const f=connected.find(item=>item.id===id);
    if (!f) return {file:id,error:'File is disconnected'};
    const identity={file:id,name:f.name,editor:f.editor};
    try {
      const result=await agent('/run',{file:id,commands});
      if (!result.ok) throw Error(result.error);
      return {...identity,...result.results[0]};
    } catch(error) {return {...identity,error:error.message};}
  }));
  return {ok:files.every(f=>!f.error),files};
}
const supported = ['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
async function rpc(msg) {
  if (msg.jsonrpc !== '2.0' || msg.id === undefined) return;
  const reply = {jsonrpc:'2.0',id:msg.id};
  try {
    if (msg.method === 'initialize') reply.result = {protocolVersion:supported.includes(msg.params?.protocolVersion)?msg.params.protocolVersion:supported[0],capabilities:{tools:{}},serverInfo:{name:'pitch.dog bridge',version:'3.0.0'},instructions:'Use pitchdog_find for scoped discovery, and plan/apply/revert for guarded bulk edits. Read pitchdog_guide for command shapes.'};
    else if (msg.method === 'ping') reply.result = {};
    else if (msg.method === 'tools/list') reply.result = {tools};
    else if (msg.method === 'tools/call') {
      const {name,arguments:args={}} = msg.params;
      try {
        let value;
        if (name==='pitchdog_files') value=await agent('/files',{verify:args.verify===true});
        else if (name==='pitchdog_find') value=await searchFiles(args);
        else if (name==='pitchdog_guide') value=guide;
        else if (name==='pitchdog_edit') value=await agent('/run',args);
        else throw Error('Unknown tool');
        const content=[];
        if (name==='pitchdog_edit') {
          for (const item of value.results || []) {
            if (item?.base64 && ['PNG','JPG'].includes(item.format)) {
              content.push({type:'image',data:item.base64,mimeType:item.format==='PNG'?'image/png':'image/jpeg'});
              delete item.base64;
            }
          }
        }
        content.unshift({type:'text',text:typeof value==='string'?value:JSON.stringify(value)});
        reply.result={content,isError:value?.ok===false};
      } catch(error) {reply.result={content:[{type:'text',text:error.message}],isError:true};}
    } else reply.error = {code:-32601,message:'Method not found'};
  } catch(error) {reply.error={code:-32602,message:error.message};}
  process.stdout.write(JSON.stringify(reply)+'\n');
}
const [command,file,input,requestId] = process.argv.slice(2);
try {
  if (command==='stdio') {
    createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',line=>{
      try {void rpc(JSON.parse(line));}
      catch {process.stdout.write('{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}\n');}
    });
  } else if (command==='find') {
    const result=await searchFiles(JSON.parse(file || '{}'));
    console.log(JSON.stringify(result,null,2));if (!result.ok) process.exitCode=1;
  } else if (command==='guide') console.log(guide);
  else if (command==='check') {
    const result=await agent('/files',{verify:true});
    console.log(JSON.stringify(result,null,2));
    if (!result.files.length || result.files.some(file=>!file.verified)) process.exitCode=1;
  }
  else if (command==='approve') console.log(JSON.stringify(await agent('/approve',{id:file})));
  else if (['files','pair','pending'].includes(command)) console.log(JSON.stringify(await agent('/'+command),null,2));
  else if (command==='run') {
    if (!file) throw Error('Expected a file connection ID');
    const raw=(!input || input==='-')?fs.readFileSync(0,'utf8'):input.startsWith('@')?fs.readFileSync(input.slice(1),'utf8'):input;
    const result=await agent('/run',{file,commands:JSON.parse(raw),requestId});
    console.log(JSON.stringify(result,null,2));
    if (!result.ok) process.exitCode=1;
  } else console.log('pitchdog files | find [JSON] | check | pair | pending | approve REQUEST_ID | guide | run FILE_ID [JSON | @path | -] [REQUEST_ID] | stdio');
} catch(error) {console.error(error.message);process.exitCode=1;}
