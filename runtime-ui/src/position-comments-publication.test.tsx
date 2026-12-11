import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, mock } from "bun:test";
import { createAnnotationClient } from "./annotation-client";
import { TooltipProvider } from "./components/ui/tooltip";
import { PositionComments } from "./position-comments";
import type { Config, Document, ToolCall } from "./types";

const globals = {
  location: window.location,
  sessionStorage: window.sessionStorage,
  ResizeObserver: class { observe() {} disconnect() {} },
  CSS: { escape: (value: string) => value },
};
const originalGlobals = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const scope = "publication:sample:page";
const storageKey = `charts-position-draft:${JSON.stringify([scope, "page", false])}`;
const legacyKey = `charts-position-draft:${JSON.stringify([window.location.pathname, "page", false])}`;
const page = document.createElement("div");
const target = document.createElement("div");
target.dataset.componentId = "new-component";
target.textContent = "New target";
page.getBoundingClientRect = () => new window.DOMRect(0, 0, 100, 100);
target.getBoundingClientRect = () => new window.DOMRect(0, 30, 50, 20);
page.append(target);

beforeEach(() => {
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { configurable: true, value });
  document.body.append(page);
});
afterEach(() => {
  cleanup();
  page.remove();
  window.sessionStorage.removeItem(storageKey);
  window.sessionStorage.removeItem(legacyKey);
  for (const [name, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const readerNote = {
  id: "feedback", componentId: "removed-component", text: "Reader feedback",
  origin: "reader", sourcePublicationVersion: "release-1", author: { name: "小林", verified: false },
  createdAt: "2020-01-02T00:00:00Z",
  anchor: { scope: "component", kind: "area", quote: "", rect: { x: 0, y: 0, width: 1, height: 1 } },
};
const authorNote = { id: "author", text: "Author note", origin: "author", createdAt: "2020-01-01T00:00:00Z" };

function pageDocument(published: boolean): Document {
  return {
    id: "page",
    revision: 7,
    ...(published ? { publicationVersion: "release-2", annotations: [authorNote] } : {}),
    manifest: { title: "Page", components: { "new-component": { title: "New target", kind: "table" } },
      filters: [], layout: {}, metrics: {}, datasets: {} },
    snapshot: { datasets: {} },
  };
}

function comments(document: Document, call: ToolCall) {
  return <TooltipProvider><PositionComments document={document} root={{ current: page }} active
    onActiveChange={() => {}} onActivityChange={() => {}} call={call} readOnly={false}
    author={{ name: "访客", verified: false }} filters={[]} scope={scope} onNotesChange={() => {}} /></TooltipProvider>;
}

async function compose(text: string) {
  fireEvent.keyDown(page, { key: "Enter" });
  const input = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "批注内容" });
  fireEvent.change(input, { target: { value: text } });
  return input;
}

async function submit() {
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "提交批注" });
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
}

// @wu-test type=integration | scope=PositionComments 发布批注 | protects=乱序新增回执遗漏完整列表、重标误用旧快照或覆盖新批注草稿
it("keeps the full list and unsent draft while moving a published reader note", async () => {
  let finishRead!: (value: Config) => void;
  const reading = new Promise<Config>((resolve) => { finishRead = resolve; });
  const appends: { note: Config; finish: (value: Config) => void }[] = [];
  let authoritativeList: Config[] | undefined;
  let reads = 0;
  const call = mock(async (name: string, args?: Config) => {
    if (name === "page_annotations") {
      return reads++ === 0 ? reading : { revision: 7, annotations: authoritativeList, independentSave: true };
    }
    if (args?.append) {
      const note = args.append;
      return new Promise<Config>((resolve) => { appends.push({ note, finish: resolve }); });
    }
    return { revision: 7, annotations: args?.annotations };
  });
  render(comments(pageDocument(true), call));
  expect(screen.getByRole("button", { name: "批注列表（1）" })).toBeTruthy();
  await compose("First submission");
  fireEvent.change(screen.getByRole("textbox", { name: "署名（可选）" }), { target: { value: "小张" } });
  await submit();
  await compose("Second submission");
  await submit();
  await compose("Keep this draft");
  expect(appends).toHaveLength(2);
  expect(appends[0].note.authorName).toBe("小张");
  const [first, second] = appends.map(({ note }) => note);
  const firstSaved = { ...first, origin: "reader", createdAt: "2020-01-03T00:00:00Z" };
  const secondSaved = { ...second, origin: "reader", createdAt: firstSaved.createdAt };
  authoritativeList = [authorNote, readerNote, secondSaved, firstSaved];
  await act(async () => {
    appends[0].finish({ revision: 7, annotation: firstSaved, annotations: authoritativeList });
  });
  await act(async () => {
    appends[1].finish({ revision: 7, annotation: secondSaved, annotations: [authorNote, secondSaved] });
  });
  await act(async () => {
    finishRead({ revision: 7, annotations: [authorNote], independentSave: true });
  });
  fireEvent.click(screen.getByRole("button", { name: "批注列表（4）" }));
  fireEvent.click(screen.getByRole("button", { name: /Reader feedback/ }));
  fireEvent.click(screen.getByRole("button", { name: "重新标记位置" }));
  fireEvent.keyDown(target, { key: "Enter" });
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "批注内容" }).value).toBe(readerNote.text);
  await submit();
  await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "批注内容" }).value).toBe("Keep this draft"));
  expect(reads).toBe(2);
  const management = call.mock.calls.find(([, args]) => args?.expectedAnnotations)?.[1];
  expect(management).toMatchObject({
    pageId: "page", expectedRevision: 7, expectedAnnotations: authoritativeList,
    annotations: [authorNote, { ...readerNote, componentId: "new-component",
      anchor: expect.objectContaining({ scope: "component", kind: "element", quote: "New target" }) },
    secondSaved, firstSaved],
  });
});

