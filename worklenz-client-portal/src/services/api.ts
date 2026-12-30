import axios, { AxiosInstance, AxiosResponse } from 'axios';
import { ApiResponse, ClientUser, ClientToken, LinkConsumeResponse, LinkInspectResponse, SignInCodeRequested } from '@/types';
import { getAccessRemovedReason, isAccessRevokedBody, signalAccessRemoved } from '@/utils/accessRemoved';
import { isSessionEndedResponse, signalSessionEnded } from '@/utils/sessionEnded';
import { isBillingForbiddenResponse, isStepUpRequiredResponse, signalStepUpRequired } from '@/utils/stepUp';
import { TokenManager } from '@/utils/tokenManager';

/** The session that asked for a token refresh was signed out or replaced before the answer arrived. */
class SessionReplacedError extends Error {}

class ClientPortalAPI {
  private api: AxiosInstance;
  private clientToken: string | null = null;
  private pendingRefresh: { startedToken: string; promise: Promise<string> } | null = null;
  private lastRotation: { from: string; to: string } | null = null;

  constructor() {
    this.api = axios.create({
      baseURL: import.meta.env.VITE_API_BASE_URL || 'http://localhost:3000/api/client-portal',
      timeout: 10000,
      headers: {
        'Content-Type': 'application/json',
      },
    });

    // Initialize token from localStorage
    this.clientToken = localStorage.getItem('clientToken');

    // Request interceptor to add client token
    this.api.interceptors.request.use(
      (config) => {
        if (this.clientToken) {
          config.headers['x-client-token'] = this.clientToken;
        }
        return config;
      },
      (error) => {
        return Promise.reject(error);
      }
    );

    // Response interceptor for error handling and token refresh
    this.api.interceptors.response.use(
      (response: AxiosResponse) => {
        return response;
      },
      async (error) => {
        const originalRequest = error.config;

        // Skip retry if the request has _skipRetry flag (used for initialization)
        if (originalRequest._skipRetry) {
          return Promise.reject(error);
        }

        // Skip token refresh for the sign-in endpoints: they are called without a session
        const url: string = originalRequest.url ?? '';
        const isAuthEndpoint = url.includes('/auth/otp/') || url.includes('/auth/link/');
        const isRefreshEndpoint = url.includes('/auth/refresh');
        const isLogoutEndpoint = url.includes('/auth/logout');
        const sentToken =
          typeof originalRequest.headers?.get === 'function'
            ? (originalRequest.headers.get('x-client-token') as string | undefined)
            : (originalRequest.headers?.['x-client-token'] as string | undefined);
        const isCurrentSession = this.ownsSession(sentToken);
        const status: number | undefined = error.response?.status;
        const data = error.response?.data;

        // Ended server session: return to sign-in with a neutral notice (not access-removed, no refresh).
        if (!isAuthEndpoint && isSessionEndedResponse(status, data)) {
          if (isCurrentSession) {
            this.clearToken();
            if (!isLogoutEndpoint) signalSessionEnded();
          }
          return Promise.reject(error);
        }

        // Shared-link session attempted an action requiring email-code verification: never refresh.
        if (isStepUpRequiredResponse(status, data)) {
          signalStepUpRequired();
          return Promise.reject(error);
        }

        // Caller lacks billing access: never refresh.
        if (isBillingForbiddenResponse(status, data)) {
          return Promise.reject(error);
        }

        // Check if this is a 403 error due to client deactivation
        const errorMessage = data?.message || '';
        const isDeactivated =
          status === 403 &&
          (errorMessage.toLowerCase().includes('deactivated') ||
            errorMessage.toLowerCase().includes('portal access is disabled'));

        // The server says access was revoked (removed, deactivated, account deleted, organization gone).
        // Refreshing the token cannot help, so end the session now and say why. A logout that is itself
        // refused is the same answer to the same session: there is nothing left to tell anyone.
        if (!isAuthEndpoint && (isAccessRevokedBody(data) || isDeactivated)) {
          if (isCurrentSession) {
            this.clearToken();
            if (!isLogoutEndpoint) signalAccessRemoved(getAccessRemovedReason(data));
          }
          return Promise.reject(error);
        }

        // A refresh that fails must never wait on itself. Retrying it would reuse the refresh already in
        // flight (this very request), so the original call, and every screen waiting on it, would hang.
        if (isRefreshEndpoint || isLogoutEndpoint) {
          return Promise.reject(error);
        }

        // Only retry on 401 (never on coded 403 errors like ROLE_FORBIDDEN, NOT_THE_APPROVER, etc.).
        const hasErrorCode = typeof data?.body?.code === 'string';
        const shouldAttemptRefresh =
          (status === 401 || (status === 403 && !hasErrorCode)) &&
          !originalRequest._retry &&
          !isAuthEndpoint;

        // Never refresh, or resend the request, on behalf of a session that has since been replaced.
        const rotatedToken = this.getRotatedToken(sentToken);
        if (shouldAttemptRefresh && sentToken && (isCurrentSession || rotatedToken)) {
          originalRequest._retry = true;

          try {
            // Another request of this session may already have refreshed it while this one was on its way.
            const newToken = rotatedToken ?? (await this.refreshTokenSilently(sentToken));
            if (!this.ownsSession(newToken)) return Promise.reject(error);
            originalRequest.headers['x-client-token'] = newToken;
            return this.api(originalRequest);
          } catch (refreshError) {
            if (refreshError instanceof SessionReplacedError) return Promise.reject(error);
            const refreshStatus = (refreshError as { response?: { status?: number } })?.response?.status;
            const isTransient = refreshStatus === undefined || refreshStatus >= 500 || refreshStatus === 429;
            // Only clear the stored token when the server actually rejected it while expired/invalid,
            // never on transient network errors or 5xx while the token is still valid.
            if (this.ownsSession(sentToken) && (!isTransient || TokenManager.isTokenExpired())) {
              this.clearToken();
            }
            return Promise.reject(refreshError);
          }
        }

        return Promise.reject(error);
      }
    );
  }

