import { describe, expect, test } from 'bun:test';import assert from 'node:assert/strict';
import {createStaticQuery} from '../../runtime-ui/shared/static-query.mjs';
import {createStaticClient,staticPartitionScope} from '../../runtime-ui/shared/static-client.mjs';
import {visibleRows,aggregate,aggregateGroups} from '../../runtime-ui/shared/engine.mjs';
const make=()=>({revision:4,manifest:{filters:[],datasets:{sales:{fields:{month:{},agent:{},pax:{}}}},metrics:{pax:{aggregation:'sum',field:'pax'}},components:{card:{kind:'legacy',family:'kpi',datasetId:'sales',binding:{measures:{value:'pax'}},config:{type:'mc01'}},table:{kind:'table',datasetId:'sales',config:{},presentation:{columns:[{key:'agent',title:'代理'},{key:'pax',title:'销量'}],groupBy:['agent'],sumFields:['pax']}}}},snapshot:{datasets:{}},staticFiles:{sales:['aug','sep']},staticPartitions:{sales:{field:'month',files:{'2026-08':['aug'],'2026-09':['sep']}}}});
// @wu-test type=integration | scope=static partition query | protects=跨月份取错数据或重复加载相同分区
test('month filtering loads only matching static partition and reuses it',async()=>{
 const calls=[];const engine=createStaticQuery(make(),async file=>{calls.push(file);return [{month:file==='aug'?'2026-08':'2026-09',agent:'A',pax:file==='aug'?2:3}];});
 const filters=[{field:'month',op:'in',values:['2026-09'],componentIds:['card','table']}];
 const result=await engine.query({componentIds:['card','table'],filters});assert.equal(result.computed.components.card.value,'3');assert.deepEqual(calls,['sep']);
 await engine.query({componentIds:['card'],filters});assert.deepEqual(calls,['sep']);
 const all=await engine.query({componentIds:['card'],filters:[]});assert.equal(all.computed.components.card.value,'5');assert.deepEqual(calls,['sep','aug']);
});

