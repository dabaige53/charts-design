import { expect, test } from 'bun:test';
import { createStaticQuery } from '../../runtime-ui/shared/static-query.mjs';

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
