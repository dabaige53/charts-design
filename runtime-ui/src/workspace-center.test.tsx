import { DataUpdate } from "./publication-refresh";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, mock } from "bun:test";
import { WorkspaceCatalog, WorkspacePublish } from "./workspace-center";
import { Dialog, DialogContent, DialogTitle } from "./components/ui/dialog";
import type { Config, Document } from "./types";

Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: window.CustomEvent });
Object.defineProperty(globalThis, "NodeFilter", { configurable: true, value: window.NodeFilter });
afterEach(cleanup);

const doc = {
  id: "board", revision: 3,
  manifest: { title: "当前草稿", components: {}, datasets: {} },
} as Document;
const checklist = {
  previewToken: "token",
  summary: {
    title: "当前草稿", componentCount: 3,
    datasets: [{ id: "sales", rowCount: 6, fieldCount: 8 }],
    files: ["publication/board/collect.sh"],
    collector: { entry: "collect.sh", interpreter: "sh" },
  },
};
const targets = {
  defaultWorkspace: "A",
  workspaces: [{ name: "A", url: "https://a.example.com" }, { name: "B", url: "https://b.example.com" }],
};
const catalog = {
  dashboards: [{ dashboardId: "old", title: "已发布看板", product: "经营分析", updatedAt: "2026-12-02T05:24:00Z",
    viewUrl: "https://b.example.com/view/old/abc/" }],
  unavailable: [],
  workspace: { canManage: true, directory: "/srv/b-published", file: "current.sqlite3" },
};

// @wu-test type=integration | scope=WorkspacePublish 二次确认、发布回执及目录 | protects=首次点击便发布、回执缺少链接和文件夹或发布后目录时间滞后
it("checks the selected workspace and requires a second confirmation before publishing", async () => {
  let resolveCatalog!: (result: Config) => void;
  const previousCatalog = new Promise<Config>(resolve => { resolveCatalog = resolve; });
  let contentUpdatedAt = "2026-12-02T05:24:13Z";
  const call = mock(async (name: string, args?: Config) => {
    if (name === "workspace_targets") return targets;
    if (name === "workspace_preview") return checklist;
    if (name === "workspace_catalog") return args?.targetWorkspace === "A" ? previousCatalog : {
      ...catalog, dashboards: [{ ...catalog.dashboards[0], contentUpdatedAt }],
    };
    if (name === "workspace_publish") {
      contentUpdatedAt = "2026-12-02T05:24:27Z";
      return { viewUrl: "https://b.example.com/view/board/123/", directory: "/srv/b-published/actual" };
    }
    throw Error(`Unexpected tool ${name}`);
  });
  render(<Dialog open>
    <DialogContent aria-describedby={undefined}>
      <DialogTitle>发布到工作区</DialogTitle>
      <WorkspacePublish document={doc} call={call} />
    </DialogContent>
  </Dialog>);
  const picker = screen.getByRole("combobox", { name: "目标工作区" });
  await waitFor(() => expect(picker.textContent).toContain("https://a.example.com"));
  expect((screen.getByRole("button", { name: "确认发布" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(picker, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /^B/ }));
  await screen.findByText("/srv/b-published");
  await act(async () => { resolveCatalog({ ...catalog, workspace: { ...catalog.workspace, directory: "/srv/a-published" } }); });
  expect(screen.queryByText("/srv/a-published")).toBeNull();
  for (const value of ["current.sqlite3", "publication/board/collect.sh", "当前草稿", "sales", "6 行 · 8 个字段", "sh", "已发布看板"]) {
    expect(screen.getByText(value)).toBeTruthy();
  }
  expect(screen.getByRole("cell", { name: "https://b.example.com/view/old/abc/" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: /:\d{2}:13$/ })).toBeTruthy();
  expect(picker.textContent).toContain("https://b.example.com");
  expect(screen.queryByRole("button", { name: "查看页面" })).toBeNull();
  expect(screen.queryByRole("button", { name: "预览当前内容" })).toBeNull();
  expect(call).toHaveBeenCalledWith("workspace_preview", { dashboardId: "board", expectedRevision: 3, summaryOnly: true });
  expect(call.mock.calls.some(([name]) => name === "workspace_publish")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "确认发布" }));
  const confirmation = within(await screen.findByRole("dialog", { name: "确认发布" }));
  expect(confirmation.getByText("/srv/b-published")).toBeTruthy();
  expect(call.mock.calls.some(([name]) => name === "workspace_publish")).toBe(false);
  fireEvent.click(confirmation.getByRole("button", { name: "取消" }));
  expect(call.mock.calls.some(([name]) => name === "workspace_publish")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "确认发布" }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "确认发布" })).getByRole("button", { name: "确认发布" }));
  const receipt = within(await screen.findByRole("dialog", { name: "发布成功" }));
  expect(receipt.getByRole("link", { name: "https://b.example.com/view/board/123/" })).toBeTruthy();
  expect(receipt.getByText("/srv/b-published/actual")).toBeTruthy();
  expect(call).toHaveBeenCalledWith("workspace_publish", {
    dashboardId: "board", expectedRevision: 3, previewToken: "token", targetWorkspace: "B",
  });
  fireEvent.click(receipt.getByRole("button", { name: "完成" }));
  expect(await screen.findByRole("cell", { name: /:\d{2}:27$/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "发布回执" }));
  expect(await screen.findByRole("dialog", { name: "发布成功" })).toBeTruthy();
});

