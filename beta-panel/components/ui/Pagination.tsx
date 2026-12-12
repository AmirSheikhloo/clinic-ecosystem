import { SelectMenu } from "@/components/forms/SelectMenu";
import { formatCount } from "@/lib/format/numbers";
import { pageInfo } from "@/lib/pagination";
import { Icon } from "./Icon";

type Props = {
  total: number;
  limit: number;
  offset: number;
  pending?: boolean;
  pageSizes?: readonly number[];
  onPageSizeChange?: (size: number) => void;
  onOffsetChange: (offset: number) => void;
  dashboard?: boolean;
};

export function Pagination({
  total, limit, offset, pending = false, pageSizes, onPageSizeChange, onOffsetChange, dashboard = false,
}: Props) {
  const { pages, page, from, to } = pageInfo(total, limit, offset);
  const first = page <= 1;
  const last = page >= pages;

  return (
    <div className="ds-pagination" data-testid={dashboard ? "pagination-footer" : "pagination"}>
      <div className="ds-pagination-footer">
        <p className="ds-pagination-range tabular-nums" data-testid={dashboard ? "pagination-range" : "pagination-summary"}>
          {total === 0 ? "0 نتیجه" : `نمایش ${formatCount(from)} تا ${formatCount(to)} از ${formatCount(total)}`}
        </p>
        <nav className="ds-pagination-pages" aria-label="صفحه‌بندی" aria-busy={pending}>
          <button type="button" className="ds-btn ds-btn-ghost ds-btn-sm" disabled={pending || first}
            aria-label="صفحه اول" onClick={() => onOffsetChange(0)}>
            <Icon name="chevronsRight" size="sm" />
          </button>
          <button type="button" className="ds-btn ds-btn-ghost ds-btn-sm" disabled={pending || first}
            aria-label="صفحه قبل" data-testid="pagination-prev" onClick={() => onOffsetChange((page - 2) * limit)}>
            <Icon name="chevronRight" size="sm" />
          </button>
          {visiblePages(page, pages).map((item, index) => item === "…" ? (
            <span key={`ellipsis-${index}`} className="ds-pagination-ellipsis" aria-hidden="true">…</span>
          ) : (
            <button key={item} type="button"
              className={`ds-btn ds-btn-sm ds-pagination-number ${item === page ? "ds-btn-primary" : "ds-btn-ghost"}`}
              disabled={pending} aria-current={item === page ? "page" : undefined}
              aria-label={`صفحه ${formatCount(item)}`} onClick={() => onOffsetChange((item - 1) * limit)}>
              {formatCount(item)}
            </button>
          ))}
          <button type="button" className="ds-btn ds-btn-ghost ds-btn-sm" disabled={pending || last}
            aria-label="صفحه بعد" data-testid="pagination-next" onClick={() => onOffsetChange(page * limit)}>
            <Icon name="chevronLeft" size="sm" />
          </button>
          <button type="button" className="ds-btn ds-btn-ghost ds-btn-sm" disabled={pending || last}
            aria-label="صفحه آخر" onClick={() => onOffsetChange((pages - 1) * limit)}>
            <Icon name="chevronsLeft" size="sm" />
          </button>
        </nav>
        {pageSizes && onPageSizeChange ? (
          <div className="ds-pagination-size text-sm" data-testid={dashboard ? "dashboard-day-page-size" : undefined}>
            <span aria-hidden="true">تعداد در هر صفحه</span>
            <SelectMenu value={String(limit)} placeholder="تعداد در هر صفحه"
              options={pageSizes.map((size) => ({ value: String(size), label: formatCount(size) }))}
              disabled={pending} onChange={(value) => onPageSizeChange(Number(value))}
              className="ds-pagination-size-select" testId={dashboard ? "dashboard-day-page-size-select" : undefined} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function visiblePages(page: number, pages: number): Array<number | "…"> {
  const numbers = pages <= 5 ? Array.from({ length: pages }, (_, index) => index + 1)
    : [...new Set([1, page - 1, page, page + 1, pages])].filter((value) => value > 0 && value <= pages);
  return numbers.flatMap((value, index) => index > 0 && value - numbers[index - 1] > 1 ? ["…" as const, value] : [value]);
}
