import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  ExclamationCircleFilled,
  Flex,
  Input,
  SearchOutlined,
  SyncOutlined,
  Tooltip,
  Typography,
} from '@/shared/antd-imports';
import PinRouteToNavbarButton from '@components/PinRouteToNavbarButton';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAuthService } from '@/hooks/useAuth';
import { FILTER_PILL_BUTTON_STYLE } from '@/components/common/filters/MultiSelectFilterPill';
import { ITeamMemberListFilters } from '@/types/teamMembers/team-member-list-filters.types';
import { colors } from '@/styles/colors';
import { hasReachedSeatLimit } from '@/utils/subscription-utils';
import InviteMembersButton from './InviteMembersButton';
import TeamMembersFilters from './TeamMembersFilters';

const SEARCH_DEBOUNCE_MS = 300;

interface TeamMembersHeaderProps {
  total: number;
  isLoading: boolean;
  searchQuery: string;
  onSearch: (value: string) => void;
  filters: ITeamMemberListFilters;
  onApplyFilters: (filters: ITeamMemberListFilters) => void;
  onRefresh: () => void;
}

const TeamMembersHeader = ({
  total,
  isLoading,
  searchQuery,
  onSearch,
  filters,
  onApplyFilters,
  onRefresh,
}: TeamMembersHeaderProps) => {
  const { t } = useTranslation('settings/team-members');
  const session = useAuthService().getCurrentSession();
  const billingInfo = useAppSelector(state => state.adminCenterReducer.billingInfo);
  const [searchValue, setSearchValue] = useState(searchQuery);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearSearchTimer = () => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
  };

  const handleSearchChange = (value: string) => {
    setSearchValue(value);
    clearSearchTimer();
    searchTimerRef.current = setTimeout(() => onSearch(value), SEARCH_DEBOUNCE_MS);
  };

  useEffect(() => clearSearchTimer, []);

  const usedSeats = billingInfo?.total_used ?? 0;
  const totalSeats = billingInfo?.total_seats ?? 0;
  const isOverSeatLimit = totalSeats > 0 && total > totalSeats;

  return (
    <Flex justify="space-between" align="center" wrap="wrap" gap={8} style={{ paddingBlock: 8 }}>
      <Typography.Title level={4} style={{ margin: 0 }}>
        {total}{' '}
        {t('membersCount', {
          count: total,
          defaultValue: 'Members',
          defaultValue_one: 'Member',
          defaultValue_other: 'Members',
        })}
      </Typography.Title>
      <Flex gap={8} align="center" justify="flex-end" wrap="wrap" style={{ flex: '1 1 auto' }}>
        <Flex align="center" gap={4}>
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {totalSeats > 0
              ? t('seatUsageWithLimitText', {
                  defaultValue: '{{used}} of {{total}} seats used',
                  used: Math.min(usedSeats, totalSeats),
                  total: totalSeats,
                })
              : t('seatUsageText', { defaultValue: '{{used}} seats used', used: usedSeats })}
          </Typography.Text>
          {isOverSeatLimit && (
            <Tooltip
              title={t('seatUsageOverLimitTooltip', {
                defaultValue:
                  'Current members exceed your plan limit. Deactivated members are not counted toward your seat usage.',
              })}
            >
              <ExclamationCircleFilled style={{ color: colors.vibrantOrange, fontSize: 14 }} />
            </Tooltip>
          )}
        </Flex>
        <Tooltip title={t('pinTooltip', { defaultValue: 'Refresh member list' })}>
          <Button
            shape="circle"
            icon={<SyncOutlined spin={isLoading} />}
            aria-label={t('pinTooltip', { defaultValue: 'Refresh member list' })}
            onClick={onRefresh}
          />
        </Tooltip>
        <Input
          prefix={<SearchOutlined />}
          value={searchValue}
          onChange={event => handleSearchChange(event.target.value)}
          placeholder={t('searchPlaceholder', { defaultValue: 'Search by name or email' })}
          aria-label={t('searchPlaceholder', { defaultValue: 'Search by name or email' })}
          allowClear
          style={{ width: 240, maxWidth: '100%', ...FILTER_PILL_BUTTON_STYLE, paddingInline: 11 }}
        />
        <TeamMembersFilters filters={filters} onApply={onApplyFilters} />
        <InviteMembersButton
          isRestricted={Boolean(session?.is_expired)}
          hasReachedSeatLimit={hasReachedSeatLimit(session, billingInfo)}
          isAppSumoUser={billingInfo?.subscription_type?.toLowerCase().includes('appsumo') ?? false}
          usedSeats={usedSeats}
          totalSeats={totalSeats}
        />
        <PinRouteToNavbarButton
          name={t('title', { defaultValue: 'Team Members' })}
          path="/worklenz/settings/team-members"
          adminOnly={false}
        />
      </Flex>
    </Flex>
  );
};

export default TeamMembersHeader;