// @wu-test type=integration | scope=浏览器看板筛选状态 | protects=必选筛选为空读取全量，或无匹配与有效零值显示为同一状态
test('marks only unavailable filter consumers and keeps valid zero values', async () => {
 const reads = [];
 const query = createStaticQuery(make(), async file => {
  reads.push(file);
  return [{month: '2026-09', agent: 'A', pax: 0}];
 });
 const required = {id: 'period', field: 'month', op: 'in', required: true, componentIds: ['card']};
 const readCard = values => query.query({componentIds: ['card'], filters: [{...required, values}]});
 assert.equal((await readCard([])).computed.filterUnavailable.card, true);
 assert.equal((await readCard(['unknown'])).computed.filterUnavailable.card, true);
 assert.deepEqual(reads, []);
 const result = await query.query({filters: [{...required, values: ['2026-09']}]});
 assert.deepEqual(result.computed.filterUnavailable, {card: false, table: false});
 assert.equal(result.computed.components.card.value, '0');
 await assert.rejects(query.query({detail: true, componentId: 'card', filters: [{...required, values: []}]}), /请先选择筛选条件/);
});
// @wu-test type=integration | scope=static filter options | protects=多个数据集串行读取或遗漏候选值
test('option reads use the bounded queue and combine distinct datasets',async()=>{
 const doc=make(),files=['a','b','c','d','e','f'];
 for(const file of files)doc.manifest.components[file]={datasetId:file};
 doc.manifest.components.extra={datasetId:'a'};
 doc.manifest.filters=[{id:'office',field:'office',op:'in',componentIds:[...files,'extra']}];
 doc.staticOptions=Object.fromEntries(files.map(file=>[file,{office:file}]));
 let active=0,peak=0;
 const calls=[];
 const query=createStaticQuery(doc,async file=>{
  calls.push(file);peak=Math.max(peak,++active);
  await new Promise(resolve=>setImmediate(resolve));
  active--;return [file,'shared'];
 });
 assert.deepEqual((await query.query({filterId:'office',offset:1,limit:2})),
  {values:['b','c'],offset:1,totalValues:7,hasMore:true});
 assert.equal(peak,4);
 assert.deepEqual(calls,files);
 assert.deepEqual((await query.query({filterId:'office',search:'shared'})).values,['shared']);
 assert.deepEqual(calls,files);
});
// @wu-test type=integration | scope=COS partition reads and options | protects=选项查询下载其他营业部分片或忽略完整的发布选项索引
test('prepared and partition options need no files, while scoped cards load only a selected shard',async()=>{
 const doc=make();
 delete doc.staticPartitions;
 doc.manifest.filters=[
  {id:'office',field:'month',op:'in',componentIds:['card'],values:['2026-09']},
  {id:'agent',field:'agent',op:'in',optionScope:'all',componentIds:['card'],values:[]},
 ];
 doc.staticFilterOptions={agent:['A','B']};
 doc.staticPartitionIndexes={sales:{field:'month',entries:[
  {value:'2026-08',files:['aug']},{value:'2026-09',files:['sep']},
 ]}};
 const calls=[];
 const query=createStaticQuery(doc,async file=>{
  calls.push(file);
  assert.equal(file,'sep');
  return {rows:[{month:'2026-09',pax:3}],ordinals:[1]};
 });
 assert.deepEqual((await query.query({filterId:'office'})).values,['2026-08','2026-09']);
 assert.deepEqual((await query.query({filterId:'agent',search:'b'})).values,['B']);
 assert.deepEqual(calls,[]);
 const result=await query.query({componentIds:['card']});
 assert.equal(result.computed.components.card.value,'3');
 assert.deepEqual(calls,['sep']);
});
// @wu-test type=integration | scope=static filter options matching | protects=浏览器预览从全量索引显示当前条件下无数据的选项
test('matching choices use current consumer filters before search and paging',async()=>{
 const doc=make();
 doc.manifest.filters=[
  {id:'period',field:'month',op:'in',componentIds:['table'],values:['2026-09']},
  {id:'agent',field:'agent',op:'in',componentIds:['table'],values:['A']},
 ];
 doc.staticFilterOptions={agent:['A','B','C']};
 const reads=[];
 const query=createStaticQuery(doc,async file=>{
  reads.push(file);
  return file==='sep'?[{month:'2026-09',agent:'B'},{month:'2026-09',agent:'C'}]:[{month:'2026-08',agent:'A'}];
 });
 assert.deepEqual(await query.query({filterId:'agent',limit:1}),{values:['B'],offset:0,totalValues:2,hasMore:true});
 assert.deepEqual((await query.query({filterId:'agent',search:'a'})).values,[]);
 assert.deepEqual((await query.query({filterId:'agent',allowedValues:['A','C']})).values,['C']);
 assert.deepEqual(reads,['sep']);
 assert.deepEqual((await query.query({filterId:'agent',filters:[]})).values,['A','B','C']);
});
// @wu-test type=integration | scope=static table query | protects=分页排序搜索与导出使用不同数据范围
test('table grouping, sort, paging, search and full CSV export use same scope',async()=>{
 const engine=createStaticQuery(make(),async file=>file==='aug'?[]:[{month:'2026-09',agent:'A',pax:2},{month:'2026-09',agent:'B',pax:5},{month:'2026-09',agent:'A',pax:4}]);
 const args={componentIds:['table'],tableStates:{table:{pageSize:1,sortCol:'pax',sortDir:'desc'}}};const first=await engine.query(args);assert.deepEqual(first.computed.components.table.rows,[{agent:'A',pax:6}]);assert.equal(first.computed.tables.table.totalRows,2);
 const second=await engine.query({...args,tableStates:{table:{...args.tableStates.table,page:2}}});assert.deepEqual(second.computed.components.table.rows,[{agent:'B',pax:5}]);
 const search=await engine.query({...args,tableStates:{table:{keyword:'B'}}});assert.equal(search.computed.tables.table.totalRows,1);
 const exported=await engine.query({...args,export:{}});assert.equal(exported.rowCount,2);assert.match(exported.csv,/代理/);assert.match(exported.csv,/6/);
});

// @wu-test type=integration | scope=static calculated table | protects=网页按行平均比例或空分母展示零值
test('table calculates ratio after grouping and after filtering',async()=>{
 const d=make(),c=d.manifest.components.table;c.presentation={columns:[{key:'agent',title:'代理'},{key:'rate',title:'指标值'},{key:'n'},{key:'d'},{key:'unit'}],groupBy:['agent','unit'],sumFields:['n','d','rate'],calculatedColumns:{rate:{numerator:'n',denominator:'d',unitField:'unit',decimals:1}},tableState:{pageSize:10}};
 d.staticFiles.sales=['all'];delete d.staticPartitions;
 const query=createStaticQuery(d,async()=>[{agent:'A',unit:'%',n:1,d:2},{agent:'A',unit:'%',n:2,d:8},{agent:'B',unit:'分钟',n:36,d:3},{agent:'C',unit:'%',n:null,d:0}]);
 let result=await query.query({componentIds:['table']});assert.deepEqual(result.computed.components.table.rows.map(r=>r.rate),['30.0%','12.0 分钟','—']);
 result=await query.query({componentIds:['table'],filters:[{field:'agent',op:'in',values:['B'],componentIds:['table']}]});assert.equal(result.computed.components.table.rows[0].rate,'12.0 分钟');
});

