import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { TablePaginationConfig } from 'antd';
import { SorterResult } from 'antd/es/table/interface';
import { teamMembersApiService } from '@/api/team-members/teamMembers.api.service';
import { useSocket } from '@/socket/socketContext';
import { SocketEvents } from '@/shared/socket-events';
import { DEFAULT_PAGE_SIZE } from '@/shared/constants';
import { ITeamMembersViewModel } from '@/types/teamMembers/teamMembersViewModel.types';
import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';
import { ITeamMemberListFilters } from '@/types/teamMembers/team-member-list-filters.types';
import logger from '@/utils/errorLogger';
import { readTeamMemberFilters, writeTeamMemberFilters } from '../utils/team-member-filters';
import {
  readSortPreference,
  SortOrder,
  sortMembersByField,
  sortTeamMembersByRole,
  writeSortPreference,
} from '../utils/team-member-sort';

export interface ITeamMembersPagination {
  current: number;
  pageSize: number;
  field: string;
  order: SortOrder;
}

/**
 * Owns the members table data: paging, sorting, search, URL filters, and the
 * optimistic row updates applied while a refetch is on its way.
 *
 * @param refreshSignal changes whenever something elsewhere asks for a reload
 */
export const useTeamMembersList = (refreshSignal?: unknown) => {
  const { socket } = useSocket();
  const [urlParams, setUrlParams] = useSearchParams();
  const filters = useMemo(() => readTeamMemberFilters(urlParams), [urlParams]);
  const latestRequestRef = useRef(0);

  const [model, setModel] = useState<ITeamMembersViewModel>({ total: 0, data: [] });
  const [isLoading, setIsLoading] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [pagination, setPagination] = useState<ITeamMembersPagination>(() => ({
    current: 1,
    pageSize: DEFAULT_PAGE_SIZE,
    ...(readSortPreference() ?? { field: 'role_level', order: 'asc' }),
  }));

  // reload() reads from here, so an action that finishes after the query has
  // changed still fetches what is on screen now.
  const queryRef = useRef({ pagination, searchQuery, filters });
  queryRef.current = { pagination, searchQuery, filters };

  const reload = useCallback(async () => {
    const { pagination, searchQuery, filters } = queryRef.current;
    // Typing and filtering can overlap requests; only the latest response is applied.
    const requestId = ++latestRequestRef.current;
    try {
      setIsLoading(true);
      setHasError(false);
      const res = await teamMembersApiService.get(
        pagination.current,
        pagination.pageSize,
        pagination.field,
        pagination.order,
        searchQuery,
        false,
        filters
      );
      if (requestId !== latestRequestRef.current) return;
      if (res.done) {
        setModel(res.body);
      } else {
        setModel({ total: 0, data: [] });
        setHasError(true);
      }
    } catch (error) {
      logger.error('Error fetching team members:', error);
      if (requestId === latestRequestRef.current) {
        setModel({ total: 0, data: [] });
        setHasError(true);
      }
    } finally {
      if (requestId === latestRequestRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, refreshSignal, pagination, searchQuery, filters]);

  const search = useCallback((value: string) => {
    setSearchQuery(value);
    setPagination(prev => ({ ...prev, current: 1 }));
  }, []);

  const setFilters = useCallback(
    (next: ITeamMemberListFilters) => {
      setPagination(prev => ({ ...prev, current: 1 }));
      setUrlParams(params => writeTeamMemberFilters(params, next), { replace: true });
    },
    [setUrlParams]
  );

  const handleTableChange = useCallback(
    (
      page: TablePaginationConfig,
      _filters: unknown,
      sorter: SorterResult<ITeamMemberViewModel> | SorterResult<ITeamMemberViewModel>[]
    ) => {
      const sort = Array.isArray(sorter) ? sorter[0] : sorter;
      // Every sortable column uses sortDirections ['ascend', 'descend', 'ascend'], so a
      // header click always toggles direction and never emits an empty order.
      const field = sort?.order
        ? String(Array.isArray(sort.field) ? sort.field[0] : sort.field)
        : pagination.field;
      const order: SortOrder = sort?.order
        ? sort.order === 'ascend'
          ? 'asc'
          : 'desc'
        : pagination.order;

      if (field !== pagination.field || order !== pagination.order) {
        // A new sort is persisted and restarts from the first page.
        writeSortPreference({ field, order });
        setPagination(prev => ({ ...prev, current: 1, field, order }));
        return;
      }

      // antd re-reports the active sorter on page changes, so just forward the page.
      setPagination(prev => ({
        ...prev,
        current: page.current ?? prev.current,
        pageSize: page.pageSize ?? prev.pageSize,
      }));
    },
    [pagination.field, pagination.order]
  );

  const patchMember = useCallback(
    (
      memberId: string,
      patch: Partial<ITeamMemberViewModel>,
      sort?: (data: ITeamMemberViewModel[]) => ITeamMemberViewModel[]
    ) => {
      setModel(prev => {
        const data = (prev.data ?? []).map(member =>
          member.id === memberId ? { ...member, ...patch } : member
        );
        return { ...prev, data: sort ? sort(data) : data };
      });
    },
    []
  );

  const updateRole = useCallback(
    (memberId: string, roleName: string) => {
      const byRole = pagination.field === 'role_level';
      // Drop the stale server role_level so the sort falls back to the role name.
      patchMember(
        memberId,
        { role_name: roleName, role_level: undefined },
        byRole ? data => sortTeamMembersByRole(data, pagination.order) : undefined
      );
      // Only the server knows a custom role's level and the position across pages.
      if (byRole) void reload();
    },
    [pagination.field, pagination.order, patchMember, reload]
  );

  const updateJobTitle = useCallback(
    (memberId: string, jobTitle: string) => patchMember(memberId, { job_title: jobTitle }),
    [patchMember]
  );

  const updateTeamLead = useCallback(
    (memberId: string, teamLeadId: string | null, teamLeadName: string | null) =>
      patchMember(
        memberId,
        {
          reports_to_member_id: teamLeadId ?? undefined,
          current_team_lead_name: teamLeadName ?? undefined,
        },
        data => sortMembersByField(data, pagination.field, pagination.order)
      ),
    [pagination.field, pagination.order, patchMember]
  );

  const updateName = useCallback(
    (memberId: string, name: string) => {
      patchMember(memberId, { name }, data =>
        sortMembersByField(data, pagination.field, pagination.order)
      );
      // A rename can move a row to another page when names affect the order.
      const isPaginated = (model.total ?? 0) > (model.data?.length ?? 0);
      if (isPaginated && ['name', 'role_level'].includes(pagination.field)) void reload();
    },
    [model.total, model.data?.length, pagination.field, pagination.order, patchMember, reload]
  );

  useEffect(() => {
    if (!socket) return;
    const handleRoleChange = (data: { memberId: string; role_name: string }) =>
      updateRole(data.memberId, data.role_name);

    socket.on(SocketEvents.TEAM_MEMBER_ROLE_CHANGE.toString(), handleRoleChange);
    return () => {
      socket.off(SocketEvents.TEAM_MEMBER_ROLE_CHANGE.toString(), handleRoleChange);
    };
  }, [socket, updateRole]);

  return {
    members: model.data ?? [],
    total: model.total ?? 0,
    isLoading,
    hasError,
    pagination,
    searchQuery,
    filters,
    reload,
    search,
    setFilters,
    handleTableChange,
    updateRole,
    updateJobTitle,
    updateTeamLead,
    updateName,
  };
};
