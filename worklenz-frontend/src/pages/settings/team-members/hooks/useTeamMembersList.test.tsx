import { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readSortPreference } from '../utils/team-member-sort';
import { useTeamMembersList } from './useTeamMembersList';

const { getMembers } = vi.hoisted(() => ({ getMembers: vi.fn() }));

vi.mock('@/api/team-members/teamMembers.api.service', () => ({
  teamMembersApiService: { get: getMembers },
}));
vi.mock('@/socket/socketContext', () => ({ useSocket: () => ({ socket: null }) }));

const response = (...names: string[]) => ({
  done: true,
  body: {
    total: names.length,
    data: names.map(name => ({ id: name, name, role_name: 'Member' })),
  },
});

const lastCall = () => getMembers.mock.calls[getMembers.mock.calls.length - 1];

const renderList = (url = '/') =>
  renderHook(() => useTeamMembersList(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>
    ),
  });

describe('useTeamMembersList', () => {
  beforeEach(() => {
    localStorage.clear();
    getMembers.mockReset().mockResolvedValue(response('Alex', 'Bea'));
  });

  it('loads members once, sorted by access level, with the URL filters', async () => {
    const { result } = renderList('/?practice=p1');

    await waitFor(() => expect(result.current.members).toHaveLength(2));

    expect(getMembers).toHaveBeenCalledTimes(1);
    expect(lastCall().slice(2)).toEqual(['role_level', 'asc', '', false, { practice: ['p1'] }]);
  });

  it('returns to the first page when searching or filtering', async () => {
    const { result } = renderList();
    act(() => result.current.handleTableChange({ current: 3, pageSize: 20 }, {}, {}));
    expect(result.current.pagination.current).toBe(3);

    act(() => result.current.search('al'));
    expect(result.current.pagination.current).toBe(1);

    act(() => result.current.handleTableChange({ current: 2, pageSize: 20 }, {}, {}));
    act(() => result.current.setFilters({ status: ['active'] }));

    await waitFor(() => expect(result.current.filters).toEqual({ status: ['active'] }));
    expect(result.current.pagination.current).toBe(1);
  });

  it('reloads with the current query even through an earlier reload reference', async () => {
    const { result } = renderList();
    await waitFor(() => expect(result.current.members).toHaveLength(2));
    const earlierReload = result.current.reload;

    act(() => result.current.setFilters({ status: ['active'] }));
    await act(() => earlierReload());

    expect(lastCall()[6]).toEqual({ status: ['active'] });
  });

  it('saves a new sort and restarts from the first page', async () => {
    const { result } = renderList();

    act(() =>
      result.current.handleTableChange(
        { current: 3 },
        {},
        {
          field: 'department_name',
          order: 'descend',
        }
      )
    );

    expect(result.current.pagination).toMatchObject({
      current: 1,
      field: 'department_name',
      order: 'desc',
    });
    expect(readSortPreference()).toEqual({ field: 'department_name', order: 'desc' });
  });

  it('ignores a slow response that arrives after a newer one', async () => {
    let resolveFirst: (value: unknown) => void = () => {};
    getMembers.mockReset();
    getMembers.mockReturnValueOnce(new Promise(resolve => (resolveFirst = resolve)));
    getMembers.mockResolvedValue(response('Newest'));
    const { result } = renderList();

    act(() => result.current.search('new'));
    await waitFor(() => expect(result.current.members[0]?.name).toBe('Newest'));
    await act(async () => resolveFirst(response('Stale')));

    expect(result.current.members[0]?.name).toBe('Newest');
  });

  it('applies row edits without refetching a single-page list', async () => {
    const { result } = renderList();
    await waitFor(() => expect(result.current.members).toHaveLength(2));

    act(() => result.current.updateJobTitle('Alex', 'Designer'));
    act(() => result.current.updateTeamLead('Alex', 'Bea', 'Bea'));
    act(() => result.current.updateName('Alex', 'Zoe'));

    expect(result.current.members.map(member => member.name)).toEqual(['Bea', 'Zoe']);
    expect(result.current.members[1]).toMatchObject({
      job_title: 'Designer',
      current_team_lead_name: 'Bea',
    });
    expect(getMembers).toHaveBeenCalledTimes(1);
  });

  it('clears stale rows, exposes an error on failure, and recovers on retry', async () => {
    const { result } = renderList();
    await waitFor(() => expect(result.current.members).toHaveLength(2));
    expect(result.current.hasError).toBe(false);

    getMembers.mockRejectedValue(new Error('ERR_NETWORK'));
    act(() => result.current.setFilters({ department: ['dep-1'] }));

    await waitFor(() => expect(result.current.hasError).toBe(true));
    expect(result.current.members).toEqual([]);
    expect(result.current.total).toBe(0);

    getMembers.mockResolvedValueOnce(response('EngMember'));
    await act(() => result.current.reload());

    expect(result.current.hasError).toBe(false);
    expect(result.current.members.map(m => m.name)).toEqual(['EngMember']);
    expect(result.current.total).toBe(1);
  });

  it('ignores a failed obsolete request after a newer request succeeds', async () => {
    let rejectFirst: (err: unknown) => void = () => {};
    getMembers.mockReset();
    getMembers.mockReturnValueOnce(new Promise((_, reject) => (rejectFirst = reject)));
    getMembers.mockResolvedValue(response('Newest'));
    const { result } = renderList();

    act(() => result.current.search('new'));
    await waitFor(() => expect(result.current.members[0]?.name).toBe('Newest'));

    await act(async () => rejectFirst(new Error('ERR_NETWORK')));

    expect(result.current.hasError).toBe(false);
    expect(result.current.members[0]?.name).toBe('Newest');
  });
});