// @wu-test type=integration | scope=静态计算列表格分页 | protects=为当前页计算全部行，或翻页重新排序及遗漏搜索/CSV所需计算值
test('calculated tables evaluate only the page unless search, sorting or CSV needs every value',async()=>{
 let valueReads=0,idReads=0;
 const rows=Array.from({length:1000},(_,i)=>({get id(){idReads++;return i;},get n(){valueReads++;return i*2+1;},d:2,unit:'%'}));
 const doc=make();delete doc.staticPartitions;doc.staticFiles.sales=['all'];
 doc.manifest.datasets.sales.fields={id:{type:'number'},n:{type:'number'},d:{type:'number'},unit:{type:'string'},rate:{type:'number'}};
 doc.manifest.components.table.presentation={columns:[{key:'id'},{key:'rate'}],calculatedColumns:{rate:{numerator:'n',denominator:'d',unitField:'unit'}}};
 const query=createStaticQuery(doc,async()=>rows);
 const page=state=>query.query({componentIds:['table'],tableStates:{table:{pageSize:10,...state}}});
 let result=await page({page:1});assert.equal(result.computed.tables.table.totalRows,1000);
 assert.equal(result.computed.components.table.rows[0].rate,'50.0%');assert.equal(valueReads,10);
 result=await page({page:2});assert.equal(result.computed.components.table.rows[0].id,10);assert.equal(valueReads,20);
 await page({page:1,sortCol:'id',sortDir:'desc'});const sortedReads=idReads;
 result=await page({page:2,sortCol:'id',sortDir:'desc'});
 assert.equal(result.computed.components.table.rows[0].id,989);assert.equal(idReads,sortedReads+10);
 const beforeCalculatedSort=valueReads;
 result=await page({sortCol:'rate',sortDir:'desc'});
 assert.equal(result.computed.components.table.rows[0].id,999);assert.equal(valueReads,beforeCalculatedSort+1000);
 result=await page({keyword:'499.5'});
 assert.equal(result.computed.tables.table.totalRows,1);assert.equal(result.computed.components.table.rows[0].id,499);
 const exported=await query.query({componentIds:['table'],export:{columns:['id','rate'],fieldNames:true}});
 assert.equal(exported.rowCount,1000);assert.match(exported.csv,/"499","499.5"/);assert.match(exported.csv,/"999","999.5"/);
});

// @wu-test type=boundary | scope=延后计算列 | protects=改变计算列依赖顺序或忽略用于排序的raw计算列
test('deferred columns preserve numeric/display passes and derived raw sorting',async()=>{
 const doc=make();delete doc.staticPartitions;doc.staticFiles.sales=['all'];
 doc.manifest.datasets.sales.fields={id:{type:'number'},n:{type:'number'},d:{type:'number'},unit:{type:'string'},rate:{type:'string'},rawRate:{type:'number'},mid:{type:'number'},final:{type:'number'}};
 doc.manifest.components.table.presentation={columns:[{key:'id'},{key:'final'},{key:'mid'},{key:'rate'}],calculatedColumns:{
  final:{numerator:'mid',denominator:'d',unitField:'unit'},
  mid:{numerator:'n',denominator:'d',unitField:'unit'},
  rawRate:{numerator:'n',denominator:'d',unitField:'unit'},
 }};
 const query=createStaticQuery(doc,async()=>[{id:1,n:8,d:2,mid:100,rate:'z',unit:'units'},{id:2,n:2,d:2,mid:100,rate:'a',unit:'units'}]);
 const page=await query.query({componentIds:['table']});
 assert.equal(page.computed.components.table.rows[0].final,'2.0 units');
 const sorted=await query.query({componentIds:['table'],tableStates:{table:{sortCol:'rate',sortDir:'asc'}}});
 assert.deepEqual(sorted.computed.components.table.rows.map(row=>row.id),[2,1]);
});

// @wu-test type=integration | scope=静态图表共享分组 | protects=同数据同分组的不同图表重复扫全表或共享结果被渲染器改写
test('static charts share grouped calculations without sharing mutable display results',async()=>{
 let reads=0;
 const rows=Array.from({length:1000},(_,i)=>({get agent(){reads++;return i%2?'B':'A';},pax:i%2+1}));
 const doc=make();delete doc.staticPartitions;doc.staticFiles.sales=['all'];
 doc.manifest.components={};
 for(let i=0;i<12;i++)doc.manifest.components['chart'+i]={kind:'legacy',family:'chart',datasetId:'sales',
  binding:{categoryField:'agent',categoryTarget:'categories',measures:{values:'pax'}},config:{code:'c01',data:{}}};
 const query=createStaticQuery(doc,async()=>rows),first=await query.query({});
 assert.equal(reads,rows.length);assert.deepEqual(first.computed.components.chart0.data.values,[500,1000]);
 first.computed.components.chart0.data.values[0]=-1;
 first.computed.components.chart0.data.categories[0]='Changed';
 assert.deepEqual(first.computed.components.chart1.data.values,[500,1000]);
 const second=await query.query({componentIds:['chart0']});
 assert.deepEqual(second.computed.components.chart0.data,{categories:['A','B'],values:[500,1000]});
 assert.equal(reads,rows.length);
});

