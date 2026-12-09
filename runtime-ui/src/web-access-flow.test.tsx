import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, mock } from "bun:test";
import { WebAccess } from "./web-access";
import type { Document } from "./types";

const originalFetch = globalThis.fetch;
const originalBoot = window.__chartsBoot;
const webGlobals = ["location", "history", "sessionStorage", "NodeFilter", "HTMLInputElement"] as const;
const originalGlobals = webGlobals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
let applicationRoot: { unmount: () => void } | undefined;
afterEach(() => {
  act(() => applicationRoot?.unmount());
  applicationRoot = undefined;
  cleanup();
  document.body.innerHTML = "";
  globalThis.fetch = originalFetch;
  window.__chartsBoot = originalBoot;
  window.sessionStorage.clear();
  webGlobals.forEach((key, index) => {
    const descriptor = originalGlobals[index];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  });
});

// @wu-test type=integration | scope=预取的只读网页 | protects=已取得的数据文件未初始化浏览器查询，筛选候选项仍发服务器请求
it("installs the browser reader before displaying a preloaded saved preview", async () => {
  for (const key of webGlobals)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: window[key] });
  const previousWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  const previousResize = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  const previousPreload = window.__chartsInitialPreview;
  try {
    window.__chartsBoot = { mode: "web", projectRoot: "test", dashboardId: "preloaded", apiBase: "/api/v1/p/test/tools/", idleTimeout: null, readOnly: true };
    document.body.innerHTML = '<div id="root"></div>';
    const dashboard: Document = {
      id: "preloaded", revision: 1, storageFormat: "cos-v1", staticFiles: { sales: ["rows.parquet"] },
      browserSinglePage: true,
      manifest: { title: "已预取的看板", viewMode: "dashboard", components: {}, layout: {}, metrics: {},
        datasets: { sales: { fields: { region: { type: "string" } } } },
        filters: [{ id: "region", label: "区域", field: "region", op: "in", values: [], componentIds: [] }] },
      snapshot: { datasets: {} },
    };
    window.__chartsInitialPreview = Promise.resolve({ document: dashboard, projectRoot: "test" });
    const requests = mock(async () => { throw Error("筛选请求应由浏览器处理"); });
    globalThis.fetch = requests as unknown as typeof fetch;
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class {
      observe() {} unobserve() {} disconnect() {}
    } });
    Object.defineProperty(globalThis, "Worker", { configurable: true, value: class {
      onmessage?: (event: MessageEvent) => void;
      postMessage({ id, type }: { id: number; type: string }) {
        const result = type === "query" ? { values: ["华东"], hasMore: false, totalValues: 1 } : {};
        queueMicrotask(() => this.onmessage?.(new MessageEvent("message", { data: { id, result } })));
      }
      terminate() {}
    } });
    const entry = "./main.tsx?preloaded-preview";
    await act(async () => { applicationRoot = (await import(entry)).applicationRoot; });
    fireEvent.click(await screen.findByRole("combobox", { name: "区域" }));
    await screen.findByRole("option", { name: "华东" });
    expect(requests).not.toHaveBeenCalled();
  } finally {
    window.__chartsInitialPreview = previousPreload;
    for (const [key, descriptor] of [["Worker", previousWorker], ["ResizeObserver", previousResize]] as const) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

// @wu-test type=integration | scope=在线访问令牌恢复 | protects=跳转丢失令牌后无法恢复报告或用已知看板 ID 仍查询看板列表
it("retries report loading with the pasted token after unauthorized", async () => {
  for (const key of webGlobals)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: window[key] });
  window.__chartsBoot = { mode: "web", projectRoot: "test", dashboardId: "board", apiBase: "/api/v1/p/test/tools/", idleTimeout: null, readOnly: true };
  document.body.innerHTML = '<div id="root"></div>';
  const dashboard: Document = {
    id: "board", revision: 1,
    manifest: { title: "已恢复的报告", viewMode: "report", report: { markdown: "# 已恢复的报告" },
      components: {}, filters: [], layout: {}, metrics: {}, datasets: {} },
    snapshot: { datasets: {} },
  };
  const fetchMock = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const authorization = new Headers(init?.headers).get("Authorization");
    if (authorization !== "Bearer restored-token")
      return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED" } }), { status: 401 });
    return Response.json({ document: dashboard, projectRoot: "test" });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  await act(async () => { applicationRoot = (await import("./main")).applicationRoot; });
  const input = await screen.findByLabelText("完整在线访问链接");
  fireEvent.change(input, { target: { value: `${window.location.origin}${window.location.pathname}#token=restored-token` } });
  fireEvent.click(screen.getByRole("button", { name: "打开看板" }));
  await screen.findByRole("heading", { name: "已恢复的报告" });
  const requests = fetchMock.mock.calls.map(([url, init]) => ({
    url: String(url),
    restored: new Headers(init?.headers).get("Authorization") === "Bearer restored-token",
  }));
  expect(requests).toEqual([
    { url: "/api/v1/p/test/tools/dashboard_preview", restored: false },
    { url: "/api/v1/p/test/tools/dashboard_preview", restored: true },
  ]);
});

// @wu-test type=integration | scope=空项目工作区目录入口 | protects=新项目没有看板时无法查看跨工作区目录
it("opens the workspace catalog when the current project has no dashboards", async () => {
  for (const key of webGlobals)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: window[key] });
  window.__chartsBoot = { mode: "web", projectRoot: "empty", apiBase: "/api/tools/", idleTimeout: null };
  document.body.innerHTML = '<div id="root"></div>';
  const fetchMock = mock(async (url: RequestInfo | URL) => {
    if (String(url).endsWith("dashboard_list")) return Response.json({ dashboards: [] });
    if (String(url).endsWith("workspace_catalog")) return Response.json({ dashboards: [], unavailable: [] });
    throw Error(`Unexpected request ${url}`);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const entry = "./main.tsx?empty-workspace";
  await act(async () => { applicationRoot = (await import(entry)).applicationRoot; });
  fireEvent.click(await screen.findByRole("button", { name: "工作区目录" }));
  await screen.findByText("暂无已发布页面");
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("workspace_catalog"))).toBe(true);
});

// @wu-test type=boundary | scope=在线访问链接恢复 | protects=令牌丢失后无法恢复或错误页面的令牌被提交
it("accepts a complete link for this page and rejects a different page", () => {
  const onAccess = mock(() => {});
  render(<WebAccess onAccess={onAccess} />);
  const input = screen.getByLabelText("完整在线访问链接");
  const wrong = new URL("/edit/another/page#token=test-token", window.location.href);
  fireEvent.change(input, { target: { value: wrong.href } });
  fireEvent.click(screen.getByRole("button", { name: "打开看板" }));
  expect(onAccess).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toBeTruthy();
  const link = new URL(window.location.href);
  link.hash = "token=test-token";
  fireEvent.change(input, { target: { value: link.href } });
  fireEvent.click(screen.getByRole("button", { name: "打开看板" }));
  expect(onAccess).toHaveBeenCalledWith("test-token");
  expect((input as HTMLInputElement).value).toBe("");
});
