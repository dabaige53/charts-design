import { filterAccessOptions, restrictFilterValues, withRuntimeFilters } from "./filter-access";
import type { Document, Filter, FilterValue, ToolCall } from "./types";

const periodMonths = { month: 1, quarter: 3, year: 12 } as const;
type Period = keyof typeof periodMonths | "week";
type DateUnit = Period | "day";

function shift(date: Date, count: number, unit: DateUnit) {
  if (unit === "day" || unit === "week") {
    date.setUTCDate(date.getUTCDate() + count * (unit === "week" ? 7 : 1));
    return date;
  }
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + count * periodMonths[unit], 1);
  const last = new Date(date);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, last.getUTCDate()));
  return date;
}

function startOf(date: Date, period: Period) {
  if (period === "week") {
    return shift(date, -((date.getUTCDay() + 6) % 7), "day");
  }
  const months = periodMonths[period];
  date.setUTCMonth(Math.floor(date.getUTCMonth() / months) * months, 1);
  return date;
}

function evaluate(expression: string, range: boolean, timeZone: string, now: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, calendar: "iso8601", numberingSystem: "latn",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const fields = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
  const today = new Date(0);
  today.setUTCFullYear(fields.year, fields.month - 1, fields.day);

  let input = expression.trim();
  const consume = (token: string) => {
    input = input.trimStart();
    if (!input.startsWith(token)) return false;
    input = input.slice(token.length);
    return true;
  };
  const expect = (token: string) => {
    if (!consume(token)) throw Error("无效的日期表达式");
  };
  const period = () => {
    for (const value of ["week", "month", "quarter", "year"] as const) {
      if (consume(`"${value}"`)) return value;
    }
    throw Error("无效的日期周期");
  };
  const date = (): Date => {
    const name = input.trimStart().match(/^[A-Za-z]+/)?.[0];
    if (!name) throw Error("无效的日期函数");
    expect(name);
    expect("(");
    const result = name === "today" ? new Date(today) : date();
    if (name === "startOfMonth") {
      startOf(result, "month");
    } else if (name === "startOf" || name === "endOf") {
      expect(",");
      const unit = period();
      startOf(result, unit);
      if (name === "endOf") shift(shift(result, 1, unit), -1, "day");
    } else if (name === "addDays" || name === "add") {
      expect(",");
      const offset = input.trimStart().match(/^[+-]?\d{1,6}/)?.[0];
      if (offset === undefined) throw Error("无效的日期偏移量");
      expect(offset);
      let unit: DateUnit = "day";
      if (name === "add") {
        expect(",");
        unit = consume('"day"') ? "day" : period();
      }
      shift(result, Number(offset), unit);
    } else if (name !== "today") {
      throw Error("无效的日期函数");
    }
    expect(")");
    return result;
  };
  const dates: Date[] = [];
  if (range) {
    expect("dateRange");
    expect("(");
    dates.push(date());
    expect(",");
    dates.push(date());
    expect(")");
  } else {
    dates.push(date());
  }
  const values = dates.map(value => value.toISOString().split("T")[0]);
  if (input.trim() || values.some(value => !/^\d{4}-\d{2}-\d{2}$/.test(value)) ||
      (range && values[0] > values[1])) return [];
  return values;
}

async function dateDefault(doc: Document, filter: Filter, call: ToolCall, now: Date) {
  try {
    const values = evaluate(filter.defaultExpression!, filter.op === "range", doc.manifest.meta?.timeZone ?? "UTC", now);
    if (filter.op === "range" || !values.length) return values;
    if (filter.hiddenOptions?.includes(values[0])) return [];
    const allowedOptions = filterAccessOptions(doc.id, filter);
    if (allowedOptions) return allowedOptions.includes(values[0]) ? values : [];
    let offset = 0;
    while (true) {
      const page = await call("dashboard_filter_options", {
        dashboardId: doc.id, expectedRevision: doc.revision,
        ...(doc.dataVersion ? { dataVersion: doc.dataVersion } : {}),
        filterId: filter.id, filters: [], search: values[0], offset, limit: 100,
      });
      if (page.values.includes(values[0])) return values;
      if (!page.hasMore || !page.values.length) return [];
      offset += page.values.length;
    }
  } catch {
    return [];
  }
}

export async function resolveFilterDefaults(doc: Document, call: ToolCall, now = new Date()): Promise<Document> {
  const filters = await Promise.all(doc.manifest.filters.map(async filter => {
    if (filter.defaultExpression === undefined) return filter;
    const values = await dateDefault(doc, filter, call, now);
    if (values.length === filter.values.length && values.every((value, i) => value === filter.values[i])) return filter;
    return { ...filter, values };
  }));
  return withRuntimeFilters(doc, filters);
}

export async function resolveResetValues(
  doc: Document,
  active: Filter[],
  targetIds: readonly string[],
  call: ToolCall,
  now = new Date(),
): Promise<Map<string, FilterValue[]>> {
  const declared = doc.manifest.filters.filter(filter => targetIds.includes(filter.id));
  const updates = new Map<string, FilterValue[]>();
  if (targetIds.includes("runtime-linkage")) updates.set("runtime-linkage", []);
  for (const filter of declared) {
    const values = filter.defaultExpression === undefined ? filter.values : await dateDefault(doc, filter, call, now);
    updates.set(filter.id, restrictFilterValues(doc.id, filter, values));
  }
  for (const filter of declared) {
    if (filter.op !== "in" || updates.get(filter.id)?.length) continue;
    const allowedValues = filterAccessOptions(doc.id, filter);
    if (allowedValues?.length === 0) continue;
    const filters = active.flatMap(other => {
      const values = updates.get(other.id) ?? other.values;
      return other.id !== filter.id && values.length && other.componentIds.some(id => filter.componentIds.includes(id))
        ? [{ ...other, values }]
        : [];
    });
    const page = await call("dashboard_filter_options", {
      dashboardId: doc.id, expectedRevision: doc.revision,
      ...(doc.dataVersion ? { dataVersion: doc.dataVersion } : {}),
      filterId: filter.id, filters, limit: 1,
      ...(allowedValues ? { allowedValues } : {}),
    });
    if (page.values.length) updates.set(filter.id, page.values.slice(0, 1));
  }
  if (declared.length && ![...updates.values()].some(values => values.length)) {
    throw Error("没有可用的默认筛选值。请检查筛选配置或数据。");
  }
  return updates;
}
