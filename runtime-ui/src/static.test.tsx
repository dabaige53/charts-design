import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, expect, it, mock, test } from "bun:test";
import { Database } from "bun:sqlite";
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { decodeParquet, readStaticData } from './static-data';
import { createStaticQuery } from '../../runtime-ui/shared/static-query.mjs';
import { StaticSite } from "./static";
import { TooltipProvider } from "./components/ui/tooltip";
import type { Document } from "./types";

const originalFetch = globalThis.fetch;
const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation);
  else Reflect.deleteProperty(globalThis, "location");
});

// @wu-test type=integration | scope=静态分享筛选常显配置 | protects=固定分享页忽略第四项常显配置或将高级筛选移到主栏
it("uses saved filter visibility in a published report", async () => {
  Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://charts.example/s/share/") });
  const doc: Document = {
    id: "report", revision: 1,
    manifest: { title: "筛选配置报告", viewMode: "filtered-report", report: { markdown: "" },
      components: {}, layout: {}, metrics: {}, datasets: {},
      filters: ["月份", "基地", "机型", "航线", "渠道"].map((label, index) => ({
        id: `choice-${index}`, label, field: "field", op: "contains", values: [],
        componentIds: [], alwaysVisible: index < 4,
      })) },
    snapshot: { datasets: {} },
  };
  globalThis.fetch = (async () => Response.json(doc)) as unknown as typeof fetch;
  render(<TooltipProvider><StaticSite /></TooltipProvider>);
  await screen.findByRole("heading", { name: "筛选配置报告" });
  expect(screen.getByPlaceholderText("航线").closest("[inert]")).toBeNull();
  expect(screen.getByPlaceholderText("渠道").closest("[inert]")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "更多筛选" }));
  expect(screen.getByPlaceholderText("渠道").closest("[inert]")).toBeNull();
});

// @wu-test type=integration | scope=StaticSite 页面切换和权限 | protects=多页面分享误加载未选页面、无批注后端的ZIP显示可提交入口
it("loads selected pages from the shared site", async () => {
  Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://charts.example/s/share/") });
  const pages = [
    { id: "first", title: "第一页", path: "document.json" },
    { id: "second", title: "第二页", path: "pages/second/document.json" },
  ];
  const documents = Object.fromEntries(pages.map(({ id, path, title }) => {
    const doc: Document = {
      id, revision: 1, staticPages: pages,
      manifest: { title, viewMode: "filtered-report", report: { markdown: "" },
        components: {}, filters: [], layout: {}, metrics: {}, datasets: {} },
      snapshot: { datasets: {} },
    };
    return [new URL(path, location.href).href, doc];
  }));
  const fetchMock = mock(async (url: RequestInfo | URL) => Response.json(documents[String(url)]));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  render(<StaticSite />);
  await screen.findByRole("heading", { name: "第一页" });
  expect(screen.queryByRole("button", { name: "添加位置批注" })).toBeNull();
  expect(screen.queryByRole("button", { name: "查看批注" })).toBeNull();
  const select = await screen.findByRole("combobox", { name: "切换看板" });
  fireEvent.keyDown(select, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "第二页" }));
  await screen.findByRole("heading", { name: "第二页" });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

