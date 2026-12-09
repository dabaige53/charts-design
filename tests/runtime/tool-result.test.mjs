import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {decodeToolResult,expandRecords,resolveToolResult} from '../../runtime-ui/shared/tool-result.mjs';
import {createProjectContext} from '../../runtime-ui/shared/project-context.mjs';
import {createRequestQueue,createToolQueue} from '../../runtime-ui/shared/request-queue.mjs';

// @wu-test type=integration | scope=chunk decoding | protects=大响应丢行或Unicode损坏
test('large text-only chunk transport preserves Unicode and every row',async()=>{
 const original={document:{rows:Array.from({length:30000},(_,i)=>({id:i,name:'真实机场😀"\\\n'}))}};
 const bytes=Buffer.from(JSON.stringify(original)),encoded=bytes.toString('base64'),parts=encoded.match(/.{1,24000}/g);
 const envelope={transport:{encoding:'base64-json-v1',requestId:'test',chunks:parts.length,bytes:bytes.length}};
 const response=await resolveToolResult({content:[{type:'text',text:JSON.stringify(envelope)}]},async(name,args)=>({content:[{type:'text',text:JSON.stringify({requestId:'test',index:args.index,data:parts[args.index]})}]}));
 assert.deepEqual(response,original);
});
// @wu-test type=boundary | scope=chunk decoding | protects=错误分块被接受或诊断泄漏内容
test('corrupt chunk fails explicitly and records a metadata-only event',async()=>{
 const calls=[];
 await assert.rejects(resolveToolResult({structuredContent:{transport:{encoding:'base64-json-v1',requestId:'bad',chunks:1,bytes:20}}},async(name,args)=>{calls.push({name,args});return {structuredContent:{requestId:'other',index:0,data:'e30='}};}),/chunk mismatch.*bad/);
 assert.deepEqual(calls.at(-1),{name:'runtime_report_error',args:{requestId:'bad',code:'CLIENT_DECODE_FAILED'}});
});

// @wu-test type=behavior | scope=tool result decoding | protects=已有结构化结果被摘要覆盖
test('structured results do not parse the summary or malformed text',()=>{
 const value={document:{id:'board'}};
 assert.equal(decodeToolResult({structuredContent:value,content:[{type:'text',text:'{} trailing'}]}),value);
});
// @wu-test type=behavior | scope=tool result compatibility | protects=旧版纯文本JSON无法读取
test('legacy text-only JSON remains supported',()=>{
 assert.deepEqual(decodeToolResult({content:[{type:'text',text:'{"document":{"id":"legacy"}}'}]}),{document:{id:'legacy'}});
});
// @wu-test type=boundary | scope=tool result decoding | protects=截断解析或隐藏无效尾随字符
test('invalid JSON reports input length without swallowing trailing characters',()=>{
 assert.throws(()=>decodeToolResult({content:[{type:'text',text:'{} {}'}]}),/文本 5 字符/);
});
// @wu-test type=boundary | scope=tool result decoding | protects=缺失结构化数据或工具错误被当成功
test('missing structured artifact and tool errors are explicit',()=>{
 assert.throws(()=>decodeToolResult({content:[{type:'text',text:'{"artifactLocation":"structuredContent.document"}'}]}),/缺少 structuredContent/);
 assert.throws(()=>decodeToolResult({isError:true,content:[{type:'text',text:'Revision conflict'}]}),/Revision conflict/);
});

 // @wu-test type=behavior | scope=tool result errors | protects=版本冲突代码丢失导致无法重试
 test('structured revision errors retain their code for a fresh definition retry',()=>{
   assert.throws(()=>decodeToolResult({isError:true,structuredContent:{error:{code:'REVISION_CONFLICT',message:'Reload'}}}),error=>error.code==='REVISION_CONFLICT'&&error.message==='Reload');
   assert.throws(()=>decodeToolResult({content:[{type:'text',text:'{"artifactLocation":"structuredContent"}'}]}),/缺少 structuredContent/);
 });

