import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Avatar,
  CheckOutlined,
  SearchOutlined,
  SettingOutlined,
} from '@/shared/antd-imports';
import { AvatarNamesMap } from '@/shared/constants';
import { useAuthService } from '@/hooks/useAuth';
import useIsProjectManager from '@/hooks/useIsProjectManager';
import { useAppSelector } from '@/hooks/useAppSelector';
import { isSoftwareProjectType } from '@/lib/project/software-project';
import { FilterSection, ThemeClasses } from './types';

interface ManagePhasesButtonProps {
  onClick: () => void;
}

/** "Manage Phases" action; reads "Manage Sprints" in software projects. */
export const ManagePhasesButton: React.FC<ManagePhasesButtonProps> = ({ onClick }) => {
  const { t } = useTranslation('task-list-filters');
  const projectType = useAppSelector(state => state.projectReducer.project?.project_type);
  const label = isSoftwareProjectType(projectType)
    ? t('manageSprints', { defaultValue: 'Manage Sprints' })
    : `${t('manage', { defaultValue: 'Manage' })} ${t('phasesText', { defaultValue: 'Phases' })}`;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="wl-tool"
    >
      <SettingOutlined className="w-3.5 h-3.5" />
      {label}
    </button>
  );
};

interface FilterDropdownProps {
  section: FilterSection;
  onSelectionChange: (sectionId: string, values: string[]) => void;
  isOpen: boolean;
  onToggle: () => void;
  onClose?: () => void;
  themeClasses: ThemeClasses;
  isDarkMode: boolean;
  className?: string;
  dropdownAlign?: 'left' | 'right';
  onManageStatus?: () => void;
  onManagePhase?: () => void;
}

