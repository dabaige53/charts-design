import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUp, Check, CheckCircle2, ChevronRight, MapPin, MessageSquareText,
  MousePointer2, Pencil, RotateCcw, ScanLine, Trash2, X,
} from "lucide-react";
import { Button } from "./ui";
import { Textarea } from "./components/ui/textarea";
import { Input } from "./components/ui/input";
import { Field, FieldLabel } from "./components/ui/field";
import { Tooltip, TooltipContent, TooltipTrigger } from "./components/ui/tooltip";
import { chartAnnotationRendered, locateChartPoint, pickChartPoint, type ChartPointTarget } from "./chart-annotation";
import type { AnnotationAccess, Config, Document, Filter, ToolCall } from "./types";

type Rect = { x: number; y: number; width: number; height: number };
type ElementTarget = { type: "element"; key: string };
type Selection = {
  componentId: string | null;
  anchor: {
    scope: "component" | "text" | "page";
    kind: "element" | "area";
    quote: string;
    rect: Rect;
    occurrence?: number;
    target?: ElementTarget | ChartPointTarget;
  };
};
type Draft = Selection & { id: string; text: string; editing?: string; original?: Config };
type NotesSnapshot = { revision: number; annotations: Config[]; independentSave: boolean; needsRefresh?: boolean };
type Submission = Omit<Draft, "editing" | "original"> & { createdAt: string; authorName?: string; view: { revision: number; filters: Filter[] } };
const clamp = (value: number) => Math.max(0, Math.min(1, value));

function withConcurrentAppends(incoming: Config[], previous: Config[], current: Config[]) {
  if (previous === current) return incoming;
  const knownIds = new Set([...previous, ...incoming].map((note) => note.id));
  const additions = current.filter((note) => !knownIds.has(note.id));
  return additions.length ? [...incoming, ...additions] : incoming;
}

