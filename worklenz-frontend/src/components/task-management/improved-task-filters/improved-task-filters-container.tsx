import React, { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import { DeferredMount } from '@/components/task-list-v2/components/DeferredMount';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { createSelector } from '@reduxjs/toolkit';
import {
  CheckOutlined,
  Dropdown,
  FlagOutlined,
  GroupOutlined,
  MenuOutlined,
  MoreOutlined,
  SettingOutlined,
  TagOutlined,
  TeamOutlined,
  UserOutlined,
  CheckCircleOutlined,
  AppstoreOutlined,
} from '@/shared/antd-imports';
import { RootState } from '@/app/store';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useFilterDataLoader } from '@/hooks/useFilterDataLoader';
import { selectOrderedStatuses } from '@/features/taskAttributes/taskStatus.selectors';
import {
  fetchTasksV3,
  setArchived as setTaskManagementArchived,
  setSearch as setTaskManagementSearch,
  setSort,
  selectArchived,
  toggleArchived as toggleTaskManagementArchived,
} from '@/features/task-management/task-management.slice';
import { selectSortField } from '@/features/task-management/task-management.selectors';
import {
  isGroupingType,
  selectCurrentGrouping,
  setCurrentGrouping,
} from '@/features/task-management/grouping.slice';
import { setLabels, setMembers, setPriorities, setFields, setStatuses, setPhases, persistFilters, setSearch as setTasksSearch } from '@/features/tasks/tasks.slice';
import {
  IGroupBy,
  fetchEnhancedKanbanGroups,
  setArchived as setKanbanArchived,
  setGroupBy as setKanbanGroupBy,
  setLabelSelection,
  setPriorities as setKanbanPriorities,
  setSearch as setKanbanSearch,
  setTaskAssigneeSelection,
  setKanbanStatuses,
  setKanbanPhases,
} from '@/features/enhanced-kanban/enhanced-kanban.slice';
import AssigneeScopeIndicator from '@/components/task-management/assignee-scope-indicator';
import { useAuthService } from '@/hooks/useAuth';
import useIsProjectManager from '@/hooks/useIsProjectManager';
import { FieldsDropdown } from './fields-dropdown';
import { FilterDropdown } from './filter-dropdown';
import { Filters } from './filters-panel';
import { isSoftwareProjectType } from '@/lib/project/software-project';
import { isListTabKey } from '@/features/projects/singleProject/saved-views/saved-view-config';
import { SearchFilter } from './search-filter';
import { SoftwareQuickFilterChips } from './software-quick-filter-chips';
import { resetSoftwareQuickFilters } from '@/features/projects/singleProject/quick-filters/software-quick-filters.slice';
import { SortDropdown } from './sort-dropdown';
import { FilteredTaskExportButton } from './filtered-task-export-button';
import { FilterSection, ImprovedTaskFiltersProps } from './types';
import { projectsApiService } from '@/api/projects/projects.api.service';

const ManageStatusModal = lazy(() => import('@/components/task-management/ManageStatusModal'));
const ManagePhaseModal = lazy(() => import('@/components/task-management/ManagePhaseModal'));

const FILTER_DEBOUNCE_DELAY = 300;
const SEARCH_DEBOUNCE_DELAY = 500;

const selectFilterData = createSelector(
  [
    (state: any) => state.priorityReducer.priorities,
    (state: any) => state.taskReducer.priorities,
    (state: any) => state.boardReducer.priorities,
    (state: any) => state.taskReducer.labels,
    (state: any) => state.boardReducer.labels,
    (state: any) => state.taskReducer.taskAssignees,
    (state: any) => state.boardReducer.taskAssignees,
    (state: any) => state.projectReducer.project,
    (state: any) => state.enhancedKanbanReducer.originalTaskAssignees,
    (state: any) => state.enhancedKanbanReducer.originalLabels,
    (state: any) => state.enhancedKanbanReducer.priorities,
    (state: any) => state.taskReducer.statuses,
    (state: any) => state.taskReducer.phases,
    selectOrderedStatuses,
    (state: any) => state.phaseReducer.phaseList,
    (state: any) => state.enhancedKanbanReducer.statuses,
    (state: any) => state.enhancedKanbanReducer.phases,
  ],
  (
    priorities,
    taskPriorities,
    boardPriorities,
    taskLabels,
    boardLabels,
    taskAssignees,
    boardAssignees,
    project,
    kanbanOriginalTaskAssignees,
    kanbanOriginalLabels,
    kanbanPriorities,
    taskStatuses,
    taskPhases,
    allStatuses,
    allPhases,
    kanbanStatuses,
    kanbanPhases
  ) => ({
    priorities: priorities || [],
    taskPriorities: taskPriorities || [],
    boardPriorities: boardPriorities || [],
    taskLabels: taskLabels || [],
    boardLabels: boardLabels || [],
    taskAssignees: taskAssignees || [],
    boardAssignees: boardAssignees || [],
    project,
    selectedPriorities: taskPriorities || [],
    selectedStatuses: taskStatuses || [],
    selectedPhases: taskPhases || [],
    allStatuses: allStatuses || [],
    allPhases: allPhases || [],
    kanbanTaskAssignees: kanbanOriginalTaskAssignees || [],
    kanbanLabels: kanbanOriginalLabels || [],
    kanbanPriorities: kanbanPriorities || [],
    kanbanStatuses: kanbanStatuses || [],
    kanbanPhases: kanbanPhases || [],
  })
);