  setToken(token: string) {
    this.clientToken = token;
    localStorage.setItem('clientToken', token);
  }

  getToken(): string | null {
    if (!this.clientToken) {
      this.clientToken = localStorage.getItem('clientToken');
    }
    return this.clientToken;
  }

  /**
   * Whether a request sent with this token still speaks for the signed-in session. A late refusal of an
   * earlier session must not sign out the one that replaced it, here or in another tab.
   */
  private ownsSession(sentToken: string | null | undefined): boolean {
    const sent = sentToken ?? null;
    const stored = localStorage.getItem('clientToken');
    return this.getToken() === sent && (stored === null || stored === sent);
  }

  /** The token that replaced this one in a silent refresh, if that session is still the signed-in one. */
  private getRotatedToken(sentToken: string | null | undefined): string | null {
    const rotation = this.lastRotation;
    return rotation && rotation.from === sentToken && this.ownsSession(rotation.to) ? rotation.to : null;
  }

  clearToken() {
    this.clientToken = null;
    TokenManager.clearToken();
  }

  isAuthenticated(): boolean {
    return !!this.getToken();
  }

  /**
   * Silent token refresh. Requests of the same session share one refresh. The result is stored only while
   * the session that started it is still signed in, so it can't overwrite a newer sign-in.
   */
  private refreshTokenSilently(startedToken: string): Promise<string> {
    if (this.pendingRefresh?.startedToken === startedToken) {
      return this.pendingRefresh.promise;
    }

    TokenManager.recordRefreshAttempt();
    const promise = this.api
      .post('/auth/refresh', { token: startedToken })
      .then(response => {
        const body = response.data.body as ClientToken;
        // Storage is checked on its own: signing out in another tab empties it without telling this one.
        const storedToken = localStorage.getItem('clientToken');
        if (!this.ownsSession(startedToken) || storedToken !== startedToken) {
          if (storedToken === null && this.clientToken === startedToken) this.clientToken = null;
          throw new SessionReplacedError();
        }
        this.setToken(body.token);
        if (body.expiresAt) {
          TokenManager.setToken(body.token, body.expiresAt);
        }
        this.lastRotation = { from: startedToken, to: body.token };
        return body.token;
      })
      .finally(() => {
        if (this.pendingRefresh?.promise === promise) this.pendingRefresh = null;
      });

    this.pendingRefresh = { startedToken, promise };
    return promise;
  }

  // Generic request method
  private async request<T>(endpoint: string, options: Record<string, unknown> = {}): Promise<ApiResponse<T>> {
    const response = await this.api.request({
      url: endpoint,
      ...options,
    });
    return response.data;
  }

  // Authentication endpoints
  /**
   * Sends a one-time sign-in code. Pass `inviteToken` (from an emailed link, which carries the address)
   * or the `email` the person typed. The answer is the same whether or not the address has access.
   */
  async requestSignInCode(input: { email?: string; inviteToken?: string }): Promise<ApiResponse<SignInCodeRequested>> {
    const response = await this.api.post('/auth/otp/request', input);
    return response.data;
  }

