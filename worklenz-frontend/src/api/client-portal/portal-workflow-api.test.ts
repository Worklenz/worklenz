import { configureStore } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clientPortalApi } from './client-portal-api';
import { portalWorkflowApi } from './portal-workflow-api';

vi.mock('@/api/api-client', () => ({
  getCsrfToken: () => 'token',
  refreshCsrfToken: async () => 'token',
}));

const makeStore = () =>
  configureStore({
    reducer: { [clientPortalApi.reducerPath]: clientPortalApi.reducer },
    middleware: getDefault => getDefault().concat(clientPortalApi.middleware),
  });

describe('getThread', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('refreshes the lists after the read, even with nobody watching, and never loops', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: Request) => {
        urls.push(new URL(input.url, 'http://localhost').pathname.split('/threads')[1]);
        return new Response(JSON.stringify({ done: true, body: { id: 'th-1', items: [] } }), {
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );
    const store = makeStore();
    await store.dispatch(portalWorkflowApi.endpoints.getThreads.initiate());
    const thread = store.dispatch(portalWorkflowApi.endpoints.getThread.initiate('th-1'));
    await thread;
    await vi.waitFor(() => expect(urls).toHaveLength(3));
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(urls).toEqual(['', '/th-1', '']);
  });
});
