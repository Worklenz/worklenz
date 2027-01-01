import React, { useMemo } from 'react';
import { Button, CaretDownFilled, Dropdown, theme } from '@/shared/antd-imports';

export interface TablePaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number, pageSize: number) => void;
  pageSizeOptions?: number[];
  rowsPerPageLabel: string;
  navigationLabel: string;
  firstPageLabel: string;
  previousPageLabel: string;
  nextPageLabel: string;
  lastPageLabel: string;
  renderDefaultSummary: (range: string, total: number) => React.ReactNode;
  /** Given the "start-end" range text and the total count, render the summary label. */
  renderSummary?: (range: string, total: number) => React.ReactNode;
  /**
   * Horizontal inset (px) of the bar's left / right edge. Defaults to 16. A table that wants the
   * bar's content to line up with its own cell text passes its cell padding here.
   */
  insetStart?: number;
  insetEnd?: number;
  disabled?: boolean;
  /**
   * How the rows-per-page choice is rendered. `select` (default) is a native <select>;
   * `dropdown` is the button + menu used by Home > My Tasks, with its "start – end of total"
   * summary, so a table that follows that page's look gets the same pagination bar.
   */
  variant?: 'select' | 'dropdown';
}

const DEFAULT_INSET = 16;

const DEFAULT_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/**
 * Rows-per-page select + "start-end of total" summary + first/prev/page/next/last
 * buttons. Shared by tables that render their own pagination bar below an antd
 * <Table pagination={false} /> instead of using antd's built-in pagination.
 */
const TablePagination: React.FC<TablePaginationProps> = ({
  page,
  pageSize,
  total,
  onPageChange,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  rowsPerPageLabel,
  navigationLabel,
  firstPageLabel,
  previousPageLabel,
  nextPageLabel,
  lastPageLabel,
  renderDefaultSummary,
  renderSummary,
  insetStart = DEFAULT_INSET,
  insetEnd = DEFAULT_INSET,
  disabled = false,
  variant = 'select',
}) => {
  const { token } = theme.useToken();

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);

  const pageNumbers = useMemo(() => {
    const nums: (number | '…')[] = [];
    const pages = Array.from({ length: totalPages }, (_, i) => i + 1).filter(
      p => p === 1 || p === totalPages || Math.abs(p - safePage) <= 1
    );
    pages.forEach((p, i) => {
      if (i > 0 && p - (pages[i - 1] as number) > 1) nums.push('…');
      nums.push(p);
    });
    return nums;
  }, [totalPages, safePage]);

  const selectStyle: React.CSSProperties = {
    height: 32,
    fontSize: 12,
    padding: '0 10px',
    border: `1px solid ${token.colorBorder}`,
    borderRadius: 6,
    background: token.colorBgContainer,
    color: token.colorText,
    outline: 'none',
    cursor: 'pointer',
    width: 68,
  };

  const pageBtnStyle = (active: boolean): React.CSSProperties => ({
    minWidth: 28,
    height: 28,
    border: `1px solid ${token.colorBorder}`,
    borderRadius: 5,
    cursor: disabled ? 'not-allowed' : active ? 'pointer' : 'default',
    fontSize: 12,
    fontWeight: active ? 600 : 400,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: active ? 'var(--wl-active)' : 'transparent',
    color: active ? 'var(--wl-text)' : disabled ? token.colorTextDisabled : token.colorText,
    transition: 'all .1s',
    padding: '0 4px',
  });

  const navBtnStyle = (enabled: boolean): React.CSSProperties => ({
    minWidth: 28,
    height: 28,
    border: `1px solid ${token.colorBorder}`,
    borderRadius: 5,
    cursor: enabled && !disabled ? 'pointer' : 'not-allowed',
    fontSize: 13,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'transparent',
    color: enabled && !disabled ? token.colorText : token.colorTextDisabled,
    transition: 'all .1s',
    padding: '0 4px',
  });

  if (total === 0) return null;

  const rangeSeparator = variant === 'dropdown' ? ' – ' : '-';
  const range =
    total === 0
      ? '0'
      : `${(safePage - 1) * pageSize + 1}${rangeSeparator}${Math.min(safePage * pageSize, total)}`;

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        rowGap: 8,
        padding: `10px ${insetEnd}px 10px ${insetStart}px`,
        borderTop: `1px solid ${token.colorBorderSecondary}`,
        flexShrink: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', rowGap: 4 }}>
        <span style={{ fontSize: 12, color: token.colorTextSecondary }}>{rowsPerPageLabel}</span>
        {variant === 'dropdown' ? (
          <Dropdown
            disabled={disabled}
            trigger={['click']}
            menu={{
              items: pageSizeOptions.map(n => ({ key: String(n), label: String(n), disabled })),
              selectedKeys: [String(pageSize)],
              onClick: info => {
                if (!disabled) onPageChange(1, Number(info.key));
              },
            }}
          >
            <Button size="small" aria-label={`${rowsPerPageLabel} ${pageSize}`} disabled={disabled}>
              {pageSize} <CaretDownFilled />
            </Button>
          </Dropdown>
        ) : (
          <select
            aria-label={rowsPerPageLabel}
            style={selectStyle}
            disabled={disabled}
            value={pageSize}
            onChange={e => onPageChange(1, Number(e.target.value))}
          >
            {pageSizeOptions.map(n => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        )}
        <span style={{ fontSize: 12, color: token.colorTextSecondary, marginLeft: 4 }}>
          {renderSummary ? renderSummary(range, total) : renderDefaultSummary(range, total)}
        </span>
      </div>

      <nav
        aria-label={navigationLabel}
        style={{ display: 'flex', alignItems: 'center', gap: 3, flexWrap: 'wrap', rowGap: 4 }}
      >
        <button
          aria-label={firstPageLabel}
          style={navBtnStyle(safePage > 1)}
          disabled={disabled || safePage === 1}
          onClick={() => onPageChange(1, pageSize)}
        >
          «
        </button>
        <button
          aria-label={previousPageLabel}
          style={navBtnStyle(safePage > 1)}
          disabled={disabled || safePage === 1}
          onClick={() => onPageChange(Math.max(1, safePage - 1), pageSize)}
        >
          ‹
        </button>
        {pageNumbers.map((p, i) =>
          typeof p === 'number' ? (
            <button
              key={i}
              aria-current={p === safePage ? 'page' : undefined}
              style={pageBtnStyle(p === safePage)}
              disabled={disabled}
              onClick={() => onPageChange(p, pageSize)}
            >
              {p}
            </button>
          ) : (
            <span
              key={i}
              aria-hidden="true"
              style={{ fontSize: 12, padding: '0 4px', opacity: 0.5 }}
            >
              …
            </span>
          )
        )}
        <button
          aria-label={nextPageLabel}
          style={navBtnStyle(safePage < totalPages)}
          disabled={disabled || safePage === totalPages}
          onClick={() => onPageChange(Math.min(totalPages, safePage + 1), pageSize)}
        >
          ›
        </button>
        <button
          aria-label={lastPageLabel}
          style={navBtnStyle(safePage < totalPages)}
          disabled={disabled || safePage === totalPages}
          onClick={() => onPageChange(totalPages, pageSize)}
        >
          »
        </button>
      </nav>
    </div>
  );
};

export default TablePagination;
