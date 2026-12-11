import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Flex, Select } from '@/shared/antd-imports';
import { departmentsApiService } from '@/api/settings/departments/departments.api.service';
import { practicesApiService } from '@/api/settings/practices/practices.api.service';
import { ROLE_DEFINITIONS, ROLE_NAMES } from '@/types/roles/role.types';
import {
  ITeamMemberListFilters,
  TEAM_MEMBER_FILTER_KEYS,
  TeamMemberFilterKey,
} from '@/types/teamMembers/team-member-list-filters.types';
import logger from '@/utils/errorLogger';

const UNASSIGNED = 'unassigned';

type Option = { value: string; label: string };

const toOptions = (items?: Array<{ id?: string; name?: string }>): Option[] =>
  (items ?? []).flatMap(item =>
    item.id && item.name ? [{ value: item.id, label: item.name }] : []
  );

interface TeamMembersFiltersProps {
  filters: ITeamMemberListFilters;
  onChange: (filters: ITeamMemberListFilters) => void;
}

const TeamMembersFilters = ({ filters, onChange }: TeamMembersFiltersProps) => {
  const { t } = useTranslation('settings/team-members');
  const [departments, setDepartments] = useState<Option[]>([]);
  const [practices, setPractices] = useState<Option[]>([]);

  useEffect(() => {
    // Loaded separately so one failed lookup does not empty the other filter.
    const loadDepartments = async () => {
      try {
        const res = await departmentsApiService.getDepartments(1, 1000, 'name', 'asc');
        if (res.done) setDepartments(toOptions(res.body.data));
      } catch (error) {
        logger.error('Failed to load department filter options:', error);
      }
    };
    const loadPractices = async () => {
      try {
        const res = await practicesApiService.getPractices(1, 1000, 'name', 'asc');
        if (res.done) setPractices(toOptions(res.body.data));
      } catch (error) {
        logger.error('Failed to load practice filter options:', error);
      }
    };

    void loadDepartments();
    void loadPractices();
  }, []);

  const unassigned = {
    value: UNASSIGNED,
    label: t('unassignedText', { defaultValue: 'Unassigned' }),
  };

  const accessOptions = [
    { value: 'owner', role: ROLE_NAMES.OWNER },
    { value: 'admin', role: ROLE_NAMES.ADMIN },
    { value: 'team-lead', role: ROLE_NAMES.TEAM_LEAD },
    { value: 'member', role: ROLE_NAMES.MEMBER },
  ].map(({ value, role }) => ({
    value,
    label: t(ROLE_DEFINITIONS[role].labelKey, {
      defaultValue: ROLE_DEFINITIONS[role].labelDefaultValue,
    }),
  }));

  const selects: Array<{ key: TeamMemberFilterKey; label: string; options: Option[] }> = [
    {
      key: 'department',
      label: t('departmentLabel', { defaultValue: 'Department' }),
      options: [unassigned, ...departments],
    },
    {
      key: 'practice',
      label: t('practiceLabel', { defaultValue: 'Practice' }),
      options: [unassigned, ...practices],
    },
    {
      key: 'access',
      label: t('teamAccessColumn', { defaultValue: 'Team Access' }),
      options: accessOptions,
    },
    {
      key: 'status',
      label: t('statusFilterLabel', { defaultValue: 'Status' }),
      options: [
        { value: 'active', label: t('statusActive', { defaultValue: 'Active' }) },
        { value: 'pending', label: t('statusPending', { defaultValue: 'Invitation pending' }) },
        { value: 'deactivated', label: t('statusDeactivated', { defaultValue: 'Deactivated' }) },
      ],
    },
  ];

  const hasFilters = TEAM_MEMBER_FILTER_KEYS.some(key => filters[key]?.length);

  return (
    <Flex gap={8} wrap="wrap" align="center" style={{ marginBottom: 12 }}>
      {selects.map(({ key, label, options }) => (
        <Select
          key={key}
          mode="multiple"
          allowClear
          showSearch
          optionFilterProp="label"
          maxTagCount="responsive"
          aria-label={label}
          placeholder={label}
          options={options}
          value={filters[key] ?? []}
          onChange={(values: string[]) => onChange({ ...filters, [key]: values })}
          style={{ width: 200 }}
        />
      ))}
      {hasFilters && (
        <Button type="link" onClick={() => onChange({})}>
          {t('clearFilters', { defaultValue: 'Clear filters' })}
        </Button>
      )}
    </Flex>
  );
};

export default TeamMembersFilters;
