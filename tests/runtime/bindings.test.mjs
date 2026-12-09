import { test } from 'bun:test';
import assert from 'node:assert/strict';
import {resolveOriginal} from '../../runtime-ui/shared/bindings.mjs';
import {aggregate,formatComparison} from '../../runtime-ui/shared/engine.mjs';
const source={
 manifest:{components:{bar:{kind:'legacy',family:'chart',datasetId:'ds',config:{code:'c01',data:{categories:['old'],values:[999]},presentation:{}},binding:{datasetId:'ds',categoryField:'region',categoryTarget:'categories',measures:{values:'revenue'}}}},metrics:{revenue:{aggregation:'sum',field:'revenue'},ratio:{aggregation:'ratio',numerator:'p',denominator:'s',format:'percent'}},filters:[]},
 snapshot:{datasets:{ds:[{region:'East',date:'2026-01-01',revenue:100,p:90,s:100},{region:'East',date:'2026-02-01',revenue:20,p:1,s:10},{region:'West',date:'2026-02-01',revenue:35,p:7,s:10}]}}};
// @wu-test type=behavior | scope=original binding | protects=筛选结果错误或修改原始配置
test('original bars and table use the same explicit filter without mutating the source',()=>{
 const d=structuredClone(source);d.manifest.filters=[{componentIds:['bar'],field:'region',op:'in',values:['East']}];
 assert.deepEqual(resolveOriginal(d,'bar').data,{categories:['East'],values:[120]});assert.equal(d.manifest.components.bar.config.data.values[0],999);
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
