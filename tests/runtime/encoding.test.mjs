import { test } from 'bun:test';
import assert from 'node:assert/strict';
import {encodingRecords,encodingTable} from '../../runtime-ui/shared/encoding.mjs';
import {applyEChartsOptions} from '../../runtime-ui/shared/echarts-options.mjs';
import {resolveOriginal} from '../../runtime-ui/shared/bindings.mjs';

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
