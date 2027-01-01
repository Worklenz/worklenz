import React from 'react';

export interface FilterOption {
  id: string;
  label: string;
  value: string;
  color?: string;
  avatar?: string;
  count?: number;
  selected?: boolean;
}

export interface FilterSection {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  options: FilterOption[];
  selectedValues: string[];
  multiSelect: boolean;
  searchable?: boolean;
}

export interface ThemeClasses {
  optionText: string;
  optionHover: string;
  secondaryText: string;
  dividerBorder: string;
}

export interface ImprovedTaskFiltersProps {
  position: 'board' | 'list';
  className?: string;
  /** Backlog mode hides sprint/phase and group-by filters. */
  mode?: 'default' | 'backlog' | 'sprint';
  /** Rendered at the right end of the toolbar row. */
  extraActions?: React.ReactNode;
}
