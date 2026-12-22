export const TEAM_MEMBER_FILTER_KEYS = ['department', 'practice', 'access', 'status'] as const;

export type TeamMemberFilterKey = (typeof TEAM_MEMBER_FILTER_KEYS)[number];

export type ITeamMemberListFilters = Partial<Record<TeamMemberFilterKey, string[]>>;
