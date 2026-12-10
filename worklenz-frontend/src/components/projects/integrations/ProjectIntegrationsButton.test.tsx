import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ProjectIntegrationsButton } from './ProjectIntegrationsButton';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: { defaultValue?: string }) => options?.defaultValue,
  }),
}));
vi.mock('./ProjectIntegrationCenterModal', () => ({
  ProjectIntegrationCenterModal: ({
    open,
    projectId,
    projectName,
    initialSelectedId,
    onClose,
  }: {
    open: boolean;
    projectId: string;
    projectName?: string;
    initialSelectedId?: string;
    onClose: () => void;
  }) =>
    open ? (
      <div role="dialog">
        <span>
          {projectName}: {projectId}
        </span>
        {initialSelectedId && <span>Selected: {initialSelectedId}</span>}
        <button onClick={onClose}>Close</button>
      </div>
    ) : null,
}));

function Location() {
  return <span data-testid="search">{useLocation().search}</span>;
}

const renderButton = (url = '/worklenz/projects/project-1') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <ProjectIntegrationsButton projectId="project-1" projectName="Planning" />
      <Location />
    </MemoryRouter>
  );

describe('project integrations button', () => {
  it.each(['click', 'Enter', 'Space'])(
    'opens the project center directly with %s and can reopen',
    async activation => {
      const user = userEvent.setup();
      renderButton();
      const button = screen.getByRole('button', { name: 'Integrations' });
      expect(button).toHaveTextContent('Integrations');
      if (activation === 'click') await user.click(button);
      else {
        button.focus();
        await user.keyboard(activation === 'Enter' ? '{Enter}' : ' ');
      }
      expect(screen.getByRole('dialog')).toHaveTextContent('Planning: project-1');
      await user.click(screen.getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await user.click(button);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    }
  );

  it('reopens on the connected integration after a sign-in returns to the project', async () => {
    renderButton(
      '/worklenz/projects/project-1?tab=tasks-list&integrations=open&connected=jira-import'
    );
    expect(await screen.findByText('Selected: jira-import')).toBeInTheDocument();
    expect(await screen.findByText('Integration connected')).toBeInTheDocument();
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=tasks-list');
  });

  it('explains a sign-in that did not complete', async () => {
    renderButton('/worklenz/projects/project-1?integrations=open&error=oauth_failed');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(
      await screen.findByText('The connection could not be completed. Try again.')
    ).toBeInTheDocument();
    expect(screen.getByTestId('search')).toHaveTextContent('');
  });
});
