import type { Config, Document, Filter, FilterValue } from "./types";

export function filterAccessOptions(dashboardId: string, filter: Filter): FilterValue[] | undefined {
  const access = typeof window === "undefined" ? undefined : window.__chartsFilterAccess;
  if (access?.enabled !== true || filter.op !== "in") return undefined;
  const dashboard = access.allowedValues?.[dashboardId];
  if (!dashboard || !Object.hasOwn(dashboard, filter.id)) return undefined;
  const supplied = dashboard[filter.id];
  const allowed = new Set(Array.isArray(supplied) ? supplied.filter(value =>
    (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) &&
    !filter.hiddenOptions?.includes(value),
  ) : []);
  return [...new Set([...(filter.optionOrder ?? []).filter(value => allowed.has(value)), ...allowed])];
}

export function withRuntimeFilters(doc: Document, filters: Filter[]): Document {
  const changed = new Set<string>();
  filters.forEach((filter, index) => {
    if (filter !== doc.manifest.filters[index]) filter.componentIds.forEach(id => changed.add(id));
  });
  if (filters.every((filter, index) => filter === doc.manifest.filters[index])) return doc;
  const unaffected = (values: Config | undefined) =>
    values && Object.fromEntries(Object.entries(values).filter(([id]) => !changed.has(id)));
  const computed = doc.computed;
  return {
    ...doc,
    manifest: { ...doc.manifest, filters },
    computed: computed && {
      ...computed,
      components: unaffected(computed.components)!,
      tables: unaffected(computed.tables)!,
      grouped: unaffected(computed.grouped),
      filterUnavailable: unaffected(computed.filterUnavailable),
    },
  };
}

export function restrictFilterValues(dashboardId: string, filter: Filter, values: FilterValue[]) {
  const options = filterAccessOptions(dashboardId, filter);
  if (!options) return values;
  const allowed = new Set(options);
  return values.every(value => allowed.has(value)) ? values : values.filter(value => allowed.has(value));
}

export function applyFilterAccess(doc: Document): Document {
  return withRuntimeFilters(doc, doc.manifest.filters.map(filter => {
    const values = restrictFilterValues(doc.id, filter, filter.values);
    return values === filter.values ? filter : { ...filter, values };
  }));
}
