import {test, expect} from 'bun:test';
import {Database} from 'bun:sqlite';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync, rmSync} from 'node:fs';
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
async function start(folder, name, env, credentials = {managerTokenEnv:'TEST_PUBLISH'}) {
  const port = await freePort();
  const url = 'http://127.0.0.1:' + port;
  const file = path.join(folder, name + '.json');
  const root = path.join(folder, name);
  const runRoot = root + '-run';
  put(file, {listen:'127.0.0.1:' + port, publicUrl:url, root, runRoot, serviceUid:process.getuid(),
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
      const response = await fetch(url+'/health').catch(()=>null);
      if(response?.status===200) return {url,root,runRoot,stop};
      await delay(100);
    }
    throw Error('Publication service startup timeout: '+diagnostics);
  } catch(error) {await stop(); throw error;}
}

// @wu-test type=integration | scope=author and publication live SQL | protects=publishing a live dataset freezes results or leaks its saved SQL to the fixed reader page.json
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
    call('dashboard_init', {dashboardId:'inventory', title:'Live inventory', pageId:'overview', pageTitle:'Inventory Overview'});
    const saved = call('page_submit', {pageId:'overview', expectedRevision:1, operations:[
      {op:'put_source',id:'inventory',value:{kind:'query',name:'Inventory',
        query:{id:'inventory-sql',engine:'sqlite',connection:'inventory',sql:'SELECT amount FROM inventory',executedAt:'2026-12-09T00:00:00Z'}}},
      {op:'put_live_dataset',id:'inventory',meta:{sourceId:'inventory',fields:{amount:{type:'number'}}}},
      {op:'put_component',id:'detail',value:{kind:'table',title:'Inventory',datasetId:'inventory'}},
    ]});
    expect(saved.ok).toBe(true);
    expect(existsSync(path.join(folder, 'author', 'pages', 'overview', 'datasets', 'inventory.json'))).toBe(true);
    expect(existsSync(path.join(folder, 'author', 'pages', 'overview', 'sql', 'inventory.sql'))).toBe(true);
    const preview = call('workspace_preview', {});
    const receipt = call('workspace_publish', {previewToken:preview.previewToken});
    expect(existsSync(path.join(workspace.root, 'dashboards', 'inventory', 'pages', 'overview', 'datasets', 'inventory.json'))).toBe(true);
    expect(existsSync(path.join(workspace.root, 'dashboards', 'inventory', 'pages', 'overview', 'sql', 'inventory.sql'))).toBe(true);
    const pageDoc = await (await fetch(new URL('page.json', receipt.viewUrl))).json();
    expect(pageDoc.manifest.sources).toBeUndefined();
    const reader = async () => {
      const response = await fetch(new URL(pageDoc.dataQueryEndpoint + '/component_data', receipt.viewUrl), {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({componentId:'detail', limit:1}),
      });
      if(!response.ok) throw Error(await response.text());
      return (await response.json()).rows;
    };
    const args = {pageId:'overview', componentId:'detail', limit:1};
    expect(call('component_data', args).rows).toEqual([{amount:11}]);
    expect(await reader()).toEqual([{amount:11}]);
    database.exec("UPDATE inventory SET amount = 29");
    expect(call('component_data', args).rows).toEqual([{amount:29}]);
    expect(await reader()).toEqual([{amount:29}]);
  } finally {
    database.close();
    if(workspace) await workspace.stop();
    rmSync(folder,{recursive:true,force:true});
  }
});

