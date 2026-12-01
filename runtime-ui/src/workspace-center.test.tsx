import { DataUpdate } from "./publication-refresh";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, mock } from "bun:test";
import { WorkspaceCatalog, WorkspacePublish } from "./workspace-center";
import type { Config, Document } from "./types";

Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: window.CustomEvent });
Object.defineProperty(globalThis, "NodeFilter", { configurable: true, value: window.NodeFilter });
afterEach(cleanup);

// @wu-test type=integration | scope=WorkspacePublish 预览与发布 | protects=发布未核对的内容或向错误工作区提交预览令牌
it("shows the returned page before publishing its token to the selected workspace", async () => {
  const doc = {
    id: "board", revision: 3, staticFiles: { sales: ["rows.parquet"] },
    manifest: { title: "Board", viewMode: "report", report: { markdown: "# 核对内容" }, components: {}, datasets: {}, filters: [], layout: {}, metrics: {} },
    snapshot: { datasets: {} },
  } as Document;
  const call = mock(async (name: string, _args?: Config) => {
    if (name === "workspace_targets") return { workspaces: [{ name: "A" }, { name: "B" }], defaultWorkspace: "A" };
    if (name === "workspace_preview") return { previewToken: "token", document: doc, product: "report", files: [] };
    if (name === "workspace_publish") return { dashboardId: "board", targetWorkspace: "B", viewUrl: "https://example.com/view" };
    throw Error(`Unexpected tool ${name}`);
  });
  render(<WorkspacePublish document={doc} call={call} />);
  await waitFor(() => expect((screen.getByLabelText("发布工作区") as HTMLSelectElement).value).toBe("A"));
  fireEvent.change(screen.getByLabelText("发布工作区"), { target: { value: "B" } });
  fireEvent.click(screen.getByRole("button", { name: "预览当前内容" }));
  await screen.findByText("核对内容");
  expect(call.mock.calls.some(([name]) => name === "workspace_publish")).toBe(false);
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.click(await screen.findByRole("button", { name: "确认发布" }));
  expect(await screen.findByRole("link", { name: "https://example.com/view" })).toBeTruthy();
  expect(call).toHaveBeenCalledWith("workspace_publish", {
    dashboardId: "board", expectedRevision: 3, previewToken: "token", targetWorkspace: "B",
  });
});

// @wu-test type=integration | scope=WorkspacePublish 发布链接 | protects=发布成功但链接缺失时误显示无效链接且没有错误提示
it("reports a missing publication link after publishing", async () => {
  const doc = {
    id: "board", revision: 1,
    manifest: { title: "Board", viewMode: "report", report: { markdown: "# 内容" }, components: {}, datasets: {}, filters: [], layout: {}, metrics: {} },
    snapshot: { datasets: {} },
  } as Document;
  const call = mock(async (name: string) => {
    if (name === "workspace_targets") return { workspaces: [{ name: "A" }], defaultWorkspace: "A" };
    if (name === "workspace_preview") return { previewToken: "token", document: doc };
    if (name === "workspace_publish") return {};
    throw Error(`Unexpected tool ${name}`);
  });
  render(<WorkspacePublish document={doc} call={call} />);
  await waitFor(() => expect((screen.getByLabelText("发布工作区") as HTMLSelectElement).value).toBe("A"));
  fireEvent.click(screen.getByRole("button", { name: "预览当前内容" }));
  await screen.findByText("内容");
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.click(await screen.findByRole("button", { name: "确认发布" }));
  expect((await screen.findByRole("alert")).textContent).toContain("发布成功，但服务未返回有效的预览链接。");
  expect(screen.queryByRole("link")).toBeNull();
});

// @wu-test type=integration | scope=WorkspacePublish 工作区发布 | protects=切换草稿后旧预览返回并允许发布过期内容
it("discards a pending publication preview when the draft changes", async () => {
  let resolvePreview!: (result: Config) => void;
  const pending = new Promise<Config>((resolve) => { resolvePreview = resolve; });
  const call = mock(async (name: string) => {
    if (name === "workspace_targets") return { workspaces: [{ name: "团队" }], defaultWorkspace: "团队" };
    if (name === "workspace_preview") return pending;
    throw Error(`Unexpected tool ${name}`);
  });
  const doc = { id: "board", revision: 1, manifest: { title: "Board", components: {}, datasets: {} } } as Document;
  const view = render(<WorkspacePublish key={doc.revision} document={doc} call={call} />);
  await waitFor(() => expect((screen.getByLabelText("发布工作区") as HTMLSelectElement).value).toBe("团队"));
  fireEvent.click(screen.getByRole("button", { name: "预览当前内容" }));
  expect(call).toHaveBeenCalledWith("workspace_preview", { dashboardId: "board", expectedRevision: 1 });
  view.rerender(<WorkspacePublish key={2} document={{ ...doc, revision: 2 }} call={call} />);
  await act(async () => { resolvePreview({ previewToken: "old", document: doc, product: "dashboard", files: [] }); });
  expect(screen.queryByRole("button", { name: "确认发布" })).toBeNull();
  expect(call.mock.calls.some(([name]) => name === "workspace_publish")).toBe(false);
});

