import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Flex, Input, SearchOutlined } from '@/shared/antd-imports';
import { ITeamMemberListFilters } from '@/types/teamMembers/team-member-list-filters.types';
import TeamMembersFilters from './TeamMembersFilters';

const SEARCH_DEBOUNCE_MS = 300;

interface TeamMembersToolbarProps {
  searchQuery: string;
  onSearch: (value: string) => void;
  filters: ITeamMemberListFilters;
  onApplyFilters: (filters: ITeamMemberListFilters) => void;
}

/** Search and filters, shown in the card header like on the other settings pages. */
const TeamMembersToolbar = ({
  searchQuery,
  onSearch,
  filters,
  onApplyFilters,
}: TeamMembersToolbarProps) => {
  const { t } = useTranslation('settings/team-members');
  const [searchValue, setSearchValue] = useState(searchQuery);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchLabel = t('searchPlaceholder', { defaultValue: 'Search by name or email' });

  const clearSearchTimer = () => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
  };

  const handleSearchChange = (value: string) => {
    setSearchValue(value);
    clearSearchTimer();
    searchTimerRef.current = setTimeout(() => onSearch(value), SEARCH_DEBOUNCE_MS);
  };

  useEffect(() => clearSearchTimer, []);

  return (
    <Flex gap={8} wrap="wrap" align="center">
      <Input
        suffix={<SearchOutlined />}
        value={searchValue}
        onChange={event => handleSearchChange(event.target.value)}
        placeholder={searchLabel}
        aria-label={searchLabel}
        allowClear
        // The card title is semibold; the input should not inherit that.
        style={{ width: 260, maxWidth: '100%', fontWeight: 400 }}
      />
      <TeamMembersFilters filters={filters} onApply={onApplyFilters} />
    </Flex>
  );
};

export default TeamMembersToolbar;
