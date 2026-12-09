import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, mock } from "bun:test";
import { TooltipProvider } from "./components/ui/tooltip";
import { PositionComments } from "./position-comments";
import { createAnnotationClient } from "./annotation-client";
import type { AnnotationAccess, Config, Document } from "./types";

afterEach(cleanup);

// @wu-test type=integration | scope=PositionComments 元素标识 | protects=元素改名或移动后旧引文失效导致标记消失
it("saves and follows a marked element when its text and position change", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class { observe() {} disconnect() {} } });
  const page = document.createElement("div");
  const heading = document.createElement("h1");
  heading.dataset.annotationKey = "page-title";
  heading.textContent = "Old heading";
  let top = 20;
  heading.getBoundingClientRect = () => new window.DOMRect(30, top, 80, 20);
  page.getBoundingClientRect = () => new window.DOMRect(0, 0, 300, 300);
  page.append(heading);
  document.body.append(page);
  try {
    const doc: Document = { id: "board", revision: 2,
      manifest: { title: "Board", components: {}, filters: [], layout: {}, metrics: {}, datasets: {} },
      snapshot: { datasets: {} } };
    let saved: Config | undefined;
    const call = mock(async (name: string, args?: Config) => {
      if (name === "dashboard_annotations_update") {
        saved = args?.append;
        return { revision: 2, annotation: saved };
      }
      return { revision: 2, annotations: saved ? [saved] : [], independentSave: true };
    });
    render(<TooltipProvider><PositionComments document={doc} root={{ current: page }} active onActiveChange={() => {}}
      onActivityChange={() => {}} call={call} readOnly={false} filters={[]} projectRoot="sample" onNotesChange={() => {}} /></TooltipProvider>);
    fireEvent.keyDown(heading, { key: "Enter" });
    fireEvent.change(await screen.findByRole("textbox", { name: "批注内容" }), { target: { value: "Review title" } });
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: "提交批注" });
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    const marker = await screen.findByRole("button", { name: /打开批注.*Review title/ });
    expect(saved?.anchor.target).toEqual({ type: "element", key: "page-title" });
    expect(marker.style.top).toBe("8px");
    top = 110;
    heading.textContent = "Renamed heading";
    await waitFor(() => expect(marker.style.top).toBe("98px"));
    await act(async () => {
      heading.remove();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(screen.queryByRole("button", { name: /打开批注.*Review title/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "批注列表（1）" }));
    expect(screen.getByRole("button", { name: /位置未记录或已失效.*Review title/ })).toBeTruthy();
  } finally {
    cleanup();
    page.remove();
    if (original) Object.defineProperty(globalThis, "ResizeObserver", original);
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
  }
});

// @wu-test type=integration | scope=PositionComments 旧批注定位 | protects=无引文且无坐标的旧批注使批注列表和正常标记停止渲染
it("keeps an unpositioned comment readable without hiding valid markers", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class { observe() {} disconnect() {} } });
  const page = document.createElement("div");
  document.body.append(page);
  page.getBoundingClientRect = () => new window.DOMRect(0, 0, 100, 100);
  try {
    const doc: Document = { id: "board", revision: 2, progressive: true,
      manifest: { title: "Board", components: {}, filters: [], layout: {}, metrics: {}, datasets: {} },
      snapshot: { datasets: {} } };
    const old = { id: "old", componentId: null, text: "Missing position", anchor: { scope: "page", kind: "element" } };
    const placed = { ...old, id: "valid", text: "With position",
      anchor: { scope: "page", kind: "area", rect: { x: 0, y: 0, width: 0.5, height: 0.5 } } };
    const call = mock(async () => ({ revision: 2, annotations: [old, placed], independentSave: true }));
    render(<TooltipProvider><PositionComments document={doc} root={{ current: page }} active onActiveChange={() => {}}
      onActivityChange={() => {}} call={call} readOnly={false} filters={[]} projectRoot="sample" onNotesChange={() => {}} /></TooltipProvider>);
    await screen.findByRole("button", { name: /打开批注.*With position/ });
    expect(screen.queryByRole("button", { name: /打开批注.*Missing position/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "批注列表（2）" }));
    expect(screen.getByRole("button", { name: /Missing position/ })).toBeTruthy();
  } finally {
    cleanup();
    page.remove();
    if (original) Object.defineProperty(globalThis, "ResizeObserver", original);
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
  }
});