// @wu-test type=integration | scope=WorkspacePublish 批量确认 | protects=选择变化后沿用旧令牌、未确认就写入或回执缺少某张看板的链接
it("previews the selected group once and shows each link after one confirmation", async () => {
  const sales = { dashboardId: "sales", expectedRevision: 5, title: "销售" };
  const costs = { dashboardId: "costs", expectedRevision: 2, title: "成本" };
  const call = mock(async (name: string, args?: Config) => {
    if (name === "workspace_targets") return targets;
    if (name === "workspace_catalog") return catalog;
    if (name === "workspace_preview") {
      if (!args?.dashboards) return { ...checklist, groupMembers: [sales, costs] };
      return {
        previewToken: args.dashboards.length === 2 ? "pair-token" : "group-token",
        dashboards: args.dashboards.map((item: Config) => ({
          dashboardId: item.dashboardId,
          summary: { ...checklist.summary, title: [sales, costs].find(peer => peer.dashboardId === item.dashboardId)?.title ?? checklist.summary.title },
        })),
      };
    }
    if (name === "workspace_publish") return {
      dashboards: ["sales", "board", "costs"].map(id => ({ sourceDashboardId: id, viewUrl: `https://b.example.com/view/${id}/signed/` })),
    };
    throw Error(`Unexpected tool ${name}`);
  });
  render(<WorkspacePublish document={doc} call={call} />);
  fireEvent.click(await screen.findByRole("checkbox", { name: "销售" }));
  const confirm = screen.getByRole("button", { name: "确认发布" }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "预览所选看板" }));
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(screen.getByRole("checkbox", { name: "成本" }));
  expect(confirm.disabled).toBe(true);
  const dashboards = [
    { dashboardId: "board", expectedRevision: 3 }, { dashboardId: "sales", expectedRevision: 5 }, { dashboardId: "costs", expectedRevision: 2 },
  ];
  fireEvent.click(screen.getByRole("button", { name: "预览所选看板" }));
  await waitFor(() => expect(confirm.disabled).toBe(false));
  expect(call).toHaveBeenCalledWith("workspace_preview", { dashboards, summaryOnly: true });
  fireEvent.click(confirm);
  const dialog = within(await screen.findByRole("dialog", { name: "确认发布" }));
  expect(dialog.getByText("当前草稿、销售、成本")).toBeTruthy();
  expect(call.mock.calls.filter(([name]) => name === "workspace_publish")).toHaveLength(0);
  fireEvent.click(dialog.getByRole("button", { name: "确认发布" }));
  const receipt = within(await screen.findByRole("dialog", { name: "发布成功" }));
  expect(receipt.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(
    ["board", "sales", "costs"].map(id => `https://b.example.com/view/${id}/signed/`),
  );
  expect(call.mock.calls.filter(([name]) => name === "workspace_publish")).toEqual([
    ["workspace_publish", { dashboards, previewToken: "group-token", targetWorkspace: "A" }],
  ]);
});

// @wu-test type=integration | scope=WorkspacePublish 发布回执 | protects=发布成功但链接缺失时显示无效链接或允许重复确认
it("reports a missing link after a completed publication", async () => {
  const call = mock(async (name: string) => {
    if (name === "workspace_targets") return targets;
    if (name === "workspace_preview") return checklist;
    if (name === "workspace_catalog") return catalog;
    if (name === "workspace_publish") return {};
    throw Error(`Unexpected tool ${name}`);
  });
  render(<WorkspacePublish document={doc} call={call} />);
  await screen.findByText("/srv/b-published");
  const confirm = screen.getByRole("button", { name: "确认发布" }) as HTMLButtonElement;
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  fireEvent.click(within(await screen.findByRole("dialog", { name: "确认发布" })).getByRole("button", { name: "确认发布" }));
  const receipt = within(await screen.findByRole("dialog", { name: "发布成功" }));
  expect(receipt.getByRole("alert").textContent).toContain("发布成功，但服务未返回有效的预览链接。");
  expect(receipt.queryByRole("link")).toBeNull();
  expect(receipt.queryByRole("button", { name: "确认发布" })).toBeNull();
});

