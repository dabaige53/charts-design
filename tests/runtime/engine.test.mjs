import { afterAll, beforeAll, describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {nativeRuntime} from '../../bin/native-runtime.js';
import {aggregate,visibleRows,grouped,compatible,csv,formatComparison} from '../../runtime-ui/shared/engine.mjs';
import {resolveOriginal} from '../../runtime-ui/shared/bindings.mjs';
import {createStaticQuery} from '../../runtime-ui/shared/static-query.mjs';
import {encodingRecords,encodingTable} from '../../runtime-ui/shared/encoding.mjs';
import {applyEChartsOptions} from '../../runtime-ui/shared/echarts-options.mjs';

describe('native dashboard documents', () => {
  let doc,directory;
  beforeAll(()=>{
    directory=mkdtempSync(path.join(tmpdir(),'charts-engine-'));
    const {binary,env}=nativeRuntime();
    const call=(tool,args)=>JSON.parse(execFileSync(binary,['--project-root',path.join(directory,'project'),
      '--runtime-root',path.join(directory,'runtime'),'call',tool,'--json-file','-'],
      {env,input:JSON.stringify(args),encoding:'utf8'}));
    const rows=[
      {month:'2026-07',region:'East',revenue:80,passengers:72,seats:100},
      {month:'2026-07',region:'South',revenue:60,passengers:45,seats:50},
      {month:'2026-08',region:'East',revenue:102,passengers:85,seats:100},
      {month:'2026-08',region:'South',revenue:72,passengers:48,seats:50},
      {month:'2026-09',region:'East',revenue:96,passengers:80,seats:100},
      {month:'2026-09',region:'South',revenue:74,passengers:46,seats:50},
    ];
    call('dashboard_init',{dashboardId:'fixture-dashboard',title:'Synthetic revenue and capacity',pageId:'fixture',pageTitle:'Synthetic revenue and capacity'});
    call('page_submit',{pageId:'fixture',expectedRevision:1,operations:[
      {op:'put_source',id:'fixture',value:{kind:'fixture',name:'Synthetic acceptance-test data'}},
      {op:'put_dataset',id:'sales',meta:{sourceId:'fixture',fields:Object.fromEntries(Object.keys(rows[0])
        .map(key=>[key,{type:['month','region'].includes(key)?'string':'number'}]))},rows},
      {op:'put_metric',id:'revenue',value:{datasetId:'sales',field:'revenue',aggregation:'sum',label:'Revenue',unit:'10k CNY',
        definition:'Revenue across the selected months and regions, summed from synthetic records.',status:'unverified'}},
      {op:'put_component',id:'total',value:{kind:'kpi',title:'Revenue',datasetId:'sales',measures:['revenue']}},
      {op:'put_component',id:'trend',value:{kind:'legacy',family:'chart',title:'Revenue by month',sourceId:'fixture',
        config:{code:'t01',unit:'10k CNY',data:{months:['2026-07','2026-08','2026-09'],rpk:[140,174,170]},
          presentation:{axisLabels:{x:'Month',y:'Revenue'},seriesLabels:['Revenue'],tooltipValueLabels:['Revenue'],
            units:['10k CNY'],tableHeaders:['Month','Revenue','Change']}},
        binding:{datasetId:'sales',categoryField:'month',categoryTarget:'months',measures:{rpk:'revenue'}}}},
      {op:'put_component',id:'details',value:{kind:'table',title:'Synthetic rows',datasetId:'sales'}},
      {op:'set_filters',value:[{id:'region',label:'Region',field:'region',op:'in',values:[],componentIds:['total','trend','details']}]},
      {op:'set_status',value:'fixture'},
    ]});
    doc=call('page_get',{pageId:'fixture'}).document;
    const preview=call('dataset_preview',{pageId:'fixture',datasetId:'sales',expectedRevision:doc.revision,limit:100});
    assert.equal(preview.totalRows,rows.length);
    doc.snapshot.datasets.sales=preview.rows;
    // The shared grouping helpers consume the category role as x.
    doc.manifest.components.trend.x=doc.manifest.components.trend.binding.categoryField;
  },30000);
  afterAll(()=>{if(directory)rmSync(directory,{recursive:true,force:true});});
  // @wu-test type=behavior | scope=aggregate ratio | protects=比例按百分比平均或零分母产生错误值
  test('weighted ratio is recomputed, not mean of percentages',()=>{
    assert.equal(aggregate([{p:90,s:100},{p:1,s:10}],{aggregation:'ratio',numerator:'p',denominator:'s'}),91/110);
    assert.equal(aggregate([{p:1,s:0}],{aggregation:'ratio',numerator:'p',denominator:'s'}),null);
  });
  // @wu-test type=integration | scope=filter aggregation | protects=KPI与图表使用不同筛选范围
  test('filters feed KPIs and charts from the same reviewed rows',()=>{
    const d=structuredClone(doc);d.manifest.filters[0].values=['East'];
    assert.equal(visibleRows(d,'total').length,3);
    assert.equal(aggregate(visibleRows(d,'total'),d.manifest.metrics.revenue),278);
    assert.equal(grouped(d,'trend').reduce((s,r)=>s+r.values.revenue,0),278);
  });
  // @wu-test type=boundary | scope=chart compatibility | protects=字段角色不足时启用不兼容图表
  test('shape compatibility blocks missing roles',()=>{
    const trend=doc.manifest.components.trend;
    assert.match(compatible(doc,trend,'scatter'),/numeric X field/);
    assert.match(compatible(doc,trend,'heatmap'),/second categorical field/);
    assert.match(compatible(doc,trend,'waterfall'),/additive delta metric/);
    assert.equal(compatible(doc,{...trend,x:'revenue'},'scatter'),null);
    assert.equal(compatible(doc,{...trend,series:'region'},'heatmap'),null);
    const delta=structuredClone(doc);delta.manifest.metrics.revenue.semantic='delta';
    assert.equal(compatible(delta,delta.manifest.components.trend,'waterfall'),null);
  });
  // @wu-test type=boundary | scope=CSV export | protects=公式注入及引号破坏CSV
  test('CSV quotes values and neutralizes formula injection',()=>{
    const result=csv([{label:'=HYPERLINK("x")',value:-3}]);
    assert.equal(result,'\ufeff"label","value"\r\n"\'=HYPERLINK(""x"")","-3"');
  });
  // @wu-test type=behavior | scope=search filters | protects=搜索影响未绑定组件
  test('declared search recomputes only its explicit consumers',()=>{
    const d=structuredClone(doc);d.manifest.filters=[{id:'search',op:'contains',field:'region',values:['EA'],componentIds:['total','trend']}];
    assert.equal(visibleRows(d,'total').length,3);
    assert.equal(aggregate(visibleRows(d,'total'),d.manifest.metrics.revenue),278);
    assert.equal(visibleRows(d,'details').length,6);
    d.manifest.filters[0].values=['no match'];assert.equal(visibleRows(d,'total').length,0);
  });
});

const source={
 manifest:{components:{bar:{kind:'legacy',family:'chart',datasetId:'ds',config:{code:'c01',data:{categories:['old'],values:[999]},presentation:{}},binding:{datasetId:'ds',categoryField:'region',categoryTarget:'categories',measures:{values:'revenue'}}}},metrics:{revenue:{aggregation:'sum',field:'revenue'},ratio:{aggregation:'ratio',numerator:'p',denominator:'s',format:'percent'}},filters:[]},
 snapshot:{datasets:{ds:[{region:'East',date:'2026-01-01',revenue:100,p:90,s:100},{region:'East',date:'2026-02-01',revenue:20,p:1,s:10},{region:'West',date:'2026-02-01',revenue:35,p:7,s:10}]}}};
// @wu-test type=behavior | scope=original binding | protects=筛选结果错误或修改原始配置
test('original bars and table use the same explicit filter without mutating the source',()=>{
 const d=structuredClone(source);d.manifest.filters=[{componentIds:['bar'],field:'region',op:'in',values:['East']}];
 assert.deepEqual(resolveOriginal(d,'bar').data,{categories:['East'],values:[120]});assert.equal(d.manifest.components.bar.config.data.values[0],999);
});
// @wu-test type=integration | scope=browser chart tooltip binding | protects=浏览器端提示字段沿用上次筛选或把缺失属性当成首条记录
test('tooltip fields follow the same browser-side filters as the plotted values', async () => {
  const d = structuredClone(source);
  d.manifest.components.bar.config.tooltipFields = [
    { key:'share', metricId:'ratio' },
    { key:'date', field:'date' },
  ];
  d.manifest.components.history = {
    kind:'chart', datasetId:'ds', chartType:'bar', x:'region', measures:['revenue'],
    config:{ tooltipFields:d.manifest.components.bar.config.tooltipFields },
  };
  const query = createStaticQuery(d);
  const all = (await query.query({})).computed.components.bar;
  assert.deepEqual(all.tooltipData[0], { category:'East', values:{ share:91/110, date:null } });
  const filters = [{ componentIds:['bar','history'], field:'date', op:'in', values:['2026-02-01'] }];
  const { bar:filtered, history } = (await query.query({filters})).computed.components;
  assert.deepEqual(filtered.data, { categories:['East','West'], values:[20,35] });
  assert.deepEqual(filtered.tooltipData, [
    { category:'East', values:{ share:.1, date:'2026-02-01' } },
    { category:'West', values:{ share:.7, date:'2026-02-01' } },
  ]);
  assert.deepEqual(history.tooltipData, filtered.tooltipData);
  assert.equal(d.manifest.components.bar.config.tooltipData, undefined);
});

// @wu-test type=behavior | scope=KPI binding | protects=筛选后KPI沿用旧比例或旧同比
test('original KPI ratio recomputes numerator/denominator',()=>{
 const d=structuredClone(source);d.manifest.components.kpi={kind:'legacy',family:'kpi',datasetId:'ds',config:{type:'mc01',value:'old',yoy:'+123%'},binding:{datasetId:'ds',measures:{value:'ratio'}}};
 d.manifest.filters=[{componentIds:['kpi'],field:'region',op:'in',values:['East']}];
 const k=resolveOriginal(d,'kpi');assert.equal(k.value,'82.73%');assert.equal(k.yoy,'\u2014');
});
// @wu-test type=behavior | scope=entity ratio | protects=同实体正负记录未抵消或空数据误计
test('entity ratio nets rows by channel before counting and preserves missing',()=>{
  const metric={aggregation:'entity_ratio',entityField:'agent',numerator:'ho',denominator:'market'};
  const rows=[{agent:'A',ho:3,market:10},{agent:'A',ho:-3,market:10},
    {agent:'B',ho:0,market:5},{agent:'C',ho:2,market:3}];
  assert.equal(aggregate(rows,metric),1/3);
  assert.equal(aggregate([],metric),null);
  assert.equal(aggregate([{agent:'A',ho:null,market:null}],metric),null);
});
// @wu-test type=behavior | scope=time-grain binding | protects=季度比例使用月比例平均
test('quarterly dual-axis ratio is not an average of monthly percentages',()=>{
 const d=structuredClone(source);d.manifest.components.dual={kind:'legacy',family:'chart',datasetId:'ds',config:{code:'t06',data:{}},binding:{datasetId:'ds',categoryField:'date',categoryTarget:'categories',timeGrain:true,measures:{revenue:'revenue',yieldGrowth:'ratio'},scale:{yieldGrowth:100}}};
 const r=resolveOriginal(d,'dual','quarter');assert.deepEqual(r.data.month.categories,['2026 Q1']);assert.equal(r.data.month.revenue[0],155);assert.equal(r.data.month.yieldGrowth[0],81.67);
});
// @wu-test type=behavior | scope=metric precision | protects=缩放后的指标忽略小数位
test('metric decimals set the shown precision after scaling',()=>{
 const d=structuredClone(source);d.manifest.metrics.ratio={...d.manifest.metrics.ratio,decimals:0};d.manifest.components.dual={kind:'legacy',family:'chart',datasetId:'ds',config:{code:'t06',data:{}},binding:{datasetId:'ds',categoryField:'date',categoryTarget:'categories',timeGrain:true,measures:{revenue:'revenue',yieldGrowth:'ratio'},scale:{yieldGrowth:100}}};
 assert.equal(resolveOriginal(d,'dual','quarter').data.month.yieldGrowth[0],82);
});
// @wu-test type=behavior | scope=KPI comparisons | protects=筛选后同比环比符号或缺失值错误
test('filtered KPI comparisons retain signs, units and neutral zero',()=>{
 const d=structuredClone(source);
 d.manifest.components.kpi={kind:'legacy',family:'kpi',datasetId:'ds',config:{type:'mc02',value:'old'},binding:{datasetId:'ds',measures:{value:'revenue',yoy:'ratio',mom:'change'}}};
 d.manifest.metrics.change={aggregation:'sum',field:'change',format:'percent',decimals:1};
 d.snapshot.datasets.ds=[{region:'East',revenue:100,p:12.4,s:100,change:-0.01},{region:'West',revenue:50,p:0,s:100,change:0}];
 d.manifest.filters=[{componentIds:['kpi'],field:'region',op:'in',values:['East']}];
 assert.equal(resolveOriginal(d,'kpi').yoy,'+12.4%');
 assert.equal(resolveOriginal(d,'kpi').mom,'-1%');
 d.manifest.filters[0].values=['West'];
 assert.equal(resolveOriginal(d,'kpi').yoy,'0%');
 assert.equal(resolveOriginal(d,'kpi').mom,'0%');
 d.manifest.filters[0].values=['Missing'];
 assert.equal(resolveOriginal(d,'kpi').yoy,'—');
});
// @wu-test type=behavior | scope=comparison formatting | protects=四舍五入为零后仍显示正负号
test('rounded zero never receives a positive or negative sign',()=>{
 assert.equal(formatComparison(0.00001,{format:'percent',decimals:1}),'0%');
 assert.equal(formatComparison(-0.00001,{format:'percent',decimals:1}),'0%');
 assert.equal(formatComparison(0,{unit:'m2'}),'0 m2');
});
// @wu-test type=integration | scope=bubble binding | protects=气泡筛选结果错误
test('bubble aggregation follows filters',()=>{
 const d=structuredClone(source);
 d.manifest.components.bubble={kind:'legacy',family:'chart',datasetId:'ds',config:{code:'r02',data:{clusters:[[99,99,99,'old']]}},binding:{datasetId:'ds',categoryField:'region',categoryTarget:'clusters',measures:{x:'ratio',y:'revenue',size:'count'},scale:{x:100}}};
 d.manifest.metrics.count={aggregation:'count'};
 d.manifest.filters=[{componentIds:['bubble'],field:'date',op:'in',values:['2026-02-01']}];
 const points=resolveOriginal(d,'bubble').data.clusters;
 assert.deepEqual(points,[[10,20,1,'East'],[70,35,1,'West']]);
 d.manifest.filters[0].values=['missing'];
 assert.deepEqual(resolveOriginal(d,'bubble').data.clusters,[]);
});
// @wu-test type=behavior | scope=KPI numeric binding | protects=筛选后数值字段变成文本或趋势数值未重算
test('KPI measures stay numeric while headlines stay formatted',()=>{
 const d=structuredClone(source);
 d.manifest.components.bullet={kind:'legacy',family:'kpi',datasetId:'ds',config:{type:'mc13',value:'old',actual:1,target:1},binding:{datasetId:'ds',measures:{value:'revenue',actual:'revenue',target:'revenue'}}};
 d.manifest.components.compare={kind:'legacy',family:'kpi',datasetId:'ds',config:{type:'mc14',value:'old',currentValue:1,priorValue:1},binding:{datasetId:'ds',measures:{value:'revenue',currentValue:'revenue',priorValue:'revenue'}}};
 Object.assign(d.manifest.components,{bars:{kind:'legacy',family:'kpi',datasetId:'ds',config:{type:'mc12',value:'old'},binding:{datasetId:'ds',measures:{value:'revenue'},timeField:'date'}}});
 d.manifest.filters=[{componentIds:['bullet','compare','bars'],field:'region',op:'in',values:['East']}];
 const bullet=resolveOriginal(d,'bullet');assert.equal(bullet.actual,120);assert.equal(typeof bullet.target,'number');assert.equal(typeof bullet.value,'string');
 const compare=resolveOriginal(d,'compare');assert.equal(compare.currentValue,120);assert.equal(compare.priorValue,120);
 const bars=resolveOriginal(d,'bars');assert.deepEqual(bars.sparkMonths,['2026-01-01','2026-02-01']);assert.deepEqual(bars.sparkData,[100,20]);
});
// @wu-test type=integration | scope=extended preset bindings | protects=新增可联动预设（四象限、饼环、树图、漏斗、帕累托、棒棒糖、目标子弹）筛选重算结果错误
test('extended preset chart bindings recompute quadrant, share, pareto and lollipop shapes',()=>{
 const d=structuredClone(source);
 d.manifest.components.quad={kind:'legacy',family:'chart',datasetId:'ds',config:{code:'r01',data:{routes:[[1,1,'old']]}},binding:{datasetId:'ds',categoryField:'region',categoryTarget:'routes',measures:{x:'ratio',y:'revenue'},scale:{x:100}}};
 d.manifest.components.pie={kind:'legacy',family:'chart',datasetId:'ds',config:{code:'k05',data:{shares:[]}},binding:{datasetId:'ds',categoryField:'region',categoryTarget:'shares',measures:{value:'revenue'}}};
 d.manifest.components.funnel={kind:'legacy',family:'chart',datasetId:'ds',config:{code:'f01',data:{stages:[]}},binding:{datasetId:'ds',categoryField:'region',categoryTarget:'stages',measures:{value:'revenue'}}};
 d.manifest.components.pareto={kind:'legacy',family:'chart',datasetId:'ds',config:{code:'k04',data:{causes:[],counts:[],cumPercent:[]}},binding:{datasetId:'ds',categoryField:'region',categoryTarget:'causes',measures:{counts:'revenue'}}};
 d.manifest.components.lollipop={kind:'legacy',family:'chart',datasetId:'ds',config:{code:'c05',data:{categories:[],scores:[]}},binding:{datasetId:'ds',categoryField:'region',categoryTarget:'categories',measures:{scores:'revenue'}}};
 d.manifest.components.bullet={kind:'legacy',family:'chart',datasetId:'ds',config:{code:'m01',data:{metrics:[],actual:[],target:100}},binding:{datasetId:'ds',categoryField:'region',categoryTarget:'metrics',measures:{actual:'revenue'}}};
 d.manifest.filters=[{componentIds:['quad','pie','funnel','pareto','lollipop','bullet'],field:'date',op:'in',values:['2026-02-01']}];
 assert.deepEqual(resolveOriginal(d,'quad').data.routes,[[10,20,'East'],[70,35,'West']]);
 assert.deepEqual(resolveOriginal(d,'pie').data.shares,[{name:'East',value:20},{name:'West',value:35}]);
 assert.deepEqual(resolveOriginal(d,'funnel').data.stages,[{name:'East',value:20},{name:'West',value:35}]);
 assert.deepEqual(resolveOriginal(d,'pareto').data,{causes:['West','East'],counts:[35,20],cumPercent:[63.6,100]});
 assert.deepEqual(resolveOriginal(d,'lollipop').data,{categories:['East','West'],scores:[20,35]});
 assert.deepEqual(resolveOriginal(d,'bullet').data,{metrics:['East','West'],actual:[20,35],target:100});
});

const metric=field=>({field,aggregation:'sum',label:field});
function fixture(){
  return {manifest:{filters:[],metrics:{market:metric('market'),ho:metric('ho'),share:{aggregation:'ratio',numerator:'ho',denominator:'market'}},
    components:{plot:{datasetId:'data',binding:{categoryField:'od',measures:{x:'market',y:'ho',share:'share'},attributes:{grade:{field:'grade',aggregation:'unique'}}}}}},
    snapshot:{datasets:{data:[{od:'A',market:100,ho:10,grade:'好'},{od:'A',market:900,ho:180,grade:'好'},{od:'B',market:0,ho:0,grade:null}]}}};
}

// @wu-test type=behavior | scope=encodingRecords | protects=比例按百分比平均或空筛选产生虚假记录
test('ratios use grouped totals and retain missing values',()=>{
  const doc=fixture(),records=encodingRecords(doc,'plot');
  assert.deepEqual(records[0],{category:'A',series:null,values:{x:1000,y:190,share:.19,grade:'好'}});
  assert.equal(records[1].values.share,null);
  doc.manifest.filters=[{field:'od',op:'in',values:['absent'],componentIds:['plot']}];
  assert.deepEqual(encodingRecords(doc,'plot'),[]);
});

// @wu-test type=behavior | scope=encodingRecords | protects=更换维度或筛选后系列聚合错误
test('category and series grouping follow the selected dimension and filter',()=>{
  const doc=fixture();
  doc.manifest.components.plot.binding={categoryField:'region',seriesField:'product',measures:{value:'market'}};
  doc.snapshot.datasets.data=[{region:'North',product:'Coffee',agent:'Store A',market:0},{region:'South',product:'Tea',agent:'Store B',market:24},{region:null,product:'Cocoa',agent:'Store B',market:12}];
  assert.deepEqual(encodingRecords(doc,'plot').map(record=>record.category),['North','South',null]);
  doc.manifest.components.plot.binding.categoryField='agent';
  doc.manifest.filters=[{field:'agent',op:'in',values:['Store B'],componentIds:['plot']}];
  assert.deepEqual(encodingRecords(doc,'plot'),[
    {category:'Store B',series:'Tea',values:{value:24}},
    {category:'Store B',series:'Cocoa',values:{value:12}},
  ]);
});

// @wu-test type=behavior | scope=encodingRecords attributes | protects=冲突属性被误认为单一属性值
test('conflicting attributes remain missing',()=>{
  const doc=fixture();doc.snapshot.datasets.data[1].grade='different';
  assert.equal(encodingRecords(doc,'plot')[0].values.grade,null);
});

// @wu-test type=integration | scope=encodingTable | protects=转换表格时丢失度量属性或缺失值
test('table data preserves aggregated measures and attributes',()=>{
  const doc=fixture(),table=encodingTable(doc,'plot',encodingRecords(doc,'plot'));
  assert.deepEqual(table.headers,['od','market','ho','share','grade']);
  assert.deepEqual(table.rows,[['A',1000,190,.19,'好'],['B',0,0,null,null]]);
});

// @wu-test type=behavior | scope=ECharts option merging | protects=覆盖配置丢失原数据或函数
test('native overrides preserve preset data/functions and accept extra fields',()=>{
  const formatter=value=>String(value),preset={tooltip:{formatter},series:[{id:'bars',type:'bar',data:[1,2],label:{show:false,color:'#123B5D'}},{id:'line',type:'line',data:[3,4]}],xAxis:{type:'category',data:['A','B']}};
  const override={series:[{id:'line',lineStyle:{width:4}}],xAxis:[{axisLabel:{rotate:30}}],futureComponent:{nested:[1,2]},color:['#123B5D']};
  const result=applyEChartsOptions(preset,override);
  assert.deepEqual(result.series[0],preset.series[0]);
  assert.deepEqual(result.series[1].data,[3,4]);
  assert.equal(result.series[1].lineStyle.width,4);
  assert.equal(result.tooltip.formatter,formatter);
  assert.deepEqual(result.xAxis[0].data,['A','B']);
  assert.equal(result.xAxis[0].axisLabel.rotate,30);
  assert.deepEqual(result.futureComponent,override.futureComponent);
  result.series[0].data.push(9);assert.deepEqual(preset.series[0].data,[1,2]);
  assert.deepEqual(applyEChartsOptions(preset,{series:[]}).series,[]);
  assert.equal(applyEChartsOptions(preset,{series:null}).series,null);
  assert.deepEqual(applyEChartsOptions(preset,{series:{data:[7]}}).series[0].data,[7]);
});

// @wu-test type=integration | scope=binding ECharts options | protects=筛选重算丢失配置覆盖或修改原始快照
test('bound recomputation retains overrides and the original snapshot',()=>{
  const doc={manifest:{components:{bar:{kind:'legacy',family:'chart',datasetId:'facts',config:{code:'c01',data:{categories:['old'],values:[999]},echarts:{series:[{label:{show:false}}]}},binding:{datasetId:'facts',categoryField:'region',categoryTarget:'categories',measures:{values:'amount'}}}},metrics:{amount:{aggregation:'sum',field:'amount'}},filters:[{field:'region',op:'in',values:['A'],componentIds:['bar']}]},snapshot:{datasets:{facts:[{region:'A',amount:12},{region:'B',amount:8}]}}};
  const result=resolveOriginal(doc,'bar');
  assert.deepEqual(result.data,{categories:['A'],values:[12]});
  assert.deepEqual(result.echarts,{series:[{label:{show:false}}]});
  assert.deepEqual(doc.manifest.components.bar.config.data.values,[999]);
});
