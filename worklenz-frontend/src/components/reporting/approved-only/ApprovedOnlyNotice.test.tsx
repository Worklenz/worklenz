import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { configureStore } from '@reduxjs/toolkit';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { Provider } from 'react-redux';
import approvedOnlyReducer from '@/features/reporting/approved-only/approved-only.slice';
import type { IApprovedOnlyMeta } from '@/types/common.types';
import en from '../../../../public/locales/en/time-report.json';
import { ApprovedOnlyNotice } from './ApprovedOnlyNotice';

afterEach(cleanup);

const show = async (meta?: IApprovedOnlyMeta) => {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { 'time-report': en } },
    interpolation: { escapeValue: false },
  });
  const store = configureStore({ reducer: { approvedOnlyReducer } });
  const view = render(
    <Provider store={store}>
      <I18nextProvider i18n={i18n}>
        <ApprovedOnlyNotice meta={meta} />
      </I18nextProvider>
    </Provider>
  );
  return { ...view, store };
};

const meta = (overrides: Partial<IApprovedOnlyMeta> = {}): IApprovedOnlyMeta => ({
  applied: true,
  can_show_all: false,
  pending_seconds: 6.5 * 3600,
  ...overrides,
});

describe('ApprovedOnlyNotice', () => {
  it('shows nothing while the setting is off', async () => {
    const { container } = await show(undefined);
    expect(container).toBeEmptyDOMElement();
  });

  it('labels the report and counts the pending hours, with no switch for others', async () => {
    await show(meta());
    expect(screen.getByText('Approved time only')).toBeInTheDocument();
    expect(screen.getByText('6.5 hrs pending approval')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('lets an Owner or Admin ask for all logged time', async () => {
    const { store } = await show(meta({ can_show_all: true }));
    await userEvent.click(screen.getByRole('switch', { name: 'Show all logged time' }));
    expect(store.getState().approvedOnlyReducer.showAll).toBe(true);
  });

  it('says when all logged time is shown', async () => {
    await show(meta({ applied: false, can_show_all: true }));
    expect(screen.getByText('All logged time')).toBeInTheDocument();
    expect(screen.queryByText('Approved time only')).not.toBeInTheDocument();
  });
});
