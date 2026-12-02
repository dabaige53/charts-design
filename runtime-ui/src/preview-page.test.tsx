import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, mock } from "bun:test";
import { TooltipProvider } from "./components/ui/tooltip";
import { PreviewPage } from "./preview-page";
import type { Config, Document } from "./types";

// @wu-test type=integration | scope=PreviewPage 发布预览 | protects=全屏或图表操作缺失、出现编辑或导出，或筛选直接调用远端工作区
it("expands a chart and filters the embedded data on a read-only page", async () => {
  const doc: Document = {
    id: "sales", revision: 1,
    manifest: {
      title: "门店看板",
      metrics: {}, layout: {},
      components: {
        trend: { kind: "legacy", family: "chart", title: "销售趋势", config: {
          renderer: "html", html: "<p>趋势</p>", table: { headers: ["数值"], rows: [[42]] },
        } },
        orders: { kind: "table", title: "订单", datasetId: "sales" },
      },
      datasets: { sales: { fields: { region: { label: "地区", type: "string" } } } },
      filters: [{ id: "region", label: "地区", field: "region", op: "contains", alwaysVisible: true,
        values: [], componentIds: ["orders"] }],
    },
    snapshot: { datasets: { sales: [{ region: "华东" }, { region: "华南" }] } },
    computed: { components: { orders: { columns: [{ key: "region", title: "地区" }],
      rows: [{ region: "华东" }, { region: "华南" }] } }, tables: {} },
  };
  const replacements = [
    [globalThis, "IntersectionObserver", class {
      constructor(private notify: IntersectionObserverCallback) {}
      observe() { this.notify([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
      unobserve() {}
      disconnect() {}
    }],
    [globalThis, "ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }],
    [globalThis, "NodeFilter", window.NodeFilter],
    [globalThis, "HTMLInputElement", window.HTMLInputElement],
    [window, "matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} })],
  ] as const;
  const previous = replacements.map(([target, key, value]) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, value });
    return { target, key, descriptor };
  });
  const fetchFromServer = globalThis.fetch;
  const request = mock(async () => { throw Error("预览应使用包内数据"); });
  globalThis.fetch = request as unknown as typeof fetch;
  try {
    render(<TooltipProvider><PreviewPage document={doc} published /></TooltipProvider>);
    expect(screen.getByRole("button", { name: "页面全屏" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "采集配置" })).toBeNull();
    expect(screen.getByRole("button", { name: "业务口径" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "放大图表" }));
    const dialog = within(await screen.findByRole("dialog", { name: /销售趋势/ }));
    fireEvent.click(dialog.getByRole("button", { name: "显示数据表" }));
    expect(await dialog.findByRole("cell", { name: "42" })).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "还原图表" }));
    expect(await screen.findByText("华南")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "地区" }), { target: { value: "华东" } });
    await waitFor(() => expect(Boolean(screen.queryByText("华南"))).toBe(false));
    expect(screen.getByText("华东")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "编辑布局" })).toBeNull();
    expect(screen.queryByRole("button", { name: "导出 HTML" })).toBeNull();
    expect(request).not.toHaveBeenCalled();
  } finally {
    cleanup();
    globalThis.fetch = fetchFromServer;
    for (const { target, key, descriptor } of previous) {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    }
  }
});

// @wu-test type=integration | scope=PreviewPage 发布链接的采集配置 | protects=读者看不到定时规则、可以修改规则或采集后不刷新日志
it("shows the published schedule read-only and lets readers collect", async () => {
  const doc: Document = {
    id: "sales", revision: 1,
    manifest: { title: "原版本", components: {}, metrics: {}, datasets: {}, layout: {}, filters: [] },
    snapshot: { datasets: {}, updatedAt: "2026-12-01T00:00:00Z" },
  };
  let collected = false;
  const call = mock(async (name: string, _args?: Config) => {
    if (name === "workspace_collection_status") return {
      canCollect: true, collector: { entry: "collect.sh" },
      schedule: { mode: "cron", enabled: true, expression: "0 9 * * 1-5", timeZone: "Asia/Shanghai" },
      nextRunAt: "2026-12-03T01:00:00Z", logs: [{
      startedAt: "2026-12-01T00:00:00Z", durationMs: collected ? 50 : 42, status: "success", trigger: "manual",
    }] };
    if (name === "workspace_reader_collect") {
      collected = true;
      return { ok: true };
    }
    throw Error(`Unexpected request ${name}`);
  });
  const fullscreen = mock(() => {});
  try {
    render(<TooltipProvider><PreviewPage document={doc} published collectionCall={call} onFullscreen={fullscreen} /></TooltipProvider>);
    expect(screen.getByText(/^更新时间/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "页面全屏" }));
    expect(fullscreen).toHaveBeenCalledTimes(1);
    expect(call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "采集配置" }));
    expect(await screen.findByRole("cell", { name: "42 ms" })).toBeTruthy();
    const panel = within(screen.getByRole("dialog", { name: "采集配置" }));
    const toggle = panel.getByRole<HTMLButtonElement>("switch", { name: "定时采集" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.disabled).toBe(true);
    const expression = panel.getByRole<HTMLInputElement>("textbox", { name: "表达式" });
    expect(expression.value).toBe("0 9 * * 1-5");
    expect(expression.disabled).toBe(true);
    expect(panel.getByRole<HTMLButtonElement>("combobox", { name: "时区" }).disabled).toBe(true);
    expect(panel.getByRole<HTMLButtonElement>("button", { name: "保存规则" }).disabled).toBe(true);
    const update = panel.getByRole<HTMLButtonElement>("button", { name: "立即更新" });
    expect(update.disabled).toBe(false);
    fireEvent.click(update);
    expect(await screen.findByRole("cell", { name: "50 ms" })).toBeTruthy();
    expect(call).toHaveBeenCalledWith("workspace_reader_collect", { dashboardId: "sales" });
  } finally {
    cleanup();
  }
});
