import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, mock } from "bun:test";
import { TooltipProvider } from "./components/ui/tooltip";
import { PreviewPage } from "./preview-page";
import type { Document } from "./types";

// @wu-test type=integration | scope=PreviewPage 发布预览 | protects=只读权限隐藏图表和筛选控件、允许编辑或导出、或筛选直接调用远端工作区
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
    render(<TooltipProvider><PreviewPage document={doc} /></TooltipProvider>);
    expect(screen.getByRole("button", { name: "业务口径" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "放大图表" }));
    const dialog = within(await screen.findByRole("dialog", { name: /销售趋势/ }));
    fireEvent.click(dialog.getByRole("button", { name: "显示数据表" }));
    expect(await dialog.findByRole("cell", { name: "42" })).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "还原图表" }));
    expect(await screen.findByText("华南")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "地区" }), { target: { value: "华东" } });
    await waitFor(() => expect(screen.queryByText("华南")).toBeNull());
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