// @wu-test type=boundary | scope=project context | protects=同ID看板跨项目请求或接受其他项目结果
test('two previews retain their projects for background, view, edit and annotation calls',async()=>{
  const calls=[];
  const send=async(name,args)=>{calls.push({name,args});return {};};
  const first=createProjectContext(send),second=createProjectContext(send);
  const waiting=first.call('runtime_info',{});
  await Promise.resolve();assert.equal(calls.length,0);
  first.accept({structuredContent:{projectRoot:'/project/first',document:{id:'same'}}});
  second.accept({structuredContent:{projectRoot:'/project/second',document:{id:'same'}}});
  await waiting;
  for(const name of ['dashboard_list','dashboard_view','dashboard_refresh','dashboard_patch','dashboard_annotations','runtime_keepalive']){
    await Promise.all([first.call(name,{dashboardId:'same'}),second.call(name,{dashboardId:'same'})]);
    assert.equal(calls.at(-2).args.projectRoot,'/project/first');
    assert.equal(calls.at(-1).args.projectRoot,'/project/second');
  }
  assert.throws(()=>first.accept({structuredContent:{projectRoot:'/project/second',document:{id:'same'}}}),/其他项目/);
  await assert.rejects(first.call('dashboard_get',{projectRoot:'/project/second'}),/切换项目/);
  await first.call('dashboard_get',{dashboardId:'same'});
  assert.equal(calls.at(-1).args.projectRoot,'/project/first');
});

// @wu-test type=integration | scope=project chunk transport | protects=首个分块请求发往错误项目
test('initial chunked result binds context before requesting chunks',async()=>{
  const value={projectRoot:'/project/chunked',document:{id:'same'}};
  const bytes=Buffer.from(JSON.stringify(value)),calls=[];
  const context=createProjectContext(async(name,args)=>{
    calls.push({name,args});assert.equal(args.projectRoot,value.projectRoot);
    return {structuredContent:{requestId:'chunks',index:0,data:bytes.toString('base64')}};
  });
  const envelope={structuredContent:{projectRoot:value.projectRoot,
    transport:{encoding:'base64-json-v1',requestId:'chunks',chunks:1,bytes:bytes.length}}};
  context.accept(envelope);
  const decoded=await resolveToolResult(envelope,(name,args)=>context.call(name,args));
  context.accept(decoded);
  assert.deepEqual(decoded,value);assert.equal(calls[0].name,'runtime_result_chunk');
});

// @wu-test type=behavior | scope=project context compatibility | protects=旧宿主请求形状变化或启动项目丢失
test('legacy hosts and startup project defaults retain their request shape',async()=>{
  const calls=[],legacy=createProjectContext(async(name,args)=>calls.push({name,args}));
  legacy.accept({content:[{type:'text',text:'{"document":{"id":"legacy"}}'}]});
  await legacy.call('dashboard_get',{dashboardId:'legacy'});
  assert.deepEqual(calls[0],{name:'dashboard_get',args:{dashboardId:'legacy'}});
  const scoped=createProjectContext(async(name,args)=>calls.push({name,args}));
  scoped.accept({structuredContent:{projectRoot:'/startup/default',document:{id:'same'}}});
  await scoped.call('dashboard_list',{});
  assert.equal(calls[1].args.projectRoot,'/startup/default');
});