// @wu-test type=boundary | scope=PositionComments 作者端读者反馈 | protects=作者对同步回来的读者反馈发起修改或回复
it("keeps reader feedback readable in the author workspace without offering management", async () => {
  const withReply = { ...readerNote, replies: [{ id: "reply", text: "Existing reply" }] };
  const call = mock(async () => ({ revision: 7, annotations: [withReply, authorNote], independentSave: true }));
  render(comments(pageDocument(false), call));
  fireEvent.click(await screen.findByRole("button", { name: "批注列表（2）" }));
  fireEvent.click(screen.getByRole("button", { name: /Reader feedback/ }));
  expect(screen.getByText(/读者反馈 · 小林 · 发布 release-1/)).toBeTruthy();
  expect(screen.getByText("Existing reply")).toBeTruthy();
  expect(screen.queryByRole("toolbar", { name: "批注操作" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "回复" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "批注列表（2）" }));
  fireEvent.click(screen.getByRole("button", { name: /Author note/ }));
  expect(screen.getByRole("toolbar", { name: "批注操作" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "回复" })).toBeTruthy();
});

// @wu-test type=integration | scope=PositionComments 发布草稿键 | protects=发布 scope 接入后遗失旧 pathname 草稿
it("restores an old pathname draft and keeps it under the stable Page scope", async () => {
  const draft = { id: "draft", componentId: null, text: "Old draft",
    anchor: { scope: "page", kind: "area", quote: "", rect: { x: 0, y: 0, width: 1, height: 1 } } };
  window.sessionStorage.setItem(legacyKey, JSON.stringify({ draft, authorName: "旧署名" }));
  const call = mock(async () => ({ revision: 7, annotations: [], independentSave: true }));
  const mounted = render(comments(pageDocument(true), call));
  expect((await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "批注内容" })).value).toBe("Old draft");
  expect(window.sessionStorage.getItem(legacyKey)).toBeNull();
  expect(JSON.parse(window.sessionStorage.getItem(storageKey)!)).toMatchObject({ draft, authorName: "旧署名" });
  mounted.unmount();
  render(comments({ ...pageDocument(true), generation: "new-generation" }, call));
  expect((await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "批注内容" })).value).toBe("Old draft");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "署名（可选）" }).value).toBe("旧署名");
});

// @wu-test type=integration | scope=批注 HTTP 回执与重试 | protects=打开新版本后重试旧批注时更改其原始提交版本
it("retains the original revision on retry and reads the confirmed Page revision", async () => {
  const originalFetch = globalThis.fetch;
  const posts: Config[] = [];
  const annotation = { id: "same-note", text: "Retry this", authorName: "小张", view: { revision: 7 } };
  let pageRevision = 7;
  const call = createAnnotationClient({
    endpoint: "/api/published/pages/page/annotations", canRead: true, canAnnotate: true,
    canManageAnnotations: true, scope,
  }, () => pageRevision);
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    posts.push(JSON.parse(String(init?.body)));
    if (posts.length === 1) return Response.json({ message: "保存失败" }, { status: 503 });
    return Response.json({ revision: pageRevision, annotation: posts[1].append, annotations: [] });
  }) as typeof fetch;
  try {
    await expect(call("page_annotations_update", { pageId: "page", append: annotation })).rejects.toThrow("保存失败");
    pageRevision = 8;
    const receipt = await call("page_annotations_update", { pageId: "page", append: annotation });
    expect(posts).toEqual(Array(2).fill({ pageId: "page", revision: 7, authorName: "小张",
      append: { id: "same-note", text: "Retry this", view: { revision: 7 } } }));
    expect(receipt.revision).toBe(8);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