function createDebouncedFunction<T extends (...args: any[]) => void>(
  func: T,
  delay: number
): T & { cancel: () => void } {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  const debouncedFunc = ((...args: any[]) => {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
    timeoutId = setTimeout(() => {
      func(...args);
      timeoutId = null;
    }, delay);
  }) as T & { cancel: () => void };

  debouncedFunc.cancel = () => {
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
  };

  return debouncedFunc;
}

const useFilterData = (position: 'board' | 'list'): FilterSection[] => {
  const { t } = useTranslation('task-list-filters');
  const [searchParams] = useSearchParams();
  const filterData = useAppSelector(selectFilterData);
  const currentGrouping = useAppSelector(selectCurrentGrouping);
  const kanbanState = useAppSelector((state: RootState) => state.enhancedKanbanReducer);
  const kanbanProject = useAppSelector((state: RootState) => state.projectReducer.project);
  const isBoard = position === 'board';
  const tab = searchParams.get('tab');
  const currentProjectView = isListTabKey(tab) ? 'list' : 'kanban';
  const isSoftwareProject = isSoftwareProjectType(kanbanProject?.project_type);
  const phaseLabel = isSoftwareProject
    ? t('sprintText', { defaultValue: 'Sprint' })
    : t('phaseText', { defaultValue: 'Phase' });
  const assigneeLabel = isSoftwareProject
    ? t('assigneeText', { defaultValue: 'Assignee' })
    : t('membersText', { defaultValue: 'Members' });
  const assigneeIcon = isSoftwareProject ? UserOutlined : TeamOutlined;
  const groupByOptions = useMemo(
    () => [
      { id: 'status', label: t('statusText', { defaultValue: 'Status' }), value: 'status' },
      { id: 'priority', label: t('priorityText', { defaultValue: 'Priority' }), value: 'priority' },
      { id: 'phase', label: phaseLabel, value: 'phase' },
      ...(isSoftwareProject ? [{ id: 'assignee', label: assigneeLabel, value: 'assignee' }] : []),
    ],
    [t, phaseLabel, assigneeLabel, isSoftwareProject]
  );

  const sections = useMemo<FilterSection[]>(() => {
    if (isBoard) {
      const currentPriorities = kanbanState.priorities || [];
      const currentLabels = kanbanState.labels || [];
      const currentAssignees = kanbanState.taskAssignees || [];
      const groupByValue = kanbanState.groupBy || 'status';

      return [
        {
          id: 'priority',
          label: t('priorityText', { defaultValue: 'Priority' }),
          options: filterData.priorities.map((p: any) => ({
            id: p.id,
            value: p.id,
            label: p.name,
            color: p.color_code,
          })),
          selectedValues: currentPriorities,
          multiSelect: true,
          searchable: false,
          icon: FlagOutlined,
        },
        {
          id: 'status',
          label: t('statusText', { defaultValue: 'Status' }),
          options: filterData.allStatuses.map((s: any) => ({
            id: s.id,
            value: s.id,
            label: s.name,
            color: s.color_code,
          })),
          selectedValues: filterData.kanbanStatuses.map((s: any) => s.id || '').filter(Boolean),
          multiSelect: true,
          searchable: true,
          icon: CheckCircleOutlined,
        },
        {
          id: 'phase',
          label: phaseLabel,
          options: filterData.allPhases.map((p: any) => ({
            id: p.id,
            value: p.id,
            label: p.name,
            color: p.color_code,
          })),
          selectedValues: filterData.kanbanPhases,
          multiSelect: true,
          searchable: true,
          icon: AppstoreOutlined,
        },
        {
          id: 'assignees',
          label: assigneeLabel,
          icon: assigneeIcon,
          multiSelect: true,
          searchable: true,
          selectedValues: currentAssignees
            .filter((m: any) => m.selected && m.id)
            .map((m: any) => m.id || ''),
          options: filterData.kanbanTaskAssignees.map((assignee: any) => ({
            id: assignee.id || '',
            label: assignee.name || '',
            value: assignee.id || '',
            avatar: assignee.avatar_url,
            selected: assignee.selected,
          })),
        },
        {
          id: 'labels',
          label: t('labelsText', { defaultValue: 'Labels' }),
          icon: TagOutlined,
          multiSelect: true,
          searchable: true,
          selectedValues: currentLabels
            .filter((l: any) => l.selected && l.id)
            .map((l: any) => l.id || ''),
          options: filterData.kanbanLabels.map((label: any) => ({
            id: label.id || '',
            label: label.name || '',
            value: label.id || '',
            color: label.color_code,
            selected: label.selected,
          })),
        },
        {
          id: 'groupBy',
          label: t('groupByText', { defaultValue: 'Group by' }),
          icon: GroupOutlined,
          multiSelect: false,
          searchable: false,
          selectedValues: [groupByValue],
          options: groupByOptions,
        },
      ];
    }

    const currentLabels =
      currentProjectView === 'list' ? filterData.taskLabels : filterData.boardLabels;
    const currentAssignees =
      currentProjectView === 'list' ? filterData.taskAssignees : filterData.boardAssignees;
    const groupByValue = currentGrouping || 'status';

    return [
      {
        id: 'priority',
        label: t('priorityText', { defaultValue: 'Priority' }),
        options: filterData.priorities.map((p: any) => ({
          id: p.id,
          value: p.id,
          label: p.name,
          color: p.color_code,
        })),
        selectedValues: filterData.selectedPriorities,
        multiSelect: true,
        searchable: false,
        icon: FlagOutlined,
      },
      {
        id: 'status',
        label: t('statusText', { defaultValue: 'Status' }),
        options: filterData.allStatuses.map((s: any) => ({
          id: s.id,
          value: s.id,
          label: s.name,
          color: s.color_code,
        })),
        selectedValues: filterData.selectedStatuses.map((s: any) => s.id || '').filter(Boolean),
        multiSelect: true,
        searchable: true,
        icon: CheckCircleOutlined,
      },
      {
        id: 'phase',
        label: phaseLabel,
        options: filterData.allPhases.map((p: any) => ({
          id: p.id,
          value: p.id,
          label: p.name,
          color: p.color_code,
        })),
        selectedValues: filterData.selectedPhases,
        multiSelect: true,
        searchable: true,
        icon: AppstoreOutlined,
      },
      {
        id: 'assignees',
        label: assigneeLabel,
        icon: assigneeIcon,
        multiSelect: true,
        searchable: true,
        selectedValues: currentAssignees
          .filter((m: any) => m.selected && m.id)
          .map((m: any) => m.id || ''),
        options: currentAssignees.map((assignee: any) => ({
          id: assignee.id || '',
          label: assignee.name || '',
          value: assignee.id || '',
          avatar: assignee.avatar_url,
          selected: assignee.selected,
        })),
      },
      {
        id: 'labels',
        label: t('labelsText', { defaultValue: 'Labels' }),
        icon: TagOutlined,
        multiSelect: true,
        searchable: true,
        selectedValues: currentLabels
          .filter((l: any) => l.selected && l.id)
          .map((l: any) => l.id || ''),
        options: currentLabels.map((label: any) => ({
          id: label.id || '',
          label: label.name || '',
          value: label.id || '',
          color: label.color_code,
          selected: label.selected,
        })),
      },
      {
        id: 'groupBy',
        label: t('groupByText', { defaultValue: 'Group by' }),
        icon: GroupOutlined,
        multiSelect: false,
        searchable: false,
        selectedValues: [groupByValue],
        options: groupByOptions,
      },
    ];
  }, [
    isBoard,
    kanbanState,
    kanbanProject,
    filterData,
    currentProjectView,
    t,
    currentGrouping,
    phaseLabel,
    assigneeLabel,
    assigneeIcon,
    groupByOptions,
  ]);

  return useMemo(
    () => (isSoftwareProject ? prioritizeAssigneeSection(sections) : sections),
    [isSoftwareProject, sections]
  );
};

