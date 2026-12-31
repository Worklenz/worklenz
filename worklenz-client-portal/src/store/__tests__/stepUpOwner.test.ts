import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { clientPortalApi } from '../api';
import { STEP_UP_REQUIRED_EVENT } from '@/utils/stepUp';

describe('a refusal that asks for an email code', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['is shown to the person who sent the request', 'one', 1],
    ['is not shown to the person who signed in meanwhile', 'two', 0],
  ])('%s', async (_name, nextUser, times) => {
    const store = configureStore({
      reducer: {
        auth: (state: { user: { id: string } } = { user: { id: 'one' } }, action: { type: string; id?: string }) =>
          action.type === 'signIn' ? { user: { id: action.id! } } : state,
        [clientPortalApi.reducerPath]: clientPortalApi.reducer,
      },
      middleware: getDefault => getDefault().concat(clientPortalApi.middleware),
    });
    vi.stubGlobal('fetch', async () => {
      store.dispatch({ type: 'signIn', id: nextUser });
      return new Response(JSON.stringify({ body: { code: 'STEP_UP_REQUIRED' } }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const listener = vi.fn();
    window.addEventListener(STEP_UP_REQUIRED_EVENT, listener);
    await store.dispatch(clientPortalApi.endpoints.payInvoice.initiate({ id: 'i', paymentData: {} }));
    window.removeEventListener(STEP_UP_REQUIRED_EVENT, listener);
    expect(listener).toHaveBeenCalledTimes(times);
  });
});
