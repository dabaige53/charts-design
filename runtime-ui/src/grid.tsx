import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { GridStack } from "gridstack";
import type { Document, Position } from "./types";
export function DashboardGrid({
  document: doc,
  editing,
  onLayoutChange,
  children,
}: {
  document: Document;
  editing: boolean;
  onLayoutChange: (p: Position[], bp: string) => void;
  children: (id: string) => React.ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null),
    grid = useRef<GridStack | undefined>(undefined),
    callback = useRef(onLayoutChange),
    editingRef = useRef(editing),
    [bp, setBp] = useState("desktop");
  callback.current = onLayoutChange;
  editingRef.current = editing;
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setBp(
        entry.contentRect.width < 600
          ? "mobile"
          : entry.contentRect.width < 1000
            ? "tablet"
            : "desktop",
      ),
    );
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  const layoutDraft = useMemo(
    () => new Map<string, Position[]>(),
    [doc.id],
  );
  useLayoutEffect(() => {
    if (!editing) layoutDraft.clear();
  }, [layoutDraft, editing, doc.revision]);
  const ids = Object.keys(doc.manifest.components).join("|"),
    positions = doc.manifest.layout[bp] || [],
    signature = JSON.stringify(positions);
  useLayoutEffect(() => {
    const node = container.current!,
      cols = bp === "mobile" ? 4 : bp === "tablet" ? 8 : 12;
    const instance = GridStack.init(
      {
        column: cols,
        cellHeight: 48,
        margin: 8,
        staticGrid: !editing,
        auto: false,
        handle: ".resize-handle",
        animate: false,
        float: false,
      },
      node,
    );
    grid.current = instance;
    instance.batchUpdate();
    Object.keys(doc.manifest.components).forEach((id, i) => {
      const el = [...node.children].find(
        (el) => (el as HTMLElement).dataset.widget === id,
      ) as HTMLElement;
      const position =
        (layoutDraft.get(bp) ?? positions).find((p) => p.id === id) || {
          id,
          x: 0,
          y: i * 8,
          w: cols,
          h: doc.manifest.components[id].kind === "table" ? 11 : 8,
        };
      instance.makeWidget(el, { ...position });
    });
    instance.batchUpdate(false);
    instance.on("change", () => {
      if (!editingRef.current) return;
      const next = instance.engine.nodes.map((n) => ({
        id: String(n.id),
        x: n.x!,
        y: n.y!,
        w: n.w!,
        h: n.h!,
      }));
      layoutDraft.set(bp, next);
      callback.current(next, bp);
    });
    return () => {
      instance.offAll();
      instance.destroy(false);
      grid.current = undefined;
    };
  }, [ids, signature, bp, layoutDraft]);
  useEffect(() => {
    grid.current?.setStatic(!editing);
  }, [editing]);
  return (
    <div ref={container} className="grid-stack">
      {Object.keys(doc.manifest.components).map((id) => (
        <div key={id} className="grid-stack-item" data-widget={id}>
          <div className="grid-stack-item-content">{children(id)}</div>
        </div>
      ))}
    </div>
  );
}