// @wu-test type=integration | scope=PositionComments | protects=保存时重复读取批注或调用整页修改
it("uses the loaded revision and sends one request when resolving a comment", async () => {
  const note = { id: "note", componentId: null, text: "Review sample", createdAt: "2026-11-25" };
  const doc: Document = { id: "board", revision: 2, progressive: true,
    manifest: { title: "Board", components: {}, filters: [], layout: {}, metrics: {}, datasets: {} },
    snapshot: { datasets: {} } };
  const call = mock(async (name: string, args?: Config) => {
    if (name === "dashboard_annotations") return { revision: 3, annotations: [note], independentSave: true };
    if (name === "dashboard_annotations_update") return { revision: 3, annotations: args?.annotations };
    throw Error(`Unexpected call ${name}`);
  });
  const changed = mock(() => {});
  render(<TooltipProvider><PositionComments document={doc} root={{ current: null }} active onActiveChange={() => {}}
    onActivityChange={() => {}} call={call} readOnly={false} filters={[]} projectRoot="sample" onNotesChange={changed} /></TooltipProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "批注列表（1）" }));
  fireEvent.click(await screen.findByRole("button", { name: /Review sample/ }));
  fireEvent.click(await screen.findByRole("button", { name: "标记已解决" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(call.mock.calls).toEqual([
    ["dashboard_annotations", { dashboardId: "board", includeTargets: false }],
    ["dashboard_annotations_update", { dashboardId: "board", expectedRevision: 3, expectedAnnotations: [note],
      annotations: [{ ...note, status: "resolved" }] }],
  ]);
});

// @wu-test type=integration | scope=PositionComments 提交批注 | protects=慢读取和第一条保存阻塞第二条，或失败重试丢失批注
it("starts successive appends before the list or the first save finishes and preserves retries", async () => {
  const globals = ["sessionStorage", "ResizeObserver", "Element"] as const;
  const originals = globals.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  const key = 'charts-position-draft:["sample","board",false]';
  const draft = { id: "new-note", componentId: null, text: "Keep my draft",
    anchor: { scope: "page", kind: "area", quote: "", rect: { x: 0, y: 0, width: 0.5, height: 0.5 } } };
  const page = document.createElement("div");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: window.sessionStorage });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class { observe() {} disconnect() {} } });
  Object.defineProperty(globalThis, "Element", { configurable: true, value: window.Element });
  window.sessionStorage.setItem(key, JSON.stringify({ draft, replies: {} }));
  try {
    const doc: Document = { id: "board", revision: 2, progressive: true,
      manifest: { title: "Board", components: {}, filters: [], layout: {}, metrics: {}, datasets: {}, annotations: [] },
      snapshot: { datasets: {} } };
    let finishRead!: (result: Config) => void;
    let rejectFirst!: (reason: Error) => void;
    let finishSecond!: (result: Config) => void;
    const reading = new Promise<Config>((resolve) => { finishRead = resolve; });
    const first = new Promise<Config>((_, reject) => { rejectFirst = reject; });
    const second = new Promise<Config>((resolve) => { finishSecond = resolve; });
    let saves = 0;
    const call = mock(async (name: string, args?: Config) => {
      if (name === "dashboard_annotations") return reading;
      if (name === "dashboard_annotations_update") {
        saves++;
        if (saves === 1) return first;
        if (saves === 2) return second;
        return { revision: 3, annotation: args?.append };
      }
      throw Error(`Unexpected call ${name}`);
    });
    document.body.append(page);
    page.getBoundingClientRect = () => new window.DOMRect(0, 0, 100, 100);
    render(<TooltipProvider><PositionComments document={doc} root={{ current: page }} active onActiveChange={() => {}}
      onActivityChange={() => {}} call={call} readOnly={false} filters={[]} projectRoot="sample" onNotesChange={() => {}} /></TooltipProvider>);
    const submit = await screen.findByRole("button", { name: "提交批注" }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("正在保存 1 条批注…")).toBeTruthy();
    expect(call.mock.calls.map(([name]) => name)).toEqual(["dashboard_annotations", "dashboard_annotations_update"]);
    const firstArgs = call.mock.calls[1][1];
    expect(firstArgs).toEqual({ dashboardId: "board", append: expect.objectContaining({ id: draft.id, text: draft.text }) });
    expect(JSON.parse(window.sessionStorage.getItem(key) || "{}").submissions[0].text).toBe(draft.text);
    fireEvent.keyDown(page, { key: "Enter" });
    fireEvent.change(await screen.findByRole("textbox", { name: "批注内容" }), { target: { value: "Second annotation" } });
    const submitSecond = screen.getByRole("button", { name: "提交批注" }) as HTMLButtonElement;
    await waitFor(() => expect(submitSecond.disabled).toBe(false));
    fireEvent.click(submitSecond);
    const secondNote = call.mock.calls[2][1]?.append;
    expect(secondNote.text).toBe("Second annotation");
    expect(secondNote.id).not.toBe(draft.id);
    await act(async () => {
      finishSecond({ revision: 3, annotation: secondNote });
      finishRead({ revision: 3, annotations: [], independentSave: true });
      rejectFirst(Error("Network unavailable"));
    });
    expect(screen.getByRole("button", { name: "批注列表（1）" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试未保存的批注" }));
    expect(call.mock.calls[3][1]).toEqual(firstArgs);
    await screen.findByRole("button", { name: "批注列表（2）" });
  } finally {
    cleanup();
    page.remove();
    window.sessionStorage.removeItem(key);
    globals.forEach((name, index) => {
      const descriptor = originals[index];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
});

describe("annotation transport", () => {
  const originalFetch = globalThis.fetch;
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation);
    else Reflect.deleteProperty(globalThis, "location");
  });
  const access: AnnotationAccess = { endpoint: "/s/first/api/annotations", canRead: true,
    canAnnotate: true, canManageAnnotations: false, scope: "share:first" };
  function setLocation() {
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://charts.example/s/first/") });
  }

  // @wu-test type=integration | scope=批注HTTP传输 | protects=批注误走MCP或整页更新、网络失败被当作成功、重试丢失原ID和版本
  it("pins an append to the displayed version and retries its original identity after failure", async () => {
    setLocation();
    let attempts = 0;
    const fetchMock = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return ++attempts === 1
        ? Response.json({ error: { message: "存储暂不可用" } }, { status: 503 })
        : Response.json({ annotation: { ...body.append, author: { name: body.authorName, verified: false } }, revision: 4 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const call = createAnnotationClient(access, () => 4);
    const note = { id: "stable-note", text: "保留此处", authorName: "小林", view: { revision: 4 } };
    await expect(call("dashboard_annotations_update", { dashboardId: "board", append: note })).rejects.toThrow("存储暂不可用");
    const saved = await call("dashboard_annotations_update", { dashboardId: "board", append: note });
    expect(saved.annotation.id).toBe("stable-note");
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(Array(2).fill("https://charts.example/s/first/api/annotations"));
    expect(fetchMock.mock.calls[0][1]?.body).toBe(fetchMock.mock.calls[1][1]?.body);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      dashboardId: "board", revision: 4, authorName: "小林",
      append: { id: "stable-note", text: "保留此处", view: { revision: 4 } },
    });
    expect(note.authorName).toBe("小林");
  });

  // @wu-test type=boundary | scope=批注客户端权限 | protects=仅查看链接发起写入、读者替换其他批注、内容工具误用批注服务
  it("does not dispatch content writes or annotation management from a reader capability", async () => {
    setLocation();
    const fetchMock = mock(async () => Response.json({}));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const reader = createAnnotationClient({ ...access, canAnnotate: false }, () => 4);
    await expect(reader("dashboard_annotations_update", { dashboardId: "board", append: {} })).rejects.toThrow("权限");
    const commenter = createAnnotationClient(access, () => 4);
    await expect(commenter("dashboard_annotations_update", { dashboardId: "board", annotations: [] })).rejects.toThrow("仅允许新增");
    await expect(commenter("dashboard_patch", { dashboardId: "board" })).rejects.toThrow("仅支持批注");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // @wu-test type=boundary | scope=批注HTTP地址 | protects=分享文档诱导浏览器将作者token发送到外站
  it("reads only the configured same-origin scope and never forwards author credentials elsewhere", async () => {
    setLocation();
    const fetchMock = mock(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ revision: 4, annotations: [], canAnnotate: true }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const headers = () => ({ Authorization: "Bearer workspace-token" });
    const foreign = createAnnotationClient({ ...access, endpoint: "https://untrusted.example/annotations" }, () => 4, headers);
    await expect(foreign("dashboard_annotations", { dashboardId: "board" })).rejects.toThrow("同源");
    expect(fetchMock).not.toHaveBeenCalled();
    const local = createAnnotationClient({ ...access, endpoint: "/api/annotations/{dashboardId}" }, () => 4, headers);
    await local("dashboard_annotations", { dashboardId: "board" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://charts.example/api/annotations/board?dashboardId=board&revision=4");
    expect(init).toMatchObject({ cache: "no-store", credentials: "same-origin", headers: { Authorization: "Bearer workspace-token" } });
  });
});
