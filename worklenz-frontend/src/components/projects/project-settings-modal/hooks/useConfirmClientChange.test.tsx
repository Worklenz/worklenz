import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Form } from 'antd';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ProjectClientSection from '../../project-drawer/project-client-section/project-client-section';
import { IClientsViewModel } from '@/types/client.types';
import { IProjectViewModel } from '@/types/project/projectViewModel.types';
import { hasClientChanged, useConfirmClientChange } from './useConfirmClientChange';

vi.mock('@/shared/antd-imports', async () => ({
  ...(await import('antd')),
  QuestionCircleOutlined: () => null,
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => vi.fn() }));
vi.mock('@/features/settings/client/clientSlice', () => ({ createClient: vi.fn() }));
vi.mock('@/api/clients/clients.api.service', () => ({
  clientsApiService: {
    getClientsLookup: async () => ({
      done: true,
      body: [
        { id: 'a', name: 'Alpha', company_name: 'Alpha Ltd' },
        { id: 'b', name: 'Beta', company_name: 'Beta Ltd' },
      ],
    }),
  },
}));
const t = (key: string, options?: { defaultValue: string }) => options?.defaultValue ?? key;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t }) }));

afterEach(cleanup);

const PROJECT = { client_id: 'a', client_name: 'Alpha', client_company_name: 'Alpha Ltd', client_portal_enabled: true } as IProjectViewModel;

describe('hasClientChanged', () => {
  it.each([
    ['nothing changed', { client_id: 'a', client_name: 'Alpha' }, false],
    ['the same client was picked again under its company name', { client_id: 'a', client_name: 'Alpha Ltd' }, false],
    ['the same name was typed again', { client_id: '', client_name: ' alpha ' }, false],
    ['its company name was typed', { client_id: '', client_name: 'alpha ltd' }, false],
    ['another client was picked', { client_id: 'b', client_name: 'Beta' }, true],
    ['another name was typed', { client_id: '', client_name: 'Gamma' }, true],
    ['the client was cleared', { client_id: '', client_name: undefined }, true],
  ])('%s', (_label, values, expected) => {
    expect(hasClientChanged(PROJECT, values)).toBe(expected);
  });

  it('does not count a first client as a change', () => {
    expect(hasClientChanged({ client_name: null }, { client_id: 'b', client_name: 'Beta' })).toBe(false);
  });
});

const Harness = ({ project, onSave }: { project: IProjectViewModel; onSave: (values: object) => void }) => {
  const [form] = Form.useForm();
  const { confirmClientChange, contextHolder } = useConfirmClientChange();
  return (
    <Form
      form={form}
      initialValues={{ client_id: project.client_id, client_name: project.client_name }}
      onFinish={async values => {
        if (await confirmClientChange(project, values)) onSave(values);
      }}
    >
      {contextHolder}
      <ProjectClientSection
        clients={{} as IClientsViewModel}
        form={form}
        t={t as never}
        project={project}
        loadingClients={false}
        disabled={false}
      />
      <button type="submit">Save</button>
    </Form>
  );
};

const pick = async (label: string) => {
  fireEvent.mouseDown(screen.getByRole('combobox'));
  fireEvent.click(await screen.findByText(label));
};
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

describe('changing the client of a project', () => {
  it('asks first when the portal is on, and saves only after confirming', async () => {
    const onSave = vi.fn();
    render(<Harness project={PROJECT} onSave={onSave} />);
    await pick('Beta Ltd');

    save();
    expect(await screen.findByText(/turned off for this project/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(onSave).not.toHaveBeenCalled();

    save();
    const buttons = await screen.findAllByRole('button', { name: 'Change client' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ client_id: 'b', client_name: 'Beta Ltd' }));
  });

  it('also asks when it is not known whether the portal is on', async () => {
    const onSave = vi.fn();
    render(<Harness project={{ ...PROJECT, client_portal_enabled: undefined }} onSave={onSave} />);
    await pick('Beta Ltd');
    save();
    expect(await screen.findByText(/turned off for this project/)).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('asks when the portal is off but something is still shared', async () => {
    const onSave = vi.fn();
    render(
      <Harness
        project={{ ...PROJECT, client_portal_enabled: false, client_portal_has_sharing: true }}
        onSave={onSave}
      />
    );
    await pick('Beta Ltd');
    save();
    expect(await screen.findByText(/sharing settings are still saved/)).toBeTruthy();
    expect(screen.queryByText(/turned off for this project/)).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('does not ask when the portal is off and nothing is shared', async () => {
    const onSave = vi.fn();
    render(
      <Harness
        project={{ ...PROJECT, client_portal_enabled: false, client_portal_has_sharing: false }}
        onSave={onSave}
      />
    );
    await pick('Beta Ltd');
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ client_id: 'b', client_name: 'Beta Ltd' }));
  });

  it('drops the picked client when another name is typed', async () => {
    const onSave = vi.fn();
    render(<Harness project={{ ...PROJECT, client_portal_enabled: false }} onSave={onSave} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Gamma' } });
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ client_id: '', client_name: 'Gamma' }));
  });

  it('does not ask when the client stays the same', async () => {
    const onSave = vi.fn();
    render(<Harness project={PROJECT} onSave={onSave} />);
    await pick('Alpha Ltd');
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(screen.queryByText(/turned off for this project/)).toBeNull();
  });
});