  async verifySignInCode(input: { email: string; code: string }): Promise<ApiResponse<{ user: ClientUser; token: string; expiresAt: string }>> {
    const response = await this.api.post('/auth/otp/verify', input);
    return response.data;
  }

  /** Inspects a shared link token without consuming it. Never pass or log the token outside this body. */
  async inspectLink(token: string): Promise<ApiResponse<LinkInspectResponse>> {
    const response = await this.api.post('/auth/link/inspect', { token });
    return response.data;
  }

  /** Consumes a shared link token to start a 30-day link session. Only call on explicit user action. */
  async consumeLink(token: string): Promise<ApiResponse<LinkConsumeResponse>> {
    const response = await this.api.post('/auth/link/consume', { token });
    return response.data;
  }

  async logout(): Promise<void> {
    const startedToken = this.getToken();
    try {
      await this.api.post('/auth/logout');
    } catch (error) {
      // Ignore errors during logout
      console.warn('Logout request failed:', error);
    } finally {
      const storedToken = localStorage.getItem('clientToken');
      if (this.clientToken === startedToken && storedToken === startedToken) {
        this.clearToken();
      } else if (this.clientToken === startedToken && storedToken === null) {
        this.clientToken = null;
      }
    }
  }

  async refreshToken(): Promise<ApiResponse<ClientToken>> {
    const response = await this.api.post('/auth/refresh', {
      token: this.clientToken,
    });
    return response.data;
  }

  async getCurrentUser(): Promise<ApiResponse<ClientUser>> {
    const response = await this.api.get('/profile');
    return response.data;
  }

  // Special method for initialization that bypasses interceptors
  async validateTokenForInit(): Promise<ApiResponse<ClientUser>> {
    const sentToken = this.getToken();
    try {
      const response = await this.api.get('/profile', {
        // Add a flag to bypass the retry logic in interceptor
        _skipRetry: true
      } as any);
      return response.data;
    } catch (error: any) {
      const status = error.response?.status;
      const data = error.response?.data;
      const isCurrentSession = this.ownsSession(sentToken);
      if (isCurrentSession && isSessionEndedResponse(status, data)) {
        signalSessionEnded();
      } else if (isCurrentSession && isAccessRevokedBody(data)) {
        // A person whose access was ended while they were away should be told why, not dropped on the
        // sign-in page where a code that never arrives looks like a fault.
        signalAccessRemoved(getAccessRemovedReason(data));
      }
      // If it's a 401 or 403, return a structured error instead of throwing
      if (status === 401 || status === 403) {
        return {
          done: false,
          message: 'Token invalid or access forbidden',
          body: null
        } as any;
      }
      throw error;
    }
  }

  // Organizations
  async getOrganizations(): Promise<ApiResponse<{ organizations: any[] }>> {
    const response = await this.api.get('/organizations');
    return response.data;
  }

  async switchOrganization(organizationId: string): Promise<ApiResponse<{ token: string; organizationId: string; clientId: string; expiresAt: string }>> {
    const response = await this.api.post('/organizations/switch', { organizationId });
    return response.data;
  }

  // Invoices
  async getInvoices(params?: { page?: number; limit?: number; status?: string; search?: string }) {
    const queryParams = new URLSearchParams();
    if (params?.page) queryParams.append('page', params.page.toString());
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.status) queryParams.append('status', params.status);
    if (params?.search) queryParams.append('search', params.search);
    
    const queryString = queryParams.toString();
    return this.request(`/invoices${queryString ? `?${queryString}` : ''}`);
  }

  async getInvoiceDetails(id: string) {
    return this.request(`/invoices/${id}`);
  }

  async payInvoice(id: string, paymentData: { paymentMethod?: string; transactionId?: string; notes?: string }) {
    return this.request(`/invoices/${id}/pay`, {
      method: 'POST',
      data: paymentData,
    });
  }

  // File uploads and attachments
  async uploadFile(file: File, purpose?: string): Promise<ApiResponse<{ 
    id: string;
    url: string; 
    filename: string; 
    originalName: string; 
    fileType: string; 
    fileExtension: string;
    purpose: string; 
    size: number; 
    storageKey: string;
    uploadedAt: string 
  }>> {
    // Convert file to base64
    const base64 = await this.fileToBase64(file);
    
    const response = await this.api.request({
      url: '/upload',
      method: 'POST',
      data: {
        fileData: base64,
        fileName: file.name,
        fileType: file.type,
        purpose: purpose || 'general'
      },
    });
    
    return response.data;
  }

  private fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = error => reject(error);
    });
  }
}

// Export singleton instance
export const clientPortalAPI = new ClientPortalAPI();
export default clientPortalAPI;