const GROUP_BY_MENU_KEY_PREFIX = 'group-by-';

/** Software teams filter by assignee most often, so it leads the filter bar. */
const prioritizeAssigneeSection = (sections: FilterSection[]): FilterSection[] => {
  const assigneeSection = sections.find(section => section.id === 'assignees');
  if (!assigneeSection) return sections;
  return [assigneeSection, ...sections.filter(section => section.id !== 'assignees')];
};

const ImprovedTaskFiltersContainer: React.FC<ImprovedTaskFiltersProps> = ({
  position,
  className = '',
  mode = 'default',
  extraActions,
}) => {
  const { t } = useTranslation('task-list-filters');
  const dispatch = useAppDispatch();
  const currentTaskAssignees = useAppSelector(state => state.taskReducer.taskAssignees);
  const currentTaskLabels = useAppSelector(state => state.taskReducer.labels);
  const allStatuses = useAppSelector(selectOrderedStatuses);
  const kanbanState = useAppSelector((state: RootState) => state.enhancedKanbanReducer);
  const taskManagementArchived = useAppSelector(selectArchived);
  const enhancedKanbanArchived = useAppSelector(state => state.enhancedKanbanReducer.archived);
  const showArchived = position === 'list' ? taskManagementArchived : enhancedKanbanArchived;
  const { refreshFilterData } = useFilterDataLoader();
  const taskManagementSearch = useAppSelector(state => state.taskManagement?.search || '');
  const kanbanSearch = useAppSelector(state => state.enhancedKanbanReducer?.search || '');
  const searchValue = position === 'board' ? kanbanSearch : taskManagementSearch;
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);
  const [clearingFilters, setClearingFilters] = useState(false);
  const [showManageStatusModal, setShowManageStatusModal] = useState(false);
  const [showManagePhaseModal, setShowManagePhaseModal] = useState(false);
  const [showOverflowMenu, setShowOverflowMenu] = useState(false);
  const debouncedFilterChangeRef = useRef<
    (((projectId: string) => void) & { cancel: () => void }) | null
  >(null);
  const debouncedSearchChangeRef = useRef<
    (((projectId: string, value: string) => void) & { cancel: () => void }) | null
  >(null);
  const debouncedGroupBySaveRef = useRef<
    (((projectId: string, view: 'list' | 'board', groupBy: string) => void) & { cancel: () => void }) | null
  >(null);
  const filterSectionsData = useFilterData(position);
  const visibleFilterSections = useMemo(() => {
    if (mode !== 'backlog' && mode !== 'sprint') return filterSectionsData;
    // Backlog/Sprints are always grouped by sprint, so sprint filtering and grouping are fixed.
    return filterSectionsData.filter(section => section.id !== 'phase' && section.id !== 'groupBy');
  }, [filterSectionsData, mode]);
  const isDataLoaded = useMemo(() => visibleFilterSections.length > 0, [visibleFilterSections]);
  const attributeFilterSections = useMemo(
    () => visibleFilterSections.filter(section => section.id !== 'groupBy'),
    [visibleFilterSections]
  );
  const groupBySection = useMemo(
    () => visibleFilterSections.find(section => section.id === 'groupBy'),
    [visibleFilterSections]
  );
  const filterSections = visibleFilterSections;
  const isDarkMode = useAppSelector(state => state.themeReducer?.mode === 'dark');
  const isRestoringFilters = useAppSelector((state: RootState) => state.taskReducer.isRestoringFilters);
  const isSavedViewActive = useAppSelector((state: RootState) => state.taskReducer.isSavedViewActive);
  const { projectId } = useAppSelector(state => state.projectReducer);
  const isOwnerOrAdmin = useAuthService().isOwnerOrAdmin();
  const isProjectManager = useIsProjectManager();
  const canConfigure = isOwnerOrAdmin || isProjectManager;
  const projectType = useAppSelector(state => state.projectReducer.project?.project_type);
  const isSoftwareProject = isSoftwareProjectType(projectType);
  const isBacklogMode = mode === 'backlog' || mode === 'sprint';
  /** Software Backlog/Sprints and Board show only search and quick filters, like the prototype toolbar. */
  const isCompactToolbar = isSoftwareProject && (isBacklogMode || position === 'board');
  const currentGroupBySection = filterSectionsData.find(s => s.id === 'groupBy');
  const currentGroupByValue = currentGroupBySection?.selectedValues[0] || 'status';
  const sortFields = useAppSelector(state => state.taskReducer.fields);
  const taskManagementSortField = useAppSelector(selectSortField);
  const quickFiltersCount = useAppSelector(
    state => state.softwareQuickFiltersReducer.active.length
  );

  const refetchCurrentView = useCallback(() => {
    if (!projectId) return;
    if (position === 'board') {
      dispatch(fetchEnhancedKanbanGroups(projectId));
      return;
    }
    dispatch(fetchTasksV3(projectId));
  }, [dispatch, position, projectId]);

  /** Number of applied filter values, shown on the "Filters" button. */
  const appliedFilterCount = useMemo(
    () =>
      attributeFilterSections.reduce(
        (total, section) => total + section.selectedValues.length,
        0
      ) + (position === 'list' && showArchived ? 1 : 0),
    [attributeFilterSections, position, showArchived]
  );

  useEffect(() => {
    const handleResize = () => {
      const width = window.innerWidth;
      setShowOverflowMenu(width < 1024);
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const overflowMenuItems = useMemo(() => {
    const groupByMenuOptions = currentGroupBySection?.options ?? [];
    const items: any[] = [
      {
        key: 'group-by-header',
        type: 'group',
        label: (
          <span className="font-semibold">{t('groupByText', { defaultValue: 'Group by' })}</span>
        ),
        children: groupByMenuOptions.map(option => ({
          key: `${GROUP_BY_MENU_KEY_PREFIX}${option.value}`,
          label: (
            <div className="flex items-center justify-between w-full">
              <span>{option.label}</span>
              {currentGroupByValue === option.value && (
                <CheckOutlined className="text-blue-500 ml-2" />
              )}
            </div>
          ),
        })),
      },
    ];

    if (canConfigure) {
      items.push({ type: 'divider' });

      if (currentGroupByValue === 'status') {
        items.push({
          key: 'manage-statuses',
          icon: <SettingOutlined />,
          label: t('manageStatuses', { defaultValue: 'Manage Statuses' }),
        });
      } else if (currentGroupByValue === 'phase') {
        items.push({
          key: 'manage-phases',
          icon: <SettingOutlined />,
          label: isSoftwareProject
            ? t('manageSprints', { defaultValue: 'Manage Sprints' })
            : `${t('manage', { defaultValue: 'Manage' })} ${t('phasesText', { defaultValue: 'Phases' })}`,
        });
      }
    }

    return items;
  }, [currentGroupByValue, currentGroupBySection, t, canConfigure, isSoftwareProject]);

  const themeClasses = useMemo(
    () => ({
      containerBg: isDarkMode ? 'bg-[#1f1f1f]' : 'bg-white',
      containerBorder: isDarkMode ? 'border-[#303030]' : 'border-gray-200',
      buttonBg: isDarkMode ? 'bg-[#141414] hover:bg-[#262626]' : 'bg-white hover:bg-gray-50',
      buttonBorder: isDarkMode ? 'border-[#303030]' : 'border-gray-300',
      buttonText: isDarkMode ? 'text-[#d9d9d9]' : 'text-gray-700',
      dropdownBg: isDarkMode ? 'bg-[#1f1f1f]' : 'bg-white',
      dropdownBorder: isDarkMode ? 'border-[#303030]' : 'border-gray-200',
      optionText: isDarkMode ? 'text-[#d9d9d9]' : 'text-gray-700',
      optionHover: isDarkMode ? 'hover:bg-[#262626]' : 'hover:bg-gray-50',
      secondaryText: isDarkMode ? 'text-[#8c8c8c]' : 'text-gray-500',
      dividerBorder: isDarkMode ? 'border-[#404040]' : 'border-gray-200',
      pillBg: isDarkMode ? 'bg-[#141414]' : 'bg-gray-100',
      pillText: isDarkMode ? 'text-[#d9d9d9]' : 'text-gray-700',
      pillActiveBg: isDarkMode ? 'bg-gray-600' : 'bg-gray-200',
      pillActiveText: isDarkMode ? 'text-white' : 'text-gray-800',
      searchBg: isDarkMode ? 'bg-[#141414]' : 'bg-gray-50',
      searchBorder: isDarkMode ? 'border-[#303030]' : 'border-gray-300',
      searchText: isDarkMode ? 'text-[#d9d9d9]' : 'text-gray-900',
    }),
    [isDarkMode]
  );

  useEffect(() => {
    debouncedFilterChangeRef.current = createDebouncedFunction((nextProjectId: string) => {
      dispatch(fetchTasksV3(nextProjectId));
    }, FILTER_DEBOUNCE_DELAY);

    debouncedSearchChangeRef.current = createDebouncedFunction(
      (nextProjectId: string, value: string) => {
        dispatch(setTaskManagementSearch(value));
        dispatch(setTasksSearch(value));
        if (!isRestoringFilters) {
          dispatch(persistFilters());
        }
        dispatch(fetchTasksV3(nextProjectId));
      },
      SEARCH_DEBOUNCE_DELAY
    );

    debouncedGroupBySaveRef.current = createDebouncedFunction(
      (nextProjectId: string, view: 'list' | 'board', groupBy: string) => {
        const body =
          view === 'list'
            ? { project_id: nextProjectId, task_list_group_by: groupBy }
            : { project_id: nextProjectId, board_group_by: groupBy };
        projectsApiService.updateDefaultTab(body).catch(err => {
          console.warn('Failed to save group-by preference:', err);
        });
      },
      800
    );

    return () => {
      debouncedFilterChangeRef.current?.cancel();
      debouncedSearchChangeRef.current?.cancel();
      debouncedGroupBySaveRef.current?.cancel();
    };
  }, [dispatch, isRestoringFilters]);

  const activeFiltersCount = useMemo(() => {
    // Hidden filters (e.g. the Board's automatic active-sprint filter) are not user-visible here.
    if (isCompactToolbar) return (searchValue ? 1 : 0) + quickFiltersCount;
    const count = filterSections.reduce(
      (acc, section) => (section.id === 'groupBy' ? acc : acc + section.selectedValues.length),
      0
    );
    const sortFieldsCount = position === 'list' ? sortFields.length : 0;
    const taskManagementSortCount = position === 'list' && taskManagementSortField ? 1 : 0;
    return (
      count + (searchValue ? 1 : 0) + sortFieldsCount + taskManagementSortCount + quickFiltersCount
    );
  }, [
    filterSections,
    searchValue,
    sortFields,
    taskManagementSortField,
    position,
    quickFiltersCount,
    isCompactToolbar,
  ]);

  /** Filters that gate the Export button (excludes sort / groupBy). */
  const hasActiveFiltersForExport = useMemo(() => {
    const filterCount = filterSections.reduce(
      (acc, section) => (section.id === 'groupBy' ? acc : acc + section.selectedValues.length),
      0
    );
    return filterCount + (searchValue ? 1 : 0) > 0;
  }, [filterSections, searchValue]);

  const handleDropdownToggle = useCallback((sectionId: string) => {
    setOpenDropdown(current => (current === sectionId ? null : sectionId));
  }, []);

  const handleDropdownClose = useCallback(() => {
    setOpenDropdown(null);
  }, []);

  const handleSelectionChange = useCallback(
    (sectionId: string, values: string[]) => {
      if (!projectId) return;

      if (position === 'board') {
        if (sectionId === 'groupBy' && values.length > 0) {
          dispatch(setKanbanGroupBy(values[0] as any));
          dispatch(fetchEnhancedKanbanGroups(projectId));
          // Persist board groupBy preference
          debouncedGroupBySaveRef.current?.(projectId, 'board', values[0]);
          return;
        }
        if (sectionId === 'priority') {
          dispatch(setKanbanPriorities(values));
          dispatch(fetchEnhancedKanbanGroups(projectId));
          return;
        }
        if (sectionId === 'status') {
          const updatedStatuses = allStatuses
            .filter((s: any) => values.includes(s.id))
            .map((s: any) => ({ id: s.id, name: s.name, color_code: s.color_code }));
          dispatch(setKanbanStatuses(updatedStatuses as any));
          dispatch(fetchEnhancedKanbanGroups(projectId));
          return;
        }
        if (sectionId === 'phase') {
          dispatch(setKanbanPhases(values));
          dispatch(fetchEnhancedKanbanGroups(projectId));
          return;
        }
        if (sectionId === 'assignees') {
          const currentAssignees = kanbanState.taskAssignees || [];
          currentAssignees.forEach((assignee: any) => {
            if (assignee.selected) {
              dispatch(setTaskAssigneeSelection({ id: assignee.id, selected: false }));
            }
          });
          values.forEach(id => {
            dispatch(setTaskAssigneeSelection({ id, selected: true }));
          });
          dispatch(fetchEnhancedKanbanGroups(projectId));
          return;
        }
        if (sectionId === 'labels') {
          const currentLabels = kanbanState.labels || [];
          currentLabels.forEach((label: any) => {
            if (label.selected) {
              dispatch(setLabelSelection({ id: label.id, selected: false }));
            }
          });
          values.forEach(id => {
            dispatch(setLabelSelection({ id, selected: true }));
          });
          dispatch(fetchEnhancedKanbanGroups(projectId));
        }
        return;
      }

      if (sectionId === 'groupBy' && values.length > 0) {
        if (!isGroupingType(values[0])) return;
        dispatch(setCurrentGrouping(values[0]));
        dispatch(fetchTasksV3(projectId));
        // Backlog and saved view grouping must not overwrite the List tab preference.
        if (mode !== 'backlog' && mode !== 'sprint' && !isSavedViewActive) {
          debouncedGroupBySaveRef.current?.(projectId, 'list', values[0]);
        }
        return;
      }
      if (sectionId === 'priority') {
        dispatch(setPriorities(values));
        if (!isRestoringFilters) {
          dispatch(persistFilters());
        }
        dispatch(fetchTasksV3(projectId));
        return;
      }
      if (sectionId === 'status') {
        const updatedStatuses = allStatuses
          .filter((s: any) => values.includes(s.id))
          .map((s: any) => ({ id: s.id, name: s.name, color_code: s.color_code }));
        dispatch(setStatuses(updatedStatuses as any));
        if (!isRestoringFilters) {
          dispatch(persistFilters());
        }
        dispatch(fetchTasksV3(projectId));
        return;
      }
      if (sectionId === 'phase') {
        dispatch(setPhases(values));
        if (!isRestoringFilters) {
          dispatch(persistFilters());
        }
        dispatch(fetchTasksV3(projectId));
        return;
      }
      if (sectionId === 'assignees') {
        const updatedAssignees = currentTaskAssignees.map(member => ({
          ...member,
          selected: values.includes(member.id || ''),
        }));
        dispatch(setMembers(updatedAssignees));
        if (!isRestoringFilters) {
          dispatch(persistFilters());
        }
        dispatch(fetchTasksV3(projectId));
        return;
      }
      if (sectionId === 'labels') {
        const updatedLabels = currentTaskLabels.map(label => ({
          ...label,
          selected: values.includes(label.id || ''),
        }));
        dispatch(setLabels(updatedLabels));
        if (!isRestoringFilters) {
          dispatch(persistFilters());
        }
        dispatch(fetchTasksV3(projectId));
      }
    },
    [dispatch, projectId, position, currentTaskAssignees, currentTaskLabels, kanbanState, allStatuses, isRestoringFilters, mode, isSavedViewActive]
  );

  const handleSearchChange = useCallback(
    (value: string) => {
      if (!projectId) return;

      if (position === 'board') {
        dispatch(setKanbanSearch(value));
        dispatch(fetchEnhancedKanbanGroups(projectId));
        return;
      }

      dispatch(setTaskManagementSearch(value));
      debouncedSearchChangeRef.current?.(projectId, value);
    },
    [dispatch, projectId, position]
  );

  const clearCompactToolbarFilters = useCallback(() => {
    if (!projectId) return;
    debouncedSearchChangeRef.current?.cancel();
    dispatch(resetSoftwareQuickFilters());
    if (position === 'board') {
      dispatch(setKanbanSearch(''));
    } else {
      dispatch(setTaskManagementSearch(''));
      dispatch(setTasksSearch(''));
    }
    refetchCurrentView();
  }, [dispatch, position, projectId, refetchCurrentView]);

  const clearAllFilters = useCallback(async () => {
    if (!projectId || clearingFilters) return;
    if (isCompactToolbar) {
      clearCompactToolbarFilters();
      return;
    }

    setClearingFilters(true);

    try {
      debouncedFilterChangeRef.current?.cancel();
      debouncedSearchChangeRef.current?.cancel();

      dispatch(setTaskManagementSearch(''));
      dispatch(setTasksSearch(''));
      dispatch(resetSoftwareQuickFilters());
      const clearedLabels = currentTaskLabels.map(label => ({
        ...label,
        selected: false,
      }));
      dispatch(setLabels(clearedLabels));

      const clearedAssignees = currentTaskAssignees.map(member => ({
        ...member,
        selected: false,
      }));
      dispatch(setMembers(clearedAssignees));
      dispatch(setPriorities([]));
      dispatch(setStatuses([]));
      dispatch(setPhases([]));
      dispatch(setFields([]));
      dispatch(setSort({ field: '', order: 'ASC' }));

      if (position === 'list') {
        dispatch(setTaskManagementArchived(false));
      } else {
        dispatch(setKanbanArchived(false));
        // Clear board-specific filter state
        dispatch(setKanbanStatuses([]));
        dispatch(setKanbanPhases([]));
        dispatch(setKanbanPriorities([]));
      }

      if (!isRestoringFilters) {
        dispatch(persistFilters());
      }

      setTimeout(() => {
        dispatch(fetchTasksV3(projectId));
        if (position === 'board') dispatch(fetchEnhancedKanbanGroups(projectId));
        setTimeout(() => setClearingFilters(false), 100);
      }, 0);
    } catch (error) {
      console.error('Error clearing filters:', error);
      setClearingFilters(false);
    }
  }, [
    projectId,
    dispatch,
    currentTaskLabels,
    currentTaskAssignees,
    clearingFilters,
    position,
    isRestoringFilters,
    isCompactToolbar,
    clearCompactToolbarFilters,
  ]);

  const clearAttributeFilters = useCallback(async () => {
    if (!projectId || clearingFilters) return;

    setClearingFilters(true);

    try {
      debouncedFilterChangeRef.current?.cancel();

      if (position === 'board') {
        const currentLabels = kanbanState.labels || [];
        currentLabels.forEach((label: any) => {
          if (label.selected) {
            dispatch(setLabelSelection({ id: label.id, selected: false }));
          }
        });
        const currentAssignees = kanbanState.taskAssignees || [];
        currentAssignees.forEach((assignee: any) => {
          if (assignee.selected) {
            dispatch(setTaskAssigneeSelection({ id: assignee.id, selected: false }));
          }
        });
        dispatch(setKanbanPriorities([]));
        dispatch(setKanbanStatuses([]));
        dispatch(setKanbanPhases([]));
      } else {
        const clearedLabels = currentTaskLabels.map(label => ({
          ...label,
          selected: false,
        }));
        dispatch(setLabels(clearedLabels));

        const clearedAssignees = currentTaskAssignees.map(member => ({
          ...member,
          selected: false,
        }));
        dispatch(setMembers(clearedAssignees));
        dispatch(setPriorities([]));
        dispatch(setStatuses([]));
        dispatch(setPhases([]));
      }
      // Clear Show Archived when using Clear all in List view.
      if (position === 'list' && showArchived) {
        dispatch(toggleTaskManagementArchived());
      }

      if (!isRestoringFilters) {
        dispatch(persistFilters());
      }

      setTimeout(() => {
        if (position === 'board') {
          dispatch(fetchEnhancedKanbanGroups(projectId));
        } else {
          dispatch(fetchTasksV3(projectId));
        }
        setTimeout(() => setClearingFilters(false), 100);
      }, 0);
    } catch (error) {
      console.error('Error clearing attribute filters:', error);
      setClearingFilters(false);
    }
  }, [
    projectId,
    clearingFilters,
    position,
    showArchived,
    kanbanState.labels,
    kanbanState.taskAssignees,
    currentTaskLabels,
    currentTaskAssignees,
    isRestoringFilters,
    dispatch,
  ]);

  const toggleArchived = useCallback(() => {
    if (position === 'board') {
      dispatch(setKanbanArchived(!showArchived));
      if (projectId) {
        dispatch(fetchEnhancedKanbanGroups(projectId));
      }
      return;
    }

    dispatch(toggleTaskManagementArchived());
    if (!isRestoringFilters) {
      dispatch(persistFilters());
    }
    if (projectId) {
      dispatch(fetchTasksV3(projectId));
    }
  }, [dispatch, projectId, position, showArchived, isRestoringFilters]);

  const handleOverflowMenuClick = (info: { key: string }) => {
    const { key } = info;

    if (key.startsWith(GROUP_BY_MENU_KEY_PREFIX)) {
      const grouping = key.slice(GROUP_BY_MENU_KEY_PREFIX.length);
      if (!isGroupingType(grouping)) return;
      if (position === 'board') {
        dispatch(setKanbanGroupBy(grouping as IGroupBy));
        if (projectId) dispatch(fetchEnhancedKanbanGroups(projectId));
      } else {
        dispatch(setCurrentGrouping(grouping));
        if (projectId) dispatch(fetchTasksV3(projectId));
      }
      if (projectId && !isBacklogMode && !(position === 'list' && isSavedViewActive)) {
        debouncedGroupBySaveRef.current?.(projectId, position === 'board' ? 'board' : 'list', grouping);
      }
      return;
    }

    if (key === 'manage-statuses') {
      setShowManageStatusModal(true);
      return;
    }

    if (key === 'manage-phases') {
      setShowManagePhaseModal(true);
    }
  };

  return (
    <div
      className={`${themeClasses.containerBg} border ${themeClasses.containerBorder} rounded-md p-1.5 shadow-sm ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 min-h-[36px]">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
          <SearchFilter
            value={searchValue}
            onChange={handleSearchChange}
            variant={isSoftwareProject ? 'inline' : 'collapsible'}
            placeholder={
              isSoftwareProject
                ? t('searchWork', { defaultValue: 'Search work…' })
                : mode === 'backlog'
                  ? t('searchBacklog', { defaultValue: 'Search backlog issues...' })
                  : t('searchTasks', { defaultValue: 'Search tasks by name or key...' })
            }
            themeClasses={themeClasses}
          />

          {isSoftwareProject && <SoftwareQuickFilterChips onChange={refetchCurrentView} />}

          {position === 'list' && !isCompactToolbar && (
            <SortDropdown
              themeClasses={themeClasses}
              isDarkMode={isDarkMode}
            />
          )}

          {position === 'board' && !isSoftwareProject && (
            <label
              className={`inline-flex items-center gap-2 cursor-pointer px-2.5 py-1.5 rounded-md border text-xs ${themeClasses.buttonBg} ${themeClasses.buttonBorder} ${themeClasses.buttonText}`}
            >
              <input
                type="checkbox"
                checked={showArchived}
                onChange={toggleArchived}
                className={`w-3.5 h-3.5 rounded focus:ring-2 focus:ring-gray-500 focus:ring-offset-2 ${isDarkMode
                  ? 'border-[#303030] bg-[#141414] focus:ring-offset-gray-800'
                  : 'border-gray-300 bg-white focus:ring-offset-white'
                  }`}
              />
              <span>{t('showArchivedText', { defaultValue: 'Show Archived' })}</span>
            </label>
          )}

          {isCompactToolbar ? null : isDataLoaded ? (
            <>
              {attributeFilterSections.length > 0 && (
                <Filters
                  allSections={attributeFilterSections}
                  appliedFilterCount={appliedFilterCount}
                  openDropdown={openDropdown}
                  onDropdownToggle={handleDropdownToggle}
                  onDropdownClose={handleDropdownClose}
                  onSelectionChange={handleSelectionChange}
                  themeClasses={themeClasses}
                  isDarkMode={isDarkMode}
                  onClearAttributeFilters={clearAttributeFilters}
                  onManageStatus={() => setShowManageStatusModal(true)}
                  onManagePhase={() => setShowManagePhaseModal(true)}
                  showArchived={position === 'list' ? showArchived : undefined}
                  onToggleArchived={position === 'list' ? toggleArchived : undefined}
                />
              )}

              {groupBySection && !showOverflowMenu && (
                <FilterDropdown
                  key={groupBySection.id}
                  section={groupBySection}
                  onSelectionChange={handleSelectionChange}
                  isOpen={openDropdown === groupBySection.id}
                  onToggle={() => handleDropdownToggle(groupBySection.id)}
                  onClose={handleDropdownClose}
                  themeClasses={themeClasses}
                  isDarkMode={isDarkMode}
                  onManageStatus={() => setShowManageStatusModal(true)}
                  onManagePhase={() => setShowManagePhaseModal(true)}
                />
              )}
            </>
          ) : (
            <div
              className={`flex items-center gap-2 px-2.5 py-1.5 text-xs ${themeClasses.secondaryText}`}
            >
              <div className="animate-spin rounded-full h-3.5 w-3.5 border-b-2 border-gray-500"></div>
              <span>{t('loadingFilters', { defaultValue: 'Loading Filters' })}</span>
            </div>
          )}

          {showOverflowMenu && !isBacklogMode && (
            <Dropdown
              className="task-filters-overflow-menu"
              menu={{
                items: overflowMenuItems,
                onClick: handleOverflowMenuClick,
              }}
              trigger={['click']}
              placement="bottomLeft"
            >
              <button
                aria-label={t('more', { defaultValue: 'More' })}
                className={`
                  inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md
                  border transition-all duration-200 ease-in-out flex-shrink-0
                  ${themeClasses.buttonBg} ${themeClasses.buttonBorder} ${themeClasses.buttonText}
                  hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-inset active:ring-0
                `}
              >
                <MenuOutlined className="w-3.5 h-3.5" />
                <span>{t('more', { defaultValue: 'More' })}</span>
              </button>
            </Dropdown>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 ml-auto min-w-0 shrink-0">
          <AssigneeScopeIndicator />

          {extraActions}

          {!isCompactToolbar && (
            <FilteredTaskExportButton
              position={position}
              hasActiveFilters={hasActiveFiltersForExport}
              isDarkMode={isDarkMode}
            />
          )}

          {position === 'list' && (
            <FieldsDropdown
              themeClasses={themeClasses}
              isDarkMode={isDarkMode}
              createDebouncedFunction={createDebouncedFunction}
            />
          )}

          {isCompactToolbar && (
            <Dropdown
              menu={{
                items: [
                  {
                    key: 'show-archived',
                    label: (
                      <div
                        role="menuitemcheckbox"
                        aria-checked={showArchived}
                        className="inline-flex items-center gap-2 w-full min-w-[160px]"
                      >
                        <span
                          className={`
                            inline-flex items-center justify-center w-3.5 h-3.5 border rounded
                            ${
                              showArchived
                                ? 'bg-gray-600 border-gray-600 text-white'
                                : isDarkMode
                                  ? 'border-gray-600'
                                  : 'border-gray-300'
                            }
                          `}
                        >
                          {showArchived && <CheckOutlined className="text-[10px]" />}
                        </span>
                        <span>
                          {t('showArchivedText', { defaultValue: 'Show Archived' })}
                        </span>
                      </div>
                    ),
                  },
                ],
                onClick: ({ key }) => {
                  if (key === 'show-archived') {
                    toggleArchived();
                  }
                },
              }}
              trigger={['click']}
              placement="bottomRight"
            >
              <button
                type="button"
                aria-label={t('optionsMenu', { defaultValue: 'Options' })}
                title={t('optionsMenu', { defaultValue: 'Options' })}
                className={`
                  inline-flex h-[30px] box-border items-center justify-center px-2 py-0 text-xs font-medium rounded-md
                  border transition-all duration-200 ease-in-out flex-shrink-0
                  ${themeClasses.buttonBg} ${themeClasses.buttonBorder} ${themeClasses.buttonText}
                  hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-inset
                `}
              >
                <MoreOutlined className="w-3.5 h-3.5" />
              </button>
            </Dropdown>
          )}
        </div>
      </div>

      <DeferredMount isOpen={showManageStatusModal}>
        <Suspense fallback={null}>
          <ManageStatusModal
            open={showManageStatusModal}
            onClose={() => {
              setShowManageStatusModal(false);
              refreshFilterData();
            }}
            projectId={projectId || undefined}
          />
        </Suspense>
      </DeferredMount>

      <DeferredMount isOpen={showManagePhaseModal}>
        <Suspense fallback={null}>
          <ManagePhaseModal
            open={showManagePhaseModal}
            onClose={() => {
              setShowManagePhaseModal(false);
              refreshFilterData();
            }}
            projectId={projectId || undefined}
          />
        </Suspense>
      </DeferredMount>
    </div>
  );
};

export default React.memo(ImprovedTaskFiltersContainer);