// @wu-test type=integration | scope=Parquet候选项分片 | protects=候选项被当作JSON值数组或漏读分片，破坏去重排序和分页
test('columnar option descriptors retain legacy values, missing values and paging semantics',async()=>{
 const doc=make(),calls=[];
 doc.manifest.components.other={datasetId:'other'};
 doc.manifest.filters=[{id:'office',field:'office',op:'in',componentIds:['card','other'],values:[]}];
 doc.staticOptions={sales:{office:{field:'candidate',files:['first.parquet','second.parquet']}},other:{office:'legacy.json.gz'}};
 const query=createStaticQuery(doc,async file=>{
  calls.push(file);
  if(file==='first.parquet')return [{candidate:'A'},{candidate:null},{candidate:'B'}];
  if(file==='second.parquet')return {rows:[{candidate:'B'},{candidate:'C'},{}],ordinals:[0,1,2]};
  assert.equal(file,'legacy.json.gz');return ['C','D'];
 });
 assert.deepEqual(await query.query({filterId:'office',offset:1,limit:2}),{values:['A','B'],offset:1,totalValues:5,hasMore:true});
 assert.deepEqual((await query.query({filterId:'office',search:'c'})).values,['C']);
 assert.deepEqual(calls,['first.parquet','second.parquet','legacy.json.gz']);
});

// @wu-test type=integration | scope=静态明细分页缓存 | protects=相同排序的后续明细页重排全量行，或筛选搜索变化后沿用旧结果
test('detail pages reuse sorted rows and invalidate for changed search or filters',async()=>{
 let reads=0;
 const rows=Array.from({length:1000},(_,i)=>({id:i,get value(){reads++;return i;},agent:i%2?'B':'A'}));
 const doc=make();delete doc.staticPartitions;doc.staticFiles.sales=['all'];
 doc.manifest.datasets.sales.fields={id:{type:'number'},value:{type:'number'},agent:{type:'string'}};
 const query=createStaticQuery(doc,async()=>rows),args={detail:true,componentId:'card',sort:[{field:'value',direction:'desc'}],limit:10};
 const first=await query.query(args),scanned=reads;
 assert.deepEqual(first.rows.map(row=>row.id),[999,998,997,996,995,994,993,992,991,990]);
 const next=await query.query({...args,offset:10});assert.equal(next.rows[0].id,989);assert.equal(reads,scanned+10);
 const searched=await query.query({...args,search:'B'});assert.equal(searched.totalRows,500);assert.equal(searched.rows[1].id,997);
 const filtered=await query.query({...args,filters:[{field:'agent',op:'in',values:['A'],componentIds:['card']}]});
 assert.equal(filtered.totalRows,500);assert.equal(filtered.rows[0].id,998);
});

// @wu-test type=boundary | scope=静态读取缓存隔离 | protects=返回值改写污染后续查询，或字段类型及计算定义变化后复用旧结果
test('reading results are isolated and definition changes invalidate computed row caches',async()=>{
 const doc=make();delete doc.staticPartitions;doc.staticFiles.sales=['all'];
 doc.manifest.datasets.sales.fields={agent:{type:'string'},pax:{type:'number'},revenue:{type:'number'}};
 const query=createStaticQuery(doc,async()=>[{agent:'A',pax:2,revenue:20},{agent:'A',pax:3,revenue:30}]);
 const first=await query.query({componentIds:['table']});
 first.computed.components.table.rows[0].pax=999;
 first.computed.components.table.columns[0].title='changed';
 const next=await query.query({componentIds:['table']});
 assert.deepEqual(next.computed.components.table.rows,[{agent:'A',pax:5}]);
 assert.equal(next.computed.components.table.columns[0].title,'代理');
 doc.manifest.components.table.presentation.sumFields=['revenue'];
 assert.deepEqual((await query.query({componentIds:['table']})).computed.components.table.rows,[{agent:'A',revenue:50}]);
 const detail=await query.query({detail:true,componentId:'card'});
 detail.rows[0].pax=999;detail.fields.pax.type='string';
 assert.equal((await query.query({detail:true,componentId:'card'})).rows[0].pax,2);
 assert.equal(doc.manifest.datasets.sales.fields.pax.type,'number');

 const typed=make();delete typed.staticPartitions;typed.staticFiles.sales=['all'];
 typed.manifest.datasets.sales.fields.pax={type:'string'};
 const typedQuery=createStaticQuery(typed,async()=>[{pax:'2%'},{pax:'10%'}]);
 const args={detail:true,componentId:'card',sort:[{field:'pax'}]};
 assert.deepEqual((await typedQuery.query(args)).rows.map(row=>row.pax),['2%','10%']);
 typed.manifest.datasets.sales.fields.pax.type='number';
 assert.deepEqual((await typedQuery.query(args)).rows.map(row=>row.pax),['10%','2%']);
});