// @wu-test type=integration | scope=双工作区发布、整看板采集与定时调度 | protects=界面缺失采集状态与日志、采集失败污染读者数据、重新发布恢复已暂停的调度
test('publish, replace and collect through two independent publication services', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'charts-publication-'));
  const project = path.join(folder, 'author'), runtime = path.join(folder, 'author-runtime');
  const targets = path.join(folder, 'targets.json');
  const env = {...process.env, CHARTS_STORAGE_BACKEND:'local', CHARTS_PUBLICATION_TARGETS:targets,
    TEST_PUBLISH:randomUUID(), TEST_READ:randomUUID()};
  const workspaceEnv = {...env, ...collectorEnvironment(folder)};
  const servers = [];
  const argsFor = (tool, source) => ['--runtime-root', runtime, '--project-root', source, 'call', tool, '--json-file', '-'];
  const call = (tool, args, source = project) => JSON.parse(execFileSync(binary, argsFor(tool, source),
    {env, input:JSON.stringify(args), encoding:'utf8', maxBuffer:32*1024*1024}));
  const refused = (tool, args, source = project) => spawnSync(binary, argsFor(tool, source),
    {env, input:JSON.stringify(args), encoding:'utf8'}).status !== 0;
  const auth = token => ({Authorization:'Bearer ' + token});
  const readPage = async (receipt, pageId) => {
    const rel = pageId ? `pages/${pageId}/page.json` : 'page.json';
    const response = await fetch(new URL(rel, receipt.viewUrl));
    expect(response.status).toBe(200);
    return response.json();
  };
  const readRows = async (receipt, pageId = 'overview') => {
    const doc = await readPage(receipt, pageId);
    expect(doc.snapshot.datasets).toBeUndefined();
    const response = await fetch(new URL(doc.dataQueryEndpoint + '/component_data', receipt.viewUrl), {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        componentId:'table',
        expectedRevision:doc.revision,
        ...(doc.dataVersion ? {dataVersion:doc.dataVersion} : {}),
        limit:1,
      }),
    });
    if(!response.ok) throw Error(await response.text());
    return (await response.json()).rows;
  };
  try {
    const first = await start(folder, 'east', workspaceEnv); servers.push(first);
    const second = await start(folder, 'west', workspaceEnv); servers.push(second);
    put(targets, {defaultWorkspace:'east', workspaces:{
      east:{url:first.url, tokenEnv:'TEST_PUBLISH'},
      west:{url:second.url, tokenEnv:'TEST_PUBLISH'},
    }});

    call('dashboard_init', {dashboardId:'sales', title:'Monthly sales', pageId:'overview', pageTitle:'Overview'});
    const saved = call('page_submit', {pageId:'overview', expectedRevision:1, operations:[
      {op:'put_source', id:'input', value:{kind:'fixture', name:'Synthetic sales'}},
      {op:'put_dataset', id:'sales', meta:{sourceId:'input', fields:{amount:{type:'number'}}}, rows:[{amount:7}]},
      {op:'put_component', id:'table', value:{kind:'table', title:'Sales', datasetId:'sales'}},
    ]});

    const collectorDir = path.join(project, 'collector');
    mkdirSync(collectorDir, {recursive:true});
    const script = path.join(collectorDir, 'collect.sh');
    const helper = path.join(collectorDir, 'helper.sh');
    const collectScript = './collector/helper.sh\n';
    writeFileSync(helper, `#!/bin/sh\nprintf '%s\\n' '{"amount":23}' > "\${CHARTS_TEST_OUTPUT:-/output}/dataset-sales.ndjson"\n`);
    chmodSync(helper, 0o755);
    writeFileSync(script, collectScript);

    call('dashboard_update', {
      publication: {product:'Analytics'},
      collector: {entry:'collector/collect.sh', interpreter:'sh', intervalSeconds:3600, files:['collector/helper.sh']},
    });
    expect(call('workspace_collection_status', {})).toMatchObject({
      dashboardId:'sales', targetWorkspace:'east', state:'unpublished', canCollect:false,
      collector:{entry:'collector/collect.sh'}, dataUpdatedAt:null, schedule:null, nextRunAt:null,
    });

    const preview = call('workspace_preview', {targetWorkspace:'east'});
    expect(preview.ok).toBe(true);
    expect(preview.dashboard.dashboardId).toBe('sales');
    expect(preview.dashboard.collector.entry).toBe('collector/collect.sh');

    const east = call('workspace_publish', {previewToken:preview.previewToken, targetWorkspace:'east'});
    const west = call('workspace_publish', {previewToken:preview.previewToken, targetWorkspace:'west', encoding:'gzip'});
    expect(east.directory).toBe(realpathSync(first.root));
    expect(west.directory).toBe(realpathSync(second.root));
    expect(existsSync(path.join(first.root, 'current.sqlite3'))).toBe(true);
    expect(existsSync(path.join(first.root, 'dashboards', 'sales', 'dashboard.json'))).toBe(true);
    expect(existsSync(path.join(first.root, 'dashboards', 'sales', 'pages', 'overview', 'page.json'))).toBe(true);
    expect(existsSync(path.join(first.root, 'dashboards', 'sales', 'data', 'data.duckdb'))).toBe(true);
    expect(existsSync(path.join(first.root, 'dashboards', 'sales', 'collector', 'collect.sh'))).toBe(true);

    const authorRows = call('component_data', {pageId:'overview', componentId:'table', expectedRevision:saved.revision, limit:1}).rows;
    expect(authorRows).toEqual([{amount:7}]);
    expect(await readRows(east)).toEqual(authorRows);
    expect(await readRows(west)).toEqual(authorRows);
    expect(await (await fetch(east.viewUrl + 'collection')).json()).toMatchObject({
      dashboardId:'sales', state:'published', canCollect:true, logs:[],
      schedule:{mode:'interval', enabled:true, intervalSeconds:3600},
    });

    // Fixed link serves HTML shell & static assets; wrong key returns 404.
    expect((await fetch(east.viewUrl)).status).toBe(200);
    expect((await fetch(east.viewUrl + 'preview.js')).status).toBe(200);
    expect((await fetch(east.viewUrl + 'app.css')).status).toBe(200);
    const wrongKey = east.viewUrl.replace(/[^/]+\/$/, '0'.repeat(32) + '/');
    expect((await fetch(wrongKey + 'page.json')).status).toBe(404);

    // Catalog & RBAC checks.
    const catalog = call('workspace_catalog', {});
    expect(catalog.dashboards.map(d => d.targetWorkspace).sort()).toEqual(['east', 'west']);
    expect(catalog.unavailable).toEqual([]);
    const readerCatalog = await (await fetch(second.url + '/api/dashboards', {headers:auth(env.TEST_READ)})).json();
    expect(readerCatalog.dashboards[0].viewUrl).toBeUndefined();
    const manage = first.url + '/api/dashboards/' + east.dashboardId;
    expect((await fetch(manage + '/collect', {method:'POST', headers:auth(env.TEST_READ)})).status).toBe(403);
    expect((await fetch(manage + '/schedule', {method:'PUT', headers:auth(env.TEST_READ), body:'{"enabled":true,"intervalSeconds":2}'})).status).toBe(403);
    expect((await fetch(manage + '/management', {headers:auth(env.TEST_READ)})).status).toBe(403);

    // Editing collector invalidates previewToken until re-previewed.
    const before = await readPage(east);
    writeFileSync(script, collectScript + '# edited draft\n');
    expect(refused('workspace_publish', {previewToken:preview.previewToken, targetWorkspace:'east'})).toBe(true);
    expect(await readPage(east)).toEqual(before);

    const republished = call('workspace_publish', {
      previewToken: call('workspace_preview', {targetWorkspace:'east'}).previewToken,
      targetWorkspace: 'east',
    });
    expect(republished.viewUrl).toBe(east.viewUrl);

    // Reader triggers collection even after author directory moves offline; only east updates.
    const beforeCollect = await readPage(east);
    renameSync(project, project + '-offline');
    const collect = await fetch(east.viewUrl + 'collection', {method:'POST'});
    expect(collect.status).toBe(200);
    const afterCollect = await readPage(east);
    expect(afterCollect.dataVersion).toBeTruthy();
    const afterView = await fetch(new URL(afterCollect.dataQueryEndpoint + '/page_view', east.viewUrl), {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        pageId:afterCollect.id,
        expectedRevision:afterCollect.revision,
        dataVersion:afterCollect.dataVersion,
        responseMode:'patch',
        componentIds:['table'],
      }),
    });
    expect(afterView.status).toBe(200);
    const staleView = await fetch(new URL(beforeCollect.dataQueryEndpoint + '/page_view', east.viewUrl), {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        pageId:beforeCollect.id,
        expectedRevision:beforeCollect.revision,
        responseMode:'patch',
        componentIds:['table'],
      }),
    });
    expect(staleView.status).toBe(409);
    expect((await staleView.json()).error?.code).toBe('PUBLICATION_CHANGED');
    expect(await readRows(east)).toEqual([{amount:23}]);
    expect(await readRows(west)).toEqual([{amount:7}]);
    expect(existsSync(path.join(first.runRoot, 'operations.sqlite3'))).toBe(true);
    const statusAfter = call('workspace_collection_status', {targetWorkspace:'east', dashboardId:'sales'});
    expect(statusAfter).toMatchObject({
      dashboardId:'sales', targetWorkspace:'east', state:'published', dataUpdatedAt:afterCollect.snapshot.updatedAt,
      logs:[{startedAt:expect.any(String), durationMs:expect.any(Number), trigger:'manual', status:'success'}],
    });
    expect(statusAfter.runs[0]).toMatchObject({triggerKind:'manual', status:'succeeded'});
    renameSync(project + '-offline', project);

    // Failing collector script leaves last good published data intact.
    writeFileSync(script, 'exit 17\n');
    const failing = call('workspace_publish', {
      previewToken: call('workspace_preview', {targetWorkspace:'east'}).previewToken,
      targetWorkspace: 'east',
    });
    const lastGood = await readPage(failing);
    expect((await fetch(manage + '/collect', {method:'POST', headers:auth(env.TEST_PUBLISH)})).ok).toBe(false);
    expect(await readPage(failing)).toEqual(lastGood);
    expect(await readRows(failing)).toEqual([{amount:7}]);
    expect(call('workspace_collection_status', {targetWorkspace:'east', dashboardId:'sales'}).logs[0]).toMatchObject({
      trigger:'manual', status:'failed', errorCode:'COLLECTOR_FAILED',
    });

    // Restore valid collector and verify interval + cron schedules on west.
    writeFileSync(script, collectScript);
    call('workspace_publish', {
      previewToken: call('workspace_preview', {targetWorkspace:'west'}).previewToken,
      targetWorkspace: 'west',
    });
    const westTarget = {targetWorkspace:'west', dashboardId:'sales'};
    const cron = {expression:'* * * * *', timeZone:'Asia/Shanghai'};
    const cronSaved = call('workspace_schedule', {...westTarget, enabled:true, cron});
    expect(cronSaved.nextRunAt).toBeTruthy();
    expect(refused('workspace_schedule', {...westTarget, enabled:true, cron:{...cron, timeZone:'Invalid/Zone'}})).toBe(true);

    // Force due time into the past and verify scheduler runs collection cleanly.
    const wsDb = new Database(path.join(second.root, 'current.sqlite3'));
    try {
      wsDb.query('UPDATE dashboards SET due=? WHERE id=?').run(Math.floor(Date.now()/1000) - 1, 'sales');
    } finally { wsDb.close(); }
    let westStatus;
    for (let attempt = 0; attempt < 40; attempt++) {
      westStatus = call('workspace_collection_status', westTarget);
      if (westStatus.runs.length > 0) break;
      await delay(200);
    }
    expect(westStatus.runs[0]).toMatchObject({triggerKind:'scheduled', status:'succeeded'});
    expect(await readRows(west)).toEqual([{amount:23}]);
    const paused = call('workspace_schedule', {...westTarget, enabled:false});
    expect(paused.nextRunAt).toBeNull();
    call('workspace_publish', {
      previewToken:call('workspace_preview', {targetWorkspace:'west'}).previewToken,
      targetWorkspace:'west',
    });
    expect(call('workspace_collection_status', westTarget)).toMatchObject({
      schedule:{mode:'cron', enabled:false, ...cron}, nextRunAt:null,
    });
  } finally {
    await Promise.all(servers.map(s => s.stop()));
    rmSync(folder, {recursive:true, force:true});
  }
}, 120000);

