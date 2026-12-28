import {
  ITeamMemberListFilters,
  TEAM_MEMBER_FILTER_KEYS,
} from '@/types/teamMembers/team-member-list-filters.types';

export const readTeamMemberFilters = (params: URLSearchParams): ITeamMemberListFilters =>
  TEAM_MEMBER_FILTER_KEYS.reduce<ITeamMemberListFilters>((filters, key) => {
    const values = params.get(key)?.split(',').filter(Boolean);
    return values?.length ? { ...filters, [key]: values } : filters;
  }, {});

/** Returns a copy of `params` with the filters applied; unrelated params are kept. */
export const writeTeamMemberFilters = (
  params: URLSearchParams,
  filters: ITeamMemberListFilters
): URLSearchParams => {
  const next = new URLSearchParams(params);
  TEAM_MEMBER_FILTER_KEYS.forEach(key => {
    const values = filters[key];
    if (values?.length) next.set(key, values.join(','));
    else next.delete(key);
  });
  return next;
};
