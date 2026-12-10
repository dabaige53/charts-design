import {test, expect} from 'bun:test';
import {Database} from 'bun:sqlite';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {chmodSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync, rmSync} from 'node:fs';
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
async function start(folder, name, env, credentials = {managerTokenEnv:'TEST_PUBLISH'}, publicUrl) {
  const port = await freePort();
  const url = 'http://127.0.0.1:' + port;
  const file = path.join(folder, name + '.json');
  const root = path.join(folder, name);
  const runRoot = root + '-run';
  put(file, {listen:'127.0.0.1:' + port, publicUrl:publicUrl ?? url, root, runRoot, serviceUid:process.getuid(),
    ...credentials, readerTokenEnv:'TEST_READ', runner:{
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

// @wu-test type=integration | scope=project package migration with missing source data | protects=author history blocks migration or a missing current snapshot becomes a misleading empty package
test('migrates available current pages and skips author history', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'charts-partial-migration-'));
  const project = path.join(directory, 'author');
  const env = {...process.env, CHARTS_STORAGE_BACKEND: 'local'};
  const open = (args, input) => {
    const out = execFileSync(binary, ['--runtime-root', path.join(directory, 'runtime'), '--project-root', project, ...args],
      {env, input: input && JSON.stringify(input), encoding: 'utf8'});
    return JSON.parse(out);
  };
  try {
    for (const id of ['healthy', 'missing']) {
      open(['call', 'dashboard_submit', '--json-file', '-'], {dashboardId: id, createTitle: id, operations: [
        {op: 'put_source', id: 'input', value: {kind: 'fixture', name: 'Input'}},
        {op: 'put_dataset', id: 'totals', meta: {sourceId: 'input', fields: {value: {type: 'number'}}}, rows: [{value: 4}]},
        {op: 'put_component', id: 'table', value: {kind: 'table', title: 'Totals', datasetId: 'totals'}},
      ]});
    }
    const database = new Database(path.join(project, 'dashboards', 'dashboards.sqlite3'));
    try {
      database.exec('DROP TABLE dashboard_packages');
      const source = JSON.parse(database.query('SELECT document FROM boards WHERE id=?').get('healthy').document);
      const current = structuredClone(source);
      current.snapshot.datasets.totals = [{value: 4}];
      current.snapshot.datasetRefs = {};
      database.query('UPDATE boards SET document=? WHERE id=?').run(JSON.stringify(current), 'healthy');
      const reference = source.snapshot.datasetRefs.totals;
      delete reference.table;
      reference.version = '1'.repeat(64);
      database.query('UPDATE revisions SET document=? WHERE board_id=? AND revision=?')
        .run(JSON.stringify(source), 'healthy', source.revision);
      source.id = 'missing';
      reference.version = '2'.repeat(64);
      database.query('UPDATE boards SET document=? WHERE id=?').run(JSON.stringify(source), 'missing');
    } finally {
      database.close();
    }
    const migrated = open(['migrate-dashboard-packages', '--apply', '--available-only']);
    expect(migrated.dashboards.map(page => [page.dashboardId, page.status]))
      .toEqual([['healthy', 'migrated'], ['missing', 'source-data-missing']]);
    expect(migrated.blockedDocuments.map(row => [row.store, row.pageId]))
      .toEqual([['boards', 'missing']]);
    const page = path.join(project, migrated.dashboards[0].packageDirectory);
    expect(open(['verify-dashboard-package', '--path', page]).tables[0].rowCount).toBe(1);
    expect(migrated.dashboards[1].packageDirectory).toBeNull();
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});

// @wu-test type=integration | scope=author and publication live SQL | protects=packaging loses the saved SQL, freezes live results, or exposes SQL to readers
test('author and published reader execute the saved live SQL after the source changes', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'charts-live-publication-'));
  const sourceFile = path.join(folder, 'inventory.sqlite3');
  const aliases = path.join(folder, 'live-sources.json');
  const targets = path.join(folder, 'targets.json');
  const database = new Database(sourceFile);
  const env = {...process.env, CHARTS_STORAGE_BACKEND:'local', CHARTS_PUBLICATION_TARGETS:targets,
    CHARTS_LIVE_SOURCES:aliases, TEST_PUBLISH:randomUUID(), TEST_READ:randomUUID()};
  const call = (tool, args) => JSON.parse(execFileSync(binary,
    ['--runtime-root',path.join(folder,'author-runtime'),'--project-root',path.join(folder,'author'),'call',tool,'--json-file','-'],
    {env,input:JSON.stringify(args),encoding:'utf8'}));
  let workspace;
  try {
    database.exec("CREATE TABLE inventory(amount INTEGER); INSERT INTO inventory VALUES (11)");
    put(aliases,{inventory:{engine:'sqlite',path:sourceFile}});
    workspace = await start(folder, 'workspace', env);
    put(targets,{defaultWorkspace:'workspace',workspaces:{workspace:{url:workspace.url,tokenEnv:'TEST_PUBLISH'}}});
    const saved = call('dashboard_submit', {dashboardId:'inventory',createTitle:'Live inventory',operations:[
      {op:'put_source',id:'inventory',value:{kind:'query',name:'Inventory',
        query:{id:'inventory-sql',engine:'sqlite',connection:'inventory',sql:'SELECT amount FROM inventory',executedAt:'2026-12-09T00:00:00Z'}}},
      {op:'put_live_dataset',id:'inventory',meta:{sourceId:'inventory',fields:{amount:{type:'number'}}}},
      {op:'put_component',id:'detail',value:{kind:'table',title:'Inventory',datasetId:'inventory'}},
    ]});
    expect(saved.ok).toBe(true);
    const draft = {dashboardId:'inventory',expectedRevision:saved.revision};
    const args = {dashboardId:'inventory',componentId:'detail',limit:1};
    const preview = call('workspace_preview',{...draft,summaryOnly:true});
    const receipt = call('workspace_publish',{...draft,previewToken:preview.previewToken});
    expect(readFileSync(path.join(receipt.packageDirectory, 'queries', 'sources', 'inventory.sql'), 'utf8'))
      .toBe('SELECT amount FROM inventory');
    const document = await (await fetch(new URL('document.json',receipt.viewUrl))).json();
    expect(document.manifest.sources).toBeUndefined();
    const reader = async () => {
      const response = await fetch(new URL(document.dataQueryEndpoint+'/component_data',receipt.viewUrl),{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...args,
          expectedRevision:document.revision,dataVersion:document.dataVersion}),
      });
      if(!response.ok) throw Error(await response.text());
      return (await response.json()).rows;
    };
    expect(call('component_data',args).rows).toEqual([{amount:11}]);
    expect(await reader()).toEqual([{amount:11}]);
    database.exec("UPDATE inventory SET amount = 29");
    expect(call('component_data',args).rows).toEqual([{amount:29}]);
    expect(await reader()).toEqual([{amount:29}]);
  } finally {
    database.close();
    if(workspace) await workspace.stop();
    rmSync(folder,{recursive:true,force:true});
  }
});

