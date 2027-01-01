import React from 'react';

interface EmptyStateProps {
  /** A small outline icon that hints at what belongs here. */
  icon?: React.ReactNode;
  title: React.ReactNode;
  /** One short sentence about what to do next. */
  text?: React.ReactNode;
  action?: React.ReactNode;
  /** Smaller spacing for widgets and side lists. */
  isCompact?: boolean;
}

/** The one look for "nothing here yet": icon, title, short help text and an optional button. */
export const EmptyState: React.FC<EmptyStateProps> = ({ icon, title, text, action, isCompact = false }) => (
  <div className={isCompact ? 'wl-empty wl-empty-compact' : 'wl-empty'}>
    {icon && (
      <span className="wl-empty-icon" aria-hidden>
        {icon}
      </span>
    )}
    <div className="wl-empty-title">{title}</div>
    {text && <p className="wl-empty-text">{text}</p>}
    {action && <div className="wl-empty-action">{action}</div>}
  </div>
);