export const FilterDropdown: React.FC<FilterDropdownProps> = ({
  section,
  onSelectionChange,
  isOpen,
  onToggle,
  onClose,
  themeClasses,
  isDarkMode,
  className = '',
  dropdownAlign = 'left',
  onManageStatus,
  onManagePhase,
}) => {
  const { t } = useTranslation('task-list-filters');
  const isOwnerOrAdmin = useAuthService().isOwnerOrAdmin();
  const isProjectManager = useIsProjectManager();
  const canConfigure = isOwnerOrAdmin || isProjectManager;
  const [searchTerm, setSearchTerm] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);

  const filteredOptions = useMemo(() => {
    if (!section.searchable || !searchTerm.trim()) {
      return section.options;
    }

    const searchLower = searchTerm.toLowerCase();
    return section.options.filter(option => option.label.toLowerCase().includes(searchLower));
  }, [searchTerm, section.options, section.searchable]);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        if (onClose) {
          onClose();
        } else {
          onToggle();
        }
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen, onClose, onToggle]);

  useEffect(() => {
    if (!isOpen) {
      setSearchTerm('');
    }
  }, [isOpen]);

  const buttonTitle = useMemo(() => {
    if (section.id === 'groupBy' && section.selectedValues[0]) {
      const selectedOpt = section.options.find(o => o.value === section.selectedValues[0]);
      if (selectedOpt?.label) {
        return t('groupBySelected', {
          label: section.label,
          value: selectedOpt.label,
          defaultValue: '{{label}}: {{value}}',
        });
      }
      return section.label;
    }

    if (section.id !== 'groupBy' && section.selectedValues.length > 0) {
      return t('selectedCount', {
        count: section.selectedValues.length,
        label: section.label,
        defaultValue: '{{label}}: {{count}} selected',
      });
    }

    return section.label;
  }, [section, t]);

  const handleOptionToggle = useCallback(
    (optionValue: string) => {
      if (section.multiSelect) {
        const newValues = section.selectedValues.includes(optionValue)
          ? section.selectedValues.filter(v => v !== optionValue)
          : [...section.selectedValues, optionValue];
        onSelectionChange(section.id, newValues);
        return;
      }

      onSelectionChange(section.id, [optionValue]);
      // Close instead of toggling: selecting a value already closes the dropdown
      // when the section lives inside the "Filters" popover, and toggling would
      // re-open it (the shared openDropdown id is still the section's id).
      if (onClose) {
        onClose();
      } else {
        onToggle();
      }
    },
    [section, onSelectionChange, onToggle, onClose]
  );

  const selectedCount = section.selectedValues.length;
  const IconComponent = section.icon;

  return (
    <div className={`relative flex items-center ${className}`} ref={dropdownRef}>
      <button
        onClick={onToggle}
        title={buttonTitle}
        aria-label={buttonTitle}
        className={`wl-tool ${section.id !== 'groupBy' && selectedCount > 0 ? 'is-active' : ''}`}
        aria-expanded={isOpen}
        aria-haspopup="true"
      >
        <IconComponent className="w-3.5 h-3.5" />
        <span>{section.label}</span>
        {section.id === 'groupBy' && selectedCount > 0 && (
          <span className="wl-tool-value">
            {section.options.find(opt => opt.value === section.selectedValues[0])?.label}
          </span>
        )}
        {section.id !== 'groupBy' && selectedCount === 1 && (
          <span className="wl-tool-value">
            {section.options.find(opt => opt.value === section.selectedValues[0])?.label}
          </span>
        )}
        {section.id !== 'groupBy' && selectedCount > 1 && (
          <span className="wl-tool-count">
            {selectedCount}
          </span>
        )}
      </button>

      {section.id === 'groupBy' && canConfigure && (
        <div className="inline-flex items-center gap-1 ml-1">
          {section.selectedValues[0] === 'phase' && onManagePhase && (
            <ManagePhasesButton onClick={onManagePhase} />
          )}
          {section.selectedValues[0] === 'status' && (
            <button type="button" className="wl-tool" onClick={onManageStatus}>
              <SettingOutlined className="w-3.5 h-3.5" />
              {t('manageStatuses', { defaultValue: 'Manage Statuses' })}
            </button>
          )}
        </div>
      )}

      {isOpen && (
        <div
          className={`absolute top-full ${dropdownAlign === 'right' ? 'right-0' : 'left-0'
            } z-50 mt-1 w-64 wl-pop`}
        >
          {section.searchable && (
            <div className={`p-2 border-b ${themeClasses.dividerBorder}`}>
              <div className="relative w-full">
                <SearchOutlined className="absolute left-2.5 top-1/2 transform -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  placeholder={t('search', { defaultValue: 'Search' })}
                  className="wl-tool-input"
                />
              </div>
            </div>
          )}

          <div className="max-h-72 overflow-y-auto">
            {filteredOptions.length === 0 ? (
              <div className={`px-3 py-4 text-[13px] text-center ${themeClasses.secondaryText}`}>
                {t('noOptionsFound', { defaultValue: 'No options found' })}
              </div>
            ) : (
              <div className="p-1">
                {filteredOptions.map(option => {
                  const isSelected = section.selectedValues.includes(option.value);

                  return (
                    <button
                      key={option.id}
                      onClick={() => handleOptionToggle(option.value)}
                      className={`wl-option ${isSelected ? 'is-selected' : ''}`}
                    >
                      {section.id !== 'groupBy' && (
                        <div
                          className={`wl-check ${isSelected ? 'is-checked' : ''}`}
                        >
                          {isSelected && <CheckOutlined className="w-2.5 h-2.5" />}
                        </div>
                      )}

                      {option.color && (
                        <div
                          className="w-2.5 h-2.5 rounded-full"
                          style={{ backgroundColor: option.color }}
                        />
                      )}

                      {section.id === 'assignees' && (
                        <div className="flex-shrink-0">
                          {option.avatar ? (
                            <Avatar
                              src={option.avatar}
                              alt={option.label}
                              size={20}
                              style={{ width: 20, height: 20 }}
                            />
                          ) : (
                            <Avatar
                              size={20}
                              style={{
                                backgroundColor:
                                  AvatarNamesMap[option.label[0]?.toUpperCase()] || '#969ba6',
                                width: 20,
                                height: 20,
                                fontSize: 11,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              {option.label[0]?.toUpperCase()}
                            </Avatar>
                          )}
                        </div>
                      )}

                      <div className="flex-1 flex items-center justify-between">
                        <span className="truncate">{option.label}</span>
                        {option.count !== undefined && (
                          <span className="text-xs text-gray-500 dark:text-gray-400">
                            {option.count}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
