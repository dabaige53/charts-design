import React, { useState } from "react";
import { cn } from "cn";
import { RotateCcw, Search, SlidersHorizontal } from "lucide-react";
import { Badge } from "./components/ui/badge";
import { Field, FieldLabel } from "./components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "./components/ui/popover";
import { ActiveFilters, DateRangeFilter, IconAction, MultiSelect, RangeFilter, type ChoiceLoader } from "./controls";
import { FilterParameters } from "./filter-parameters";
import { filterAccessOptions } from "./filter-access";
import { Button } from "./ui";
import type { Document, Filter, ToolCall } from "./types";

const choiceFromValue = (value: any) => ({
  value: JSON.stringify(value),
  label: String(value),
});

function SelectionFilter({
  filter,
  options,
  call,
  onChange,
  dashboardId,
  revision,
  dataVersion,
  activeFilters,
}: {
  filter: Filter;
  options: any[];
  call: ToolCall;
  onChange: (values: any[]) => void;
  dashboardId: string;
  revision: number;
  dataVersion?: string;
  activeFilters: Filter[];
}) {
  const allowedOptions = filterAccessOptions(dashboardId, filter);
  const scope = JSON.stringify(filter.optionScope === "all" ? [] : activeFilters.filter(other =>
    other.id !== filter.id && other.values.length && other.componentIds.some(id => filter.componentIds.includes(id)),
  ));
  const scopedAllowed = allowedOptions && scope !== "[]" ? JSON.stringify(allowedOptions) : undefined;
  const load: ChoiceLoader = React.useCallback(
    async (search, offset) => {
      const result = await call("dashboard_filter_options", {
        dashboardId,
        expectedRevision: revision,
        ...(dataVersion ? { dataVersion } : {}),
        filterId: filter.id,
        filters: JSON.parse(scope),
        ...(scopedAllowed ? { allowedValues: JSON.parse(scopedAllowed) } : {}),
        search,
        offset,
        limit: 100,
      });
      return {
        options: result.values.map(choiceFromValue),
        hasMore: result.hasMore,
        total: result.totalValues,
      };
    },
    [call, dashboardId, revision, dataVersion, filter.id, scope, scopedAllowed],
  );
  return (
    <MultiSelect
      key={scope}
      label={filter.label}
      labelHidden
      single={filter.selectionMode === "single"}
      emptyLabel={allowedOptions?.length === 0 ? "无可用选项" : filter.required ? "请选择" : "未筛选"}
      disabled={allowedOptions?.length === 0}
      options={(allowedOptions ?? [...options, ...filter.values]).map(choiceFromValue)}
      value={filter.values.map((v) => JSON.stringify(v))}
      onChange={(values) => onChange(values.map((v) => JSON.parse(v)))}
      loadOptions={allowedOptions === undefined || scopedAllowed !== undefined ? load : undefined}
    />
  );
}
function FilterControl({
  filter: f,
  document: doc,
  call,
  onChange,
  activeFilters,
}: {
  filter: Filter;
  document: Document;
  call: ToolCall;
  onChange: (id: string, values: any[]) => void;
  activeFilters: Filter[];
}) {
  const [open, setOpen] = useState(false);
  const field = Object.values(doc.manifest.datasets)
    .map((ds) => ds.fields?.[f.field]).find(Boolean);
  const range: [string, string] = [String(f.values[0] ?? ""), String(f.values[1] ?? "")];
  if (f.op === "in")
    return (
      <SelectionFilter
        filter={f}
        options={doc.computed?.filterOptions?.[f.id] || []}
        call={call}
        dashboardId={doc.id}
        revision={doc.revision}
        dataVersion={doc.dataVersion}
        activeFilters={activeFilters}
        onChange={(values) => onChange(f.id, values)}
      />
    );
  if (f.op === "contains")
    return (
      <Field className="w-52 max-w-full">
        <FieldLabel htmlFor={"filter-" + f.id} className="sr-only">{f.label}</FieldLabel>
        <InputGroup>
          <InputGroupAddon><Search /></InputGroupAddon>
          <InputGroupInput
            id={"filter-" + f.id}
            value={f.values[0] ?? ""}
            onChange={(e) => onChange(f.id, e.target.value ? [e.target.value] : [])}
            placeholder={f.label}
          />
        </InputGroup>
      </Field>
    );
  if (field?.type === "date")
    return (
      <DateRangeFilter
        label={f.label}
        labelHidden
        emptyLabel={f.required ? "请选择" : undefined}
        value={range}
        onApply={(from, to) => onChange(f.id, from && to ? [from, to] : [])}
      />
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" aria-label={`${f.label}范围`}>
          <span className="text-muted-foreground">{f.label}</span>
          {f.values.length ? f.values.join(" — ") : f.required ? "请选择" : "不限"}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 max-w-[calc(100vw-2rem)]">
        <RangeFilter
          label={f.label}
          value={range}
          type={field?.type === "number" ? "number" : "text"}
          onApply={(from, to) => {
            onChange(f.id, from && to
              ? field?.type === "number" ? [Number(from), Number(to)] : [from, to]
              : []);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
export function FilterBar({
  document: doc,
  filters,
  call,
  onChange,
  onApply,
  onReset,
  primaryFilterIds,
  tableId,
  readOnly = false,
  queryCall,
  activeFilters = filters,
}: {
  tableId?: string;
  readOnly?: boolean;
  document: Document;
  filters: Filter[];
  activeFilters?: Filter[];
  call: ToolCall;
  queryCall?: ToolCall;
  onChange: (id: string, values: any[]) => void;
  onApply: (updates: ReadonlyMap<string, any[]>) => void;
  onReset: (ids: string[]) => Promise<void>;
  primaryFilterIds?: string[];
}) {
  const [expanded, setExpanded] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState("");
  const advancedId = React.useId();
  if (!filters.length) return null;
  const declared = filters.filter((f) => f.id !== "runtime-linkage");
  const primary = declared.some((filter) => filter.alwaysVisible !== undefined)
    ? declared.filter((filter) => filter.alwaysVisible)
    : primaryFilterIds
      ? [...new Set(primaryFilterIds)].flatMap((id) => declared.filter((filter) => filter.id === id))
      : declared.filter((filter) => filter.op !== "contains");
  const advanced = declared.filter((f) => !primary.includes(f));
  const activeAdvanced = advanced.filter((f) => f.values.length).length;
  const active = filters.flatMap((f) =>
    f.op === "in"
      ? f.values.map((value, index) => ({
          id: JSON.stringify([f.id, index]),
          label: `${f.label}：${String(value)}`,
        }))
      : f.values.length
        ? [{ id: JSON.stringify([f.id, -1]), label: `${f.label}：${f.values.join(" — ")}` }]
        : [],
  );
  const renderFilter = (filter: Filter) => (
    <FilterControl key={filter.id} filter={filter} document={doc} call={call} onChange={onChange} activeFilters={activeFilters} />
  );
  const reset = async () => {
    setResetting(true);
    setResetError("");
    try {
      await onReset(filters.map(filter => filter.id));
    } catch (error) {
      setResetError(error instanceof Error ? error.message : String(error));
    } finally {
      setResetting(false);
    }
  };
  return (
    <section
      aria-label="看板筛选"
      className={cn("screen-only mb-3 flex flex-col gap-2 border border-border bg-card p-3",
        !tableId && "sticky top-0 z-20")}
    >
      <div className="grid items-start gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden">
          {primary.map(renderFilter)}
          {!!advanced.length && (
            <Button
              variant={expanded ? "secondary" : "outline"}
              aria-expanded={expanded}
              aria-controls={advancedId}
              onClick={() => setExpanded(!expanded)}
            >
              <SlidersHorizontal data-icon="inline-start" />
              更多筛选
              {activeAdvanced > 0 && <Badge variant="secondary">{activeAdvanced}</Badge>}
            </Button>
          )}
        </div>
        {!!declared.length && (
          <div role="group" aria-label="筛选操作" className="row-start-1 flex flex-nowrap items-center gap-2 justify-self-end sm:col-start-2">
            <IconAction label="恢复默认筛选" onClick={reset} disabled={resetting} unavailable="正在恢复默认筛选" size="icon-sm">
              <RotateCcw />
            </IconAction>
            <FilterParameters call={readOnly ? queryCall : call} tableId={tableId} document={doc} filters={declared} onApply={onApply} />
          </div>
        )}
      </div>
      {resetError && <p role="alert" className="text-xs text-destructive">{resetError}</p>}
      {!!advanced.length && (
        <div className="filter-advanced-row" data-expanded={expanded} inert={!expanded}>
          <div className="min-h-0 overflow-hidden">
            <div id={advancedId} aria-label="更多筛选条件" className="flex flex-wrap items-center gap-2">
              {advanced.map(renderFilter)}
            </div>
          </div>
        </div>
      )}
      <div className="filter-active-row" data-active={!!active.length} inert={!active.length}>
      <div className="min-h-0 overflow-hidden">
      <ActiveFilters
        items={active}
        showClear={false}
        onRemove={(token) => {
          const [id, index] = JSON.parse(token);
          const filter = filters.find((f) => f.id === id)!;
          onChange(
            id,
            index < 0 ? [] : filter.values.filter((_, i) => i !== index),
          );
        }}
        onClear={reset}
      />
      </div>
      </div>
    </section>
  );
}
