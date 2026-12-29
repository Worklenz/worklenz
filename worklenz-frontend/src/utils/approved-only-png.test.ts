import { describe, expect, it } from 'vitest';
import { approvedOnlyFileName, withApprovedOnlyLabel } from './approved-only-png';

describe('approved-only PNG exports', () => {
  it('marks the file name only when the figures are filtered', () => {
    expect(approvedOnlyFileName('members-time-sheet.png', 'Approved time only')).toBe(
      'members-time-sheet-Approved-time-only.png'
    );
    expect(approvedOnlyFileName('members-time-sheet.png', null)).toBe('members-time-sheet.png');
  });

  it('leaves the chart as it was without a label', () => {
    const canvas = document.createElement('canvas');
    expect(withApprovedOnlyLabel(canvas, null, '#fff', '#000')).toBe(canvas);
  });
});
