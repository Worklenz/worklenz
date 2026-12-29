import { createSlice, PayloadAction, createAsyncThunk } from '@reduxjs/toolkit';
import { ClientUser, ClientToken, ClientOrganization } from '@/types';
import { clientPortalAPI } from '@/services/api';
import { TokenManager } from '@/utils/tokenManager';

import { clearStepUpDrafts } from '@/utils/approvalDraft';

interface RefreshErrorPayload {
  message: string;
  shouldSignOut: boolean;
  stale?: boolean;
}

const STALE_SESSION_ERROR = '__STALE_SESSION__';

interface AuthState {
  user: ClientUser | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  tokenExpiry: string | null;
  organizations: ClientOrganization[];
  currentOrganizationId: string | null;
  switchingOrganization: boolean;
  /** Bumped on every team switch; keys the routed content so page-local state starts fresh. */
  teamEpoch: number;
  /** Bumped whenever the session is replaced, switched, or cleared so stale async results are ignored. */
  sessionGeneration: number;
  /** The stored sign-in could not be checked on page load (server or network trouble); it is kept for a retry. */
  sessionCheckFailed: boolean;
}

/** Server or network trouble says nothing about whether the session itself is still good. */
const isTemporaryFailure = (error: unknown): boolean => {
  const status = (error as { response?: { status?: number } })?.response?.status;
  return status === undefined || status >= 500 || status === 429;
};

const isSameSession = (
  auth: AuthState,
  startedGeneration: number,
  startedToken: string | null
): boolean => auth.sessionGeneration === startedGeneration && auth.token === startedToken;

// Async thunks for authentication
// Sign-in is a one-time code emailed to an address the project team has added; there are no passwords.
// Requesting the code needs no state here (the sign-in page holds it); verifying it starts the session.
export const verifySignInCode = createAsyncThunk(
  'auth/verifySignInCode',
  async (input: { email: string; code: string }, { rejectWithValue }) => {
    try {
      const response = await clientPortalAPI.verifySignInCode(input);
      if (response.done) {
        // Set token in API service
        clientPortalAPI.setToken(response.body.token);
        return response.body;
      }
      throw new Error(response.message || 'Sign-in failed');
    } catch (error: any) {
      const errorMessage = error?.response?.data?.message || error?.message || 'Sign-in failed';
      return rejectWithValue(errorMessage);
    }
  }
);

export const refreshToken = createAsyncThunk<
  ClientToken,
  void,
  { rejectValue: RefreshErrorPayload }
>(
  'auth/refreshToken',
  async (_, { getState, rejectWithValue }) => {
    const initialAuth = (getState() as { auth: AuthState }).auth;
    const startedToken = initialAuth.token;
    const startedGeneration = initialAuth.sessionGeneration;

    if (!startedToken) {
      return rejectWithValue({ message: 'No token available', shouldSignOut: true });
    }

    try {
      // Enforce at-most-once-per-hour refresh across timers, visibility changes and middleware.
      TokenManager.recordRefreshAttempt();
      const response = await clientPortalAPI.refreshToken();
      if (!isSameSession((getState() as { auth: AuthState }).auth, startedGeneration, startedToken)) {
        return rejectWithValue({ message: 'Session changed', shouldSignOut: false, stale: true });
      }
      if (response.done) {
        clientPortalAPI.setToken(response.body.token);
        if (response.body.expiresAt) {
          TokenManager.setToken(response.body.token, response.body.expiresAt);
        }
        return response.body;
      }
      return rejectWithValue({
        message: response.message || 'Token refresh failed',
        shouldSignOut: true,
      });
    } catch (error) {
      if (!isSameSession((getState() as { auth: AuthState }).auth, startedGeneration, startedToken)) {
        return rejectWithValue({ message: 'Session changed', shouldSignOut: false, stale: true });
      }
      return rejectWithValue({
        message: error instanceof Error ? error.message : 'Token refresh failed',
        shouldSignOut: !isTemporaryFailure(error),
      });
    }
  }
);

export const fetchCurrentUser = createAsyncThunk(
  'auth/fetchCurrentUser',
  async (_, { getState, rejectWithValue }) => {
    const initialAuth = (getState() as { auth: AuthState }).auth;
    const startedToken = initialAuth.token;
    const startedGeneration = initialAuth.sessionGeneration;

    try {
      const response = await clientPortalAPI.getCurrentUser();
      if (!isSameSession((getState() as { auth: AuthState }).auth, startedGeneration, startedToken)) {
        return rejectWithValue(STALE_SESSION_ERROR);
      }
      if (response.done) {
        return response.body;
      } else {
        throw new Error(response.message || 'Failed to fetch user information');
      }
    } catch (error) {
      if (!isSameSession((getState() as { auth: AuthState }).auth, startedGeneration, startedToken)) {
        return rejectWithValue(STALE_SESSION_ERROR);
      }
      return rejectWithValue(error instanceof Error ? error.message : 'Failed to fetch user information');
    }
  }
);