// @wu-test type=integration | scope=固定链接的 Page 批注、查询、表格和资源接口 | protects=旧链接丢失批注权限或署名、发布页无法管理查询和列设置、下载 JSON 冒充 CSV 或读取不到声明资源
test('single-page dashboard expands to multi-page on one fixed link with page annotations and feedback sync', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'charts-multipage-'));
  const project = path.join(folder, 'author');
  const runtime = path.join(folder, 'runtime');
  const targets = path.join(folder, 'targets.json');
  const env = {...process.env, CHARTS_STORAGE_BACKEND:'local', CHARTS_PUBLICATION_TARGETS:targets,
    TEST_PUBLISH:randomUUID(), TEST_READ:randomUUID()};
  const call = (tool, args) => JSON.parse(execFileSync(binary,
    ['--runtime-root', runtime, '--project-root', project, 'call', tool, '--json-file', '-'],
    {env, input:JSON.stringify(args), encoding:'utf8'}));
  const publish = () => {
    const preview = call('workspace_preview', {});
    return call('workspace_publish', {previewToken:preview.previewToken});
  };
  let workspace;
  try {
    workspace = await start(folder, 'readers', env);
    put(targets, {defaultWorkspace:'readers', workspaces:{readers:{url:workspace.url, tokenEnv:'TEST_PUBLISH'}}});

    // 1. Single-page Dashboard with private + public author annotations.
    call('dashboard_init', {dashboardId:'revenue', title:'Revenue Board', pageId:'overview', pageTitle:'Overview'});
    call('page_submit', {pageId:'overview', expectedRevision:1, operations:[
      {op:'put_source', id:'input', value:{kind:'fixture', name:'Channels'}},
      {op:'put_dataset', id:'channels', meta:{sourceId:'input', fields:{region:{type:'string'}, area:{type:'string'}}},
        rows:[{region:'East', area:'Urban'}, {region:'West', area:'Rural'}]},
      {op:'put_component', id:'table', value:{kind:'table', title:'Channels', datasetId:'channels'}},
      {op:'put_dataset', id:'trend-data',
        meta:{sourceId:'input', fields:{region:{type:'string'}, channel:{type:'string'}, amount:{type:'number'}}},
        rows:Array.from({length:24}, (_, index) => ({region:`R${index}`, channel:'A', amount:index + 1}))},
      {op:'put_metric', id:'amount', value:{
        datasetId:'trend-data', field:'amount', aggregation:'sum',
        label:'Sales', unit:'USD', definition:'Sum of the recorded sales amounts', status:'reviewed',
      }},
      {op:'put_component', id:'trend', value:{
        kind:'legacy', family:'chart', title:'Sales by region', datasetId:'trend-data',
        config:{code:'c03', data:{}, presentation:{}, encoding:{tooltip:['value']}},
        binding:{datasetId:'trend-data', categoryField:'region', seriesField:'channel', measures:{value:'amount'}},
      }},
    ]});
    const pageFile = path.join(project, 'pages', 'overview', 'page.json');
    const docWithAssets = JSON.parse(readFileSync(pageFile, 'utf8'));
    docWithAssets.manifest.assets = ['assets/说明 1.txt'];
    mkdirSync(path.join(project, 'pages', 'overview', 'assets'));
    writeFileSync(path.join(project, 'pages', 'overview', 'assets', '说明 1.txt'), '口径说明');
    put(pageFile, docWithAssets);
    call('page_annotations_update', {pageId:'overview', append:{
      id:'author-private', componentId:'table', visibility:'private', text:'内部草稿备注',
    }});
    call('page_annotations_update', {pageId:'overview', append:{
      id:'author-public', componentId:'table', visibility:'public', text:'公开口径说明 v1',
    }});

    const firstReceipt = publish();
    const previousFormat = new Database(path.join(workspace.root, 'current.sqlite3'));
    try {
      const row = previousFormat.query('SELECT pages_blob FROM dashboards WHERE id = ?').get('revenue');
      const pages = JSON.parse(Buffer.from(row.pages_blob).toString('utf8'));
      const access = pages.overview.annotationAccess;
      delete access.canRead;
      delete access.scope;
      delete access.author;
      delete pages.overview.pageAssetsEndpoint;
      previousFormat.query('UPDATE dashboards SET pages_blob = ? WHERE id = ?')
        .run(Buffer.from(JSON.stringify(pages)), 'revenue');
    } finally {previousFormat.close();}
    const firstPage = await (await fetch(new URL('page.json', firstReceipt.viewUrl))).json();
    expect(firstPage.id).toBe('overview');
    expect(firstPage.pages).toEqual([{id:'overview', title:'Overview'}]);
    expect(firstPage.annotations.map(n => n.id)).toEqual(['author-public']);
    expect(firstPage.manifest.annotations).toEqual(firstPage.annotations);
    expect(firstPage.annotationAccess).toMatchObject({
      canRead:true, scope:expect.any(String), author:{name:'访客', verified:false},
    });
    const asset = await fetch(new URL(firstPage.pageAssetsEndpoint + '/说明%201.txt', firstReceipt.viewUrl));
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe('口径说明');
    expect((await fetch(new URL(firstPage.pageAssetsEndpoint + '/missing.txt', firstReceipt.viewUrl))).status).toBe(404);

    // 2. Reader submits feedback, saves a query and table settings on overview.
    const annUrl = new URL(firstPage.annotationAccess.endpoint, firstReceipt.viewUrl);
    expect(await (await fetch(annUrl)).json()).toMatchObject({revision:firstPage.revision});
    const appendResp = await fetch(annUrl, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({authorName:'李四', append:{
        id:'reader-fb-1', componentId:'table', text:'华东区数据请复核',
      }}),
    });
    expect(appendResp.status).toBe(200);
    const afterReader = await appendResp.json();
    expect(afterReader.revision).toBe(firstPage.revision);
    expect(afterReader.annotations.find(n => n.id === 'reader-fb-1')).toMatchObject({
      origin:'reader', componentId:'table', sourcePublicationVersion:'v1', author:{name:'李四', verified:false},
    });
    const movedResponse = await fetch(annUrl, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        expectedAnnotations:afterReader.annotations,
        annotations:afterReader.annotations.map(note => note.id === 'reader-fb-1' ? {
          ...note, componentId:null,
          anchor:{scope:'page', kind:'area', quote:'', rect:{x:0,y:0,width:.1,height:.1}},
        } : note),
      }),
    });
    expect(movedResponse.status).toBe(200);
    const moved = await movedResponse.json();
    expect(moved.revision).toBe(firstPage.revision);
    expect(moved.annotations.find(n => n.id === 'reader-fb-1')).toMatchObject({anchor:{scope:'page'}});

    const saveQuery = await fetch(new URL(firstPage.savedQueriesEndpoint + '/save', firstReceipt.viewUrl), {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({name:'East only', conditions:{region:['East']}}),
    });
    expect(saveQuery.status).toBe(200);
    const query = async (action, args) => {
      const response = await fetch(new URL(firstPage.savedQueriesEndpoint + '/' + action, firstReceipt.viewUrl), {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(args),
      });
      if (!response.ok) throw Error(await response.text());
      return response.json();
    };
    expect(await query('rename', {name:'East only', newName:'East'})).toEqual({saved:true});
    expect((await query('list', {})).queries).toEqual([{name:'East', conditions:{region:['East']}}]);
    expect(await query('delete', {name:'East'})).toMatchObject({saved:true});
    expect((await query('list', {})).queries).toEqual([]);

    const tableSettings = {columns:['region', 'area'], visible:['region']};
    const saveCols = await fetch(new URL(firstPage.tableSettingsEndpoint, firstReceipt.viewUrl), {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({componentId:'table', settings:tableSettings}),
    });
    expect(saveCols.status).toBe(200);
    const download = await fetch(new URL(firstPage.dataQueryEndpoint + '/dataset_export', firstReceipt.viewUrl), {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({componentId:'table', columns:['region'], sort:[{field:'region', direction:'asc'}]}),
    });
    expect(download.status).toBe(200);
    expect(download.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(await download.text()).toBe('region\r\nEast\r\nWest\r\n');
    const chart = await fetch(new URL(firstPage.dataQueryEndpoint + '/page_view', firstReceipt.viewUrl), {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({componentIds:['trend'], responseMode:'patch', compactRecords:true}),
    });
    expect(chart.status).toBe(200);
    const chartData = (await chart.json()).computed.components.trend.data;
    expect(chartData.records).toBeUndefined();
    expect(chartData.packedRecords.keys).toEqual(['value']);
    expect(chartData.packedRecords.rows).toHaveLength(24);
    expect(chartData.packedRecords.rows).toContainEqual(['R23', 'A', 24]);

    // 3. Expand single-page to multi-page, edit author note, reorder & rename, then republish + retry.
    call('page_create', {pageId:'detail', title:'Detail Breakdown'});
    call('page_submit', {pageId:'detail', expectedRevision:1, operations:[
      {op:'set_title', value:'Order Detail'},
      {op:'put_source', id:'input', value:{kind:'fixture', name:'Orders'}},
      {op:'put_dataset', id:'orders', meta:{sourceId:'input', fields:{sku:{type:'string'}, qty:{type:'number'}}},
        rows:[{sku:'A1', qty:12}]},
      {op:'put_component', id:'orders-table', value:{kind:'table', title:'Orders', datasetId:'orders'}},
    ]});
    call('page_submit', {pageId:'overview', expectedRevision:2, operations:[
      {op:'set_title', value:'Channel Overview'},
    ]});
    call('dashboard_update', {
      title:'Revenue & Orders',
      defaultPage:'detail',
      pageOrder:['detail', 'overview'],
    });
    const beforeEdit = call('page_annotations', {pageId:'overview'}).annotations;
    const editedNotes = beforeEdit.map(n => n.id === 'author-public' ? {...n, text:'公开口径说明 v2'} : n);
    call('page_annotations_update', {pageId:'overview', expectedAnnotations:beforeEdit, annotations:editedNotes});

    const secondReceipt = publish();
    const retryReceipt = publish();
    expect(secondReceipt.viewUrl).toBe(firstReceipt.viewUrl);
    expect(retryReceipt.viewUrl).toBe(firstReceipt.viewUrl);

    // Default page is now detail; overview is accessible via ?page=overview and pages/overview/page.json.
    const defaultDoc = await (await fetch(new URL('page.json', retryReceipt.viewUrl))).json();
    expect(defaultDoc.id).toBe('detail');
    expect(defaultDoc.defaultPage).toBe('detail');
    expect(defaultDoc.pages).toEqual([
      {id:'detail', title:'Order Detail'},
      {id:'overview', title:'Channel Overview'},
    ]);
    const overviewByQuery = await (await fetch(new URL('page.json?page=overview', retryReceipt.viewUrl))).json();
    expect(overviewByQuery.id).toBe('overview');
    expect(overviewByQuery.readerTableSettings).toEqual({table:tableSettings});
    const overviewNotes = overviewByQuery.annotations;
    expect(overviewNotes.map(n => n.id).sort()).toEqual(['author-public', 'reader-fb-1']);
    expect(overviewNotes.find(n => n.id === 'author-public').text).toBe('公开口径说明 v2');

    // Old generation endpoints return 409 PUBLICATION_CHANGED.
    const staleQuery = await fetch(new URL(firstPage.savedQueriesEndpoint + '/list', firstReceipt.viewUrl), {
      method:'POST', headers:{'Content-Type':'application/json'}, body:'{}',
    });
    expect(staleQuery.status).toBe(409);

    // 4. Author syncs reader feedback back to overview's Page annotations.sqlite3.
    const synced = call('page_feedback_sync', {pageId:'overview'});
    expect(synced.inserted).toBe(1);
    expect(synced.totalReaderFeedback).toBe(1);
    const authorNotes = call('page_annotations', {pageId:'overview'}).annotations;
    expect(authorNotes.map(n => n.id).sort()).toEqual(['author-private', 'author-public', 'reader-fb-1']);
    expect(authorNotes.find(n => n.id === 'reader-fb-1')).toMatchObject({
      origin:'reader', sourcePublicationVersion:'v1', anchor:{scope:'page'},
    });
  } finally {
    await workspace?.stop();
    rmSync(folder, {recursive:true, force:true});
  }
}, 60_000);

