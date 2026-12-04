import {test, expect} from 'bun:test';
import {Database} from 'bun:sqlite';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {chmodSync, mkdtempSync, mkdirSync, realpathSync, renameSync, writeFileSync, rmSync} from 'node:fs';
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

// @wu-test type=integration | scope=双工作区发布、批注及采集 | protects=发布回执缺少目标目录、目录时间滞后、工作区互相覆盖、批注重复、读者越权、离线采集失败、失败后覆盖数据或定时规则失效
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
    const checklist=call('workspace_preview',{...draft,summaryOnly:true});
    expect(checklist).toEqual({previewToken:preview.previewToken,summary:{
      title:'Monthly sales',componentCount:1,datasets:[{id:'sales',rowCount:1,fieldCount:1}],
      files:['publication/sales/collect.sh','publication/sales/helper.sh'],collector:{entry:'collect.sh',interpreter:'sh',intervalSeconds:null},
    }});
    const publish=(token,workspace)=>call('workspace_publish',{...draft,previewToken:token,targetWorkspace:workspace});
    const east=publish(checklist.previewToken,'east');
    const west=publish(preview.previewToken,'west');
    expect(east.directory).toBe(realpathSync(first.root));
    expect(west.directory).toBe(realpathSync(second.root));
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
    const readerCollection=east.viewUrl+'collection';
    expect((await fetch(readerCollection,{method:'POST'})).status).toBe(403);
    expect((await fetch(readerCollection,{method:'POST',headers:{Origin:'https://elsewhere.example'}})).status).toBe(403);
    expect((await fetch(new URL(`../${'0'.repeat(32)}/collection`,east.viewUrl))).status).toBe(404);
    expect((await fetch(readerCollection,{method:'PUT',headers:{Origin:first.url},body:'{"intervalSeconds":2}'})).status).toBe(404);
    expect(await (await fetch(readerCollection)).json()).toEqual({
      canCollect:true,collector:{entry:'collect.sh'},targetWorkspace:null,
      schedule:null,intervalSeconds:0,nextRunAt:null,dataUpdatedAt:publishedPage.snapshot.updatedAt ?? null,logs:[],
    });
    expect(call('workspace_inspect',{targetWorkspace:'east',dashboardId:east.dashboardId}).logs).toEqual([]);
    const catalog=call('workspace_catalog',{});
    expect(catalog.dashboards.map(d=>d.targetWorkspace).sort()).toEqual(['east','west']);
    expect(catalog.unavailable).toEqual([]);
    const selected=call('workspace_catalog',{targetWorkspace:'west'});
    expect(selected.dashboards.map(d=>d.targetWorkspace)).toEqual(['west']);
    expect(selected.workspace).toEqual({canManage:true,directory:realpathSync(second.root),file:'current.sqlite3'});
    expect(await Bun.file(path.join(selected.workspace.directory,selected.workspace.file)).exists()).toBe(true);
    const readerCatalog=await (await fetch(second.url+'/api/boards',{headers:auth(env.TEST_READ)})).json();
    expect(readerCatalog.workspace).toEqual({canManage:false});
    expect(call('workspace_targets',{})).toEqual({defaultWorkspace:'east',
      workspaces:[{name:'east',url:first.url},{name:'west',url:second.url}]});
    expect(catalog.dashboards).toEqual(expect.arrayContaining([
      expect.objectContaining({dashboardId:east.dashboardId,targetWorkspace:'east',viewUrl:east.viewUrl,
        projectId:expect.any(String),projectName:'author'}),
    ]));
    const before=await read(east);
    writeFileSync(script,collectScript+'# edited draft\n');
    expect(refused('workspace_publish',{...draft,previewToken:checklist.previewToken})).toBe(true);
    expect(await read(east)).toEqual(before);
    expect(refused('dashboard_patch',{dashboardId:'sales',expectedRevision:1,operations:[]},first.root)).toBe(true);
    const manage=first.url+'/api/boards/'+east.dashboardId;
    expect((await fetch(manage+'/collect',{method:'POST',headers:auth(env.TEST_READ)})).status).toBe(403);
    expect((await fetch(manage+'/schedule',{method:'PUT',headers:auth(env.TEST_READ),body:'{"intervalSeconds":2}'})).status).toBe(403);
    expect((await fetch(manage+'/management',{headers:auth(env.TEST_READ)})).status).toBe(403);
    const receipt=publish(call('workspace_preview',draft).previewToken,'east');
    expect(receipt.viewUrl).toBe(east.viewUrl);
    const republished=call('workspace_catalog',{targetWorkspace:'east'}).dashboards
      .find(board=>board.dashboardId===east.dashboardId);
    expect(republished).toMatchObject({contentUpdatedAt:receipt.updatedAt,updatedAt:before.snapshot.updatedAt});
    expect(receipt.updatedAt).not.toBe(east.updatedAt);
    renameSync(project,project+'-offline');
    const collect=await fetch(readerCollection,{method:'POST',headers:{Origin:first.url}});
    expect(collect.status).toBe(200);
    expect(await collect.json()).toEqual({ok:true});
    expect((await read(east)).snapshot.datasets.sales).toEqual([{amount:23}]);
    expect((await read(west)).snapshot.datasets.sales).toEqual([{amount:7}]);
    expect((await fetch(manage+'/history',{headers:auth(env.TEST_PUBLISH)})).status).toBe(404);
    const info=await (await fetch(manage+'/management',{headers:auth(env.TEST_PUBLISH)})).json();
    expect(info.logs[0]).toMatchObject({trigger:'manual',status:'success'});
    expect(info.dataUpdatedAt).toBe((await read(east)).snapshot.updatedAt);
    expect(await (await fetch(readerCollection)).json()).toEqual({
      canCollect:true,collector:{entry:'collect.sh'},targetWorkspace:null,
      schedule:null,intervalSeconds:0,nextRunAt:null,dataUpdatedAt:info.dataUpdatedAt,logs:info.logs,
    });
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
    renameSync(project+'-offline',project);

    const cron={mode:'cron',enabled:true,expression:'* * * * *',timeZone:'Asia/Shanghai'};
    const cronSaved=call('workspace_schedule',{...target,schedule:cron});
    expect(cronSaved.schedule).toEqual(cron);
    expect(Date.parse(cronSaved.nextRunAt)%60000).toBe(0);
    expect(refused('workspace_schedule',{...target,schedule:{...cron,timeZone:'Invalid/Zone'}})).toBe(true);
    const collectionStatus=async()=>await (await fetch(westManage+'/collection',{headers:auth(env.TEST_PUBLISH)})).json();
    expect((await collectionStatus()).schedule).toEqual(cron);
    expect(await (await fetch(west.viewUrl+'collection')).json()).toMatchObject({
      schedule:cron,nextRunAt:cronSaved.nextRunAt,
    });
    const beforeCron=(await collectionStatus()).logs.length;
    // Make the persisted Cron due time ready now, then let the real service trigger collection.
    const workspaceDatabase=new Database(path.join(second.root,'current.sqlite3'));
    try {
      workspaceDatabase.query('UPDATE current_boards SET due=? WHERE id=?').run(Math.floor(Date.now()/1000)-1,west.dashboardId);
    } finally { workspaceDatabase.close(); }
    let cronStatus;
    for(let attempt=0; attempt<30; attempt++) {
      cronStatus=await collectionStatus();
      if(cronStatus.logs.length>beforeCron) break;
      await delay(150);
    }
    expect(cronStatus.logs).toHaveLength(beforeCron+1);
    expect(cronStatus.logs[0]).toMatchObject({trigger:'scheduled',status:'success'});
    expect(Date.parse(cronStatus.nextRunAt)%60000).toBe(0);
    const paused={...cron,enabled:false};
    expect(call('workspace_schedule',{...target,schedule:paused})).toMatchObject({schedule:paused,nextRunAt:null});

    const sourceCron={expression:'0 9 * * 1-5',timeZone:'Asia/Shanghai'};
    put(path.join(sourceFiles,'publication.json'),{product:'Analytics',files:['collect.sh','helper.sh'],
      collector:{entry:'collect.sh',interpreter:'sh',cron:sourceCron}});
    const sourcePreview=call('workspace_preview',{...draft,summaryOnly:true});
    expect(sourcePreview.summary.collector.cron).toEqual(sourceCron);
    publish(sourcePreview.previewToken,'east');
    expect(call('workspace_collection_status',{dashboardId:'sales'}).schedule).toEqual({mode:'cron',enabled:true,...sourceCron});
    publish(sourcePreview.previewToken,'west');
    expect(await collectionStatus()).toMatchObject({schedule:paused,nextRunAt:null});
  } finally {
    await Promise.all(servers.map(s=>s.stop()));
    rmSync(folder,{recursive:true,force:true});
  }
},120000);
