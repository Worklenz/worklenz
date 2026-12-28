import type { GroupProps, TopItemListProps } from 'react-virtuoso';
import { TASK_LIST_COLUMN_HEADER_HEIGHT } from '../constants/virtualization';

type VirtuosoGroupProps = (GroupProps | TopItemListProps) & { context?: unknown };

// Keep GroupedVirtuoso's sticky copy above pinned cells with an opaque backing,
// so the group header does not flicker against rows moving underneath it.
export const VirtuosoGroup = ({ context: _context, style, children, ...props }: VirtuosoGroupProps) => (
  <div
    {...props}
    className="virtuoso-group-header-wrapper"
    style={{
      ...style,
      top: TASK_LIST_COLUMN_HEADER_HEIGHT,
      zIndex: 20,
      backgroundColor: 'var(--tl-surface-bg)',
    }}
  >
    {children}
  </div>
);

export const TASK_LIST_VIRTUOSO_COMPONENTS = {
  Group: VirtuosoGroup,
  TopItemList: VirtuosoGroup,
};
