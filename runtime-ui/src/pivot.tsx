import { pivotCsvRows } from "../shared/pivot-query.mjs";
import { useMemo } from "react";
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/ui/table";
import { csvBlob, type Download } from "./host";

type Label = string | number | boolean | null;
type Header = { id: string; label: Label };
type PivotRow = {
  id: string;
  kind: "detail" | "subtotal" | "total";
  path: Label[];
  values: (number | null)[];
  display: string[];
};
export type PivotResult = {
  dimensions: Header[];
  columnGroups: (Header & { columns: Header[] })[];
  rows: PivotRow[];
};

function rowCaption(kind: PivotRow["kind"]) {
  return kind === "total" ? "总计" : "合计";
}

function label(value: Label) {
  return value == null ? "—" : String(value);
}

export function PivotTable({ result, loading = false }: {
  result: PivotResult;
  loading?: boolean;
}) {
  const { dimensions, columnGroups, rows } = result;
  const columns = useMemo<ColumnDef<PivotRow>[]>(() => {
    let index = 0;
    return columnGroups.map(group => ({
      id: group.id,
      header: label(group.label),
      columns: group.columns.map(column => {
        const cell = index++;
        return { id: column.id, header: label(column.label), cell: info => info.row.original.display[cell] };
      }),
    }));
  }, [columnGroups]);
  const spans = useMemo(() => {
    const output = dimensions.map(() => new Map<number, number>());
    output.forEach((sizes, depth) => {
      for (let start = 0; start < rows.length;) {
        const { path } = rows[start];
        if (path.length <= depth) {
          start++;
          continue;
        }
        let end = start + 1;
        while (end < rows.length && path.slice(0, depth + 1).every((value, index) => rows[end].path[index] === value)) end++;
        sizes.set(start, end - start);
        start = end;
      }
    });
    return output;
  }, [dimensions, rows]);
  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel(), getRowId: row => row.id });
  const headers = table.getHeaderGroups();
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy={loading}>
      <div className="min-h-0 flex-1 overflow-auto">
        <Table containerClassName="overflow-visible" className="w-max min-w-full">
          <TableHeader className="sticky top-0 z-10 bg-card">
            {(headers.length ? headers : [{ id: "dimensions", headers: [] }]).map((group, level) => (
              <TableRow key={group.id}>
                {level === 0 && dimensions.map(field => (
                  <TableHead key={field.id} rowSpan={headers.length || 1} scope="col" className="bg-card text-left">{label(field.label)}</TableHead>
                ))}
                {group.headers.map(header => (
                  <TableHead key={header.id} colSpan={header.colSpan}
                    scope={level === 0 && headers.length > 1 ? "colgroup" : "col"}
                    className={level > 0 ? "text-right" : undefined}>
                    {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.map((row, index) => {
              const { kind, path } = row.original;
              return (
                <TableRow key={row.id} className={kind === "detail" ? "even:bg-muted/35" : "border-t bg-muted/50 font-bold"}>
                  {path.map((value, depth) => {
                    const span = spans[depth].get(index);
                    if (span === undefined) return null;
                    const vertical = depth === 0 && dimensions.length > 1;
                    return (
                      <TableHead key={dimensions[depth].id} rowSpan={span}
                        scope={depth === dimensions.length - 1 ? "row" : undefined}
                        className={vertical ? "bg-card px-2 py-2 text-center text-foreground" : "px-3 text-left text-foreground"}>
                        <span className={vertical ? "[writing-mode:vertical-rl]" : undefined}>{label(value)}</span>
                      </TableHead>
                    );
                  })}
                  {kind !== "detail" && <TableHead scope="row" colSpan={dimensions.length - path.length} className="text-left font-bold text-foreground">{rowCaption(kind)}</TableHead>}
                  {row.getVisibleCells().map(cell => (
                    <TableCell key={cell.id} className="text-right">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
            {!rows.length && <TableRow><TableCell colSpan={dimensions.length + table.getAllLeafColumns().length}>没有匹配数据</TableCell></TableRow>}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

export function downloadPivot(result: PivotResult, name: string, download: Download) {
  const { headers, rows } = pivotCsvRows(result);
  return download({ name: `${name}.csv`, mimeType: "text/csv", blob: csvBlob(headers, rows) });
}