// @wu-test type=behavior | scope=request queue | protects=并发超限或失败后队列阻塞 | debt=flaky
test('one budget bounds multiple callers and failures release slots',async()=>{
 const queue=createRequestQueue(4);let active=0,peak=0;
 const results=await Promise.allSettled(Array.from({length:20},(_,i)=>queue(async()=>{
  active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,2));active--;if(i===2)throw Error('expected');return i;
 })));
 assert.equal(peak,4);assert.equal(results.filter(r=>r.status==='fulfilled').length,19);
});
// @wu-test type=behavior | scope=tool queue | protects=慢图表请求占满队列导致版本操作无法发送
test('version actions start while four chart queries remain pending',async()=>{
 const queue=createToolQueue();let release;let started=0;
 const gate=new Promise(resolve=>{release=resolve;});
 const reads=Array.from({length:4},()=>queue('dashboard_view',async()=>{started++;await gate;}));
 await Promise.resolve();
 assert.equal(started,4);
 let controlStarted=false;
 const control=queue('dashboard_version_delete_preview',()=>{controlStarted=true;});
 await Promise.resolve();
 assert.equal(controlStarted,true);
 release();
 await Promise.all([...reads,control]);
});
// @wu-test type=behavior | scope=tool queue | protects=慢批注读取、版本检查或前一条保存阻塞新增批注
test('two annotation appends can start before other calls finish',async()=>{
 const queue=createToolQueue();let release;
 const gate=new Promise(resolve=>{release=resolve;});
 const read=queue('dashboard_annotations',()=>gate);
 const info=queue('runtime_info',()=>gate);
 const control=queue('dashboard_checkpoint',()=>gate);
 let savesStarted=0;
 const saves=[1,2].map(id=>queue('dashboard_annotations_update',()=>{savesStarted++;return gate;},{append:{id}}));
 await Promise.resolve();
 assert.equal(savesStarted,2);
 release();
 await Promise.all([read,info,control,...saves]);
});
// @wu-test type=behavior | scope=packed records decoding | protects=展开记录丢失Unicode零或null
test('column records preserve Unicode, zero, null and negative values',()=>{
 const value={computed:{components:{a:{data:{packedRecords:{keys:['value','label'],rows:[['西安','HO',0,null],['😀',null,-2,'机场']]}}}}}};
 const rows=expandRecords(value).computed.components.a.data.records;
 assert.deepEqual(rows,[{category:'西安',series:'HO',values:{value:0,label:null}},{category:'😀',series:null,values:{value:-2,label:'机场'}}]);
 assert.equal(expandRecords(value),value);
});

// @wu-test type=integration | scope=MCP runtime reload | protects=更新时丢失在途请求或未初始化即处理新请求 | debt=over-mock,impl-detail
test('update drains in-flight request and replays initialization before queued request',()=>{
 let generation='old';const input=new EventEmitter(),workers=[],results=[];
 const process=new EventEmitter();process.stdin={};process.stdout={write:s=>results.push(JSON.parse(s))};
 const modules={
  'node:path':path,'node:fs':{readFileSync:()=>generation},
  './native-runtime.js':{nativeRuntime:()=>({binary:'charts-design-core',env:{}})},
  'node:readline':{createInterface:({input:i})=>i===process.stdin?input:i},
  'node:child_process':{spawn:()=>{const w=new EventEmitter();w.stdout=new EventEmitter();w.stdin=new EventEmitter();w.sent=[];w.stdin.write=s=>w.sent.push(JSON.parse(s));w.stdin.end=()=>{w.ended=true;};workers.push(w);return w;}}
 };
 const context={require:n=>modules[n],module:{exports:{}},__dirname:'/package/bin',process,console};
 vm.runInNewContext(fs.readFileSync(new URL('../../bin/mcp-runtime.js',import.meta.url),'utf8'),context);
 context.module.exports.runMcp([]);
 const send=m=>input.emit('line',JSON.stringify(m));
 const reply=(w,m)=>w.stdout.emit('line',JSON.stringify(m));
 send({id:1,method:'initialize'});reply(workers[0],{id:1,result:{}});
 send({method:'notifications/initialized'});
 send({id:2,method:'tools/call'});generation='new';send({id:3,method:'tools/call'});
 assert.equal(workers[0].ended,undefined);
 assert.equal(workers[0].sent.some(x=>x.id===3),false);
 reply(workers[0],{id:2,result:{ok:true}});assert.equal(workers[0].ended,true);
 workers[0].emit('exit');assert.equal(workers.length,2);
 assert.equal(workers[1].sent.length,1);assert.equal(workers[1].sent[0].method,'initialize');
 reply(workers[1],{id:1,result:{}});
 assert.equal(workers[1].sent[1].method,'notifications/initialized');
 assert.equal(workers[1].sent[2].id,3);
 reply(workers[1],{id:3,result:{ok:true}});
 assert.deepEqual(results.map(x=>x.id),[1,2,3]);
});