// @wu-test type=integration | scope=独立分享批注 | protects=只读内容禁止位置批注、写批注重载整页数据、刷新无法读取原分享版本的段落批注
it("adds and reloads a report annotation through the share service while content stays read-only", async () => {
  const keys = ["sessionStorage", "ResizeObserver", "CSS"] as const;
  const descriptors = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  const originalRect = window.HTMLElement.prototype.getBoundingClientRect;
  Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://charts.example/s/one/") });
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: window.sessionStorage });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class { observe() {} disconnect() {} } });
  Object.defineProperty(globalThis, "CSS", { configurable: true, value: { escape: (value: string) => value } });
  window.HTMLElement.prototype.getBoundingClientRect = () => new window.DOMRect(20, 40, 600, 300);
  const notes: Record<string, any>[] = [];
  const doc: Document = { id: "report", revision: 5, publication: { shareId: "one", revision: 5 },
    annotationAccess: { endpoint: "/s/one/api/annotations", scope: "share:one", canRead: true,
      canAnnotate: false, canManageAnnotations: false, author: { name: "访客", verified: false } },
    manifest: { title: "固定的 A 版", viewMode: "filtered-report", report: { markdown: "原报告中的经营判断。" },
      components: {}, filters: [], layout: {}, metrics: {}, datasets: {}, annotations: [] },
    snapshot: { datasets: {} } };
  const requests: { url: string; body?: any }[] = [];
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (String(url).endsWith("document.json")) return Response.json(doc);
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      const annotation = { ...body.append, author: { name: body.authorName || "访客", verified: false } };
      notes.push(annotation);
      return Response.json({ revision: 5, annotation });
    }
    return Response.json({ revision: 5, annotations: notes, canAnnotate: true, canManageAnnotations: false });
  }) as typeof fetch;
  try {
    const first = render(<TooltipProvider><StaticSite /></TooltipProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "查看批注" }));
    await waitFor(() => expect(document.querySelector("[data-annotation-picking]")).toBeTruthy());
    fireEvent.keyDown(screen.getByText("原报告中的经营判断。"), { key: "Enter" });
    fireEvent.change(await screen.findByRole("textbox", { name: "批注内容" }), { target: { value: "请解释这个判断" } });
    fireEvent.change(screen.getByRole("textbox", { name: "署名（可选）" }), { target: { value: "读者甲" } });
    const submit = screen.getByRole("button", { name: "提交批注" }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await screen.findByRole("button", { name: "批注列表（1）" });
    expect(screen.queryByRole("button", { name: "编辑布局" })).toBeNull();
    expect(screen.queryByRole("button", { name: "发布" })).toBeNull();
    expect(notes[0].anchor).toMatchObject({ scope: "text", quote: "原报告中的经营判断。", occurrence: 0 });
    expect(notes[0].view.revision).toBe(5);
    expect(requests.filter(request => request.body)).toHaveLength(1);
    expect(requests.filter(request => request.url.endsWith("document.json"))).toHaveLength(1);
    first.unmount();
    render(<TooltipProvider><StaticSite /></TooltipProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "查看批注" }));
    await waitFor(() => expect(document.querySelector("[data-annotation-picking]")).toBeTruthy());
    fireEvent.click(await screen.findByRole("button", { name: "批注列表（1）" }));
    fireEvent.click(await screen.findByRole("button", { name: /页面位置.*请解释这个判断/ }));
    expect(await screen.findByText("请解释这个判断")).toBeTruthy();
    expect(screen.getByText(/读者甲 · 未验证署名 · 版本 5/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "修改批注" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除批注" })).toBeNull();
    expect(screen.getByRole("heading", { name: "固定的 A 版" })).toBeTruthy();
  } finally {
    cleanup(); window.sessionStorage.clear();
    window.HTMLElement.prototype.getBoundingClientRect = originalRect;
    keys.forEach((key, index) => {
      if (descriptors[index]) Object.defineProperty(globalThis, key, descriptors[index]!);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
});

const native = process.env.CHARTS_CORE_BIN;
const nativeTest = native ? test : test.skip;
let directory: string;
let source: ReturnType<typeof importSource>;
let plain: ReturnType<typeof fixture>;
afterAll(() => { if (directory) rmSync(directory, { recursive: true, force: true }); });

function importSource() {
  directory ??= mkdtempSync(path.join(tmpdir(), 'charts-parquet-'));
  const fields = { month: { type: 'date' }, group: { type: 'string' }, n: { type: 'number' },
    d: { type: 'number' }, optional: { type: 'string' }, active: { type: 'boolean' },
    __charts_missing: { type: 'string' }, 整数: { type: 'number' } };
  const rows = [
    { month: '2026-01-01', group: '甲', n: 1, d: 2, optional: null, active: false, __charts_missing: '原始字段', 整数: 9007199254740992 },
    { month: '2026-01-02', group: '甲', n: 2, d: 8, active: true, __charts_missing: '', 整数: -9 },
    { month: '2026-02-01', group: '乙', n: 3.5, d: 0, optional: '', active: null, 整数: 42 },
  ];
  // Parquet export reads immutable SQLite versions. New author projects store rows in DuckDB.
  const version = 'a'.repeat(64);
  const database = path.join(directory, 'data.sqlite3');
  const fieldOrder = Object.keys(fields) as (keyof typeof fields)[];
  const columns = fieldOrder.map((_, index) => `c${index}`);
  const db = new Database(database);
  try {
    db.exec(`CREATE TABLE versions (version TEXT PRIMARY KEY, metadata TEXT NOT NULL);
      CREATE TABLE d_${version} (${columns.join(',')}, _missing TEXT);`);
    const markers = Array(columns.length + 1).fill('?').join(',');
    const insert = db.prepare(`INSERT INTO d_${version} VALUES (${markers})`);
    for (const [index, row] of rows.entries()) {
      const values = fieldOrder.map(field =>
        index === 0 && field === '整数' ? 9007199254740993n : row[field] ?? null);
      const missing = fieldOrder.filter(field => !(field in row));
      insert.run(...values, missing.length ? JSON.stringify(missing) : null);
    }
    db.run('INSERT INTO versions VALUES (?, ?)', [version, JSON.stringify({
      version, fields, fieldOrder, rowCount: rows.length,
    })]);
  } finally {
    db.close();
  }
  return { fields, rows, version, database };
}

function fixture(extraArgs: string[] = []) {
  const { fields, rows, version, database } = source ??= importSource();
  const output = path.join(directory, extraArgs.length ? 'partitioned' : 'parquet');
  const receipt = JSON.parse(execFileSync(native!, ['export-parquet', '--database', database,
    '--version', version, '--output', output, ...extraArgs], { encoding: 'utf8' }));
  return { output, fields, rows, receipt };
}

async function readFileRows(f: ReturnType<typeof fixture>) {
  const parts = await Promise.all(f.receipt.files.map(async (file: { path: string }) => {
    const buffer = readFileSync(path.join(f.output, file.path));
    return decodeParquet(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  }));
  return parts.flat();
}

// @wu-test type=integration | scope=Rust→Parquet→网页Worker | protects=缺失键被改成null或日期布尔整数及字段名被转坏
nativeTest('native Parquet preserves the existing web scalar and missing-key contract', async () => {
  const f = plain ??= fixture();
  const restored = await readFileRows(f);
  assert.deepEqual(restored, f.rows);
  assert.equal('optional' in restored[1], false);
  assert.equal(restored[0].optional, null);
  assert.equal(restored[0].__charts_missing, '原始字段');
});

// @wu-test type=integration | scope=Parquet静态查询语义 | protects=格式切换改变筛选比率分组搜索分页或CSV结果
nativeTest('Parquet and JSON feed identical filters, ratios, details and CSV exports', async () => {
  const f = plain ??= fixture();
  const doc = { id: 'fixture', revision: 1, manifest: { filters: [], datasets: { sales: { fields: f.fields } },
    metrics: { ratio: { aggregation: 'ratio', numerator: 'n', denominator: 'd', scale: 100 } },
    components: { card: { kind: 'legacy', family: 'kpi', datasetId: 'sales', binding: { measures: { value: 'ratio' } }, config: { type: 'mc01' } },
      table: { kind: 'table', datasetId: 'sales', config: {}, presentation: { columns: [
        { key: 'group', title: '分组' }, { key: 'n', title: '分子' }, { key: 'd', title: '分母' } ], groupBy: ['group'], sumFields: ['n', 'd'] } } } },
    snapshot: { datasets: {} }, staticFiles: { sales: ['fixture'] } };
  const legacy = createStaticQuery(doc, async () => f.rows);
  const columnar = createStaticQuery(doc, async () => readFileRows(f));
  const filters = [{ field: 'group', op: 'in', values: ['甲'], componentIds: ['card', 'table'] }];
  const queries = [
    { componentIds: ['card', 'table'], filters },
    { componentIds: ['table'], tableStates: { table: { pageSize: 1, sortCol: 'n', sortDir: 'desc' } } },
    { componentIds: ['table'], export: {}, filters },
    { detail: true, componentId: 'card', search: 'null', limit: 10 },
    { detail: true, componentId: 'card', filters: [{ field: 'optional', op: 'in', values: [null], componentIds: ['card'] }] },
  ];
  for (const query of queries) assert.deepEqual(await columnar.query(query), await legacy.query(query));
  assert.equal((await columnar.query(queries[4])).totalRows, 1);
});

// @wu-test type=integration | scope=云端Parquet分区和候选项 | protects=分区改变原始行序或筛选下载全部行或候选项仍依赖JSON
nativeTest('native partition ordinals and columnar options feed the real static query', async () => {
  const f = fixture(['--partition-field', 'group', '--include-options']);
  const doc = { id: 'partitioned', revision: 1, manifest: { datasets: { data: { fields: f.fields } },
    filters: [{ id: 'optional', field: 'optional', op: 'in', values: [], componentIds: ['rows'] }],
    components: { rows: { kind: 'table', datasetId: 'data', config: {} } } }, snapshot: { datasets: {} },
    staticFiles: { data: f.receipt.files.map((file: { path: string }) => file.path) },
    staticPartitionIndexes: { data: f.receipt.partitionIndex }, staticOptions: { data: {
      optional: { field: 'optional', files: f.receipt.options.optional.map((file: { path: string }) => file.path) },
    } } };
  const calls: string[] = [];
  const load = async (name: string) => {
    calls.push(name);
    return readStaticData(new Response(new Uint8Array(readFileSync(path.join(f.output, name)))), name);
  };
  const query = createStaticQuery(doc, load);
  assert.deepEqual((await query.query({ filterId: 'optional' })).values, [null, '']);
  assert.deepEqual(calls, doc.staticOptions.data.optional.files);
  calls.length = 0;
  const filters = [{ field: 'group', op: 'in', values: ['甲'], componentIds: ['rows'] }];
  assert.deepEqual((await query.query({ detail: true, componentId: 'rows', filters })).rows, f.rows.slice(0, 2));
  assert.deepEqual(calls, f.receipt.partitionIndex.entries.find((entry: { value: string }) => entry.value === '甲').files);
  assert.deepEqual((await query.query({ detail: true, componentId: 'rows', filters: [] })).rows, f.rows);
});

// @wu-test type=boundary | scope=Parquet格式验证 | protects=损坏或超限分片被当成成功的空数据
test('invalid Parquet and oversized shards fail explicitly', async () => {
  await assert.rejects(decodeParquet(new ArrayBuffer(0)));
  await assert.rejects(decodeParquet(new ArrayBuffer(24 * 1024 * 1024 + 1)), /24 MiB/);
});

// @wu-test type=boundary | scope=Parquet流式读取边界 | protects=没有Content-Length时超限响应仍持续分配内存
test('a streamed Parquet response is cancelled as soon as it crosses its limit', async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(16 * 1024 * 1024));
      controller.enqueue(new Uint8Array(9 * 1024 * 1024));
    },
    cancel() { cancelled = true; },
  });
  await assert.rejects(readStaticData(new Response(stream), 'data.parquet'), /24 MiB/);
  assert.equal(cancelled, true);
  cancelled = false;
  const declared = new Response(new ReadableStream({ cancel() { cancelled = true; } }), {
    headers: { 'Content-Length': String(25 * 1024 * 1024) },
  });
  await assert.rejects(readStaticData(declared, 'data.parquet'), /24 MiB/);
  assert.equal(cancelled, true);
});
