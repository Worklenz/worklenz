import { cleanup, render, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectCategoryCell from './project-category-cell';
import projectCategoriesReducer, {
  fetchProjectCategories,
} from '@/features/projects/lookups/projectCategories/projectCategoriesSlice';
import themeReducer from '@/features/theme/themeSlice';
import { categoriesApiService } from '@/api/settings/categories/categories.api.service';

vi.mock('@/shared/antd-imports', async () => ({
  ...(await import('antd')),
  ...(await import('@ant-design/icons')),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/socket/socketContext', () => ({
  useSocket: () => ({ socket: null, connected: false }),
}));

vi.mock('@/api/settings/categories/categories.api.service', () => ({
  categoriesApiService: {
    getCategories: vi.fn(),
    createCategory: vi.fn(),
    updateCategory: vi.fn(),
    deleteCategory: vi.fn(),
  },
}));

const getCategories = vi.mocked(categoriesApiService.getCategories);

const renderCell = () => {
  const store = configureStore({
    reducer: {
      projectCategoriesReducer,
      themeReducer,
    },
  });
  return render(
    <Provider store={store}>
      <ProjectCategoryCell id="" name="" color_code="" projectId="project-1" />
    </Provider>
  );
};

describe('ProjectCategoryCell', () => {
  beforeEach(() => {
    getCategories.mockReset();
  });

  afterEach(cleanup);

  it('fetches project categories once when the server returns an empty list', async () => {
    getCategories
      .mockResolvedValueOnce({ done: true, body: [] })
      .mockImplementationOnce(() => new Promise(() => {}));

    renderCell();

    await waitFor(() => expect(getCategories).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(getCategories).toHaveBeenCalledTimes(1);
  });

  it('marks categories initialized when the fetch fails so cells do not retry forever', async () => {
    const state = projectCategoriesReducer(
      { initialized: false, projectCategories: [], loading: false },
      fetchProjectCategories.rejected(new Error('request failed'), 'request-1')
    );

    expect(state.loading).toBe(false);
    expect(state.initialized).toBe(true);
  });
});
