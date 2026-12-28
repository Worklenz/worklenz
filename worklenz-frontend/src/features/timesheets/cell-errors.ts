/** The codes a cell save can come back with, and how the grid treats them. */
export interface CellError {
  code: string;
  message?: string;
}

/** i18n key under `grid.errors` for the codes the grid words itself. Anything else shows the API message. */
export function cellErrorKey(code: string): string | null {
  switch (code) {
    case 'TIMESHEET_LOCKED':
      return 'locked';
    case 'CELL_HAS_MULTIPLE_ENTRIES':
      return 'multipleEntries';
    case 'INVALID_DURATION':
      return 'invalidDuration';
    case 'DATE_NOT_IN_WEEK':
      return 'dateNotInWeek';
    default:
      return null;
  }
}