export const logoutUser = createAsyncThunk<
  boolean,
  { preservePaymentDraft?: boolean } | void
>(
  'auth/logout',
  async (options, { getState, rejectWithValue }) => {
    // logoutUser.pending runs synchronously before this creator and bumps sessionGeneration,
    // so startedGeneration is that bumped value. Any later session change replaces it.
    const initialAuth = (getState() as { auth: AuthState }).auth;
    const startedToken = initialAuth.token;
    const startedGeneration = initialAuth.sessionGeneration;

    if (!options?.preservePaymentDraft) {
      clearStepUpDrafts();
    }
    try {
      await clientPortalAPI.logout();
      if (!isSameSession((getState() as { auth: AuthState }).auth, startedGeneration, startedToken)) {
        return rejectWithValue(STALE_SESSION_ERROR);
      }
      return true;
    } catch (error) {
      if (!isSameSession((getState() as { auth: AuthState }).auth, startedGeneration, startedToken)) {
        return rejectWithValue(STALE_SESSION_ERROR);
      }
      // Even if logout fails, we still want to clear local state
      return rejectWithValue(error instanceof Error ? error.message : 'Logout failed');
    }
  }
);

export const switchOrganization = createAsyncThunk(
  'auth/switchOrganization',
  async (organizationId: string, { getState, rejectWithValue }) => {
    const initialAuth = (getState() as { auth: AuthState }).auth;
    const startedToken = initialAuth.token;
    const startedGeneration = initialAuth.sessionGeneration;

    try {
      const response = await clientPortalAPI.switchOrganization(organizationId);
      if (!isSameSession((getState() as { auth: AuthState }).auth, startedGeneration, startedToken)) {
        return rejectWithValue(STALE_SESSION_ERROR);
      }
      if (response.done) {
        // Set new token in API service
        clientPortalAPI.setToken(response.body.token);
        return response.body;
      } else {
        throw new Error(response.message || 'Failed to switch organization');
      }
    } catch (error) {
      if (!isSameSession((getState() as { auth: AuthState }).auth, startedGeneration, startedToken)) {
        return rejectWithValue(STALE_SESSION_ERROR);
      }
      return rejectWithValue(error instanceof Error ? error.message : 'Failed to switch organization');
    }
  }
);

export const fetchOrganizations = createAsyncThunk(
  'auth/fetchOrganizations',
  async (_, { rejectWithValue }) => {
    try {
      const response = await clientPortalAPI.getOrganizations();
      if (response.done) {
        return response.body.organizations;
      } else {
        throw new Error(response.message || 'Failed to fetch organizations');
      }
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : 'Failed to fetch organizations');
    }
  }
);

export const initializeAuth = createAsyncThunk(
  'auth/initialize',
  async (_, { dispatch, getState }) => {
    const startedGeneration = (getState() as { auth: AuthState }).auth.sessionGeneration;
    const token = localStorage.getItem('clientToken');
    const tokenExpiry = localStorage.getItem('clientTokenExpiry');
    const isInitCurrent = () => {
      const auth = (getState() as { auth: AuthState }).auth;
      return auth.sessionGeneration === startedGeneration && localStorage.getItem('clientToken') === token;
    };

    try {
      // If no token exists, user is not authenticated
      if (!token) {
        if (!isInitCurrent()) return { isAuthenticated: false, stale: true };
        dispatch(clearAuth());
        return { isAuthenticated: false };
      }

      // Check if token is expired
      if (tokenExpiry) {
        const now = new Date().getTime();
        const expiry = new Date(tokenExpiry).getTime();
        if (now >= expiry) {
          if (!isInitCurrent()) return { isAuthenticated: false, stale: true };
          dispatch(clearAuth());
          return { isAuthenticated: false };
        }
      }

      // Set token in API service
      clientPortalAPI.setToken(token);

      // Validate token by fetching current user (bypasses interceptor retry)
      const response = await clientPortalAPI.validateTokenForInit();

      if (!isInitCurrent()) {
        return { isAuthenticated: false, stale: true };
      }

      if (response.done) {
        return {
          isAuthenticated: true,
          user: response.body,
          token,
          tokenExpiry
        };
      } else {
        // Token is invalid, clear auth
        console.warn('Token validation failed during initialization:', response.message);
        dispatch(clearAuth());
        return { isAuthenticated: false };
      }
    } catch (error) {
      if (!isInitCurrent()) {
        return { isAuthenticated: false, stale: true };
      }
      console.error('Error during auth initialization:', error);
      // Keep the stored sign-in when the check itself failed, so a retry can pick it up again.
      if (isTemporaryFailure(error)) {
        return { isAuthenticated: false, checkFailed: true };
      }
      // The server refused the session: clear it
      dispatch(clearAuth());
      return { isAuthenticated: false };
    }
  }
);