// @wu-test type=performance | scope=静态候选项分页 | protects=候选项每次翻页或搜索重新遍历全部行，替换数据源后却复用旧候选值
test('option pages reuse immutable field values and separate changed sources and fields',async()=>{
 let reads=0;
 const rows=Array.from({length:2000},(_,i)=>({get office(){reads++;return 'Office '+String(i%1000).padStart(4,'0');},region:'Region '+i%2}));
 const doc=make();delete doc.staticPartitions;doc.staticFiles.sales=['all'];
 doc.manifest.filters=[{id:'office',field:'office',op:'in',componentIds:['card'],values:[]}];
 let loads=0;
 const query=createStaticQuery(doc,async file=>{loads++;return file==='all'?rows:[{office:'Replacement'}];});
 const [first,next]=await Promise.all([
  query.query({filterId:'office',limit:10}),query.query({filterId:'office',offset:10,limit:10}),
 ]);
 assert.equal(first.totalValues,1000);assert.equal(first.values[0],'Office 0000');assert.equal(reads,2000);
 assert.equal(loads,1);
 first.values[0]='Changed by consumer';
 assert.equal(next.values[0],'Office 0010');assert.equal(reads,2000);
 assert.equal((await query.query({filterId:'office',limit:10})).values[0],'Office 0000');
 const found=await query.query({filterId:'office',search:'009',limit:5});
 assert.deepEqual(found.values,['Office 0009','Office 0090','Office 0091','Office 0092','Office 0093']);
 assert.equal((await query.query({filterId:'office',search:'009',offset:5,limit:5})).values[0],'Office 0094');
 assert.equal(reads,2000);
 doc.manifest.filters[0].field='region';
 assert.deepEqual((await query.query({filterId:'office'})).values,['Region 0','Region 1']);
 doc.manifest.filters[0].field='office';doc.staticFiles.sales=['replacement'];
 assert.deepEqual((await query.query({filterId:'office'})).values,['Replacement']);
});

// @wu-test type=boundary | scope=候选值缓存语义及容量 | protects=混合标量搜索改变比较顺序，或多个候选范围无界常驻
test('option caching retains scalar search order and evicts older candidate scopes',async()=>{
 const doc=make();delete doc.staticPartitions;
 doc.manifest.filters=[];doc.staticOptions={};
 let reads=0;
 for(let i=0;i<20;i++){
  const id='dataset'+i;doc.manifest.components[id]={datasetId:id};
  doc.manifest.filters.push({id,field:'value',op:'in',componentIds:[id],values:[]});
  doc.staticOptions[id]={value:{field:'value',files:[id]}};
 }
 const query=createStaticQuery(doc,async()=>[12,'word',2,null,false,0,'0'].map(value=>({get value(){reads++;return value;}})));
 assert.deepEqual((await query.query({filterId:'dataset0',search:'2'})).values,[2,12]);
 assert.equal(reads,7);
 assert.deepEqual((await query.query({filterId:'dataset0',search:'null'})).values,[null]);
 const all=await query.query({filterId:'dataset0'});
 assert.equal(all.totalValues,7);
 assert(all.values.includes(0)&&all.values.includes('0')&&all.values.includes(false));
 assert.equal(reads,7);
 for(let i=1;i<20;i++)await query.query({filterId:'dataset'+i});
 const scanned=reads;
 assert.deepEqual((await query.query({filterId:'dataset0',search:'2'})).values,[2,12]);
 assert.equal(reads,scanned+7);
});

// @wu-test type=boundary | scope=候选值缓存失效与资源上限 | protects=同版本替换输入后显示旧值，长字符串缓存越界或非法查询仍读数据
test('option cache follows replaced arrays and accounts for long scalar values',async()=>{
 const doc=make();delete doc.staticFiles;delete doc.staticPartitions;
 doc.dataVersion='same-version';doc.snapshot.datasets.sales=[{office:'Original'}];
 doc.manifest.filters=[{id:'office',field:'office',op:'in',componentIds:['card'],values:[]}];
 const query=createStaticQuery(doc,async()=>{throw Error('No files expected');});
 assert.deepEqual((await query.query({filterId:'office'})).values,['Original']);
 doc.snapshot.datasets.sales=[{office:'Replacement'}];
 assert.deepEqual((await query.query({filterId:'office'})).values,['Replacement']);
 let reads=0;
 doc.snapshot.datasets.sales=Array.from({length:1000},(_,i)=>({get office(){reads++;return String(i)+':'+ 'x'.repeat(5000);}}));
 await query.query({filterId:'office'});
 assert.equal(reads,1000);
 await query.query({filterId:'office',offset:100});
 assert.equal(reads,2000);
 for(const args of [{search:'x'.repeat(1001)},{search:17},{offset:-1},{offset:.5},{limit:0},{limit:1001}]){
  await assert.rejects(query.query({filterId:'office',...args}));
 }
 assert.equal(reads,2000);
});

