import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Badge,
  Button,
  Divider,
  FilterOutlined,
  Flex,
  Popover,
  theme,
  Typography,
} from '@/shared/antd-imports';
import { MultiSelectFilterPill } from '@/components/common/filters/MultiSelectFilterPill';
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
  onApply: (filters: ITeamMemberListFilters) => void;
}

/** "Filter" button with a popover of pills, matching the reporting filters. */
const TeamMembersFilters = ({ filters, onApply }: TeamMembersFiltersProps) => {
  const { t } = useTranslation('settings/team-members');
  const { token } = theme.useToken();
  const [isOpen, setIsOpen] = useState(false);
  // Selections are staged here so ticking boxes does not refetch until Apply.
  const [draft, setDraft] = useState<ITeamMemberListFilters>(filters);
  const [departments, setDepartments] = useState<Option[]>([]);
  const [practices, setPractices] = useState<Option[]>([]);
  const [isLoadingOptions, setIsLoadingOptions] = useState(true);
  const [hasOptionsError, setHasOptionsError] = useState(false);

  useEffect(() => {
    const loadOptions = async () => {
      // Loaded independently, so one failed list does not empty the other.
      const load = async (
        request: () => Promise<{
          done: boolean;
          body: { data?: Array<{ id?: string; name?: string }> };
        }>,
        setOptions: (options: Option[]) => void
      ) => {
        try {
          const res = await request();
          if (res.done) setOptions(toOptions(res.body.data));
          else setHasOptionsError(true);
        } catch (error) {
          logger.error('Failed to load team member filter options:', error);
          setHasOptionsError(true);
        }
      };

      await Promise.all([
        load(() => departmentsApiService.getDepartments(1, 1000, 'name', 'asc'), setDepartments),
        load(() => practicesApiService.getPractices(1, 1000, 'name', 'asc'), setPractices),
      ]);
      setIsLoadingOptions(false);
    };

    void loadOptions();
  }, []);

  const handleOpenChange = (open: boolean) => {
    // Start from the applied filters so a discarded edit never lingers.
    if (open) setDraft(filters);
    setIsOpen(open);
  };

  const apply = (next: ITeamMemberListFilters) => {
    onApply(next);
    setIsOpen(false);
  };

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

  const pills: Array<{
    key: TeamMemberFilterKey;
    label: string;
    options: Option[];
    isLoadedList?: boolean;
  }> = [
    {
      key: 'department',
      label: t('departmentLabel', { defaultValue: 'Department' }),
      options: [unassigned, ...departments],
      isLoadedList: true,
    },
    {
      key: 'practice',
      label: t('practiceLabel', { defaultValue: 'Practice' }),
      options: [unassigned, ...practices],
      isLoadedList: true,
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

  const countSelected = (state: ITeamMemberListFilters) =>
    TEAM_MEMBER_FILTER_KEYS.filter(key => state[key]?.length).length;
  const activeCount = countSelected(filters);

  const content = (
    // 64px = the popover's side padding plus a gutter on each side of the screen.
    <div style={{ width: 'min(420px, calc(100vw - 64px))', padding: '4px 0' }}>
      <Typography.Text strong style={{ fontSize: 14, display: 'block', marginBottom: 12 }}>
        {t('filtersTitle', { defaultValue: 'Filters' })}
      </Typography.Text>

      <Flex gap={8} wrap="wrap" align="center">
        {pills.map(({ key, label, options, isLoadedList }) => (
          <MultiSelectFilterPill
            key={key}
            label={label}
            options={options}
            value={draft[key] ?? []}
            onChange={values => setDraft(prev => ({ ...prev, [key]: values }))}
            searchable={Boolean(isLoadedList)}
            searchPlaceholder={t('filterSearchOptions', { defaultValue: 'Search...' })}
            emptyText={t('filterNoOptions', { defaultValue: 'No options found' })}
            loading={isLoadedList && isLoadingOptions}
          />
        ))}
      </Flex>

      {/* Shown outside the pills: "Unassigned" means their lists are never empty. */}
      {hasOptionsError && (
        <Typography.Text type="danger" role="alert" style={{ display: 'block', marginTop: 8 }}>
          {t('filterOptionsError', { defaultValue: 'Could not load the options' })}
        </Typography.Text>
      )}

      <Divider style={{ margin: '12px 0' }} />

      <Flex justify="space-between" align="center">
        <Button
          size="small"
          disabled={!countSelected(draft)}
          onClick={() => apply({})}
          style={{ borderRadius: 7 }}
        >
          {t('filterClear', { defaultValue: 'Clear' })}
        </Button>
        <Button
          type="primary"
          size="small"
          onClick={() => apply(draft)}
          style={{ borderRadius: 7 }}
        >
          {t('filterApply', { defaultValue: 'Apply' })}
        </Button>
      </Flex>
    </div>
  );

  return (
    <Popover
      content={content}
      trigger="click"
      placement="bottomRight"
      open={isOpen}
      onOpenChange={handleOpenChange}
      styles={{ root: { padding: 0 }, body: { padding: '12px 16px', borderRadius: 8 } }}
    >
      <Button
        icon={<FilterOutlined />}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        // Default control size, so it is as easy to spot as the other header buttons.
        style={
          isOpen || activeCount > 0
            ? { borderColor: token.colorPrimary, color: token.colorPrimary }
            : undefined
        }
      >
        {t('filterButton', { defaultValue: 'Filter' })}
        {activeCount > 0 && (
          <Badge
            count={activeCount}
            size="small"
            style={{ marginLeft: 4, backgroundColor: token.colorPrimary }}
          />
        )}
      </Button>
    </Popover>
  );
};

export default TeamMembersFilters;
