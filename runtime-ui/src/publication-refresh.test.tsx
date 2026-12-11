import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, mock } from "bun:test";
import { TooltipProvider } from "./components/ui/tooltip";
import { DashboardApp } from "./dashboard";
import { DataUpdate } from "./publication-refresh";
import type { Config, Document } from "./types";

afterEach(cleanup);

const target = { dashboardId: "sales", targetWorkspace: "east" };
const published = {
  ...target, state: "published", canCollect: true, collector: { entry: "collect.sh" },
  dataUpdatedAt: null, schedule: null, nextRunAt: null, logs: [],
};

// @wu-test type=integration | scope=DashboardApp 作者采集入口 | protects=多页编辑器把 Page ID 当作 Dashboard ID 或把采集和发布入口显示给普通编辑者
it("uses the dashboard ID for author status and omits it when the document has only a page ID", async () => {
  const page: Document = {
    id: "page-revenue", revision: 1, publicationAvailable: true,
    manifest: {
      title: "营收", viewMode: "report", report: { markdown: "# 营收" },
      components: {}, datasets: {}, filters: [], layout: {}, metrics: {},
    },
    snapshot: { datasets: {} },
  };
  const call = mock(async (name: string, _args?: Config) => {
    if (name === "workspace_collection_status") return published;
    if (name === "workspace_collect") return {};
    throw Error(`Unexpected request ${name}`);
  });
  const editor = (initial: Document) => <TooltipProvider>
    <DashboardApp key={initial.dashboardId ?? String(initial.publicationAvailable)} initial={initial} call={call} />
  </TooltipProvider>;
  const view = render(editor({ ...page, publicationAvailable: false }));
  expect(screen.queryByRole("button", { name: "采集配置" })).toBeNull();
  expect(screen.queryByRole("button", { name: "发布与工作区目录" })).toBeNull();
  for (const dashboardId of ["author-sales", undefined]) {
    view.rerender(editor({ ...page, dashboardId }));
    fireEvent.click(screen.getByRole("button", { name: "采集配置" }));
    await screen.findByText("collect.sh");
    expect(call).toHaveBeenLastCalledWith("workspace_collection_status", dashboardId ? { dashboardId } : {});
    fireEvent.click(screen.getByRole("button", { name: "立即采集" }));
    expect(call).toHaveBeenLastCalledWith("workspace_collect", target);
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "立即采集" }).disabled).toBe(false));
  }
});

// @wu-test type=behavior | scope=DataUpdate 未发布采集配置 | protects=未发布实时数据页将刷新误标为采集或向工作区提交采集请求
it("shows unpublished status and refreshes the live page without collecting", async () => {
  const call = mock(async (_name: string, _args?: Config) => ({
    ...published, state: "unpublished", canCollect: false,
  }));
  const liveReload = mock(async () => {});
  render(<DataUpdate call={call} liveReload={liveReload} />);
  fireEvent.click(screen.getByRole("button", { name: "采集配置" }));
  expect(await screen.findByText("此看板尚未发布到工作区。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "立即采集" })).toBeNull();
  expect(screen.queryByRole("switch", { name: "定时采集" })).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "立即刷新" })); });
  expect(liveReload).toHaveBeenCalledTimes(1);
  expect(call.mock.calls).toEqual([["workspace_collection_status", {}], ["workspace_collection_status", {}]]);
});

// @wu-test type=integration | scope=DataUpdate 定时采集开关 | protects=暂停后丢失间隔、表达式或时区，或者写入完成前显示新状态
it.each([
  ["interval", { mode: "interval", enabled: true, intervalSeconds: 900 }, { intervalSeconds: 900 }],
  ["Cron", { mode: "cron", enabled: true, expression: "0 9 * * 1-5", timeZone: "Asia/Shanghai" },
    { cron: { expression: "0 9 * * 1-5", timeZone: "Asia/Shanghai" } }],
] as const)("pauses a saved %s rule and waits for confirmed status", async (_mode, schedule, rule) => {
  let paused = false;
  let finish!: () => void;
  const saving = new Promise<void>(resolve => { finish = resolve; });
  const call = mock(async (name: string, _args?: Config) => {
    if (name === "workspace_collection_status") return { ...published, schedule: { ...schedule, enabled: !paused } };
    if (name === "workspace_schedule") {
      await saving;
      paused = true;
      return {};
    }
    throw Error(`Unexpected request ${name}`);
  });
  render(<DataUpdate call={call} dashboardId="author-sales" />);
  fireEvent.click(screen.getByRole("button", { name: "采集配置" }));
  const toggle = await screen.findByRole<HTMLButtonElement>("switch", { name: "定时采集" });
  fireEvent.click(toggle);
  expect(call).toHaveBeenLastCalledWith("workspace_schedule", { ...target, ...rule, enabled: false });
  expect(toggle.disabled).toBe(true);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await act(async () => finish());
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  expect(call).toHaveBeenLastCalledWith("workspace_collection_status", { dashboardId: "author-sales" });
});

// @wu-test type=integration | scope=DataUpdate 读者采集与历史日志 | protects=失败后不重读日志、优先显示已知错误码的英文原文或把旧耗时显示为零毫秒
it("rereads reader status after a failed collection and handles unavailable historical timings", async () => {
  let failed = false;
  const call = mock(async (name: string, _args?: Config) => {
    if (name === "workspace_collection_status") return {
      ...published,
      schedule: { mode: "cron", enabled: true, expression: "0 9 * * 1-5", timeZone: "Asia/Shanghai" },
      nextRunAt: "2026-12-03T01:00:00Z",
      logs: failed ? [{
        startedAt: "2026-12-01T00:00:00Z", durationMs: 1200, trigger: "manual", status: "failed",
        error: "collector timed out", errorCode: "COLLECTOR_TIMEOUT",
      }, {
        startedAt: null, durationMs: null, trigger: "manual", status: "failed",
        error: "采集输出缺少汇总表", errorCode: "OUTPUT_MISSING",
      }, {
        startedAt: null, durationMs: null, trigger: "manual", status: "failed", errorCode: "UNKNOWN_REASON",
      }] : [{ startedAt: null, durationMs: null, trigger: "scheduled", status: "success" }],
    };
    if (name === "workspace_reader_collect") {
      failed = true;
      throw Error("采集失败");
    }
    throw Error(`Unexpected request ${name}`);
  });
  render(<DataUpdate call={call} dashboardId="sales" reader />);
  fireEvent.click(screen.getByRole("button", { name: "采集配置" }));
  expect(await screen.findByText("2026-12-03 09:00")).toBeTruthy();
  const previous = within(screen.getByRole("row", { name: /定时 成功/ }));
  expect(previous.getByRole("cell", { name: "暂无" })).toBeTruthy();
  expect(previous.getByRole("cell", { name: "—" })).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("switch", { name: "定时采集" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "立即更新" }));
  expect(await screen.findByRole("cell", { name: "失败 · 执行超时" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "失败 · 采集输出缺少汇总表" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "失败 · UNKNOWN_REASON" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "1.2 s" })).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe("采集失败");
  expect(call).toHaveBeenCalledWith("workspace_reader_collect", { dashboardId: "sales" });
});
