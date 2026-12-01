import {test, expect} from 'bun:test';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {chmodSync, mkdtempSync, mkdirSync, renameSync, writeFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import nativeRuntime from '../../bin/native-runtime.js';

const binary = process.env.CHARTS_CORE_BIN || nativeRuntime.nativeRuntime().binary;
function put(file, data) {writeFileSync(file, JSON.stringify(data));}
async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const {port} = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}
function collectorEnvironment(folder) {
  if (process.env.CHARTS_TEST_REAL_CONTAINER === '1') return {};
  const commands = path.join(folder, 'commands');
  const containers = path.join(folder, 'containers');
  mkdirSync(commands);
  mkdirSync(containers);
  writeFileSync(path.join(commands, 'docker'), '#!/bin/sh\nexec "$CHARTS_TEST_BUN" "$CHARTS_TEST_CONTAINER_FIXTURE" "$@"\n', {mode: 0o700});
  return {
    PATH: commands + path.delimiter + process.env.PATH,
    CHARTS_TEST_BUN: process.execPath,
    CHARTS_TEST_CONTAINER_DIR: containers,
    CHARTS_TEST_CONTAINER_FIXTURE: fileURLToPath(new URL('./fixtures/publication-container.mjs', import.meta.url)),
  };
}
async function start(folder, name, env) {
  const port = await freePort();
  const url = 'http://127.0.0.1:' + port;
  const file = path.join(folder, name + '.json');
  const root = path.join(folder, name);
  const runRoot = root + '-run';
  put(file, {listen:'127.0.0.1:' + port, publicUrl:url, root, runRoot, serviceUid:process.getuid(),
    managerTokenEnv:'TEST_PUBLISH', readerTokenEnv:'TEST_READ', runner:{
      image:'busybox:1.37.0', interpreters:{sh:['/bin/sh']}, environment:[], runRoot, timeoutSeconds:30
    }});
  const child = spawn(binary,['publication-server','--config',file],{env,stdio:['ignore','ignore','pipe']});
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data',data => diagnostics += data);
  const stopped = new Promise(resolve => child.once('exit', resolve));
  const stop = async () => {child.kill('SIGTERM'); await stopped;};
  try {
    for(let attempt=0; attempt<150; attempt++){
      if(child.exitCode !== null) throw Error(diagnostics);
      const response = await fetch(url+'/api/boards').catch(()=>null);
      if(response?.status===401) return {url,root,stop};
      await delay(100);
    }
    throw Error('Publication service startup timeout: '+diagnostics);
  } catch(error) {await stop(); throw error;}
}