// @wu-test type=integration | scope=WorkspacePublish 工作区发布 | protects=切换草稿后旧清单返回并允许发布过期内容
it("discards a pending checklist when the draft changes", async () => {
  let resolveOld!: (result: Config) => void;
  const pending = new Promise<Config>(resolve => { resolveOld = resolve; });
  const call = mock(async (name: string, args?: Config) => {
    if (name === "workspace_targets") return targets;
    if (name === "workspace_catalog") return catalog;
    if (name === "workspace_preview") return args?.expectedRevision === 3 ? pending : checklist;
    throw Error(`Unexpected tool ${name}`);
  });
  const view = render(<WorkspacePublish key={3} document={doc} call={call} />);
  await waitFor(() => expect(call).toHaveBeenCalledWith("workspace_preview", { dashboardId: "board", expectedRevision: 3, summaryOnly: true }));
  view.rerender(<WorkspacePublish key={4} document={{ ...doc, revision: 4 }} call={call} />);
  await screen.findByText("当前草稿");
  await act(async () => {
    resolveOld({ ...checklist, previewToken: "old", summary: { ...checklist.summary, title: "旧草稿" } });
  });
  expect(screen.queryByText("旧草稿")).toBeNull();
  expect(screen.getByText("当前草稿")).toBeTruthy();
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

// @wu-test type=integration | scope=项目编辑页数据更新 | protects=打开菜单触发采集、误更新其他看板或旧发布服务的间隔无法保存和关闭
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
  const interval = screen.getByRole("combobox", { name: "采集间隔" }) as HTMLButtonElement;
  await waitFor(() => expect(interval.disabled).toBe(false));
  fireEvent.keyDown(interval, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "每 15 分钟" }));
  fireEvent.click(screen.getByRole("button", { name: "保存规则" }));
  await waitFor(() => expect(call).toHaveBeenCalledWith("workspace_schedule", { ...target, intervalSeconds: 900 }));
  await waitFor(() => expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("switch"));
  await waitFor(() => expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false"));
  expect(call).toHaveBeenCalledWith("workspace_schedule", { ...target, intervalSeconds: 0 });
  fireEvent.click(screen.getByRole("button", { name: "关闭采集配置" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "采集配置" })).toBeNull());
});

// @wu-test type=integration | scope=采集配置 Cron 规则 | protects=保存时丢失表达式或时区、用设备时区显示下次采集或日志无法区分失败原因
it("saves the Cron rule and displays the next run in its configured time zone", async () => {
  const savedCron = { mode: "cron", enabled: true, expression: "0 9 * * 1-5", timeZone: "Asia/Shanghai" };
  const target = { targetWorkspace: "east", dashboardId: "board-published" };
  let schedule: Config = { mode: "interval", enabled: true, intervalSeconds: 3600 };
  const call = mock(async (name: string, args?: Config) => {
    if (name === "workspace_collection_status") return {
      ...target, state: "published", collector: { entry: "collect.sh" }, schedule,
      nextRunAt: schedule.mode === "cron" ? "2026-12-03T01:00:00+00:00" : undefined,
      logs: [{ startedAt: "2026-12-01T01:00:00Z", trigger: "scheduled", status: "failed", durationMs: 30000, error: "COLLECTOR_TIMEOUT" }],
    };
    if (name === "workspace_schedule") { schedule = args!.schedule; return { schedule }; }
    throw Error(`Unexpected tool ${name}`);
  });
  render(<DataUpdate call={call} dashboardId="sales" />);
  fireEvent.click(screen.getByRole("button", { name: "采集配置" }));
  const mode = await screen.findByRole("combobox", { name: "调度方式" });
  fireEvent.keyDown(mode, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "Cron 表达式" }));
  fireEvent.change(screen.getByLabelText("表达式"), { target: { value: savedCron.expression } });
  fireEvent.keyDown(screen.getByRole("combobox", { name: "时区" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: savedCron.timeZone }));
  fireEvent.click(screen.getByRole("button", { name: "保存规则" }));
  expect(await screen.findByText("2026-12-03 09:00")).toBeTruthy();
  expect(call).toHaveBeenCalledWith("workspace_schedule", { ...target, schedule: savedCron });
  expect(screen.getByRole("cell", { name: "失败 · 执行超时" })).toBeTruthy();
});
