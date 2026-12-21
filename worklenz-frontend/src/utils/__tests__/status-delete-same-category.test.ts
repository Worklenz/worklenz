import {
  findSameCategoryReplacementStatus,
  findSameCategoryStatuses,
  isLastStatusInCategory,
} from '../status-delete-same-category';

const statuses = [
  { id: 'a', name: 'To Do', category_id: 'todo' },
  { id: 'b', name: 'Ready', category_id: 'todo' },
  { id: 'c', name: 'Doing', category_id: 'doing' },
];

describe('status-delete-same-category', () => {
  it('finds same-category replacements excluding the deleted status', () => {
    expect(findSameCategoryStatuses(statuses, 'a', 'todo').map(s => s.id)).toEqual(['b']);
    expect(findSameCategoryReplacementStatus(statuses, 'a', 'todo')?.id).toBe('b');
  });

  it('detects the last status in a category', () => {
    expect(isLastStatusInCategory(statuses, 'c', 'doing')).toBe(true);
    expect(isLastStatusInCategory(statuses, 'a', 'todo')).toBe(false);
  });

  it('returns no replacement when category would become empty', () => {
    expect(findSameCategoryReplacementStatus(statuses, 'c', 'doing')).toBeUndefined();
  });
});