function commentId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function CommentAction({ label, children, disabled, destructive = false, onClick }: {
  label: string;
  children: ReactNode;
  disabled: boolean;
  destructive?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label}
          disabled={disabled} onClick={onClick}
          className={`size-9 rounded-md text-muted-foreground max-sm:size-11 ${
            destructive ? "hover:bg-destructive/10 hover:text-destructive" : "hover:text-foreground"
          }`}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent data-annotation-ui side="bottom" sideOffset={6} className="z-[11020]">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function textTargets(root: Element, quote: string) {
  return [root, ...root.querySelectorAll("*")].filter((element) =>
    !element.closest("[data-annotation-ui]") &&
    !["SCRIPT", "STYLE", "SVG", "CANVAS"].includes(element.tagName) &&
    element.textContent?.trim() === quote &&
    ![...element.children].some((child) => child.textContent?.trim() === quote),
  );
}

const elementMarker = "[data-annotation-key]";

function markedElement(scope: HTMLElement, key: string) {
  const component = scope.closest("[data-component-id]");
  const matches = [...scope.querySelectorAll(elementMarker)].filter((element) =>
    element.getAttribute("data-annotation-key") === key && element.closest("[data-component-id]") === component);
  return matches.length === 1 ? matches[0] : null;
}

function selected(root: HTMLElement, target: Element, area?: Rect, pointer?: { x: number; y: number }): Selection | null {
  const component = target.closest<HTMLElement>("[data-component-id]");
  const scope = component && root.contains(component) ? component : root;
  const bounds = scope.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return null;
  const point = !area && pointer ? pickChartPoint(target, pointer.x, pointer.y) : null;
  const marked = !area && !point ? target.closest(elementMarker) : null;
  const key = marked?.getAttribute("data-annotation-key");
  const element = key && key.length <= 1000 && markedElement(scope, key) === marked ? marked : null;
  const box = area || point?.rect || (element || target).getBoundingClientRect();
  const left = Math.max(bounds.left, box.x), top = Math.max(bounds.top, box.y);
  const right = Math.min(bounds.right, box.x + box.width), bottom = Math.min(bounds.bottom, box.y + box.height);
  if (right <= left || bottom <= top) return null;
  const text = (target.textContent || "").trim();
  const quote = !area && text.length <= 1000 ? text : "";
  const matches = quote ? textTargets(scope, quote) : [];
  return {
    componentId: component?.dataset.componentId || null,
    anchor: {
      scope: component ? "component" : quote ? "text" : "page",
      kind: area ? "area" : "element",
      quote,
      occurrence: Math.max(0, matches.findIndex((element) => element === target || target.contains(element))),
      ...(point ? { target: point.target } : element && key ? { target: { type: "element", key } } : {}),
      rect: {
        x: clamp((left - bounds.left) / bounds.width),
        y: clamp((top - bounds.top) / bounds.height),
        width: clamp((right - left) / bounds.width),
        height: clamp((bottom - top) / bounds.height),
      },
    },
  };
}

function componentScope(root: HTMLElement, componentId: string | null) {
  return componentId ? root.querySelector<HTMLElement>(`[data-component-id="${CSS.escape(componentId)}"]`) : root;
}

function locate(root: HTMLElement, value: Selection): Rect | null {
  const anchor = value.anchor;
  if (!anchor) return null;
  const scope = componentScope(root, value.componentId);
  if (!scope) return null;
  if (anchor.target?.type === "element") {
    const box = markedElement(scope, anchor.target.key)?.getBoundingClientRect();
    return box && (box.width || box.height) ? box : null;
  }
  if (anchor.target?.type === "chart-point") {
    const chart = scope.querySelector<HTMLElement>("[data-annotation-chart]");
    return chart ? locateChartPoint(chart, anchor.target) : null;
  }
  if (anchor.kind === "element" && anchor.quote) {
    const element = textTargets(scope, anchor.quote)[anchor.occurrence || 0];
    if (!element) return null;
    const box = element.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  }
  const rect = anchor.rect;
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return null;
  const box = scope.getBoundingClientRect();
  return { x: box.x + box.width * rect.x, y: box.y + box.height * rect.y,
    width: box.width * rect.width, height: box.height * rect.height };
}

type PositionCommentsProps = {
  document: Document;
  root: RefObject<HTMLDivElement | null>;
  active: boolean;
  onActiveChange: (value: boolean) => void;
  onActivityChange: (value: boolean) => void;
  call: ToolCall;
  readOnly: boolean;
  canManage?: boolean;
  author?: AnnotationAccess["author"];
  scope?: string;
  initiallyListOpen?: boolean;
  onCapabilitiesChange?: (access: Partial<AnnotationAccess>) => void;
  filters: Filter[];
  projectRoot?: string | null;
  onNotesChange: (notes: Config[]) => void;
};

function draftStorageKey(scope: string, pageId: string, readOnly = false) {
  return `charts-position-draft:${JSON.stringify([scope, pageId, readOnly])}`;
}

export function PositionComments(props: PositionCommentsProps) {
  const { document: doc, scope, projectRoot } = props;
  // Keep the existing writable draft key when access temporarily becomes read-only.
  const key = draftStorageKey(scope || projectRoot || window.location.pathname, doc.id);
  return <PageComments key={key} {...props} storageKey={key} />;
}

function PageComments({
  document: doc, root, active, onActiveChange, onActivityChange, call, readOnly, storageKey,
  filters, projectRoot, onNotesChange, canManage = !readOnly, author, scope, initiallyListOpen = false, onCapabilitiesChange,
}: PositionCommentsProps & { storageKey: string }) {
  const published = typeof doc.publicationVersion === "string";
  const initialNotes: Config[] | undefined = doc.manifest.annotations ?? doc.annotations;
  const [notes, setNotes] = useState<Config[]>(initialNotes ?? []);
  const [newDraft, setNewDraft] = useState<Draft | null>(null);
  const [editDraft, setEditDraft] = useState<Draft | null>(null);
  const [reanchor, setReanchor] = useState<Config | null>(null);
  const [listOpen, setListOpen] = useState(initiallyListOpen), [openId, setOpenId] = useState<string | null>(null);
  const [authorName, setAuthorName] = useState("");
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [submissions, setSubmissions] = useState<{ note: Submission; error?: string }[]>([]);
  const [hover, setHover] = useState<Rect | null>(null), [dragRect, setDragRect] = useState<Rect | null>(null);
  const [positions, setPositions] = useState<Record<string, Rect>>({});
  const [screen, setScreen] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [status, setStatus] = useState("open");
  const [hydrated, setHydrated] = useState(false);
  const legacyStorageKey = useRef<string | null>(null);
  const canEdit = (note: Config | undefined) =>
    canManage && !readOnly && !!note && (published || note.origin !== "reader");
  const editingNote = editDraft && (notes.find((note) => note.id === editDraft.editing) ?? editDraft.original);
  const draft = reanchor ? null : editingNote && canEdit(editingNote) ? editDraft : newDraft;
  const setDraft = (next: Draft | null) => {
    if ((next ?? draft)?.editing) setEditDraft(next);
    else setNewDraft(next);
  };
  const draftRef = useRef(draft), busyRef = useRef(false);
  const editDraftRef = useRef(editDraft);
  const input = useRef<HTMLTextAreaElement>(null);
  const replyIds = useRef<Record<string, { text: string; id: string }>>({});
  const loadedNotes = useRef<NotesSnapshot | null>((doc.progressive || published) && initialNotes
    ? { revision: doc.revision, annotations: initialNotes, independentSave: true } : null);
  const notesRef = useRef(notes);
  const loadingNotes = useRef<Promise<NotesSnapshot | null> | null>(null);
  const pendingAppends = useRef(new Map<string, Promise<void>>());
  const noteRequest = useRef(0);
  const wasReadOnly = useRef(readOnly);
  const nextReply = notes.find((note) => replies[note.id] && canEdit(note));
  const reply = openId ? replies[openId] || "" : "";
  const setReply = (text: string) => {
    if (!openId) return;
    setReplies((previous) => {
      const next = { ...previous };
      if (text) next[openId] = text;
      else delete next[openId];
      return next;
    });
  };
  const picking = active && !readOnly && !openId && !listOpen && !savingDraft;
  const interacting = active || busy;
  const failed = submissions.find((entry) => entry.error);
  const pendingCount = submissions.filter((entry) => !entry.error).length;
  draftRef.current = draft;
  editDraftRef.current = editDraft;

  const readSnapshot = useCallback(async (): Promise<NotesSnapshot & { capabilities: Partial<AnnotationAccess> }> => {
    const value = await call("page_annotations", { pageId: doc.id, includeTargets: false });
    if (value.ok === false || !Array.isArray(value.annotations))
      throw Error(value.error?.message || "批注服务未返回可用的列表，请重新打开批注");
    const capabilities: Partial<AnnotationAccess> = {};
    if (typeof value.canAnnotate === "boolean") capabilities.canAnnotate = value.canAnnotate;
    if (typeof value.canManageAnnotations === "boolean") capabilities.canManageAnnotations = value.canManageAnnotations;
    if (value.author) capabilities.author = value.author;
    return { revision: value.revision ?? doc.revision, annotations: value.annotations,
      independentSave: value.independentSave === true, capabilities };
  }, [call, doc.id, doc.revision]);

  useEffect(() => {
    if (!active) return;
    let live = true;
    const load = () => {
      if (document.visibilityState !== "visible" || busyRef.current) return;
      const request = ++noteRequest.current;
      const previous = notesRef.current;
      loadingNotes.current = readSnapshot().then(({ capabilities, ...value }) => {
        if (live && request === noteRequest.current) {
          const annotations = withConcurrentAppends(value.annotations, previous, notesRef.current);
          const snapshot = {
            ...value, annotations, needsRefresh: annotations !== value.annotations,
          };
          loadedNotes.current = snapshot;
          notesRef.current = snapshot.annotations;
          setNotes(snapshot.annotations);
          if (Object.keys(capabilities).length) onCapabilitiesChange?.(capabilities);
          return snapshot;
        }
        return null;
      }).catch((failure) => {
        if (live && request === noteRequest.current && !busyRef.current) setError(String(failure));
        return null;
      });
    };
    load();
    document.addEventListener("visibilitychange", load);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", load);
    };
  }, [readSnapshot, active, onCapabilitiesChange]);

  useEffect(() => {
    try {
      const pathname = window.location.pathname;
      const legacyScope = scope || projectRoot || pathname;
      let saved = sessionStorage.getItem(storageKey);
      if (!saved) {
        const legacyKeys = [draftStorageKey(legacyScope, doc.id, true)];
        if (published && legacyScope !== pathname)
          legacyKeys.push(draftStorageKey(pathname, doc.id), draftStorageKey(pathname, doc.id, true));
        for (const key of legacyKeys) {
          saved = sessionStorage.getItem(key);
          if (saved) {
            legacyStorageKey.current = key;
            break;
          }
        }
      }
      if (saved) {
        const value = JSON.parse(saved);
        for (const candidate of [value.draft, value.editDraft]) {
          if (!candidate) continue;
          const rect = candidate.anchor?.rect;
          if (typeof candidate.id !== "string" || typeof candidate.text !== "string" ||
            !(candidate.componentId === null || typeof candidate.componentId === "string") ||
            typeof candidate.anchor?.quote !== "string" ||
            !["component", "page", "text"].includes(candidate.anchor?.scope) ||
            !["element", "area"].includes(candidate.anchor?.kind) ||
            !rect || !["x", "y", "width", "height"].every((name) =>
              Number.isFinite(rect[name]) && rect[name] >= 0 && rect[name] <= 1))
            throw Error("批注草稿格式已变化");
          if (candidate.editing) setEditDraft(candidate);
          else setNewDraft(candidate);
        }
        if (typeof value.authorName === "string") setAuthorName(value.authorName);
        if (value.replies && typeof value.replies === "object" && !Array.isArray(value.replies) &&
          Object.values(value.replies).every((text) => typeof text === "string"))
          setReplies(value.replies);
        if (Array.isArray(value.submissions)) {
          setSubmissions(value.submissions.map((note: Submission) => ({ note, error: "请重试上次提交" })));
        }
      }
    } catch {
      setError("无法读取批注草稿；输入内容将只保留在当前页面。");
    }
    setHydrated(true);
  }, [storageKey, scope, projectRoot, doc.id, published]);
  useEffect(() => {
    if (!hydrated) return;
    try {
      if (newDraft || editDraft || Object.keys(replies).length || submissions.length) {
        sessionStorage.setItem(storageKey, JSON.stringify({
          draft: newDraft, editDraft, replies, authorName, submissions: submissions.map(({ note }) => note),
        }));
        if (legacyStorageKey.current) {
          sessionStorage.removeItem(legacyStorageKey.current);
          legacyStorageKey.current = null;
        }
      } else sessionStorage.removeItem(storageKey);
    } catch {
      setError("无法保存本地草稿，请在离开页面前提交批注。");
    }
  }, [newDraft, editDraft, replies, authorName, submissions, storageKey, hydrated]);
  useEffect(() => {
    onActivityChange(interacting);
    return () => onActivityChange(false);
  }, [interacting, onActivityChange]);
  useEffect(() => {
    if (active && readOnly) setListOpen(true);
    else if (active && wasReadOnly.current && !initiallyListOpen) setListOpen(false);
    wasReadOnly.current = readOnly;
    if (!active) {
      setOpenId(null);
      setListOpen(false);
      setHover(null);
      setDragRect(null);
      setReanchor(null);
    }
  }, [active, readOnly, initiallyListOpen]);
  useEffect(() => {
    if (picking && draft) input.current?.focus({ preventScroll: true });
  }, [picking, draft?.id, draft?.anchor]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || busyRef.current) return;
      if (event.key === "Escape" && active) {
        event.preventDefault();
        onActiveChange(false);
        return;
      }
      if (busyRef.current || event.code !== "KeyC" || event.repeat || event.metaKey || event.ctrlKey || event.altKey ||
        !(event.target instanceof Element) ||
        event.target.closest("input, textarea, select, [contenteditable], [role=dialog], [role=combobox], [data-annotation-ui]")) return;
      event.preventDefault();
      onActiveChange(!active);
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [active, onActiveChange]);

  useEffect(() => {
    const page = root.current;
    if (!page || !active) return;
    let frame = 0;
    const measure = () => {
      const next: Record<string, Rect> = {};
      for (const note of notes) {
        if (!note.anchor) continue;
        const rect = locate(page, note as Selection);
        if (rect) next[note.id] = rect;
      }
      if (draft) {
        const rect = locate(page, draft);
        if (rect) next.draft = rect;
      }
      setPositions(next);
      setScreen({ width: window.innerWidth, height: window.innerHeight });
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const resize = new ResizeObserver(schedule), mutation = new MutationObserver(schedule);
    resize.observe(page);
    page.querySelectorAll("[data-component-id]").forEach((element) => resize.observe(element));
    mutation.observe(page, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["style", "data-annotation-key"] });
    page.addEventListener(chartAnnotationRendered, schedule);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame); resize.disconnect(); mutation.disconnect();
      page.removeEventListener(chartAnnotationRendered, schedule);
      window.removeEventListener("scroll", schedule, true); window.removeEventListener("resize", schedule);
    };
  }, [active, notes, draft, root]);

  useEffect(() => {
    const page = root.current;
    if (!page || !picking) return;
    const previousTouchAction = page.style.touchAction;
    page.style.touchAction = "none";
    page.setAttribute("data-annotation-picking", "");
    let drag: { x: number; y: number; target: Element; moved: boolean } | null = null;
    const ignore = (element: Element) => !!element.closest("[data-annotation-ui]");
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || busyRef.current || !(event.target instanceof Element) || ignore(event.target)) return;
      event.preventDefault(); event.stopPropagation();
      drag = { x: event.clientX, y: event.clientY, target: event.target, moved: false };
    };
    const move = (event: PointerEvent) => {
      if (drag) {
        drag.moved ||= Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 6;
        if (drag.moved) setDragRect({ x: Math.min(drag.x, event.clientX), y: Math.min(drag.y, event.clientY),
          width: Math.abs(event.clientX - drag.x), height: Math.abs(event.clientY - drag.y) });
      } else if (event.target instanceof Element && page.contains(event.target) && !ignore(event.target)) {
        const box = event.target.getBoundingClientRect();
        setHover({ x: box.x, y: box.y, width: box.width, height: box.height });
      } else setHover(null);
    };
    const choose = (target: Element, area?: Rect, pointer?: { x: number; y: number }) => {
      const selection = selected(page, target, area, pointer);
      if (!selection) return;
      const previous = draftRef.current;
      const existing = reanchor || previous?.original;
      if (existing) {
        const editing = editDraftRef.current?.editing === existing.id ? editDraftRef.current : null;
        setEditDraft({ ...selection, id: existing.id, editing: existing.id,
          text: editing?.text ?? existing.text, original: existing });
      } else {
        setNewDraft({ ...selection, id: previous?.id || `note-${commentId()}`, text: previous?.text ?? "" });
      }
      setReanchor(null);
      setListOpen(false); setOpenId(null); setError(""); setHover(null);
    };
    const up = (event: PointerEvent) => {
      if (!drag) return;
      const current = drag;
      drag = null;
      event.preventDefault(); event.stopPropagation();
      if (current.moved) {
        const area = { x: Math.min(current.x, event.clientX), y: Math.min(current.y, event.clientY),
          width: Math.abs(current.x - event.clientX), height: Math.abs(current.y - event.clientY) };
        const end = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-component-id]");
        const start = current.target.closest("[data-component-id]");
        choose(start && start === end ? current.target : page, area);
      } else choose(current.target, undefined, current);
      setDragRect(null);
    };
    const cancel = () => { drag = null; setDragRect(null); };
    const click = (event: Event) => {
      if (event.target instanceof Element && !ignore(event.target)) {
        event.preventDefault(); event.stopPropagation();
      }
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Enter" && event.target instanceof Element && page.contains(event.target) && !ignore(event.target)) {
        event.preventDefault(); event.stopPropagation(); choose(event.target);
      }
    };
    page.addEventListener("pointerdown", down, true);
    page.addEventListener("click", click, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", keyboard, true);
    return () => {
      page.removeEventListener("pointerdown", down, true); page.removeEventListener("click", click, true);
      window.removeEventListener("pointermove", move, true); window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel); window.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("blur", cancel);
      page.style.touchAction = previousTouchAction;
      page.removeAttribute("data-annotation-picking");
    };
  }, [picking, reanchor, root]);

  const write = async (change: (current: Config[]) => Config[], noteId?: string) => {
    if (!canManage || readOnly || busyRef.current) return false;
    busyRef.current = true; setBusy(true); setError("");
    try {
      if (pendingAppends.current.size) await Promise.all(pendingAppends.current.values());
      if (!loadedNotes.current) await loadingNotes.current;
      let latest = loadedNotes.current;
      if (!latest) throw Error("无法读取批注，请重新打开批注后再试。草稿已保留。");
      noteRequest.current++;
      if (latest.needsRefresh) {
        // The merged list keeps parallel appends visible. The replacement API compares
        // array order, so only send the list returned by a read after those appends.
        const { capabilities, ...snapshot } = await readSnapshot();
        latest = snapshot;
        loadedNotes.current = snapshot;
        notesRef.current = snapshot.annotations;
        setNotes(snapshot.annotations);
        if (Object.keys(capabilities).length) onCapabilitiesChange?.(capabilities);
        if (capabilities.canManageAnnotations === false || capabilities.canAnnotate === false)
          throw Error("此链接的批注管理权限已变更。当前输入已保留。");
      }
      if (doc.progressive && latest.independentSave !== true)
        throw Error("批注服务需要重启 MCP 后更新；当前输入已保留。");
      if (noteId && !canEdit(latest.annotations.find((note) => note.id === noteId)))
        throw Error("这条批注已删除或无法修改。当前输入已保留。");
      const value = change(latest.annotations);
      const target = { pageId: doc.id, expectedRevision: latest.revision };
      const result = await call("page_annotations_update", { ...target, expectedAnnotations: latest.annotations, annotations: value });
      if (result.ok === false || !Array.isArray(result.annotations))
        throw Object.assign(Error(result.error?.message || "批注保存失败"), { code: result.error?.code });
      const saved: Config[] = result.annotations;
      loadedNotes.current = { ...latest, annotations: saved, revision: result.revision ?? latest.revision };
      notesRef.current = saved;
      setNotes(saved); onNotesChange(saved);
      return true;
    } catch (failure) {
      const code = failure instanceof Error && 'code' in failure ? failure.code : undefined;
      setError(code === 'ANNOTATION_CONFLICT' || code === 'REVISION_CONFLICT'
        ? "页面或批注已更新，请重新打开批注。当前输入已保留。"
        : failure instanceof Error ? failure.message : String(failure));
      return false;
    } finally { busyRef.current = false; setBusy(false); }
  };
  const append = (note: Submission) => {
    if (readOnly || busyRef.current || pendingAppends.current.has(note.id)) return;
    const previous = notesRef.current;
    setSubmissions((entries) => [...entries.filter((entry) => entry.note.id !== note.id), { note }]);
    const pending = (async () => {
      try {
        const result = await call("page_annotations_update", { pageId: doc.id, append: note });
        if (result.ok === false || !result.annotation) throw Error(result.error?.message || "批注保存失败");
        const current = notesRef.current;
        const hasFullList = Array.isArray(result.annotations);
        const returned: Config[] = hasFullList
          ? result.annotations : current.filter((item) => item.id !== note.id);
        const incoming = returned.some((item) => item.id === note.id) ? returned : [...returned, result.annotation];
        const saved = withConcurrentAppends(incoming, previous, current);
        loadedNotes.current = { independentSave: true, annotations: saved, needsRefresh: !hasFullList || saved !== returned,
          revision: Math.max(result.revision ?? doc.revision, loadedNotes.current?.revision ?? 0) };
        notesRef.current = saved;
        setNotes(saved); onNotesChange(saved);
        setSubmissions((entries) => entries.filter((entry) => entry.note.id !== note.id));
      } catch (failure) {
        setSubmissions((entries) => entries.map((entry) => entry.note.id === note.id
          ? { note, error: failure instanceof Error ? failure.message : String(failure) } : entry));
      }
    })().finally(() => pendingAppends.current.delete(note.id));
    pendingAppends.current.set(note.id, pending);
    return pending;
  };
  const submit = async () => {
    if (readOnly || busyRef.current || !draft || draftRef.current !== draft || !draft.text.trim() || !positions.draft) return;
    if (!draft.editing && (scope || projectRoot || published || doc.progressive || loadedNotes.current?.independentSave)) {
      draftRef.current = null;
      setNewDraft(null); setError("");
      await append({ ...draft, text: draft.text.trim(), createdAt: new Date().toISOString(),
        ...(author?.verified === false ? { authorName: authorName.trim() } : {}),
        view: { revision: doc.revision, filters } });
      return;
    }
    setSavingDraft(true);
    const saved = await write((current) => {
      if (draft.editing) {
        const existing = current.find((note) => note.id === draft.editing);
        if (existing && existing.text === draft.text.trim() && existing.componentId === draft.componentId &&
          JSON.stringify(existing.anchor) === JSON.stringify(draft.anchor)) return current;
        if (JSON.stringify(existing) !== JSON.stringify(draft.original))
          throw Error("这条批注已更新，请从列表重新打开；当前输入已保留。");
        return current.map((note) => note.id === draft.editing
          ? { ...note, text: draft.text.trim(), componentId: draft.componentId, anchor: draft.anchor } : note);
      }
      const existing = current.find((note) => note.id === draft.id);
      if (existing) {
        if (existing.text === draft.text.trim() && existing.componentId === draft.componentId &&
          JSON.stringify(existing.anchor) === JSON.stringify(draft.anchor)) return current;
        throw Error("这条批注已更新；输入内容已保留，请从列表重新打开。");
      }
      return [...current, { id: draft.id, componentId: draft.componentId, anchor: draft.anchor,
        text: draft.text.trim(), createdAt: new Date().toISOString(),
        view: { revision: doc.revision, filters } }];
    }, draft.editing);
    if (saved) { setDraft(null); setError(""); }
    setSavingDraft(false);
  };
  const current = notes.find((note) => note.id === openId);
  const canManageCurrent = canEdit(current);
  const submitReply = async () => {
    if (!current || !canManageCurrent || !reply.trim()) return;
    if (replyIds.current[current.id]?.text !== reply.trim())
      replyIds.current[current.id] = { text: reply.trim(), id: commentId() };
    const response = replyIds.current[current.id];
    const saved = await write((items) => {
      if (!items.some((note) => note.id === current.id))
        throw Error("批注已被删除；当前回复已保留。");
      return items.map((note) => {
        if (note.id !== current.id) return note;
        if ((note.replies || []).some((item: Config) => item.id === response.id)) return note;
        if (note.status === "resolved") throw Error("批注已解决，请先重新打开再回复。");
        return { ...note, replies: [...(note.replies || []), {
          id: response.id, text: response.text, createdAt: new Date().toISOString(),
        }] };
      });
    }, current.id);
    if (saved) setReply("");
  };
  const selectedRect = (picking ? dragRect || positions.draft || hover : null) ||
    (openId ? positions[openId] : null);
  const anchor = (picking ? positions.draft : null) || (openId ? positions[openId] : null);
  const width = Math.min(340, screen.width - 24);
  const maxPanelHeight = Math.min(560, screen.height - 96);
  const panelStyle = screen.width < 640
    ? { left: 12, right: 12, bottom: 64, maxHeight: "calc(100dvh - 96px)" }
    : { left: Math.max(12, Math.min(screen.width - width - 12, anchor ? anchor.x + anchor.width + 12 : screen.width - width - 16)),
        top: Math.max(12, Math.min(screen.height - maxPanelHeight - 16, anchor?.y || 76)),
        width, maxHeight: maxPanelHeight };
  const showComposer = picking ? draft : null;
  const editingAnother = !!editDraft && editDraft.editing !== current?.id;
  const showPanel = !!showComposer || !!current || listOpen || (active && !!error);
  const visibleNotes = notes.filter((note) => status === "all" || (note.status === "resolved" ? status === "resolved" : status === "open"));
  const locationLabel = (note: Config) => note.componentId ? doc.manifest.components[note.componentId]?.title || "组件已移除" : "页面位置";

  if (!active) return null;

  return createPortal(
    <div data-annotation-ui className="screen-only pointer-events-none fixed inset-0 z-[11000]">
      {selectedRect && <div className="fixed border-2 border-primary bg-primary/5" style={{
        left: selectedRect.x, top: selectedRect.y, width: selectedRect.width, height: selectedRect.height,
      }} />}
      {notes.map((note, index) => {
        const box = positions[note.id];
        if (!box || box.y + box.height < 0 || box.y > screen.height ||
          (note.status === "resolved" && note.id !== openId)) return null;
        return <button key={note.id} type="button" aria-label={`打开批注 ${index + 1}：${note.text.slice(0, 60)}`}
          className="pointer-events-auto fixed flex size-8 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          style={{ left: Math.min(screen.width - 36, Math.max(4, box.x + box.width - 16)), top: box.y - 12 }}
          disabled={busy}
          onClick={() => { setOpenId(note.id); setListOpen(false); setError(""); }}>{index + 1}</button>;
      })}
      {(active || listOpen || current || draft || error || Object.keys(replies).length > 0) && (
        <div className="pointer-events-auto fixed bottom-4 left-1/2 flex max-w-[calc(100vw-24px)] -translate-x-1/2 flex-wrap items-center gap-2 border border-border bg-popover px-3 py-2 text-xs shadow-md">
          {picking && <><MousePointer2 className="size-4" /><span>{reanchor ? "点击元素或拖动框选新位置" : "点击元素或拖动框选，再输入批注"}</span></>}
          {savingDraft && <span role="status">正在保存批注…</span>}
          {!!pendingCount && <span role="status">正在保存 {pendingCount} 条批注…</span>}
          {!readOnly && failed && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void append(failed.note)}
            title={failed.error}>重试未保存的批注</Button>}
          {!readOnly && !picking && draft && !savingDraft && <Button variant="ghost" size="sm" onClick={() => {
            setOpenId(null); setListOpen(false);
          }}>继续未提交批注</Button>}
          {!current && nextReply && <Button variant="ghost" size="sm" disabled={busy} onClick={() => {
            setListOpen(false); setOpenId(nextReply.id);
          }}>继续未提交回复</Button>}
          {canManage && !current && Object.keys(replies).length > 0 && <Button variant="ghost" size="sm" onClick={() => setReplies({})}>丢弃未提交回复</Button>}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setListOpen(!listOpen); setOpenId(null); }}>批注列表（{notes.length}）</Button>
          <Button variant="ghost" size="sm" disabled={busy && !savingDraft} onClick={() => {
            onActiveChange(false); setListOpen(false); setOpenId(null); setHover(null);
          }}>退出批注</Button>
        </div>
      )}
      {showPanel && (
        <section role="dialog" aria-labelledby="position-comment-title" aria-busy={busy}
          className="pointer-events-auto fixed flex flex-col overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-xl"
          style={panelStyle}>
          <div className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2.5">
            <MessageSquareText aria-hidden="true" className="size-4 shrink-0 text-primary" />
            <h2 id="position-comment-title" className="min-w-0 flex-1 text-sm font-semibold">
              {showComposer ? "位置批注" : current ? `批注 ${notes.indexOf(current) + 1}` : "批注列表"}
            </h2>
            {current && !showComposer && (
              <span className={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-xs font-normal ${
                current.status === "resolved" ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary"
              }`}>
                {current.status === "resolved" && <CheckCircle2 aria-hidden="true" className="size-3" />}
                {current.status === "resolved" ? "已解决" : "未解决"}
              </span>
            )}
            <CommentAction label="收起批注面板" disabled={busy} onClick={() => {
                if (showComposer) onActiveChange(false);
                else { setListOpen(false); setOpenId(null); }
              }}>
              <X aria-hidden="true" className="size-4" />
            </CommentAction>
          </div>
          {!showComposer && current && canManageCurrent && (
            <div role="toolbar" aria-label="批注操作"
              className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-1">
              <div className="flex items-center gap-1">
                <CommentAction label="修改批注" disabled={busy || editingAnother} onClick={() => {
                  if (positions[current.id] && current.anchor) {
                    setEditDraft(editDraft && editDraft.editing === current.id ? { ...editDraft, original: current }
                      : { componentId: current.componentId ?? null, anchor: current.anchor, id: current.id,
                        text: current.text, editing: current.id, original: current });
                    onActiveChange(true); setOpenId(null);
                  } else { setReanchor(current); onActiveChange(true); setOpenId(null); }
                }}><Pencil aria-hidden="true" className="size-4" /></CommentAction>
                <CommentAction label="重新标记位置" disabled={busy || editingAnother} onClick={() => {
                  setReanchor(current); setOpenId(null); onActiveChange(true);
                }}><ScanLine aria-hidden="true" className="size-4" /></CommentAction>
                <CommentAction label="删除批注" destructive disabled={busy} onClick={() => {
                  void write((items) => items.filter((note) => note.id !== current.id), current.id).then((saved) => {
                    if (saved) { setReply(""); setOpenId(null); }
                  });
                }}><Trash2 aria-hidden="true" className="size-4" /></CommentAction>
              </div>
              <Button type="button" variant="ghost" size="sm" disabled={busy}
                className="h-9 gap-1.5 rounded-md text-xs font-medium text-muted-foreground hover:text-primary max-sm:h-11"
                onClick={() => void write((items) => items.map((note) =>
                  note.id === current.id ? { ...note, status: note.status === "resolved" ? "open" : "resolved" } : note), current.id)}>
                {current.status === "resolved"
                  ? <RotateCcw aria-hidden="true" className="size-3.5" />
                  : <Check aria-hidden="true" className="size-3.5" />}
                {current.status === "resolved" ? "重新打开" : "标记已解决"}
              </Button>
            </div>
          )}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
            {error && <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
            {showComposer && <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
              <div className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
                <MapPin aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                <span>{locationLabel(showComposer)}{showComposer.anchor.kind === "area" ? " · 框选区域" : ""}</span>
              </div>
              {showComposer.anchor.quote && <blockquote className="max-h-20 overflow-auto rounded-md bg-muted p-3 text-xs leading-relaxed text-muted-foreground">{showComposer.anchor.quote}</blockquote>}
              {!positions.draft && <p role="status" className="text-sm text-destructive">所选位置已变化，请在页面上重新标记；输入内容已保留。</p>}
              <Field>
                <FieldLabel htmlFor="position-comment-text" className="text-xs font-medium">批注内容</FieldLabel>
                <Textarea ref={input} id="position-comment-text" autoFocus maxLength={4000}
                  value={showComposer.text} disabled={busy} placeholder="描述这个位置需要调整的内容…"
                  className="min-h-24 max-h-48 rounded-md border border-input bg-background px-3 py-2 text-sm leading-relaxed focus-visible:ring-2 focus-visible:ring-ring/20"
                  onChange={(event) => setDraft({ ...showComposer, text: event.target.value })}
                  onKeyDown={(event) => {
                    if (!event.nativeEvent.isComposing && (event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault(); void submit();
                    }
                  }} />
              </Field>
              {author?.verified === false && !showComposer.editing && <Field>
                <FieldLabel htmlFor="position-comment-author" className="text-xs font-medium">署名（可选）</FieldLabel>
                <Input id="position-comment-author" maxLength={80} value={authorName} placeholder="访客"
                  onChange={(event) => setAuthorName(event.target.value)} />
                <p className="text-xs text-muted-foreground">自填署名，未经账户验证。</p>
              </Field>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" disabled={busy} onClick={() => { setDraft(null); setError(""); }}>取消</Button>
                <Button type="submit" className="gap-1.5" disabled={busy || !showComposer.text.trim() || !positions.draft}>
                  <ArrowUp aria-hidden="true" className="size-3.5" />提交批注
                </Button>
              </div>
            </form>}
            {!showComposer && current && (
              <>
                {(current.author || current.origin || current.sourcePublicationVersion || current.view?.revision != null) && <p className="text-xs text-muted-foreground">
                  {current.origin === "reader" ? "读者反馈" : current.origin === "author" ? "作者批注" : (current.author?.name || "访客")}
                  {current.author?.name ? ` · ${current.author.name}` : ""}
                  {current.sourcePublicationVersion ? ` · 发布 ${current.sourcePublicationVersion}` : current.view?.revision != null ? ` · 版本 ${current.view.revision}` : ""}
                </p>}
                <div className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
                  <MapPin aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                  <span className="break-words">{locationLabel(current)}{!positions[current.id] ? " · 位置失效或尚未记录" : ""}</span>
                </div>
                <p className="whitespace-pre-wrap break-words text-sm font-normal leading-relaxed">{current.text}</p>
                {!!current.replies?.length && (
                  <div className="space-y-3 border-t border-border pt-4">
                    <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <MessageSquareText aria-hidden="true" className="size-3.5" />回复 {current.replies.length}
                    </p>
                    {current.replies.map((item: Config) => (
                      <p key={item.id} className="whitespace-pre-wrap break-words text-sm font-normal leading-relaxed">{item.text}</p>
                    ))}
                  </div>
                )}
              </>
            )}
            {!showComposer && listOpen && !current && <>
              <div role="group" className="flex gap-1" aria-label="批注状态">
                {([["open", "未解决"], ["resolved", "已解决"], ["all", "全部"]] as const).map(([value, label]) =>
                  <Button key={value} size="sm" aria-pressed={status === value}
                    variant={status === value ? "secondary" : "ghost"} onClick={() => setStatus(value)}>{label}</Button>)}
              </div>
              <div className="divide-y divide-border">
                {visibleNotes.length ? visibleNotes.map((note) => <button key={note.id} type="button"
                  className="flex w-full items-start gap-3 rounded-md p-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
                  onClick={() => {
                    const page = root.current;
                    const scope = page && componentScope(page, note.componentId);
                    const anchor = note.anchor?.target;
                    const target = scope && anchor?.type === "element" ? markedElement(scope, anchor.key) || scope : scope;
                    target?.scrollIntoView({ block: "center", behavior: "smooth" });
                    setOpenId(note.id); setListOpen(false);
                  }}>
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-medium tabular-nums text-primary">{notes.indexOf(note) + 1}</span>
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="block text-xs text-muted-foreground">{locationLabel(note)}{!positions[note.id] ? " · 位置未记录或已失效" : ""}</span>
                    <span className="line-clamp-2 whitespace-pre-wrap break-words text-sm font-normal leading-relaxed">{note.text}</span>
                  </span>
                  <ChevronRight aria-hidden="true" className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
                </button>) : <p className="py-4 text-sm text-muted-foreground">暂无此状态的批注。</p>}
              </div>
            </>}
          </div>
          {!showComposer && current && canManageCurrent && (
            current.status === "resolved" ? (
              <p className="flex shrink-0 items-center gap-2 border-t border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
                <CheckCircle2 aria-hidden="true" className="size-3.5 shrink-0" />已解决，重新打开后可继续回复。
              </p>
            ) : (
              <form className="shrink-0 space-y-3 border-t border-border bg-muted/40 p-4"
                onSubmit={(event) => { event.preventDefault(); void submitReply(); }}>
                <Field>
                  <FieldLabel htmlFor="position-comment-reply" className="text-xs font-medium">回复</FieldLabel>
                  <Textarea id="position-comment-reply" maxLength={4000} value={reply} disabled={busy}
                    placeholder="输入回复…"
                    className="min-h-20 max-h-32 rounded-md border border-input bg-background px-3 py-2 text-sm leading-relaxed focus-visible:ring-2 focus-visible:ring-ring/20"
                    onChange={(event) => setReply(event.target.value)}
                    onKeyDown={(event) => {
                      if (!event.nativeEvent.isComposing && (event.metaKey || event.ctrlKey) && event.key === "Enter") {
                        event.preventDefault(); event.currentTarget.form?.requestSubmit();
                      }
                    }} />
                </Field>
                <div className="flex justify-end gap-2">
                  {reply && <Button type="button" variant="ghost" disabled={busy} onClick={() => setReply("")}>取消回复</Button>}
                  <Button type="submit" disabled={busy || !reply.trim()} className="gap-1.5">
                    <ArrowUp aria-hidden="true" className="size-3.5" />{busy ? "正在保存…" : "提交回复"}
                  </Button>
                </div>
              </form>
            )
          )}
        </section>
      )}
    </div>,
    window.document.body,
  );
}