const initialState: AuthState = {
  user: null,
  token: localStorage.getItem('clientToken'),
  isAuthenticated: false, // Don't assume authentication until validated
  isLoading: true, // Start with loading state during initialization
  error: null,
  tokenExpiry: localStorage.getItem('clientTokenExpiry'),
  organizations: [],
  currentOrganizationId: null,
  switchingOrganization: false,
  teamEpoch: 0,
  sessionGeneration: 0,
  sessionCheckFailed: false,
};

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    setUser: (state, action: PayloadAction<ClientUser>) => {
      state.user = action.payload;
      state.isAuthenticated = true;
      state.error = null;
    },
    setToken: (state, action: PayloadAction<string>) => {
      state.token = action.payload;
      state.isAuthenticated = true;
      state.error = null;
      state.sessionGeneration += 1;
      localStorage.setItem('clientToken', action.payload);
    },
    setTokenWithExpiry: (state, action: PayloadAction<ClientToken>) => {
      state.token = action.payload.token;
      state.tokenExpiry = action.payload.expiresAt;
      state.isAuthenticated = true;
      state.error = null;
      state.sessionGeneration += 1;
      localStorage.setItem('clientToken', action.payload.token);
      localStorage.setItem('clientTokenExpiry', action.payload.expiresAt);
    },
    /** Applies a newly issued session (e.g. from email-code sign-in or shared link consumption). */
    setAuthSession: (
      state,
      action: PayloadAction<{ user: ClientUser; token: string; expiresAt: string }>
    ) => {
      state.isLoading = false;
      state.user = action.payload.user;
      state.token = action.payload.token;
      state.tokenExpiry = action.payload.expiresAt;
      state.isAuthenticated = true;
      state.error = null;
      state.organizations = action.payload.user.organizations || [];
      state.currentOrganizationId = action.payload.user.organizationId || null;
      state.teamEpoch += 1;
      state.sessionGeneration += 1;
      TokenManager.clearToken();
      TokenManager.setToken(action.payload.token, action.payload.expiresAt);
    },
    logout: (state) => {
      state.organizations = [];
      state.currentOrganizationId = null;
      state.user = null;
      state.token = null;
      state.tokenExpiry = null;
      state.isAuthenticated = false;
      state.error = null;
      state.sessionGeneration += 1;
      clearStepUpDrafts();
      TokenManager.clearToken();
    },
    /** The session now acts in another team (its token is already stored). */
    teamSwitched: (state, action: PayloadAction<string>) => {
      state.currentOrganizationId = action.payload;
      state.teamEpoch += 1;
    },
    setLoading: (state, action: PayloadAction<boolean>) => {
      state.isLoading = action.payload;
    },
    setError: (state, action: PayloadAction<string | null>) => {
      state.error = action.payload;
    },
    clearAuth: (state) => {
      state.organizations = [];
      state.currentOrganizationId = null;
      state.user = null;
      state.token = null;
      state.tokenExpiry = null;
      state.isAuthenticated = false;
      state.isLoading = false;
      state.error = null;
      state.sessionGeneration += 1;
      TokenManager.clearToken();
    },
    // Check if token is expired
    checkTokenExpiry: (state) => {
      if (state.tokenExpiry) {
        const now = new Date().getTime();
        const expiry = new Date(state.tokenExpiry).getTime();
        if (now >= expiry) {
          state.user = null;
          state.token = null;
          state.tokenExpiry = null;
          state.isAuthenticated = false;
          state.sessionGeneration += 1;
          TokenManager.clearToken();
        }
      }
    },
  },
  extraReducers: (builder) => {
    // Sign in with a one-time code
    builder
      .addCase(verifySignInCode.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(verifySignInCode.fulfilled, (state, action) => {
        state.isLoading = false;
        state.user = action.payload.user;
        state.token = action.payload.token;
        state.tokenExpiry = action.payload.expiresAt;
        state.isAuthenticated = true;
        state.error = null;
        state.organizations = action.payload.user.organizations || [];
        state.currentOrganizationId = action.payload.user.organizationId || null;
        state.teamEpoch += 1;
        state.sessionGeneration += 1;
        TokenManager.clearToken();
        TokenManager.setToken(action.payload.token, action.payload.expiresAt);
      })
      .addCase(verifySignInCode.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.payload as string;
        state.isAuthenticated = false;
      });

    // Refresh token (background operation: do not toggle isLoading or unmount routes)
    builder
      .addCase(refreshToken.fulfilled, (state, action) => {
        state.token = action.payload.token;
        state.tokenExpiry = action.payload.expiresAt;
        state.error = null;
        TokenManager.setToken(action.payload.token, action.payload.expiresAt);
      })
      .addCase(refreshToken.rejected, (state, action) => {
        const payload = action.payload;
        if (payload?.stale) return;
        state.error = payload?.message ?? 'Token refresh failed';
        // Never sign out on a transient network error or 5xx while the token is still valid.
        const expired = TokenManager.isTokenExpired();
        if (payload?.shouldSignOut || expired) {
          state.user = null;
          state.token = null;
          state.tokenExpiry = null;
          state.isAuthenticated = false;
          state.sessionGeneration += 1;
          TokenManager.clearToken();
        }
      });

    // Fetch current user
    builder
      .addCase(fetchCurrentUser.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(fetchCurrentUser.fulfilled, (state, action) => {
        state.isLoading = false;
        state.user = action.payload;
        state.error = null;
      })
      .addCase(fetchCurrentUser.rejected, (state, action) => {
        state.isLoading = false;
        if (action.payload === STALE_SESSION_ERROR) return;
        state.error = action.payload as string;
        // If fetching user fails, we might want to logout since token might be invalid
        state.user = null;
        state.token = null;
        state.tokenExpiry = null;
        state.isAuthenticated = false;
        state.sessionGeneration += 1;
        TokenManager.clearToken();
      });

    // Logout
    builder
      .addCase(logoutUser.pending, (state) => {
        state.isLoading = true;
        state.sessionGeneration += 1;
      })
      .addCase(logoutUser.fulfilled, (state) => {
        state.isLoading = false;
        state.organizations = [];
        state.currentOrganizationId = null;
        state.user = null;
        state.token = null;
        state.tokenExpiry = null;
        state.isAuthenticated = false;
        state.error = null;
        state.sessionGeneration += 1;
        TokenManager.clearToken();
      })
      .addCase(logoutUser.rejected, (state, action) => {
        state.isLoading = false;
        if (action.payload === STALE_SESSION_ERROR) return;
        // Even if logout fails, clear local state
        state.user = null;
        state.token = null;
        state.tokenExpiry = null;
        state.isAuthenticated = false;
        state.error = action.payload as string;
        state.organizations = [];
        state.currentOrganizationId = null;
        state.sessionGeneration += 1;
        TokenManager.clearToken();
      });

    // Initialize Auth
    builder
      .addCase(initializeAuth.pending, (state) => {
        state.isLoading = true;
        state.sessionCheckFailed = false;
        state.error = null;
      })
      .addCase(initializeAuth.fulfilled, (state, action) => {
        state.isLoading = false;
        if (action.payload.stale) return;
        if (action.payload.checkFailed) {
          state.sessionCheckFailed = true;
          return;
        }
        if (action.payload.isAuthenticated) {
          state.user = action.payload.user || null;
          state.token = action.payload.token || null;
          state.tokenExpiry = action.payload.tokenExpiry || null;
          state.isAuthenticated = true;
        } else {
          state.user = null;
          state.token = null;
          state.tokenExpiry = null;
          state.isAuthenticated = false;
        }
        state.error = null;
      });

    // Switch Organization
    builder
      .addCase(switchOrganization.pending, (state) => {
        state.switchingOrganization = true;
        state.error = null;
      })
      .addCase(switchOrganization.fulfilled, (state, action) => {
        state.switchingOrganization = false;
        state.token = action.payload.token;
        state.tokenExpiry = action.payload.expiresAt;
        state.currentOrganizationId = action.payload.organizationId;
        state.sessionGeneration += 1;
        if (state.user) {
          state.user.organizationId = action.payload.organizationId;
        }
        localStorage.setItem('clientToken', action.payload.token);
        if (action.payload.expiresAt) {
          localStorage.setItem('clientTokenExpiry', action.payload.expiresAt);
        }
      })
      .addCase(switchOrganization.rejected, (state, action) => {
        state.switchingOrganization = false;
        if (action.payload === STALE_SESSION_ERROR) return;
        state.error = action.payload as string;
      });

    // Fetch Organizations
    builder
      .addCase(fetchOrganizations.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(fetchOrganizations.fulfilled, (state, action) => {
        state.isLoading = false;
        state.organizations = action.payload;
      })
      .addCase(fetchOrganizations.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.payload as string;
      });
  },
});

export const {
  setUser,
  setToken,
  setTokenWithExpiry,
  setAuthSession,
  teamSwitched,
  logout,
  setLoading,
  setError,
  clearAuth,
  checkTokenExpiry
} = authSlice.actions;

export default authSlice.reducer; 