// @wu-test type=integration | scope=工作区发布与手动、定时采集 | protects=未验证就上线、读者越权、目标互相覆盖、批注重复、原项目离线后采集失败、成功后无运行记录、失败后覆盖数据或停用后继续调度
test('publish, replace and collect through two independent publication services',async()=>{
  const folder=mkdtempSync(path.join(tmpdir(),'charts-publication-'));
  const project=path.join(folder,'author'), runtime=path.join(folder,'author-runtime');
  const targets=path.join(folder,'targets.json');
  const env={...process.env,CHARTS_STORAGE_BACKEND:'local',CHARTS_PUBLICATION_TARGETS:targets,
    TEST_PUBLISH:randomUUID(),TEST_READ:randomUUID()};
  const workspaceEnv = {...env, ...collectorEnvironment(folder)};
  const servers=[];
  const argsFor=(tool,source)=>['--runtime-root',runtime,'--project-root',source,'call',tool,'--json-file','-'];
  const call=(tool,args,source=project)=>JSON.parse(execFileSync(binary,argsFor(tool,source),
    {env,input:JSON.stringify(args),encoding:'utf8',maxBuffer:32*1024*1024}));
  const refused=(tool,args,source=project)=>spawnSync(binary,argsFor(tool,source),
    {env,input:JSON.stringify(args),encoding:'utf8'}).status!==0;
  const auth=token=>({Authorization:'Bearer '+token});
  const read=async receipt=>{
    const response=await fetch(receipt.viewUrl+'document.json');
    expect(response.status).toBe(200);
    return response.json();
  };
  try {
    const first=await start(folder,'east',workspaceEnv); servers.push(first);
    const second=await start(folder,'west',workspaceEnv); servers.push(second);
    put(targets,{defaultWorkspace:'east',workspaces:{east:{url:first.url,tokenEnv:'TEST_PUBLISH'},west:{url:second.url,tokenEnv:'TEST_PUBLISH'}}});
    const saved=call('dashboard_submit',{dashboardId:'sales',createTitle:'Monthly sales',operations:[
      {op:'put_source',id:'input',value:{kind:'fixture',name:'Synthetic sales'}},
      {op:'put_dataset',id:'sales',meta:{sourceId:'input',fields:{amount:{type:'number'}}},rows:[{amount:7}]},
      {op:'put_component',id:'table',value:{kind:'table',title:'Sales',datasetId:'sales'}}
    ]});
    const sourceFiles=path.join(project,'publication','sales');
    mkdirSync(sourceFiles,{recursive:true});
    const script=path.join(sourceFiles,'collect.sh');
    const helper=path.join(sourceFiles,'helper.sh');
    const collectScript="./helper.sh\n";
    writeFileSync(helper, `#!/bin/sh\nprintf '%s' '{"sales":[{"amount":23}]}' > "\${CHARTS_TEST_OUTPUT:-/output}/datasets.json"\n`);
    chmodSync(helper,0o755);
    writeFileSync(script,collectScript);
    put(path.join(sourceFiles,'publication.json'),{product:'Analytics',files:['collect.sh','helper.sh'],collector:{entry:'collect.sh',interpreter:'sh'}});
    const draft={dashboardId:'sales',expectedRevision:saved.revision};
    expect(call('workspace_collection_status',{dashboardId:'sales'})).toMatchObject({state:'draft',collector:{entry:'collect.sh'}});
    const preview=call('workspace_preview',draft);
    const publish=(token,workspace)=>call('workspace_publish',{...draft,previewToken:token,targetWorkspace:workspace});
    const east=publish(preview.previewToken,'east');
    const west=publish(preview.previewToken,'west');
    expect(call('workspace_collection_status',{dashboardId:'sales'})).toMatchObject({state:'published',dashboardId:east.dashboardId,targetWorkspace:'east',intervalSeconds:0,nextRunAt:null});
    expect((await read(east)).snapshot.datasets).toEqual(preview.document.snapshot.datasets);
    expect((await fetch(east.viewUrl)).status).toBe(200);
    for (const asset of ['preview.js','app.css']) {
      expect((await fetch(east.viewUrl+asset,{method:'GET'})).status).toBe(200);
    }
    const publishedPage=await read(east);
    const notesUrl=new URL(publishedPage.annotationAccess.endpoint,east.viewUrl);
    const note={id:'note-sales',componentId:'table',text:'请核对销售额',createdAt:'2026-11-30T10:00:00Z',
      anchor:{scope:'component',kind:'element',quote:'Sales',rect:{x:0,y:0,width:1,height:1}}};
    const append={method:'POST',headers:{Origin:first.url,'Content-Type':'application/json'},body:JSON.stringify({append:note})};
    expect((await fetch(notesUrl,{...append,headers:{Origin:'https://elsewhere.example'}})).status).toBe(403);
    expect((await fetch(notesUrl,append)).status).toBe(200);
    expect((await fetch(notesUrl,append)).status).toBe(200);
    expect((await (await fetch(notesUrl)).json()).annotations).toHaveLength(1);
    expect((await fetch(east.viewUrl+'collection',{method:'POST'})).ok).toBe(false);
    expect(call('workspace_inspect',{targetWorkspace:'east',dashboardId:east.dashboardId}).logs).toEqual([]);
    const catalog=call('workspace_catalog',{});
    expect(catalog.dashboards.map(d=>d.targetWorkspace).sort()).toEqual(['east','west']);
    expect(catalog.unavailable).toEqual([]);
    expect(call('workspace_targets',{})).toEqual({defaultWorkspace:'east',
      workspaces:[{name:'east',url:first.url},{name:'west',url:second.url}]});
    expect(catalog.dashboards).toEqual(expect.arrayContaining([
      expect.objectContaining({dashboardId:east.dashboardId,targetWorkspace:'east',viewUrl:east.viewUrl,
        projectId:expect.any(String),projectName:'author'}),
    ]));
    const before=await read(east);
    writeFileSync(script,collectScript+'# edited draft\n');
    expect(refused('workspace_publish',{...draft,previewToken:preview.previewToken})).toBe(true);
    expect(await read(east)).toEqual(before);
    expect(refused('dashboard_patch',{dashboardId:'sales',expectedRevision:1,operations:[]},first.root)).toBe(true);
    const manage=first.url+'/api/boards/'+east.dashboardId;
    expect((await fetch(manage+'/collect',{method:'POST',headers:auth(env.TEST_READ)})).status).toBe(403);
    expect((await fetch(manage+'/schedule',{method:'PUT',headers:auth(env.TEST_READ),body:'{"intervalSeconds":2}'})).status).toBe(403);
    expect((await fetch(manage+'/management',{headers:auth(env.TEST_READ)})).status).toBe(403);
    const receipt=publish(call('workspace_preview',draft).previewToken,'east');
    expect(receipt.viewUrl).toBe(east.viewUrl);
    renameSync(project,project+'-offline');
    const collect=await fetch(manage+'/collect',{method:'POST',headers:auth(env.TEST_PUBLISH)});
    expect(await collect.json()).toMatchObject({ok:true,viewUrl:east.viewUrl});
    expect((await read(east)).snapshot.datasets.sales).toEqual([{amount:23}]);
    expect((await read(west)).snapshot.datasets.sales).toEqual([{amount:7}]);
    expect((await fetch(manage+'/history',{headers:auth(env.TEST_PUBLISH)})).status).toBe(404);
    const info=await (await fetch(manage+'/management',{headers:auth(env.TEST_PUBLISH)})).json();
    expect(info.logs[0]).toMatchObject({trigger:'manual',status:'success'});
    expect(info.dataUpdatedAt).toBe((await read(east)).snapshot.updatedAt);
    expect(Date.parse(info.dataUpdatedAt)).toBeGreaterThan(Date.parse(before.snapshot.updatedAt));
    expect(info.files['collect.sh']).toContain('edited draft');
    renameSync(project+'-offline',project);
    writeFileSync(script,'exit 17\n');
    const failing=publish(call('workspace_preview',draft).previewToken,'east');
    const lastGood=await read(failing);
    expect((await fetch(manage+'/collect',{method:'POST',headers:auth(env.TEST_PUBLISH)})).ok).toBe(false);
    expect(await read(failing)).toEqual(lastGood);
    expect((await fetch(failing.viewUrl+'refresh-history.json')).status).toBe(404);
    const history=call('workspace_collection_status',{dashboardId:'sales'});
    expect(history.logs[0]).toMatchObject({trigger:'manual',status:'failed'});
    expect(history.files).toBeUndefined();
    writeFileSync(script,"printf '%s' '{}' > \"${CHARTS_TEST_OUTPUT:-/output}/datasets.json\"\n");
    const invalidData=publish(call('workspace_preview',draft).previewToken,'east');
    const beforeInvalid=await read(invalidData);
    expect(refused('workspace_collect',{targetWorkspace:'east',dashboardId:east.dashboardId})).toBe(true);
    expect(await read(invalidData)).toEqual(beforeInvalid);
    writeFileSync(script,collectScript);
    put(path.join(sourceFiles,'publication.json'),{product:'Analytics',files:['collect.sh','helper.sh'],
      collector:{entry:'collect.sh',interpreter:'sh',intervalSeconds:3600}});
    const scheduled=publish(call('workspace_preview',draft).previewToken,'west');
    const target={targetWorkspace:'west',dashboardId:west.dashboardId};
    expect(call('workspace_inspect',target).intervalSeconds).toBe(3600);
    call('workspace_schedule',{...target,intervalSeconds:2});
    renameSync(project,project+'-offline');
    const westManage=second.url+'/api/boards/'+west.dashboardId;
    let records;
    for(let attempt=0; attempt<60; attempt++){
      const status=await fetch(westManage+'/collection',{headers:auth(env.TEST_PUBLISH)});
      expect(status.status).toBe(200);
      records=await status.json();
      // The new snapshot can be visible before the collector records completion.
      if(records.logs.length) break;
      await delay(500);
    }
    expect(records.logs[0]).toMatchObject({trigger:'scheduled',status:'success'});
    expect((await read(scheduled)).snapshot.datasets.sales).toEqual([{amount:23}]);
    const change=await fetch(westManage+'/schedule',{method:'PUT',headers:auth(env.TEST_PUBLISH),body:'{"intervalSeconds":0}'});
    expect(await change.json()).toEqual({intervalSeconds:0});
    const current=await read(west);
    await delay(3100);
    expect(await read(west)).toEqual(current);
  } finally {
    await Promise.all(servers.map(s=>s.stop()));
    rmSync(folder,{recursive:true,force:true});
  }
},120000);