const month=value=>({id:'period',label:'月份',field:'month',op:'in',required:true,values:[value]});
const partitionedDocument={manifest:{filters:[month('2026-09')]},staticPartitions:{sales:{field:'month'}},computed:{components:{}}};
// @wu-test type=boundary | scope=static partition selection | protects=必选分区查询全部或多个分区
test('required partition cannot query all months or multiple months',()=>{
 assert.throws(()=>staticPartitionScope(partitionedDocument,[]),/必须选择一项/);assert.throws(()=>staticPartitionScope(partitionedDocument,[{...month('2026-09'),values:[]}]),/必须选择一项/);assert.throws(()=>staticPartitionScope(partitionedDocument,[{...month('2026-09'),values:['2026-08','2026-09']}]),/必须选择一项/);
});
// @wu-test type=integration | scope=static worker lifecycle | protects=切换月份后旧数据继续响应或资源不释放 | debt=impl-detail
test('same-month queries reuse worker; switching month terminates old data owner',async()=>{
 const instances=[];class FakeWorker{constructor(){instances.push(this);this.messages=[];}postMessage(data){this.messages.push(data);queueMicrotask(()=>{if(!this.dead)this.onmessage({data:{id:data.id,result:{ready:true}}});});}terminate(){this.dead=true;}}
 const client=createStaticClient(partitionedDocument,'https://site.example/document.json','./assets/worker.js',FakeWorker);
 await client.query({filters:[month('2026-09')]});await client.query({filters:[month('2026-09')]});assert.equal(instances.length,1);
 await client.query({filterId:'period',filters:[]});assert.equal(instances.length,1);
 assert.equal(instances[0].messages.at(-1).args.filterId,'period');
 await client.query({filters:[month('2026-08')]});assert.equal(instances.length,2);assert.equal(instances[0].dead,true);assert.equal(instances[1].messages[1].args.filters[0].values[0],'2026-08');client.destroy();assert.equal(instances[1].dead,true);
});

const document=rows=>({dataVersion:'v1',manifest:{components:{a:{datasetId:'sales'},b:{datasetId:'sales'}},metrics:{},datasets:{},filters:[{field:'carrier',op:'in',values:['HO'],componentIds:['a','b']}]},snapshot:{datasets:{sales:rows},componentData:{}}});
// @wu-test type=behavior | scope=filtered row cache | protects=筛选或数据变化后使用过期结果 | debt=impl-detail
test('same filter scopes share rows, changing filters or snapshots invalidates results',()=>{
 const doc=document([{carrier:'HO',v:2},{carrier:'MU',v:7}]);const a=visibleRows(doc,'a');assert.equal(a,visibleRows(doc,'b'));assert.equal(aggregate(a,{aggregation:'sum',field:'v'}),2);
 doc.manifest.filters[0].values=['MU'];assert.equal(aggregate(visibleRows(doc,'a'),{aggregation:'sum',field:'v'}),7);
 doc.snapshot.datasets.sales=[{carrier:'MU',v:9}];assert.equal(aggregate(visibleRows(doc,'a'),{aggregation:'sum',field:'v'}),9);
});
// @wu-test type=behavior | scope=aggregation | protects=空值负数比例及大数组最大值错误
test('single-pass aggregates preserve nulls, negatives, ratios and large min/max',()=>{
 const rows=[{v:null,d:0},{v:NaN,d:2},{v:-3,d:2},{v:5,d:0}];
 for(const [aggregation,expected]of [['sum',2],['avg',1],['min',-3],['max',5]])assert.equal(aggregate(rows,{aggregation,field:'v'}),expected);
 assert.equal(aggregate(rows,{aggregation:'ratio',numerator:'v',denominator:'d'}),.5);
 assert.equal(aggregate([{v:null}],{aggregation:'sum',field:'v'}),null);
 assert.equal(aggregate(Array.from({length:200000},(_,v)=>({v})),{aggregation:'max',field:'v'}),199999);
});

// @wu-test type=behavior | scope=共享筛选范围 | protects=同义筛选重复扫描，或null、缺失和不同标量类型串用缓存
test('equivalent filters share one scan while membership keeps scalar types and missing values',()=>{
 let reads=0;
 const rows=Array.from({length:2000},(_,i)=>({get carrier(){reads++;return i%2?'HO':'MU';},v:i}));
 const doc=document(rows);
 doc.manifest.filters=[
  {field:'carrier',op:'in',values:['HO','MU'],componentIds:['a']},
  {field:'v',op:'range',values:[0,1000],componentIds:['a']},
  {field:'v',op:'range',values:[0,1000],componentIds:['b']},
  {field:'carrier',op:'in',values:['MU','HO','HO'],componentIds:['b']},
 ];
 const first=visibleRows(doc,'a'),scanned=reads;
 assert.equal(visibleRows(doc,'b'),first);assert.equal(reads,scanned);assert.equal(first.length,1001);
 doc.snapshot.datasets.sales=[{carrier:null},{},{carrier:0},{carrier:false},{carrier:'0'}];
 for(const [value,index]of [[null,0],[undefined,1],[0,2],[false,3],['0',4]]){
  doc.manifest.filters=[{field:'carrier',op:'in',values:[value],componentIds:['a']}];
  assert.deepEqual(visibleRows(doc,'a'),[doc.snapshot.datasets.sales[index]]);
 }
});

