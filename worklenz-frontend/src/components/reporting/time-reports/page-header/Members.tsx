import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Checkbox,
  Divider,
  Dropdown,
  Input,
  Avatar,
  Space,
  CaretDownFilled,
  FilterOutlined,
  CheckboxChangeEvent,
  Select,
  Typography,
  Tag,
  Tooltip,
  Spin,
  Alert,
  Empty,
  Badge,
} from '@/shared/antd-imports';

import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAuthService } from '@/hooks/useAuth';
import {
  setSelectOrDeselectAllMembers,
  setSelectOrDeselectMember,
} from '@/features/reporting/time-reports/time-reports-overview.slice';
import { teamMembersApiService } from '@/api/team-members/teamMembers.api.service';
import {
  teamLeadMembersApiService,
  TeamLeadWithMembers,
} from '@/api/reporting/team-lead-members.api.service';
import { isCurrentUserAdmin } from '@/utils/team-lead-utils';

// Removed unused interface - using TeamLeadWithMembers from API service instead

const Members: React.FC = () => {
  const dispatch = useAppDispatch();
  const { t } = useTranslation('time-report');
  const auth = useAuthService();
  const currentSession = auth.getCurrentSession();
  const { members, loadingMembers } = useAppSelector(state => state.timeReportsOverviewReducer);

  const [searchText, setSearchText] = useState('');
  const [selectAll, setSelectAll] = useState(true);
  const [selectedTeamLead, setSelectedTeamLead] = useState<string | null>(null);
  const [teamLeadsWithMembers, setTeamLeadsWithMembers] = useState<TeamLeadWithMembers[]>([]);
  const [loadingTeamLeads, setLoadingTeamLeads] = useState(false);
  const [teamLeadError, setTeamLeadError] = useState<string | null>(null);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);

  // Check if current user is admin
  const isAdmin = isCurrentUserAdmin(currentSession);

  // Fetch team leads with their managed members if user is admin
  const fetchTeamLeadsWithMembers = useCallback(async () => {
    if (!isAdmin) return;

    try {
      setLoadingTeamLeads(true);
      setTeamLeadError(null);

      // Try the new Team Lead API first
      try {
        const response = await teamLeadMembersApiService.getTeamLeadsWithManagedMembers();
        if (response.done && response.body) {
          setTeamLeadsWithMembers(response.body);
          return; // Success, exit early
        }
      } catch (apiError) {
        console.warn('Team Lead API not available yet, using fallback:', apiError);
      }

      // Fallback: Get team leads from team members API
      const fallbackResponse = await teamMembersApiService.get(1, 1000, 'name', 'asc', '');
      if (fallbackResponse.done && fallbackResponse.body?.data) {
        const teamLeadMembers = fallbackResponse.body.data.filter(
          member => member.role_name?.toLowerCase() === 'team lead'
        );

        // Create fallback data structure with empty managed members
        const fallbackTeamLeads: TeamLeadWithMembers[] = teamLeadMembers.map(tl => ({
          team_lead_id: tl.id || '',
          team_lead_name: tl.name || '',
          team_lead_email: tl.email || '',
          team_lead_avatar_url: tl.avatar_url,
          managed_members: [], // Empty - filtering won't work yet
        }));

        setTeamLeadsWithMembers(fallbackTeamLeads);

        if (fallbackTeamLeads.length === 0) {
          setTeamLeadError('noTeamLeadsFoundError');
        }
      } else {
        setTeamLeadError('unableToLoadTeamLeadData');
      }
    } catch (error) {
      console.error('Error fetching team leads:', error);
      setTeamLeadError('failedToLoadTeamLeadData');
      setTeamLeadsWithMembers([]);
    } finally {
      setLoadingTeamLeads(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    fetchTeamLeadsWithMembers();
  }, [fetchTeamLeadsWithMembers]);

  // Filter members based on selected team lead
  const membersByTeamLead = useMemo(() => {
    if (!selectedTeamLead || !isAdmin) {
      return members; // Show all members if no team lead selected or not admin
    }

    const teamLead = teamLeadsWithMembers.find(tl => tl.team_lead_id === selectedTeamLead);
    if (!teamLead) {
      return members;
    }

    // Filter members to show only those managed by selected team lead
    const managedMemberIds = teamLead.managed_members.map(m => m.member_id);
    return members.filter(member => managedMemberIds.includes(member.id));
  }, [members, selectedTeamLead, teamLeadsWithMembers, isAdmin]);

  // Calculate active filters count based on filtered members
  const activeFiltersCount = useMemo(() => {
    return membersByTeamLead.filter(member => member.selected).length;
  }, [membersByTeamLead]);

  // Check if all options are selected (from filtered members)
  const isAllSelected =
    membersByTeamLead.length > 0 && membersByTeamLead.every(member => member.selected);
  const isNoneSelected =
    membersByTeamLead.length > 0 && !membersByTeamLead.some(member => member.selected);
  // With nobody listed there is no selection to change
  const isListEmpty = membersByTeamLead.length === 0;

  // Apply search filter to the team-lead-filtered members
  const filteredMembers = membersByTeamLead.filter(member =>
    member.name?.toLowerCase().includes(searchText.toLowerCase())
  );

  // Handle checkbox change for individual members
  const handleCheckboxChange = (id: string, checked: boolean) => {
    dispatch(setSelectOrDeselectMember({ id, selected: checked }));
  };

  // Handle "Select All" checkbox change
  const handleSelectAllChange = (e: CheckboxChangeEvent) => {
    const isChecked = e.target.checked;
    setSelectAll(isChecked);

    // Apply to filtered members only
    membersByTeamLead.forEach(member => {
      dispatch(setSelectOrDeselectMember({ id: member.id, selected: isChecked }));
    });
  };

  // Handle select all button click
  const handleSelectAllClick = () => {
    const newValue = !isAllSelected;
    setSelectAll(newValue);

    // Apply to filtered members only
    membersByTeamLead.forEach(member => {
      dispatch(setSelectOrDeselectMember({ id: member.id, selected: newValue }));
    });
  };

  // Handle clear all
  const handleClearAll = () => {
    setSelectAll(false);

    // Apply to filtered members only
    membersByTeamLead.forEach(member => {
      dispatch(setSelectOrDeselectMember({ id: member.id, selected: false }));
    });
  };

  // Handle team lead selection change
  const handleTeamLeadChange = (teamLeadId: string | null) => {
    setSelectedTeamLead(teamLeadId);
    setSearchText(''); // Clear search when changing team lead filter

    // First, deselect all members
    dispatch(setSelectOrDeselectAllMembers(false));

    // Then select only the relevant members
    const targetMembers = teamLeadId
      ? members.filter(member => {
          const teamLead = teamLeadsWithMembers.find(tl => tl.team_lead_id === teamLeadId);
          return teamLead?.managed_members.some(m => m.member_id === member.id);
        })
      : members;

    targetMembers.forEach(member => {
      dispatch(setSelectOrDeselectMember({ id: member.id, selected: true }));
    });
    setSelectAll(true);
  };

  // Retry loading team leads
  const handleRetryTeamLeads = () => {
    fetchTeamLeadsWithMembers();
  };

  const getButtonText = () => {
    const selectedTeamLeadName = teamLeadsWithMembers.find(
      tl => tl.team_lead_id === selectedTeamLead
    )?.team_lead_name;

    if (isNoneSelected) {
      if (selectedTeamLeadName) {
        return t('teamMembersFor', { name: selectedTeamLeadName });
      }
      return t('members');
    }

    if (isAllSelected) {
      if (selectedTeamLeadName) {
        return t('allTeamMembersFor', { name: selectedTeamLeadName });
      }
      return t('allMembers');
    }

    if (selectedTeamLeadName) {
      return `${t('teamMembersFor', { name: selectedTeamLeadName })} (${activeFiltersCount})`;
    }
    return `${t('members')} (${activeFiltersCount})`;
  };

  return (
    <Dropdown
      menu={undefined}
      placement="bottomLeft"
      trigger={['click']}
      open={isDropdownOpen}
      onOpenChange={setIsDropdownOpen}
      popupRender={() => (
        <div className="wl-pop">
          {/* Header */}
          <div className="wl-pop-head">
            {t('filterMembers')}
          </div>

          {/* Team Lead Filter - Only show for Admins */}
          {isAdmin && (
            <div className="wl-pop-search">
              <div
                style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' }}
              >
                <Typography.Text
                  style={{
                    fontSize: '11px',
                    color: 'var(--wl-text-2)',
                    fontWeight: 500,
                  }}
                >
                  {t('filterByTeamLead')}
                </Typography.Text>
                {loadingTeamLeads && <Spin size="small" style={{ fontSize: '11px' }} />}
                {teamLeadError && (
                  <Tooltip title={t(teamLeadError, { defaultValue: teamLeadError })}>
                    <Button
                      type="link"
                      size="small"
                      onClick={handleRetryTeamLeads}
                      style={{
                        fontSize: '11px',
                        height: 'auto',
                        padding: '0 4px',
                        color: 'var(--wl-danger)',
                      }}
                    >
                      {t('retry', { defaultValue: 'Retry' })}
                    </Button>
                  </Tooltip>
                )}
              </div>

              {teamLeadError ? (
                <Alert
                  message={t(teamLeadError, { defaultValue: teamLeadError })}
                  type="warning"
                  showIcon
                  style={{ fontSize: '11px', marginBottom: '8px', padding: '4px 8px' }}
                  action={
                    <Button size="small" type="text" onClick={handleRetryTeamLeads}>
                      {t('retry', { defaultValue: 'Retry' })}
                    </Button>
                  }
                />
              ) : teamLeadsWithMembers.length === 0 && !loadingTeamLeads ? (
                <div
                  style={{
                    padding: '12px',
                    textAlign: 'center',
                    color: 'var(--wl-text-2)',
                    fontSize: '11px',
                  }}
                >
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={t('noTeamLeadsFound', { defaultValue: 'No Team Leads found' })}
                      style={{ margin: 0 }}
                    />
                </div>
              ) : (
                <Select
                  style={{ width: '100%' }}
                  placeholder={loadingTeamLeads ? 'Loading Team Leads...' : t('selectTeamLead')}
                  value={selectedTeamLead}
                  onChange={handleTeamLeadChange}
                  allowClear
                  loading={loadingTeamLeads}
                  size="small"
                  dropdownStyle={{ fontSize: '12px' }}
                  optionLabelProp="title"
                >
                  <Select.Option key="all" value={null} title={t('allMembers')}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '2px 0',
                      }}
                    >
                      <Badge count={members.length} size="small" color="default">
                        <Avatar
                          size={16}
                          icon={<FilterOutlined />}
                          style={{ backgroundColor: '#eff0f2', color: '#5e636e' }}
                        />
                      </Badge>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: '12px', fontWeight: 500 }}>{t('allMembers')}</div>
                        <div
                          style={{ fontSize: '11px', color: 'var(--wl-text-2)', lineHeight: 1.2 }}
                        >
                          {t('noFilter')}
                        </div>
                      </div>
                    </div>
                  </Select.Option>
                  {teamLeadsWithMembers.map(tl => (
                    <Select.Option
                      key={tl.team_lead_id}
                      value={tl.team_lead_id}
                      title={tl.team_lead_name}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          padding: '2px 0',
                        }}
                      >
                        <Badge count={tl.managed_members.length} size="small" color="blue">
                          <Avatar src={tl.team_lead_avatar_url} size={16}>
                            {tl.team_lead_name.charAt(0)}
                          </Avatar>
                        </Badge>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: '12px', fontWeight: 500 }}>
                            {tl.team_lead_name}
                          </div>
                          <div
                            style={{ fontSize: '11px', color: 'var(--wl-text-2)', lineHeight: 1.2 }}
                          >
                            {tl.managed_members.length} managed{' '}
                            {tl.managed_members.length === 1 ? 'member' : 'members'}
                          </div>
                        </div>
                        <Tag
                          color="blue"
                          style={{
                            fontSize: '10px',
                            margin: 0,
                            padding: '0 4px',
                            lineHeight: '14px',
                          }}
                        >
                          {t('teamLead')}
                        </Tag>
                      </div>
                    </Select.Option>
                  ))}
                </Select>
              )}
            </div>
          )}

          {/* Show selected Team Lead info */}
          {selectedTeamLead && (
            <div className="wl-pop-lead">
              <div
                style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}
              >
                <Avatar
                  src={
                    teamLeadsWithMembers.find(tl => tl.team_lead_id === selectedTeamLead)
                      ?.team_lead_avatar_url
                  }
                  size={20}
                >
                  {teamLeadsWithMembers
                    .find(tl => tl.team_lead_id === selectedTeamLead)
                    ?.team_lead_name?.charAt(0)}
                </Avatar>
                <div style={{ flex: 1 }}>
                  <Typography.Text
                    style={{
                      fontSize: '12px',
                      fontWeight: 600,
                      color: 'var(--wl-text)',
                    }}
                  >
                    {
                      teamLeadsWithMembers.find(tl => tl.team_lead_id === selectedTeamLead)
                        ?.team_lead_name
                    }
                  </Typography.Text>
                  <div
                    style={{
                      fontSize: '11px',
                      color: 'var(--wl-text-2)',
                      marginTop: '1px',
                    }}
                  >
                    {membersByTeamLead.length}{' '}
                    {membersByTeamLead.length === 1 ? 'member' : 'members'} • {activeFiltersCount}{' '}
                    selected
                  </div>
                </div>
                <Button
                  type="text"
                  size="small"
                  onClick={() => handleTeamLeadChange(null)}
                  style={{
                    fontSize: '11px',
                    height: '20px',
                    width: '20px',
                    padding: 0,
                    color: 'var(--wl-text-2)',
                  }}
                >
                  ×
                </Button>
              </div>

              {/* Show warning if using fallback mode (no managed members data) */}
              {teamLeadsWithMembers.find(tl => tl.team_lead_id === selectedTeamLead)
                ?.managed_members.length === 0 && (
                <Alert
                  message={t('fallbackModeWarning')}
                  type="warning"
                  showIcon
                  style={{
                    fontSize: '11px',
                    margin: '4px 0 0 0',
                    padding: '4px 8px',
                  }}
                />
              )}
            </div>
          )}

          <div className="wl-pop-line" />

          {/* Search */}
          <div className="wl-pop-search">
            <Input
              onClick={e => e.stopPropagation()}
              placeholder={t('searchByMember')}
              value={searchText}
              onChange={e => setSearchText(e.target.value)}
            />
          </div>

          {/* Actions */}
          <div className="wl-pop-actions">
            <Space size="small">
              <Button
                type="link"
                size="small"
                onClick={handleSelectAllClick}
                disabled={isAllSelected || isListEmpty}
              >
                {t('selectAll')}
              </Button>
              <Divider type="vertical" style={{ margin: '0 2px' }} />
              <Button
                type="link"
                size="small"
                onClick={handleClearAll}
                disabled={isNoneSelected || isListEmpty}
              >
                {t('clearAll')}
              </Button>
            </Space>
          </div>

          <div className="wl-pop-line" />

        {/* Items */}
          <div className="wl-pop-list">
            {filteredMembers.map(member => {
              
              const hasAvatar = !!member.avatar_url && member.avatar_url.trim() !== '';
              return (
                <div
                  key={member.id}
                  className="wl-pop-row"
                >
                  <Avatar
                    src={hasAvatar ? member.avatar_url : undefined}
                    size="small"
                   style={
  !hasAvatar
    ? { backgroundColor: member.color_code?.slice(0, 7), fontSize: '12px' }
    : undefined
}
                  >
                    {!hasAvatar ? member.name?.charAt(0).toUpperCase() : null}
                  </Avatar>
                  <Checkbox
                    onClick={e => e.stopPropagation()}
                    checked={member.selected}
                    onChange={e => handleCheckboxChange(member.id, e.target.checked)}
                  >
                    <span>{member.name}</span>
                  </Checkbox>
                </div>
              );
            })}
          </div>
        </div>
      )}
    >
      <Badge count={selectedTeamLead ? 1 : 0} size="small" color="blue" offset={[-6, 6]}>
        <Button
          loading={loadingMembers}
          disabled={loadingMembers}
          className="wl-filter"
        >
          <span>{getButtonText()}</span>
          {loadingTeamLeads && isAdmin && <Spin size="small" style={{ marginLeft: '4px' }} />}
          <CaretDownFilled />
        </Button>
      </Badge>
    </Dropdown>
  );
};

export default Members;