// @wu-test type=integration | scope=双工作区发布、读者查询及采集 | protects=重发留旧包、配置响应泄露明细、工作区互相覆盖或采集失败覆盖当前数据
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
  const readRows=async receipt=>{
    const document=await read(receipt);
    expect(document.snapshot.datasets).toBeUndefined();
    const response=await fetch(new URL(document.dataQueryEndpoint+'/component_data', receipt.viewUrl), {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({dashboardId:document.id, componentId:'table', expectedRevision:document.revision, limit:1}),
    });
    if(!response.ok) throw Error(await response.text());
    return (await response.json()).rows;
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
    writeFileSync(helper, `#!/bin/sh\nprintf '%s' '{"amount":23}' > "\${CHARTS_TEST_OUTPUT:-/output}/dataset-sales.ndjson"\n`);
    chmodSync(helper,0o755);
    writeFileSync(script,collectScript);
    put(path.join(sourceFiles,'publication.json'),{product:'Analytics',files:['collect.sh','helper.sh'],collector:{entry:'collect.sh',interpreter:'sh'}});
    const draft={dashboardId:'sales',expectedRevision:saved.revision};
    expect(call('workspace_collection_status',{dashboardId:'sales'})).toMatchObject({state:'draft',collector:{entry:'collect.sh'}});
    const preview=call('workspace_preview',draft);
    expect(preview.document.revision).toBe(saved.revision);
    expect(preview.document.snapshot.datasets).toBeUndefined();
    const checklist=call('workspace_preview',{...draft,summaryOnly:true});
    expect(checklist).toEqual({previewToken:preview.previewToken,summary:{
      title:'Monthly sales',componentCount:1,datasets:[{id:'sales',rowCount:1,fieldCount:1}],
      files:['publication/sales/collect.sh','publication/sales/helper.sh'],collector:{entry:'collect.sh',interpreter:'sh',intervalSeconds:null},
    }});
    const publish=(token,workspace,encoding)=>call('workspace_publish',{...draft,previewToken:token,targetWorkspace:workspace,encoding});
    const east=publish(checklist.previewToken,'east');
    const west=publish(preview.previewToken,'west','gzip');
    expect(east.directory).toBe(realpathSync(first.root));
    expect(west.directory).toBe(realpathSync(second.root));
    expect(call('workspace_collection_status',{dashboardId:'sales'})).toMatchObject({state:'published',dashboardId:east.dashboardId,targetWorkspace:'east',intervalSeconds:0,nextRunAt:null});
    const authorRows=call('component_data',{dashboardId:'sales',componentId:'table',expectedRevision:saved.revision,limit:1}).rows;
    expect(authorRows).toEqual([{amount:7}]);
    expect(await readRows(east)).toEqual(authorRows);
    expect(await readRows(west)).toEqual(authorRows);
    const readerDocument=await read(east);
    const exportPath=readerDocument.dataQueryEndpoint+'/dataset_export';
    const exportOptions={
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({componentId:'table',expectedRevision:readerDocument.revision,dataVersion:readerDocument.dataVersion}),
    };
    const exported=await fetch(new URL(exportPath,east.viewUrl),exportOptions);
    expect(exported.status).toBe(200);
    expect((await exported.text()).trim().split(/\r?\n/)).toEqual(['amount','7']);
    const wrongKey=east.viewUrl.replace(/[^/]+\/$/,'00000000000000000000000000000000/');
    expect((await fetch(new URL(exportPath,wrongKey),exportOptions)).status).toBe(404);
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
    expect(existsSync(east.packageDirectory)).toBe(false);
    const republished=call('workspace_catalog',{targetWorkspace:'east'}).dashboards
      .find(board=>board.dashboardId===east.dashboardId);
    expect(republished).toMatchObject({contentUpdatedAt:receipt.updatedAt,updatedAt:before.snapshot.updatedAt});
    expect(receipt.updatedAt).not.toBe(east.updatedAt);
    renameSync(project,project+'-offline');
    const collect=await fetch(readerCollection,{method:'POST',headers:{Origin:first.url}});
    expect(collect.status).toBe(200);
    expect(await collect.json()).toEqual({ok:true});
    expect(await readRows(east)).toEqual([{amount:23}]);
    expect(await readRows(west)).toEqual([{amount:7}]);
    expect((await fetch(new URL(exportPath,east.viewUrl),exportOptions)).status).toBe(409);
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
    expect(await readRows(scheduled)).toEqual([{amount:23}]);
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

// @wu-test type=integration | scope=workspace_schedule | protects=合并看板只刷新入口页、更新组外页面或在采集后错开下次刷新时间
test('scheduled refresh follows the published navigation group', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'charts-group-schedule-'));
  const project = path.join(folder, 'author');
  const targets = path.join(folder, 'targets.json');
  const env = {...process.env, CHARTS_STORAGE_BACKEND:'local', CHARTS_PUBLICATION_TARGETS:targets,
    TEST_PUBLISH:randomUUID(), TEST_READ:randomUUID()};
  const call = (tool, args, root = project) => JSON.parse(execFileSync(binary,
    ['--runtime-root', path.join(folder, 'runtime'), '--project-root', root, 'call', tool, '--json-file', '-'],
    {env, input:JSON.stringify(args), encoding:'utf8'}));
  const draft = (id, group, collect, root = project) => {
    const {revision} = call('dashboard_submit', {dashboardId:id, createTitle:id, operations:[
      {op:'put_source', id:'input', value:{kind:'fixture', name:'Sales'}},
      {op:'put_dataset', id:'sales', meta:{sourceId:'input', fields:{amount:{type:'number'}}}, rows:[{amount:7}]},
      {op:'put_component', id:'table', value:{kind:'table', title:'Sales', datasetId:'sales'}},
    ]}, root);
    const dir = path.join(root, 'publication', id);
    mkdirSync(dir, {recursive:true});
    const config = {navigationGroup:group};
    if (collect) {
      config.files = ['collect.sh'];
      config.collector = {entry:'collect.sh', interpreter:'sh'};
      writeFileSync(path.join(dir, 'collect.sh'),
        'sleep 1\nprintf \'%s\\n\' \'{"amount":23}\' > "${CHARTS_TEST_OUTPUT:-/output}/dataset-sales.ndjson"\n');
    }
    put(path.join(dir, 'publication.json'), config);
    return {dashboardId:id, expectedRevision:revision};
  };
  const publish = (selection, root = project) => {
    const {previewToken} = call('workspace_preview', {...selection, summaryOnly:true}, root);
    return call('workspace_publish', {...selection, previewToken, targetWorkspace:'readers'}, root);
  };
  let workspace;
  try {
    workspace = await start(folder, 'readers', {...env, ...collectorEnvironment(folder)});
    put(targets, {defaultWorkspace:'readers', workspaces:{readers:{url:workspace.url, tokenEnv:'TEST_PUBLISH'}}});
    const salesDraft = draft('sales', 'finance', true);
    const {dashboards:[sales, costs, overview]} = publish({dashboards:[
      salesDraft, draft('costs', 'finance', true), draft('overview', 'finance', false),
    ]});
    const outside = publish(draft('outside', 'private', true));
    const otherRoot = path.join(folder, 'another-author');
    const other = publish(draft('other', 'finance', true, otherRoot), otherRoot);
    draft('unpublished', 'finance', true);
    put(path.join(project, 'publication', 'costs', 'publication.json'), {navigationGroup:'changed-draft'});

    const target = {dashboardId:overview.dashboardId, targetWorkspace:'readers'};
    const schedule = {mode:'interval', enabled:true, intervalSeconds:3600};
    const receipt = call('workspace_schedule', {...target, schedule});
    expect(receipt.skippedDashboardIds).toEqual([overview.dashboardId]);
    expect(receipt.dashboards.map(page => page.dashboardId).sort()).toEqual([sales.dashboardId, costs.dashboardId].sort());
    for (const page of receipt.dashboards) {
      expect(page).toMatchObject({schedule, nextRunAt:receipt.nextRunAt});
    }
    const status = async page => {
      const response = await fetch(workspace.url + '/api/boards/' + page.dashboardId + '/collection', {
        headers:{Authorization:'Bearer ' + env.TEST_PUBLISH},
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    expect((await status(outside)).schedule).toBeNull();
    expect((await status(other)).schedule).toBeNull();
    const database = new Database(path.join(workspace.root, 'current.sqlite3'));
    try {
      database.query('UPDATE current_boards SET due=? WHERE id IN (?,?)')
        .run(Math.floor(Date.now()/1000) - 1, sales.dashboardId, costs.dashboardId);
    } finally {
      database.close();
    }
    let statuses;
    for (let attempt = 0; attempt < 60; attempt++) {
      statuses = await Promise.all([status(sales), status(costs)]);
      if (statuses.every(page => page.logs.length)) break;
      await delay(200);
    }
    for (const [index, page] of [sales, costs].entries()) {
      expect(statuses[index].logs).toMatchObject([{trigger:'scheduled', status:'success'}]);
      const document = await (await fetch(page.viewUrl + 'document.json')).json();
      const response = await fetch(new URL(document.dataQueryEndpoint + '/component_data', page.viewUrl), {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({componentId:'table', expectedRevision:document.revision, limit:1}),
      });
      expect(response.status).toBe(200);
      expect((await response.json()).rows).toEqual([{amount:23}]);
    }
    expect(statuses[0].nextRunAt).toBe(statuses[1].nextRunAt);
    publish(salesDraft);
    expect((await status(sales)).nextRunAt).toBe(statuses[1].nextRunAt);

    const paused = call('workspace_schedule', {...target, dashboardId:sales.dashboardId, intervalSeconds:0});
    expect(paused.intervalSeconds).toBe(0);
    for (const page of [sales, costs]) {
      expect(await status(page)).toMatchObject({schedule:{...schedule, enabled:false}, nextRunAt:null});
    }
  } finally {
    if (workspace) await workspace.stop();
    rmSync(folder, {recursive:true, force:true});
  }
}, 120000);

// @wu-test type=integration | scope=工作区读者协作与分组 | protects=批注并发覆盖、查询或列设置写入其他看板、重新发布丢失配置或误用旧筛选条件
test('signed publication links switch within their audience and retain scoped queries', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'charts-reader-'));
  const project = path.join(folder, 'author');
  const runtime = path.join(folder, 'runtime');
  const targets = path.join(folder, 'targets.json');
  const env = {...process.env, CHARTS_STORAGE_BACKEND:'local', CHARTS_PUBLICATION_TARGETS:targets,
    TEST_PUBLISH:randomUUID(), TEST_READ:randomUUID()};
  const call = (tool, args, root = project) => JSON.parse(execFileSync(binary,
    ['--runtime-root', runtime, '--project-root', root, 'call', tool, '--json-file', '-'],
    {env, input:JSON.stringify(args), encoding:'utf8'}));
  const configure = (board, group, root = project) => {
    const dir = path.join(root, 'publication', board);
    mkdirSync(dir, {recursive:true});
    put(path.join(dir, 'publication.json'), group ? {navigationGroup:group} : {});
  };
  const publish = (dashboardId, expectedRevision, root = project) => {
    const draft = {dashboardId, expectedRevision};
    const {previewToken} = call('workspace_preview', {...draft, summaryOnly:true}, root);
    return call('workspace_publish', {...draft, previewToken, targetWorkspace:'readers'}, root);
  };
  const read = async receipt => {
    const response = await fetch(new URL('document.json', receipt.viewUrl), {credentials:'omit'});
    expect(response.status).toBe(200);
    return response.json();
  };
  const query = (receipt, doc, action, args, origin = new URL(receipt.viewUrl).origin) =>
    fetch(new URL(doc.savedQueriesEndpoint + '/' + action, receipt.viewUrl), {
      method:'POST', credentials:'omit', headers:{Origin:origin, 'Content-Type':'application/json'},
      body:JSON.stringify({dashboardId:doc.id, ...args}),
    });
  const reportFilter = {id:'region', label:'Region', field:'region', op:'in', values:[], componentIds:['table', 'cost']};
  const filters = [reportFilter, ...['table','cost'].map(id => ({
    ...reportFilter, id:id+'Region', scope:'table', componentIds:[id],
  }))];
  const draftOperations = [
    {op:'put_source', id:'input', value:{kind:'fixture', name:'Synthetic channels'}},
    {op:'put_dataset', id:'channels', meta:{sourceId:'input', fields:{region:{type:'string'}, area:{type:'string'}}},
      rows:[{region:'East',area:'Urban'}, {region:'West',area:'Rural'}]},
    ...['table','cost'].map(id => ({op:'put_component', id, value:{kind:'table', title:id, datasetId:'channels'}})),
    {op:'set_view_mode', value:'filtered-report'},
    {op:'set_report_markdown', value:[
      'Sales by region', '', '```chart', '{"componentId":"table"}', '```',
      '', '```chart', '{"componentId":"cost"}', '```',
    ].join('\n')},
    {op:'set_filters', value:filters},
  ];
  let workspace;
  try {
    workspace = await start(folder, 'readers', env);
    put(targets, {defaultWorkspace:'readers', workspaces:{readers:{url:workspace.url, tokenEnv:'TEST_PUBLISH'}}});
    const add = (id, title, group, root = project) => {
      const {revision} = call('dashboard_submit', {dashboardId:id, createTitle:title, operations:draftOperations}, root);
      configure(id, group, root);
      return {revision, receipt:publish(id, revision, root)};
    };
    const sales = add('sales', 'Sales', 'finance');
    expect((await read(sales.receipt)).publishedPeers).toBeUndefined();
    const costs = add('costs', 'Costs', 'finance');
    const outside = add('outside', 'Outside', 'private');
    const otherProject = add('other', 'Another project', 'finance', path.join(folder,'another-author'));
    const page = await read(sales.receipt);
    expect(page.publishedPeers).toEqual([{id:costs.receipt.dashboardId, title:'Costs', viewUrl:costs.receipt.viewUrl}]);
    expect((await read(page.publishedPeers[0])).publishedPeers).toEqual([
      {id:sales.receipt.dashboardId, title:'Sales', viewUrl:sales.receipt.viewUrl},
    ]);
    expect((await read(outside.receipt)).publishedPeers).toBeUndefined();
    expect((await read(otherProject.receipt)).publishedPeers).toBeUndefined();
    const unauthorized = {viewUrl:outside.receipt.viewUrl.replace(/[^/]+\/$/, sales.receipt.viewUrl.split('/').at(-2) + '/')};
    expect((await fetch(unauthorized.viewUrl + 'document.json')).status).toBe(404);
    expect((await query(unauthorized, page, 'list', {})).status).toBe(404);
    const write = (receipt, endpoint, body, origin = new URL(receipt.viewUrl).origin) =>
      fetch(new URL(endpoint, receipt.viewUrl), {
        method:'POST', headers:{Origin:origin, 'Content-Type':'application/json'}, body:JSON.stringify(body),
      });
    const notesUrl = new URL(page.annotationAccess.endpoint, sales.receipt.viewUrl);
    const notes = async () => (await fetch(notesUrl)).json();
    const anchor = {scope:'component',kind:'element',quote:'Sales',rect:{x:0,y:0,width:1,height:1}};
    expect((await notes()).canManageAnnotations).toBe(true);
    const appended = await (await write(sales.receipt, page.annotationAccess.endpoint, {append:{
      id:'note', componentId:'table', text:'检查数据', createdAt:'2026-12-07T00:00:00Z', anchor,
    }})).json();
    const original = appended.annotation;
    const updated = {...original, text:'已核对', anchor:{...anchor, quote:'Actual'}, status:'resolved',
      replies:[{id:'reply',text:'数字正确',createdAt:'2026-12-07T00:00:00Z'}]};
    const replace = (before, next) => write(sales.receipt, page.annotationAccess.endpoint, {
      expectedAnnotations:before, annotations:next,
    });
    expect((await (await replace([original], [updated])).json()).annotations).toEqual([updated]);
    expect((await replace([original], [])).status).toBe(409);
    expect((await notes()).annotations).toEqual([updated]);
    const reopened = {...updated, status:'open'};
    expect((await replace([updated], [reopened])).status).toBe(200);
    expect((await replace([reopened], [])).status).toBe(200);
    expect((await notes()).annotations).toEqual([]);

    const columns = {componentId:'table', columns:['region','area'], visible:['region']};
    expect((await write(unauthorized, page.readerTableSettingsEndpoint, columns)).status).toBe(404);
    expect((await write(sales.receipt, page.readerTableSettingsEndpoint, columns, 'https://elsewhere.example')).status).toBe(403);
    expect((await write(sales.receipt, page.readerTableSettingsEndpoint, {...columns, visible:['invalid']})).ok).toBe(false);
    expect(await (await write(sales.receipt, page.readerTableSettingsEndpoint, columns)).json()).toEqual({saved:true});
    expect((await read(sales.receipt)).readerTableSettings).toEqual({table:{columns:columns.columns,visible:columns.visible}});
    expect((await read(costs.receipt)).readerTableSettings).toEqual({});

    const saved = {name:'East regions', conditions:{region:['East']}};
    expect((await query(sales.receipt, page, 'save', saved, 'https://elsewhere.example')).status).toBe(403);
    expect(await (await query(sales.receipt, page, 'save', saved)).json()).toEqual({saved:true});
    expect(await (await query(sales.receipt, page, 'save', {
      tableId:'table', name:'East regions', conditions:{tableRegion:['East']},
    })).json()).toEqual({saved:true});
    const list = async (receipt, doc, args = {}) => (await query(receipt, doc, 'list', args)).json();
    expect(await list(sales.receipt, await read(sales.receipt))).toEqual({queries:[{...saved, stale:false}]});
    expect(await list(sales.receipt, page, {tableId:'table'})).toEqual({
      queries:[{name:saved.name, conditions:{tableRegion:['East']}, stale:false}],
    });
    expect(await list(sales.receipt, page, {tableId:'cost'})).toEqual({queries:[]});
    expect(await list(costs.receipt, await read(costs.receipt))).toEqual({queries:[]});
    const scope = {tableId:'table',name:saved.name};
    expect(await (await query(sales.receipt, page, 'rename', {...scope, newName:'West regions'})).json()).toEqual({saved:true});
    expect(await (await query(sales.receipt, page, 'overwrite', {
      ...scope, name:'West regions', conditions:{tableRegion:['West']},
    })).json()).toEqual({saved:true});
    expect(await list(sales.receipt, page, {tableId:'table'})).toEqual({
      queries:[{name:'West regions',conditions:{tableRegion:['West']},stale:false}],
    });
    expect(await (await query(sales.receipt, page, 'delete', {...scope, name:'West regions'})).json()).toEqual({saved:true});
    expect(await list(sales.receipt, page, {tableId:'table'})).toEqual({queries:[]});
    expect(await (await query(sales.receipt, page, 'save', {...scope, conditions:{tableRegion:['East']}})).json()).toEqual({saved:true});

    const change = (expectedRevision, operations) => call('dashboard_submit', {
      dashboardId:'sales', expectedRevision, operations,
    }).revision;
    const retitled = change(sales.revision, [{op:'set_title', value:'Updated Sales'}]);
    const sameGroup = publish('sales', retitled);
    expect(sameGroup.viewUrl).toBe(sales.receipt.viewUrl);
    expect((await (await query(sameGroup, page, 'list', {})).json()).error.code).toBe('PUBLICATION_CHANGED');
    expect(await list(sameGroup, await read(sameGroup))).toEqual({queries:[{...saved, stale:false}]});
    expect((await read(sameGroup)).readerTableSettings.table.visible).toEqual(['region']);

    const changed = change(retitled, [{op:'set_filters', value:[{...reportFilter, field:'area'}, ...filters.slice(1)]}]);
    const changedRules = publish('sales', changed);
    const current = await read(changedRules);
    expect(await list(changedRules, current)).toEqual({queries:[{...saved, stale:true}]});
    expect((await list(changedRules, current, {tableId:'table'})).queries[0].stale).toBe(false);

    configure('costs', null);
    const ungrouped = publish('costs', costs.revision);
    expect(ungrouped.viewUrl).not.toBe(costs.receipt.viewUrl);
    expect((await fetch(costs.receipt.viewUrl)).status).toBe(404);
    expect((await read(changedRules)).publishedPeers).toBeUndefined();
    expect((await read(ungrouped)).publishedPeers).toBeUndefined();
  } finally {
    await workspace?.stop();
    rmSync(folder, {recursive:true, force:true});
  }
}, 30_000);