// @wu-test type=behavior | scope=共享流式分组 | protects=相同分组重复遍历明细或组件修改返回值污染后续指标
test('grouped fields are scanned once and reused across measures, aliases and formatting',()=>{
 let groupReads=0,valueReads=0;
 const rows=Array.from({length:5000},(_,i)=>({get category(){groupReads++;return i%2;},get v(){valueReads++;return i%2+1;},n:i%2+1,d:2}));
 const first=aggregateGroups(rows,['category'],{total:{aggregation:'sum',field:'v'}});
 assert.deepEqual(first,[{keys:[0],values:{total:2500}},{keys:[1],values:{total:5000}}]);
 first[0].keys[0]='changed';first[0].values.total=-1;
 assert.deepEqual(aggregateGroups(rows,['category'],{average:{aggregation:'avg',field:'v',label:'Display only',decimals:1}}),
  [{keys:[0],values:{average:1}},{keys:[1],values:{average:2}}]);
 assert.equal(groupReads,rows.length);assert.equal(valueReads,rows.length);
 assert.deepEqual(aggregateGroups(rows,['category'],{ratio:{aggregation:'ratio',numerator:'n',denominator:'d'}}),
  [{keys:[0],values:{ratio:.5}},{keys:[1],values:{ratio:1}}]);
 assert.equal(groupReads,2*rows.length);assert.equal(valueReads,rows.length);
 assert.deepEqual(aggregateGroups(rows,['category'],{renamed:{aggregation:'sum',field:'v'}}),
  [{keys:[0],values:{renamed:2500}},{keys:[1],values:{renamed:5000}}]);
 assert.equal(groupReads,2*rows.length);
});

// @wu-test type=boundary | scope=分组语义 | protects=流式聚合改变空值、BigInt、实体净额、唯一属性或分组顺序
test('streamed groups preserve nulls, scalar keys, entity netting and unique attributes',()=>{
 const rows=[
  {g:'A',v:2,n:2,d:4,entity:'x',label:'one'},
  {g:'A',v:null,n:-2,d:1,entity:'x',label:'one'},
  {g:'A',v:4,n:1,d:2,entity:'y',label:'two'},
  {g:'A',v:NaN,n:0,d:0,entity:null,label:null},
  {g:null,v:-1,n:0,d:0,entity:'x'},
  {v:3,n:null,d:2,entity:'z'},
 ];
 const metrics={sum:{aggregation:'sum',field:'v'},avg:{aggregation:'avg',field:'v'},min:{aggregation:'min',field:'v'},max:{aggregation:'max',field:'v'},count:{aggregation:'count'},ratio:{aggregation:'ratio',numerator:'n',denominator:'d'},entity:{aggregation:'entity_ratio',entityField:'entity',numerator:'n',denominator:'d'},unique:{aggregation:'unique',field:'label'}};
 assert.deepEqual(aggregateGroups(rows,['g'],metrics,{nulls:true}),[
  {keys:['A'],values:{sum:6,avg:3,min:2,max:4,count:4,ratio:1/7,entity:.5,unique:null}},
  {keys:[null],values:{sum:2,avg:1,min:-1,max:3,count:2,ratio:0,entity:0,unique:null}},
 ]);
 const typed=[{g:'1'},{g:1},{g:null},{},{g:false},{g:-0},{g:0},{g:1n,v:4n},{g:1n,v:5}];
 assert.deepEqual(aggregateGroups(typed,['g'],{count:{aggregation:'count'},sum:{aggregation:'sum',field:'v'}}),[
  {keys:['1'],values:{count:1,sum:null}},{keys:[1],values:{count:1,sum:null}},
  {keys:[null],values:{count:1,sum:null}},{keys:[undefined],values:{count:1,sum:null}},
  {keys:[false],values:{count:1,sum:null}},{keys:[0],values:{count:2,sum:null}},
  {keys:[1n],values:{count:2,sum:5}},
 ]);
 assert.deepEqual(aggregateGroups([],['g'],metrics),[]);
});

// @wu-test type=boundary | scope=分组缓存容量 | protects=高基数分组被永久缓存并保留大量派生数据
test('high-cardinality grouping is complete but is not kept beyond the cache budget',()=>{
 let reads=0;
 const rows=Array.from({length:100000},(_,i)=>({get g(){reads++;return i;},v:1}));
 const first=aggregateGroups(rows,['g'],{value:{aggregation:'sum',field:'v'}});
 assert.equal(first.length,rows.length);assert.equal(first.at(-1).values.value,1);
 const second=aggregateGroups(rows,['g'],{value:{aggregation:'sum',field:'v'}});
 assert.equal(second.length,rows.length);assert.equal(reads,rows.length*2);
});

