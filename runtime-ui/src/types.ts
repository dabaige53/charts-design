export type Config = Record<string, any>;
export type AnnotationAccess = {
  endpoint: string;
  canRead: boolean;
  canAnnotate: boolean;
  canManageAnnotations: boolean;
  scope: string;
  author?: { name: string; verified: boolean };
};
declare global {
  interface Window {
    __chartsBoot: Config;
    __chartsFilterAccess?: FilterAccess;
    __chartsInitialPreview?: Promise<Config | null>;
    __chartsReady: () => Promise<void>;
  }
}
export type Position = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
};
export type FilterValue = string | number | boolean | null;
export type FilterAccess = {
  enabled?: boolean;
  allowedValues: Record<string, Record<string, readonly FilterValue[]>>;
};
export type Filter = {
  id: string;
  label: string;
  field: string;
  op: "in" | "range" | "contains";
  selectionMode?: "single" | "multiple";
  alwaysVisible?: boolean;
  required?: boolean;
  scope?: "report" | "table";
  hiddenOptions?: (string | number | boolean | null)[];
  optionOrder?: (string | number | boolean | null)[];
  optionScope?: "matching" | "all";
  defaultExpression?: string;
  values: any[];
  componentIds: string[];
};
export type ComponentSpec = {
  kind: string;
  family?: string;
  title: string;
  subtitle?: string;
  config?: Config;
  presentation?: Config;
  [key: string]: any;
};
export type Document = {
  annotationAccess?: AnnotationAccess;
  savedQueriesEndpoint?: string;
  tableSettingsEndpoint?: string;
  readerTableSettingsEndpoint?: string;
  readerTableSettings?: Record<string, Pick<TableState, "columns" | "visible">>;
  dashboardId?: string;
  dashboardPalette?: string;
  dashboardTitle?: string;
  defaultPage?: string;
  publicationVersion?: string;
  generation?: string;
  pages?: { id: string; title: string }[];
  publicationAvailable?: boolean;
  publication?: { shareId: string; revision: number };
  browserSinglePage?: boolean;
  staticPages?: { id: string; title: string; path: string }[];
  id: string;
  revision: number;
  dataVersion?: string;
  dataQueryEndpoint?: string;
  pageAssetsEndpoint?: string;
  manifest: {
    title: string;
    meta?: Record<string, string>;
    components: Record<string, ComponentSpec>;
    filters: Filter[];
    annotations?: Config[];
    layout: Record<string, Position[]>;
    metrics: Config;
    datasets: Config;
    sources?: Config;
    viewMode?: string;
    report?: Config;
  };
  snapshot: { datasets?: Config; componentDataRefs?: Record<string, Config>; [key: string]: any };
  computed?: {
    components: Record<string, Config>;
    tables: Config;
    grouped?: Config;
    filterUnavailable?: Record<string, boolean>;
    filterOptions?: Record<string, any[]>;
    filterPages?: Config;
  };
  [key: string]: any;
};
export type ToolCall = (name: string, args?: Config) => Promise<Config>;
export type TableState = {
  page: number;
  pageSize: number;
  keyword?: string;
  sortCol?: string;
  sortDir?: "asc" | "desc";
  columns?: string[];
  visible?: string[];
};
export function hasComponentRows(document: Document, id: string): boolean {
  const component = document.manifest.components[id];
  return Boolean(component.datasetId || component.binding?.datasetId ||
    document.snapshot?.componentDataRefs?.[id] || document.staticComponentDatasets?.[id]);
}

export function hasLiveData(document: Document): boolean {
  return Object.values(document.manifest.datasets).some((dataset) => dataset.mode === "live");
}