// @wu-test type=integration | scope=author and publication dashboard directories | protects=author saves accumulate superseded packages, mix-address publication fails, or a published dashboard depends on its author's live package
test('migrates and runs a portable two-page dashboard through the real CLI and reader', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'charts-portable-dashboard-'));
  const project = path.join(directory, 'author');
  const runtime = path.join(directory, 'runtime');
  const targets = path.join(directory, 'targets.json');
  const env = {...process.env, CHARTS_STORAGE_BACKEND: 'local', CHARTS_PUBLICATION_TARGETS: targets,
    TEST_PUBLISH: randomUUID(), TEST_READ: randomUUID()};
  const run = (args, input) => execFileSync(binary, args, {
    env, encoding: 'utf8', input: input === undefined ? undefined : JSON.stringify(input),
  });
  const cli = (command, ...args) => JSON.parse(run([
    '--project-root', project, '--runtime-root', runtime, command, ...args,
  ]));
  const call = (tool, input) => JSON.parse(run([
    '--project-root', project, '--runtime-root', runtime, 'call', tool, '--json-file', '-',
  ], input));
  const board = (dashboardId, title, value) => {
    const config = path.join(project, 'publication', dashboardId, 'publication.json');
    mkdirSync(path.dirname(config), {recursive: true});
    put(config, {navigationGroup: 'finance'});
    return call('dashboard_submit', {dashboardId, createTitle: title, operations: [
      {op: 'put_source', id: 'input', value: {kind: 'fixture', name: 'Sales fixture'}},
      {op: 'put_dataset', id: 'totals', meta: {sourceId: 'input', fields: {value: {type: 'number'}}}, rows: [{value}]},
      {op: 'put_component', id: 'table', value: {kind: 'table', title, datasetId: 'totals'}},
    ]});
  };
  const readerRows = async url => {
    const response = await fetch(url);
    expect(response.ok).toBe(true);
    const doc = await (await fetch(new URL('document.json', response.url))).json();
    const query = await fetch(new URL(doc.dataQueryEndpoint + '/component_data', response.url), {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({dashboardId: doc.id, componentId: 'table', expectedRevision: doc.revision, limit: 5}),
    });
    if (!query.ok) throw Error(await query.text());
    return {doc, rows: (await query.json()).rows};
  };
  let workspace;
  let standalone;
  let standaloneExited;
  try {
    board('sales', 'Sales', 42);
    board('costs', 'Costs', 17);
    expect(existsSync(path.join(project, 'data', 'data.duckdb'))).toBe(false);
    const tracked = cli('migrate-dashboard-packages').dashboards;
    expect(new Set(tracked.map(page => page.packageDirectory)).size).toBe(2);
    expect(tracked.map(page => cli('verify-dashboard-package', '--path', path.join(project, page.packageDirectory)).pageId))
      .toEqual(['costs', 'sales']);
    const legacy = new Database(path.join(project, 'dashboards', 'dashboards.sqlite3'));
    try {
      legacy.exec('DROP TABLE dashboard_packages');
      for (const [id, value] of [['sales', 42], ['costs', 17]]) {
        const row = legacy.query('SELECT revision,document FROM boards WHERE id=?').get(id);
        const doc = JSON.parse(row.document);
        doc.snapshot.datasets.totals = [{value}];
        doc.snapshot.datasetRefs = {};
        const embedded = JSON.stringify(doc);
        legacy.query('UPDATE boards SET document=? WHERE id=?').run(embedded, id);
        legacy.query('UPDATE revisions SET document=? WHERE board_id=? AND revision=?').run(embedded, id, row.revision);
      }
    } finally { legacy.close(); }
    expect(cli('migrate-dashboard-packages').dashboards.map(page => page.packageDirectory)).toEqual([null, null]);
    const migration = cli('migrate-dashboard-packages', '--apply');
    expect(migration.dashboards.map(page => page.status)).toEqual(['migrated', 'migrated']);
    expect(cli('migrate-dashboard-packages', '--apply').dashboards.map(page => page.status))
      .toEqual(['already-migrated', 'already-migrated']);
    const authored = path.join(project, migration.dashboards[0].packageDirectory);
    const checked = cli('verify-dashboard-package', '--path', authored);
    expect(checked.pageId).toBe('costs');
    expect(checked.tables).toHaveLength(1);
    expect(readdirSync(authored).sort()).toEqual(['dashboard.json', 'data.duckdb', 'datasets.json', 'publication.json']);
    renameSync(path.join(project, 'data'), path.join(directory, 'legacy-data'));
    const read = call('component_data', {dashboardId: 'sales', componentId: 'table', limit: 2});
    expect(read.rows).toEqual([{value: 42}]);
    const prompt = run(['redesign-dashboard-project', '--project-root', project]);
    expect(prompt).toContain('audit-project');
    expect(prompt).toContain(project);

    workspace = await start(directory, 'publication', env, {
      managerTokenEnv: 'TEST_PUBLISH', publicUrl: 'https://charts.example.test',
    });
    put(targets, {defaultWorkspace: 'readers', workspaces: {readers: {url: workspace.url, tokenEnv: 'TEST_PUBLISH'}}});
    const draft = {dashboardId: 'sales', expectedRevision: migration.dashboards.find(page => page.dashboardId === 'sales').revision,
      wholeDashboard: true};
    const preview = call('workspace_preview', {...draft, summaryOnly: true});
    const receipt = call('workspace_publish', {...draft, previewToken: preview.previewToken});
    expect(new URL(receipt.viewUrl).origin).toBe('https://charts.example.test');
    expect(existsSync(path.join(workspace.root, 'data', 'data.duckdb'))).toBe(false);
    const published = receipt.packageDirectory;
    expect(readdirSync(published).sort()).toEqual(['pages', 'publication.json']);
    expect(readFileSync(path.join(published, 'pages', 'costs', 'publication.json'), 'utf8'))
      .toBe(readFileSync(path.join(authored, 'publication.json'), 'utf8'));
    const group = cli('verify-dashboard-package', '--path', published);
    expect(group.pages).toEqual(['costs', 'sales']);
    expect(group.tables.map(table => table.pageId)).toEqual(['costs', 'sales']);
    const migratedWorkspace = path.join(directory, 'workspace-copy');
    cli('migrate-query-data', 'publication', workspace.root, migratedWorkspace);
    const copiedGroup = path.join(migratedWorkspace, path.relative(workspace.root, published));
    expect(cli('verify-dashboard-package', '--path', copiedGroup).tables).toEqual(group.tables);
    const entry = await fetch(new URL(new URL(receipt.viewUrl).pathname, workspace.url), {redirect: 'manual'});
    expect(entry.status).toBe(303);
    const reader = await readerRows(new URL(new URL(entry.headers.get('location')).pathname, workspace.url));
    expect(reader.rows).toEqual([{value: 17}]);
    expect(reader.doc.publishedPeers.map(page => page.title)).toEqual(['Sales']);
    const salesUrl = new URL(new URL(reader.doc.publishedPeers[0].viewUrl).pathname, workspace.url);

    const copied = path.join(directory, 'moved-to-another-location');
    cpSync(path.join(published, 'pages', 'sales'), copied, {recursive: true});
    standalone = spawn(binary, ['serve-dashboard-package', '--path', copied, '--port', '0'],
      {env: {...env, CHARTS_PUBLICATION_TARGETS: ''}, stdio: ['ignore', 'pipe', 'pipe']});
    standaloneExited = new Promise(resolve => standalone.once('exit', resolve));
    const standaloneUrl = await new Promise((resolve, reject) => {
      let stdout = '';
      let errors = '';
      standalone.stdout.setEncoding('utf8').on('data', chunk => {
        stdout += chunk;
        if (stdout.includes('\n')) resolve(stdout.trim());
      });
      standalone.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
      standalone.once('error', reject);
      standalone.once('exit', () => reject(Error(errors || 'Standalone reader exited before listening')));
    });
    const portable = await readerRows(standaloneUrl);
    expect(portable.rows).toEqual([{value: 42}]);
    expect(portable.doc.publishedPeers).toBeUndefined();
    rmSync(path.join(published, 'pages', 'costs', 'data.duckdb'));
    expect((await readerRows(salesUrl)).rows).toEqual([{value: 42}]);
    const draftPage = call('dashboard_patch', {
      dashboardId: 'sales', expectedRevision: draft.expectedRevision,
      operations: [{op: 'set_title', value: 'New sales draft'}],
    }).document;
    expect(call('dashboard_preview', {dashboardId: 'sales'}).document.revision).toBe(draft.expectedRevision);
    expect(call('dashboard_checkpoint', {
      dashboardId: 'sales', expectedRevision: draftPage.revision,
    }).ok).toBe(true);
    const active = cli('migrate-dashboard-packages').dashboards.find(page => page.dashboardId === 'sales');
    expect(readdirSync(path.join(project, 'dashboards', 'sales', 'packages')))
      .toEqual([path.basename(active.packageDirectory)]);
    const previousPublication = await readerRows(salesUrl);
    expect(previousPublication.doc.manifest.title).toBe('Sales');
    expect(previousPublication.rows).toEqual([{value: 42}]);
  } finally {
    if (standalone) { standalone.kill('SIGTERM'); await standaloneExited; }
    await workspace?.stop();
    rmSync(directory, {recursive: true, force: true});
  }
}, 30_000);