// @wu-test type=integration | scope=WorkspaceCatalog 预览 | protects=目录提供采集写入入口或遗漏跨产品分组
it("embeds published pages with no management controls", async () => {
  const call = mock(async (name: string, _args?: Config) => {
    if (name === "workspace_catalog") return {
      dashboards: [
        { dashboardId: "read", title: "只读页面", product: "dashboard", targetWorkspace: "A", viewUrl: "https://example.com/read", updatedAt: "today", canManage: false, preview: ["收入"] },
        { dashboardId: "manage", title: "管理页面", product: "dashboard", targetWorkspace: "B", viewUrl: "https://example.com/manage", updatedAt: "today", canManage: true, preview: [] },
      ], unavailable: ["C"],
    };
    throw Error(`Unexpected tool ${name}`);
  });
  render(<WorkspaceCatalog call={call} />);
  await screen.findByText("只读页面");
  expect(screen.getByText("无法读取工作区 C")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "管理" })).toBeNull();
  expect(screen.getByRole("heading", { name: "A" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "B" })).toBeTruthy();
  expect(screen.getAllByRole("heading", { name: "dashboard" })).toHaveLength(2);
  fireEvent.click(screen.getAllByRole("button", { name: "查看页面" })[0]);
  const frame = screen.getByTitle("只读页面只读页面");
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin");
  expect(screen.queryByRole("button", { name: "更新数据" })).toBeNull();
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByTitle("只读页面只读页面")).toBeNull());

});

// @wu-test type=boundary | scope=WorkspaceCatalog 同源链接 | protects=同源页面在带同源权限的沙箱中获得编辑器访问能力
it("opens a same-origin page through its link without embedding it", async () => {
  const call = mock(async () => ({
    dashboards: [{ dashboardId: "one", title: "本地页面", product: "dashboard", targetWorkspace: "A",
      viewUrl: new URL("/view", window.location.href).href, updatedAt: "today", canManage: false, preview: [] }],
    unavailable: [],
  }));
  render(<WorkspaceCatalog call={call} />);
  fireEvent.click(await screen.findByRole("button", { name: "查看页面" }));
  expect(screen.getByRole("link", { name: new URL("/view", window.location.href).href })).toBeTruthy();
  expect(screen.queryByTitle("本地页面只读页面")).toBeNull();
});

// @wu-test type=integration | scope=项目编辑页数据更新 | protects=打开菜单触发采集、误更新其他看板或无法从菜单调整定时采集
it("opens the editor collection menu and updates the resolved publication", async () => {
  let seconds = 3600;
  const target = { targetWorkspace: "east", dashboardId: "board-published" };
  const call = mock(async (name: string, args?: Config) => {
    if (name === "workspace_collection_status") return { ...target, state: "published", collector: { entry: "scripts/sales.sh" }, intervalSeconds: seconds, logs: [] };
    if (name === "workspace_schedule") seconds = args!.intervalSeconds;
    return {};
  });
  render(<DataUpdate call={call} dashboardId="sales" />);
  expect(call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "采集配置" }));
  await screen.findByText("scripts/sales.sh");
  expect(screen.getByRole("heading", { name: "运行日志" })).toBeTruthy();
  expect(screen.getByText("暂无采集日志").closest("details")).toBeNull();
  expect(call).toHaveBeenCalledWith("workspace_collection_status", { dashboardId: "sales" });
  expect(call.mock.calls.some(([name]) => name === "workspace_collect")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "立即采集" }));
  await waitFor(() => expect(call).toHaveBeenCalledWith("workspace_collect", target));
  await waitFor(() => expect((screen.getByRole("combobox", { name: "采集间隔" }) as HTMLSelectElement).disabled).toBe(false));
  fireEvent.change(screen.getByRole("combobox", { name: "采集间隔" }), { target: { value: "900" } });
  await waitFor(() => expect(call).toHaveBeenCalledWith("workspace_schedule", { ...target, intervalSeconds: 900 }));
  await waitFor(() => expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("switch"));
  await waitFor(() => expect(screen.queryByRole("combobox", { name: "采集间隔" })).toBeNull());
});