// @wu-test type=boundary | scope=发布工作区上传校验与旧目录拦截 | protects=未授权或畸形压缩包上传被接受、越权本地目录投递成功、或旧格式项目目录被修改
test('rejects unauthorized uploads, malformed packages, path traversal handoffs, and legacy projects', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'charts-boundary-'));
  const legacyDir = path.join(folder, 'legacy');
  mkdirSync(path.join(legacyDir, 'dashboards'), {recursive:true});
  writeFileSync(path.join(legacyDir, 'dashboards', 'dashboards.sqlite3'), 'legacy-bytes');
  const env = {...process.env, CHARTS_STORAGE_BACKEND:'local', TEST_PUBLISH:randomUUID(), TEST_READ:randomUUID()};
  let workspace;
  try {
    workspace = await start(folder, 'boundary', env);

    // Legacy project is rejected with INVALID_PROJECT_FORMAT and left untouched.
    const legacyCall = spawnSync(binary, [
      '--runtime-root', path.join(folder, 'runtime'),
      '--project-root', legacyDir,
      'call', 'dashboard_get', '--json-file', '-',
    ], {env, input:'{}', encoding:'utf8'});
    expect(legacyCall.status).not.toBe(0);
    expect(legacyCall.stderr).toContain('检测到旧格式作者项目目录');
    expect(existsSync(path.join(legacyDir, 'charts-project.json'))).toBe(false);

    // Reader token cannot upload or read inbox.
    expect((await fetch(workspace.url + '/api/dashboards/sales', {
      method:'PUT',
      headers:{Authorization:'Bearer ' + env.TEST_READ, 'Content-Type':'application/x-charts-duckdb'},
      body:'bad',
    })).status).toBe(403);
    expect((await fetch(workspace.url + '/api/publication-inbox', {
      headers:{Authorization:'Bearer ' + env.TEST_READ},
    })).status).toBe(403);

    // Malformed gzip package is rejected.
    const badGzip = await fetch(workspace.url + '/api/dashboards/sales', {
      method:'PUT',
      headers:{Authorization:'Bearer ' + env.TEST_PUBLISH, 'Content-Encoding':'gzip', 'Content-Type':'application/x-charts-duckdb'},
      body:'not-a-gzip',
    });
    expect(badGzip.ok).toBe(false);

    // Path traversal in local handoff is rejected.
    const badLocal = await fetch(workspace.url + '/api/dashboards/sales', {
      method:'PUT',
      headers:{Authorization:'Bearer ' + env.TEST_PUBLISH, 'Content-Type':'application/x-charts-local-publication'},
      body:JSON.stringify({entry:'../escape'}),
    });
    expect(badLocal.status).toBe(400);
  } finally {
    await workspace?.stop();
    rmSync(folder, {recursive:true, force:true});
  }
}, 30_000);