// @wu-test type=integration | scope=同组看板批量预览与发布 | protects=本地暂存目录被越权读取、无效压缩包被接受、错误选集获批或中途失败留下部分看板
test('confirms and publishes one same-group batch atomically', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'charts-batch-'));
  const project = path.join(folder, 'author');
  const targets = path.join(folder, 'targets.json');
  const env = {...process.env, CHARTS_STORAGE_BACKEND:'local', CHARTS_PUBLICATION_TARGETS:targets,
    TEST_PUBLISH:randomUUID(), TEST_READ:randomUUID()};
  const run = (tool, args) => spawnSync(binary, [
    '--runtime-root', path.join(folder, 'runtime'), '--project-root', project, 'call', tool, '--json-file', '-',
  ], {env, input:JSON.stringify(args), encoding:'utf8'});
  const call = (tool, args) => {
    const result = run(tool, args);
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  };
  const rejected = (tool, args, message) => {
    const result = run(tool, args);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(message);
  };
  const draft = (id, title, group) => {
    const {revision} = call('dashboard_submit', {dashboardId:id, createTitle:title, operations:[
      {op:'put_source', id:'input', value:{kind:'fixture', name:'Synthetic totals'}},
      {op:'put_dataset', id:'totals', meta:{sourceId:'input', fields:{value:{type:'number'}}}, rows:[{value:1}]},
      {op:'put_component', id:'table', value:{kind:'table', title:'Totals', datasetId:'totals'}},
    ]});
    const dir = path.join(project, 'publication', id);
    mkdirSync(dir, {recursive:true});
    put(path.join(dir, 'publication.json'), {navigationGroup:group});
    return {dashboardId:id, expectedRevision:revision};
  };
  let workspace;
  try {
    workspace = await start(folder, 'batch', env);
    put(targets, {defaultWorkspace:'batch', workspaces:{batch:{url:workspace.url, tokenEnv:'TEST_PUBLISH'}}});
    const sales = draft('sales', 'Batch Sales', 'finance');
    const costs = draft('costs', 'Batch Costs', 'finance');
    const outside = draft('outside', 'Outside', 'other');
    const dashboards = [sales, costs];
    const preview = input => call('workspace_preview', {dashboards:input, summaryOnly:true});
    const check = preview(dashboards);
    const gzipCheck = call('workspace_preview', {dashboards, summaryOnly:true, encoding:'gzip'});
    expect(gzipCheck).toEqual(check);
    expect(check.navigationGroup).toBe('finance');
    expect(check.dashboards.map(item => [item.dashboardId, item.summary.title])).toEqual([
      ['sales', 'Batch Sales'], ['costs', 'Batch Costs'],
    ]);
    expect(check.dashboards[0].document).toBeUndefined();
    const full = call('workspace_preview', {dashboards});
    expect(full.previewToken).toBe(check.previewToken);
    expect(full.dashboards.map(item => item.document.manifest.title)).toEqual(['Batch Sales','Batch Costs']);
    expect(call('workspace_preview', {...sales, summaryOnly:true}).groupMembers).toEqual([
      {...costs, title:'Batch Costs'},
    ]);
    rejected('workspace_preview', {dashboards:[sales,outside]}, 'navigationGroup');
    rejected('workspace_preview', {dashboards:[sales,{...sales, expectedRevision:sales.expectedRevision+1}]}, '不能重复选择');
    rejected('workspace_publish', {dashboards:[costs,sales], previewToken:check.previewToken}, '重新核对整批发布清单');
    expect((await fetch(workspace.url + '/api/boards', {
      method:'PUT', headers:{Authorization:'Bearer ' + env.TEST_READ}, body:'[]',
    })).status).toBe(403);
    const invalidGzip = await fetch(workspace.url + '/api/boards', {
      method:'PUT',
      headers:{Authorization:'Bearer ' + env.TEST_PUBLISH, 'Content-Encoding':'gzip', 'Content-Type':'application/x-charts-duckdb'},
      body:'[]',
    });
    expect(invalidGzip.ok).toBe(false);
    expect((await invalidGzip.json()).error).toMatchObject({code:'IO_ERROR'});
    const inbox = workspace.url + '/api/publication-inbox';
    expect((await fetch(inbox, {headers:{Authorization:'Bearer ' + env.TEST_READ}})).status).toBe(403);
    const localInbox = await fetch(inbox, {headers:{Authorization:'Bearer ' + env.TEST_PUBLISH}});
    expect(localInbox.status).toBe(200);
    expect(path.basename((await localInbox.json()).directory)).toBe('publication-inbox');
    const invalidLocal = await fetch(workspace.url + '/api/boards', {
      method:'PUT',
      headers:{Authorization:'Bearer ' + env.TEST_PUBLISH, 'Content-Type':'application/x-charts-local-publication'},
      body:JSON.stringify({entry:'../publication'}),
    });
    expect(invalidLocal.status).toBe(400);
    const oldPayload = await fetch(workspace.url + '/api/boards', {
      method:'PUT', headers:{Authorization:'Bearer ' + env.TEST_PUBLISH, 'Content-Type':'application/json'}, body:'[]',
    });
    expect(oldPayload.status).toBe(415);

    const db = new Database(path.join(workspace.root, 'current.sqlite3'));
    try {
      db.exec(`CREATE TRIGGER reject_costs BEFORE INSERT ON current_boards
        WHEN new.title = 'Batch Costs' BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END`);
      rejected('workspace_publish', {dashboards, previewToken:gzipCheck.previewToken, targetWorkspace:'batch', encoding:'gzip'}, 'fixture write failure');
      expect(call('workspace_catalog', {targetWorkspace:'batch'}).dashboards).toEqual([]);
      db.exec('DROP TRIGGER reject_costs');
    } finally {
      db.close();
    }

    const receipt = call('workspace_publish', {dashboards, previewToken:gzipCheck.previewToken, targetWorkspace:'batch', encoding:'gzip'});
    expect([receipt.ok, receipt.targetWorkspace, receipt.navigationGroup]).toEqual([true,'batch','finance']);
    expect(receipt.dashboards.map(item => [item.sourceDashboardId,item.title])).toEqual([
      ['sales','Batch Sales'], ['costs','Batch Costs'],
    ]);
    for (const [index, item] of receipt.dashboards.entries()) {
      const page = await (await fetch(new URL('document.json', item.viewUrl))).json();
      expect(page.manifest.title).toBe(item.title);
      expect(page.publishedPeers.map(peer => peer.viewUrl)).toEqual([receipt.dashboards[1-index].viewUrl]);
    }
    const edit = call('dashboard_submit', {...costs, operations:[{op:'set_title', value:'Updated Costs'}]});
    rejected('workspace_publish', {dashboards, previewToken:check.previewToken}, '草稿已变更');
    expect(call('workspace_catalog', {}).dashboards.map(board => board.title)).toEqual(['Batch Costs','Batch Sales']);
    const current = [sales, {...costs, expectedRevision:edit.revision}];
    const updated = call('workspace_publish', {dashboards:current, previewToken:preview(current).previewToken});
    expect(updated.dashboards.map(item => item.viewUrl)).toEqual(receipt.dashboards.map(item => item.viewUrl));
    expect(updated.dashboards[1].title).toBe('Updated Costs');
  } finally {
    await workspace?.stop();
    rmSync(folder, {recursive:true, force:true});
  }
}, 30_000);