describe('pivot query', () => {
  // @wu-test type=integration | scope=published pivot queries | protects=changing a reader filter keeps stale subtotals or exports raw dataset rows
  test('published pivot recomputes grouped prices and exports the same totals after filtering', async () => {
    const document = {
      manifest: {
        datasets: { sales: { fields: { route: {}, region: {}, period: {}, seats: {}, income: {} } } },
        filters: [],
        metrics: {
          tickets: { label: '出票', field: 'seats', aggregation: 'sum' },
          price: { label: '票价', numerator: 'income', denominator: 'seats', aggregation: 'ratio', unit: '元' },
        },
        components: { sales: {
          kind: 'pivot', datasetId: 'sales', measures: ['tickets', 'price'],
          pivot: { rows: ['route', 'region'], column: 'period', subtotals: ['route'],
            comparison: { current: '本期', baseline: '对比期', metric: 'price', label: '价差' } },
        } },
      },
      snapshot: { datasets: {} },
      staticFiles: { sales: ['sales-first', 'sales-second'] },
    };
    const query = createStaticQuery(document, async file => file === 'sales-first' ? [
      { route: '国际', region: '欧洲', period: '本期', seats: 2, income: 200 },
      { route: '国际', region: '澳洲', period: '本期', seats: 8, income: 2400 },
    ] : [
      { route: '国际', region: '欧洲', period: '对比期', seats: 5, income: 250 },
      { route: '国际', region: '澳洲', period: '对比期', seats: 5, income: 750 },
    ]);
    const initial = (await query.query({})).computed.components.sales;
    expect(initial.rows.find(row => row.kind === 'subtotal').values).toEqual([10, 260, 160, 10, 100]);

    const filters = [{ field: 'region', op: 'in', values: ['欧洲'], componentIds: ['sales'] }];
    const result = (await query.query({ filters })).computed.components.sales;
    expect(result.rows.map(row => row.kind)).toEqual(['detail', 'subtotal', 'total']);
    expect(result.rows.at(-1).values).toEqual([2, 100, 50, 5, 50]);
    expect(await query.query({ detail: true, componentId: 'sales', filters })).toEqual(result);
    const exported = await query.query({ detail: true, componentId: 'sales', filters, export: true });
    expect(exported.csv).toContain('"本期 / 价差"');
    expect(exported.csv).toContain('"总计","","2","100","50","5","50"');
    expect(exported.rowCount).toBe(3);
  });

  // @wu-test type=integration | scope=published pivot calculation columns | protects=hidden subtotals drop share denominators or a zero baseline produces infinite growth
  test('calculates growth and shares against the filtered groups even when totals are hidden', async () => {
    const document = {
      manifest: {
        filters: [],
        datasets: { sales: { fields: { route: {}, region: {}, period: {}, amount: {} } } },
        metrics: { revenue: { label: '收入', field: 'amount', aggregation: 'sum' } },
        components: { sales: {
          kind: 'pivot', datasetId: 'sales', measures: ['revenue'],
          pivot: {
            rows: ['route', 'region'], column: 'period', grandTotal: false,
            calculations: [
              { id: 'growth', operation: 'growth', metric: 'revenue', label: '收入增长率', current: '本期', baseline: '对比期' },
              { id: 'parent', operation: 'shareOfParent', metric: 'revenue', label: '组内占比' },
              { id: 'total', operation: 'shareOfTotal', metric: 'revenue', label: '全表占比' },
            ],
          },
        } },
      },
      snapshot: { datasets: { sales: [
        { route: '国际', region: '欧洲', period: '本期', amount: 20 },
        { route: '国际', region: '欧洲', period: '对比期', amount: 10 },
        { route: '国际', region: '澳洲', period: '本期', amount: 60 },
        { route: '国际', region: '澳洲', period: '对比期', amount: 0 },
        { route: '国内', region: '上海', period: '本期', amount: 20 },
        { route: '国内', region: '上海', period: '对比期', amount: 10 },
      ] } },
    };
    const query = createStaticQuery(document, async () => { throw Error('Unexpected file read'); });
    const initial = (await query.query({})).computed.components.sales;
    expect(initial.rows.map(row => row.kind)).toEqual(['detail', 'detail', 'detail']);
    expect(initial.rows.find(row => row.path[1] === '欧洲').values).toEqual([20, 1, 0.25, 0.2, 10, 1, 0.5]);
    expect(initial.rows.find(row => row.path[1] === '澳洲').display).toEqual(['60', '—', '75%', '60%', '0', '0%', '0%']);

    const filters = [{ field: 'region', op: 'in', values: ['欧洲', '上海'], componentIds: ['sales'] }];
    const filtered = (await query.query({ filters })).computed.components.sales;
    expect(filtered.rows.find(row => row.path[1] === '欧洲').values).toEqual([20, 1, 1, 0.5, 10, 1, 0.5]);
    const exported = await query.query({ detail: true, componentId: 'sales', filters, export: true });
    expect(exported.csv).toContain('"国际","欧洲","20","1","1","0.5","10","1","0.5"');
  });
});
