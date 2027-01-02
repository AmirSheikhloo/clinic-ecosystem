import type { ReactNode } from "react";

export type DataTableColumn<T> = {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  className?: string;
  /** CSS width for the fixed table layout (e.g. "9rem"); unset columns share the remaining space. */
  width?: string;
};

type DataTableProps<T> = {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  rowTestId?: string;
  empty?: ReactNode;
  keepEmptyTable?: boolean;
  stale?: boolean;
  /** User-initiated blocking busy (dim). Prefer false for background refresh. */
  busy?: boolean;
  /** Quiet background revalidation — keep rows opaque; optional subtle marker only. */
  refreshing?: boolean;
  /** Match the schedule's header and cell geometry while waiting for initial rows. */
  scheduleLoading?: { skeletonRows: number; showProgress: boolean };
  /** Minimum table width before the card scrolls horizontally. */
  minWidth?: string;
  className?: string;
};

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  rowTestId,
  empty,
  keepEmptyTable = false,
  stale = false,
  busy = false,
  refreshing = false,
  scheduleLoading,
  minWidth = "40rem",
  className = "",
}: DataTableProps<T>) {
  if (!rows.length && !keepEmptyTable) {
    return <>{empty}</>;
  }
  const fixed = columns.some((column) => column.width);
  const skeletonRows = scheduleLoading?.skeletonRows ?? 0;

  return (
    <div
      className={`ds-card ds-table-wrap p-0 ${className}`.trim()}
      aria-busy={busy || refreshing || undefined}
      data-busy={busy || undefined}
      data-refreshing={refreshing || undefined}
      data-stale={stale || undefined}
    >
      {scheduleLoading?.showProgress ? <div className="ds-schedule-progress" data-testid="schedule-refresh-progress" aria-hidden="true" /> : null}
      <table className={`ds-table ${fixed ? "ds-table-fixed" : ""}`.trim()} style={{ minWidth }}>
        <colgroup>
          {columns.map((column) => (
            <col key={column.key} style={column.width ? { width: column.width } : undefined} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} className={column.className}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody inert={stale && rows.length > 0}>
          {Array.from({ length: skeletonRows }, (_, index) => (
            <tr className="ds-schedule-skeleton-row" data-testid="schedule-skeleton-row" key={index} aria-hidden="true">
              {columns.map(column => <td key={column.key} className={column.className}>
                <span className="ds-skeleton" />
                {column.key !== "time" ? <span className="ds-skeleton" /> : null}
              </td>)}
            </tr>
          ))}
          {rows.length === 0 && skeletonRows === 0 && keepEmptyTable ? (
            <tr><td colSpan={columns.length} className="ds-table-empty-row">{empty}</td></tr>
          ) : null}
          {rows.map((row) => (
            <tr key={rowKey(row)} data-testid={rowTestId} data-row-key={rowKey(row)}>
              {columns.map((column) => (
                <td key={column.key} className={column.className}>
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {scheduleLoading ? null : stale && rows.length > 0 ? <span className="ds-table-refresh-label" role="status">در حال به‌روزرسانی نوبت‌ها…</span> : null}
    </div>
  );
}