// @wu-test type=integration | scope=workspace_preview,workspace_publish | protects=重发留旧包、入口失效或从标准目录分享时误发其他页面
test('publishes and replaces every dashboard page at one link', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'charts-dashboard-publication-'));
  const project = path.join(folder, 'author');
  const targets = path.join(folder, 'targets.json');
  const token = randomUUID();
  const env = {...process.env, CHARTS_STORAGE_BACKEND:'local', CHARTS_PUBLICATION_TARGETS:targets,
    TEST_READ:randomUUID()};
  const call = (tool, args) => JSON.parse(execFileSync(binary,
    ['--runtime-root',path.join(folder,'author-runtime'),'--project-root',project,'call',tool,'--json-file','-'],
    {env,input:JSON.stringify(args),encoding:'utf8'}));
  const groupConfig = id => path.join(project,'publication',id,'publication.json');
  const draft = (id, title) => {
    const {revision} = call('dashboard_submit', {dashboardId:id, createTitle:title, operations:[
      {op:'put_source', id:'input', value:{kind:'fixture', name:'Synthetic totals'}},
      {op:'put_dataset', id:'totals', meta:{sourceId:'input', fields:{value:{type:'number'}}}, rows:[{value:1}]},
      {op:'put_component', id:'table', value:{kind:'table', title, datasetId:'totals'}},
    ]});
    mkdirSync(path.dirname(groupConfig(id)), {recursive:true});
    put(groupConfig(id), {navigationGroup:'finance'});
    return {dashboardId:id, expectedRevision:revision, wholeDashboard:true};
  };
  const publish = args => {
    const preview = call('workspace_preview', {...args,summaryOnly:true});
    return call('workspace_publish', {...args,previewToken:preview.previewToken});
  };
  const read = async url => {
    const response = await fetch(url);
    expect(response.ok).toBe(true);
    return (await fetch(new URL('document.json',response.url))).json();
  };
  let workspace, forwarded;
  try {
    workspace = await start(folder, 'cloud', env, {managerToken:token});
    put(targets, {defaultWorkspace:'cloud', workspaces:{cloud:{url:workspace.url,token,wholeDashboard:true}}});
    expect(call('workspace_targets', {}).workspaces).toEqual([{name:'cloud',url:workspace.url,wholeDashboard:true}]);
    const sales = draft('sales', 'Sales');
    const initial = publish(sales);
    const costs = draft('costs', 'Costs');
    const updated = publish(costs);
    expect(updated.viewUrl).toBe(initial.viewUrl);
    expect(existsSync(initial.packageDirectory)).toBe(false);
    expect(JSON.parse(readFileSync(path.join(updated.packageDirectory, 'publication.json'), 'utf8')).entryPageId)
      .toBe('sales');
    const index = new Database(path.join(workspace.root, 'current.sqlite3'), {readonly:true});
    try {
      const document = JSON.parse(index.query(
        "SELECT json_extract(CAST(bundle AS TEXT), '$.document') AS document FROM current_boards WHERE title=?",
      ).get('Sales').document);
      expect(document.manifest.title).toBe('Sales');
      expect(document.snapshot.datasets).toEqual({});
    } finally {
      index.close();
    }
    const page = await read(updated.viewUrl);
    expect(page.manifest.title).toBe('Sales');
    expect(page.publishedPeers.map(peer => peer.title)).toEqual(['Costs']);
    const packagePath = 'standard/finance';
    const standard = path.join(project, packagePath);
    mkdirSync(path.dirname(standard), {recursive:true});
    cpSync(updated.packageDirectory, standard, {recursive:true});
    put(groupConfig('sales'), {});
    const removed = publish(costs);
    expect(removed.viewUrl).toBe(initial.viewUrl);
    expect(existsSync(updated.packageDirectory)).toBe(false);
    const current = await read(removed.viewUrl);
    expect(current.manifest.title).toBe('Costs');
    expect(current.publishedPeers).toBeUndefined();
    const salesLink = updated.dashboards.find(page => page.sourceDashboardId === 'sales').viewUrl;
    expect((await read(salesLink)).manifest.title).toBe('Sales');
    expect(readdirSync(path.join(workspace.root, 'packages'))).toHaveLength(2);

    const preview = call('workspace_preview', {packagePath, summaryOnly:true});
    expect(preview.entryPageId).toBe('sales');
    expect(preview.dashboards.map(page => page.dashboardId)).toEqual(['sales','costs']);
    const manifestPath = path.join(standard, 'publication.json');
    const manifest = JSON.parse(readFileSync(manifestPath,'utf8'));
    put(manifestPath, {...manifest, entryPageId:'costs'});
    const stale = spawnSync(binary, ['--runtime-root',path.join(folder,'author-runtime'),
      '--project-root',project,'call','workspace_publish','--json-file','-'],
      {env, input:JSON.stringify({packagePath,previewToken:preview.previewToken}), encoding:'utf8'});
    expect(stale.status).not.toBe(0);
    expect(stale.stderr + stale.stdout).toContain('发布包已变更');
    put(manifestPath, manifest);
    const fromDirectory = publish({packagePath});
    expect(fromDirectory.viewUrl).toBe(initial.viewUrl);
    expect(existsSync(removed.packageDirectory)).toBe(false);
    expect(fromDirectory.dashboards.map(page => page.sourceDashboardId)).toEqual(['sales','costs']);
    const single = publish({packagePath, pageId:'sales'});
    expect(single.viewUrl).toBe(fromDirectory.dashboards[0].viewUrl);
    expect((await read(single.viewUrl)).manifest.title).toBe('Sales');

    const named = publish({packagePath,shareName:'review'});
    expect(named.viewUrl).not.toBe(fromDirectory.viewUrl);
    expect((await read(named.viewUrl)).manifest.title).toBe('Sales');
    expect(publish({packagePath,shareName:'review'}).viewUrl).toBe(named.viewUrl);
    expect((await read(fromDirectory.viewUrl)).manifest.title).toBe('Sales');

    forwarded = await start(folder, 'forwarded', env, {managerToken:token}, 'https://charts.example.test');
    put(targets, {defaultWorkspace:'forwarded',workspaces:{forwarded:{url:forwarded.url,token}}});
    const uploaded = publish({packagePath, encoding:'gzip'});
    expect(new URL(uploaded.viewUrl).origin).toBe('https://charts.example.test');
    expect((await read(forwarded.url + new URL(uploaded.dashboards[0].viewUrl).pathname)).manifest.title)
      .toBe('Sales');
  } finally {
    await forwarded?.stop();
    await workspace?.stop();
    rmSync(folder,{recursive:true,force:true});
  }
}, 45_000);
