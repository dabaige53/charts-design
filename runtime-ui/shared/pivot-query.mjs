import { aggregateGroups, format, formatComparison, visibleRows } from './engine.mjs';

const key = value => typeof value === 'number' ? String(value) : JSON.stringify(value);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const label = value => value == null ? '—' : String(value);
const caption = kind => kind === 'total' ? '总计' : '合计';
const percent = { format: 'percent', decimals: 2 };
const comparesColumns = operation => operation === 'difference' || operation === 'growth';

export function queryPivot(doc, id) {
  const component = doc.manifest.components[id];
  const { rows: fields, column, subtotals = [], grandTotal = true, comparison, calculations = [] } = component.pivot;
  const { measures } = component;
  const dataset = doc.manifest.datasets[component.datasetId];
  const metrics = Object.fromEntries(measures.map(metric => [metric, doc.manifest.metrics[metric]]));
  const source = visibleRows(doc, id);
  const rules = comparison ? [{ ...comparison, operation: 'difference' }, ...calculations] : calculations;
  const visibleLevels = new Set([fields.length, ...subtotals.map(field => fields.indexOf(field) + 1)]);
  if (grandTotal) visibleLevels.add(0);
  const levels = new Set(visibleLevels);
  if (rules.some(rule => rule.operation === 'shareOfParent')) {
    for (const depth of visibleLevels) levels.add(Math.max(0, depth - 1));
  }
  if (rules.some(rule => rule.operation === 'shareOfTotal')) levels.add(0);

  const columns = new Map();
  const rows = new Map();
  for (const depth of levels) {
    for (const { keys, values } of aggregateGroups(source, [...fields.slice(0, depth), column], metrics, { nulls: true })) {
      const path = keys.slice(0, depth);
      const coordinate = path.map(key);
      const id = JSON.stringify(coordinate);
      const columnKey = key(keys[depth]);
      columns.set(columnKey, keys[depth]);
      if (!rows.has(id)) rows.set(id, { id, path, coordinate, periods: new Map() });
      rows.get(id).periods.set(columnKey, values);
    }
  }
  const prioritized = new Map();
  for (const rule of rules.filter(rule => comparesColumns(rule.operation))) {
    for (const value of [rule.current, rule.baseline]) {
      const id = key(value);
      if (!prioritized.has(id)) prioritized.set(id, prioritized.size);
      if (!columns.has(id)) columns.set(id, value);
    }
  }
  const order = id => prioritized.get(id) ?? prioritized.size;
  const columnIds = [...columns.keys()].sort((a, b) => order(a) - order(b) || compare(a, b));
  const columnRules = new Map(columnIds.map(id => [id,
    rules.filter(rule => !comparesColumns(rule.operation) || key(rule.current) === id)
      .map(rule => ({
        ...rule,
        id: JSON.stringify(rule.id === undefined ? [id, rule.metric, 'difference'] : [id, rule.id, 'calculation']),
        baselineKey: comparesColumns(rule.operation) ? key(rule.baseline) : undefined,
      })),
  ]));
  const sortedRows = [...rows.values()].filter(row => visibleLevels.has(row.path.length));
  const cells = columnIds.reduce((count, id) => count + measures.length + columnRules.get(id).length, 0);
  if (Math.max(1, sortedRows.length) * cells > 100000) {
    throw Error('透视结果超过大小限制，请缩小筛选范围。');
  }

  const columnGroups = columnIds.map(id => {
    const headers = measures.map(metric => ({ id: JSON.stringify([id, metric]), label: metrics[metric].label }));
    headers.push(...columnRules.get(id).map(rule => ({ id: rule.id, label: rule.label })));
    return { id, label: columns.get(id), columns: headers };
  });
  sortedRows.sort((a, b) => {
    const length = Math.min(a.coordinate.length, b.coordinate.length);
    for (let i = 0; i < length; i++) {
      const order = compare(a.coordinate[i], b.coordinate[i]);
      if (order) return order;
    }
    return b.coordinate.length - a.coordinate.length;
  });
  return {
    dimensions: fields.map(id => ({ id, label: dataset.fields[id]?.label ?? id })),
    columnGroups,
    rows: sortedRows.map(({ id, path, coordinate, periods }) => {
      const values = [], display = [];
      for (const column of columnIds) {
        const period = periods.get(column);
        for (const metric of measures) {
          const value = period?.[metric] ?? null;
          values.push(value);
          display.push(format(value, metrics[metric]));
        }
        for (const rule of columnRules.get(column)) {
          const { operation, metric, baselineKey } = rule;
          const a = period?.[metric];
          let b;
          if (comparesColumns(operation)) {
            b = periods.get(baselineKey)?.[metric];
          } else {
            const depth = operation === 'shareOfParent' ? Math.max(0, path.length - 1) : 0;
            b = rows.get(JSON.stringify(coordinate.slice(0, depth)))?.periods.get(column)?.[metric];
          }
          let value = null;
          if (a != null && b != null) {
            if (operation === 'difference') value = a - b;
            else if (b !== 0) value = operation === 'growth' ? (a - b) / b : a / b;
          }
          values.push(value);
          const formatMetric = operation === 'difference' ? metrics[metric] : percent;
          display.push((comparesColumns(operation) ? formatComparison : format)(value, formatMetric));
        }

      }
      const kind = path.length === fields.length ? 'detail' : path.length ? 'subtotal' : 'total';
      return { id, path, kind, values, display };
    }),
  };
}

export function pivotCsvRows(result) {
  const headers = [
    ...result.dimensions.map(field => label(field.label)),
    ...result.columnGroups.flatMap(group => group.columns.map(column => `${label(group.label)} / ${label(column.label)}`)),
  ];
  const rows = result.rows.map(row => [
    ...result.dimensions.map((_, i) => i < row.path.length ? row.path[i] :
      i === row.path.length && row.kind !== 'detail' ? caption(row.kind) : null),
    ...row.values,
  ]);
  return { headers, rows };
}
