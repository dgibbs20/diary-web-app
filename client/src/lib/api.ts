/**
 * diAry API Service
 * Handles all communication with the Flask backend
 */

import i18n from '@/i18n';

// Production builds talk to production; Vercel preview builds talk to staging
// (see vite.config.ts). Override with VITE_API_BASE.
declare const __DIARY_API_BASE__: string;
declare const __DIARY_CLIENT__: string;
const API_BASE: string = __DIARY_API_BASE__;
// Lets the backend tell consent-capable clients from older ones.
const CLIENT_HEADER = { 'X-Diary-Client': __DIARY_CLIENT__ };

// Token management
let accessToken: string | null = null;
let tokenExpiry: number | null = null;

export function setTokens(access: string, _refresh: string, exp?: number) {
  accessToken = access;
  tokenExpiry = exp || null;
  localStorage.setItem('diary_access_token', access);
  if (exp) localStorage.setItem('diary_token_exp', String(exp));
}

export function getTokens() {
  if (!accessToken) {
    accessToken = localStorage.getItem('diary_access_token');
    const exp = localStorage.getItem('diary_token_exp');
    tokenExpiry = exp ? Number(exp) : null;
  }
  return { accessToken, tokenExpiry };
}

export function clearTokens() {
  resetAiConsent();
  resetAiMemory();
  accessToken = null;
  tokenExpiry = null;
  localStorage.removeItem('diary_access_token');
  localStorage.removeItem('diary_token_exp');
}

function isTokenExpired(): boolean {
  if (!tokenExpiry) return false;
  return Date.now() / 1000 > tokenExpiry - 300; // 5 min buffer
}

async function refreshAccessToken(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/api/auth/refresh`, {
      method: 'POST',
      credentials: 'include', // httpOnly cookie sent automatically
      headers: { 'Content-Type': 'application/json' },
    });
    const data = await res.json();
    if (data.success) {
      setTokens(data.access_token, '', data.exp);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function authFetch(url: string, options: RequestInit = {}): Promise<Response> {
  let { accessToken: at } = getTokens();

  if (isTokenExpired()) {
    const refreshed = await refreshAccessToken();
    if (!refreshed) {
      clearTokens();
      window.location.href = '/login';
      throw new Error('Session expired');
    }
    at = getTokens().accessToken;
  }

  const headers: Record<string, string> = {
    ...CLIENT_HEADER,
    ...(options.headers as Record<string, string> || {}),
  };
  if (at) headers['Authorization'] = `Bearer ${at}`;
  if (!(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${API_BASE}${url}`, {
    ...options,
    headers,
    credentials: 'include', // sends httpOnly cookie on every authenticated request
  });

  if (res.status === 401) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      const newAt = getTokens().accessToken;
      headers['Authorization'] = `Bearer ${newAt}`;
      return fetch(`${API_BASE}${url}`, {
        ...options,
        headers,
        credentials: 'include',
      });
    }
    clearTokens();
    window.location.href = '/login';
    throw new Error('Session expired');
  }

  return res;
}

// ============ AUTH API ============

export const authApi = {
  async login(email: string, password: string) {
    const res = await fetch(`${API_BASE}/api/auth/login`, {
      method: 'POST',
      credentials: 'include', // receives the httpOnly refresh token cookie
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    return res.json();
  },

  async register(email: string, password: string, fullname: string, termsAccepted: boolean, username?: string) {
    const res = await fetch(`${API_BASE}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, fullname, username, terms_accepted: termsAccepted, terms_version: '2.0' }),
    });
    return res.json();
  },

  async verifyOtp(email: string, otp: string) {
    const res = await fetch(`${API_BASE}/api/auth/verify-otp`, {
      method: 'POST',
      credentials: 'include', // receives the httpOnly refresh token cookie
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, otp }),
    });
    return res.json();
  },

  async resendOtp(email: string) {
    const res = await fetch(`${API_BASE}/api/auth/resend-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    return res.json();
  },

  async forgotPassword(email: string) {
    const res = await fetch(`${API_BASE}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    return res.json();
  },

  async logout() {
    try {
      await authFetch('/api/auth/logout', { method: 'POST' });
    } catch { /* ignore */ }
    clearTokens();
  },
};

// ============ JOURNAL API ============

export const journalApi = {
  async getEntries() {
    const res = await authFetch('/api/journal/entries');
    return res.json();
  },

  async getEntry(id: number) {
    const res = await authFetch(`/api/journal/entries/${id}`);
    return res.json();
  },

  async createEntry(data: {
    title: string;
    content: string;
    mood?: string;
    burn_mode?: boolean;
    ghost_mode?: boolean;
    end_time?: string;
    input_method?: string;
    type?: string;
    entry_date?: string;
    sort_by_original_date?: boolean;
  }) {
    const res = await authFetch('/api/journal/entries', {
      method: 'POST',
      body: JSON.stringify({
        ...data,
        input_method: data.input_method || 'text',
        ...(data.entry_date ? { entry_date: data.entry_date } : {}),
        ...(data.sort_by_original_date ? { sort_by_original_date: true } : {}),
      }),
    });
    return res.json();
  },

  async updateEntry(id: number, data: {
    title?: string;
    content?: string;
    mood?: string;
    burn_mode?: boolean;
    end_time?: string | null;
  }) {
    const res = await authFetch(`/api/journal/entries/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return res.json();
  },

  async deleteEntry(id: number) {
    const res = await authFetch(`/api/journal/entries/${id}`, { method: 'DELETE' });
    return res.json();
  },
};

// ============ AI API ============

// A history turn for /api/ai/companion. Quick chat turns that had media carry
// its ids plus a note per id (backend src/services/chat_media.py). The web
// never has the files, so every note is not_on_device and no attachments are
// sent.
export interface CompanionHistoryTurn {
  role: string;
  content: string;
  media_ids?: string[];
  media_notes?: Array<{ id: string; reason: 'not_on_device'; kind?: 'image' | 'video' }>;
}

export const aiApi = {
  async sendMessage(
    message: string,
    mode: string,
    entryContext?: string,
    history: CompanionHistoryTurn[] = [],
    userName?: string,
    userStyle?: string,
    language?: string
  ) {
    const post = async () => {
      const res = await authFetch('/api/ai/companion', {
        method: 'POST',
        body: JSON.stringify({
          message,
          mode,
          entry_context: entryContext || '',
          history,
          user_name: userName || '',
          register_profile: userStyle || 'general',
          lang_code: language || 'en',
        }),
      });
      return res.json();
    };
    const json = await withAiConsent(post);
    if (json.success && json.data) {
      return { success: true, response: json.data.response, model: json.data.model, usage: json.usage };
    }
    return json;
  },

  async getModes() {
    const res = await authFetch('/api/ai/modes');
    return res.json();
  },

  async getUsage() {
    const res = await authFetch('/api/ai/usage');
    return res.json();
  },

  async getHealth() {
    const res = await authFetch('/api/ai/health');
    return res.json();
  },
};

// ============ AI MESSAGES API (per-entry persisted chat threads) ============

export const aiMessagesApi = {
  async getMessages(entryId: number) {
    const res = await authFetch(`/api/entries/${entryId}/ai-messages`);
    return res.json();
  },

  // clientCreatedAt: when the message was written (UTC ISO), so a message
  // saved late keeps its place in the thread. The response carries the new id.
  async saveMessage(entryId: number, role: 'user' | 'assistant', content: string, clientCreatedAt?: string) {
    const res = await authFetch(`/api/entries/${entryId}/ai-messages`, {
      method: 'POST',
      body: JSON.stringify({
        role,
        content,
        ...(clientCreatedAt ? { client_created_at: clientCreatedAt } : {}),
      }),
    });
    return res.json();
  },

  // Clears the thread. For a quick chat the backend also deletes its
  // photo/video records (and returns deleted_media_ids).
  async deleteMessages(entryId: number) {
    const res = await authFetch(`/api/entries/${entryId}/ai-messages`, { method: 'DELETE' });
    return res.json();
  },

  // Photo/video metadata records of an entry (never the bytes): tells a
  // quick chat's media ids apart as photo or video.
  async getMediaRecords(entryId: number) {
    const res = await authFetch(`/api/journal/entries/${entryId}/media`);
    return res.json();
  },
};

// ============ MOOD API ============

export const moodApi = {
  async getTodayMood() {
    const res = await authFetch('/api/mood/today');
    return res.json();
  },

  async saveMood(mood: string, intensity?: number, note?: string) {
    const res = await authFetch('/api/mood/save', {
      method: 'POST',
      body: JSON.stringify({ mood, intensity: intensity || 5, note }),
    });
    return res.json();
  },
};

// ============ USER API ============

export const userApi = {
  async getProfile() {
    const res = await authFetch('/api/user/profile');
    return res.json();
  },

  async updateProfile(data: { first_name?: string; last_name?: string; username?: string; bio?: string }) {
    const res = await authFetch('/api/user/profile', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
    return res.json();
  },

  async updatePreferences(prefs: Record<string, unknown>) {
    const res = await authFetch('/api/user/preferences', {
      method: 'PUT',
      body: JSON.stringify(prefs),
    });
    return res.json();
  },

  async changePassword(currentPassword: string, newPassword: string) {
    const res = await authFetch('/api/user/password', {
      method: 'PUT',
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
    return res.json();
  },

  async requestChangeEmail(currentPassword: string, newEmail: string) {
    const res = await authFetch('/api/user/change-email/request', {
      method: 'POST',
      body: JSON.stringify({ current_password: currentPassword, new_email: newEmail }),
    });
    if (res.status === 429) return { success: false, rate_limited: true };
    return res.json();
  },

  async verifyChangeEmail(otp: string) {
    const res = await authFetch('/api/user/change-email/verify', {
      method: 'POST',
      body: JSON.stringify({ otp }),
    });
    return res.json();
  },

  async resendChangeEmailOtp() {
    const res = await authFetch('/api/user/change-email/resend', {
      method: 'POST',
    });
    if (res.status === 429) return { success: false, rate_limited: true };
    return res.json();
  },

  async deleteAccount(): Promise<{ success: boolean; error?: string }> {
    try {
      const res = await authFetch('/api/auth/delete-user', { method: 'DELETE' });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.success === false) {
        const message = data?.error?.message || (typeof data?.error === 'string' ? data.error : null);
        return { success: false, error: message || `HTTP ${res.status}` };
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'Network error' };
    }
  },
};

// ============ ANALYTICS API ============

export const analyticsApi = {
  async getStats(language?: string) {
    const query = language ? `?language=${encodeURIComponent(language)}` : '';
    const res = await authFetch(`/api/analytics/stats${query}`);
    return res.json();
  },

  async getMonthly(year?: number, month?: number) {
    const params = new URLSearchParams();
    if (year !== undefined) params.set('year', String(year));
    if (month !== undefined) params.set('month', String(month));
    const query = params.toString() ? `?${params.toString()}` : '';
    const res = await authFetch(`/api/analytics/monthly${query}`);
    return res.json();
  },
};

// ============ EXPORT API ============

export const exportApi = {
  async exportAll(
    delivery: 'download' | 'email',
    startDate?: string,
    endDate?: string
  ): Promise<{ success: boolean; message?: string }> {
    const body: Record<string, string> = { delivery };
    if (startDate) body.start_date = startDate;
    if (endDate) body.end_date = endDate;

    const res = await authFetch('/api/export/entries', {
      method: 'POST',
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.message || 'Export failed');
    }

    if (delivery === 'download') {
      const blob = await res.blob();
      const downloadUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = `diary-export-${new Date().toISOString().split('T')[0]}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(downloadUrl);
      return { success: true };
    }

    return res.json();
  },

  async exportEntry(
    entryId: number,
    delivery: 'download' | 'email'
  ): Promise<{ success: boolean; message?: string }> {
    const res = await authFetch(`/api/export/entries/${entryId}`, {
      method: 'POST',
      body: JSON.stringify({ delivery }),
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.message || 'Export failed');
    }

    if (delivery === 'download') {
      const blob = await res.blob();
      const downloadUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = `diary-entry-${entryId}-${new Date().toISOString().split('T')[0]}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(downloadUrl);
      return { success: true };
    }

    return res.json();
  },

  async exportAnalytics(
    delivery: 'download' | 'email'
  ): Promise<{ success: boolean; message?: string }> {
    const res = await authFetch('/api/export/analytics', {
      method: 'POST',
      body: JSON.stringify({ delivery }),
    });

    if (!res.ok) {
      const err = await res.json();
      const error = new Error(err.message || 'Export failed') as Error & { code?: string };
      error.code = err.code;
      throw error;
    }

    if (delivery === 'download') {
      const blob = await res.blob();
      const downloadUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = `diary-analytics-report-${new Date().toISOString().split('T')[0]}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(downloadUrl);
      return { success: true };
    }

    return res.json();
  },
};

// ============ SUBSCRIPTION API ============

export const subscriptionApi = {
  async getStatus() {
    const res = await authFetch('/api/subscription/status');
    return res.json();
  },

  async verify() {
    const res = await authFetch('/api/subscription/verify', { method: 'POST' });
    return res.json();
  },

  async upgrade() {
    const res = await authFetch('/api/subscription/upgrade', { method: 'POST' });
    return res.json();
  },

  async getTiers() {
    const res = await fetch(`${API_BASE}/api/subscription/tiers`);
    return res.json();
  },
};

// ============ MEDIA / OCR API ============

export const mediaApi = {
  // Handwriting images go to OpenAI: only with AI consent.
  async ocrImage(formData: FormData) {
    return withAiConsent(async () => {
      const res = await authFetch('/api/media/ocr', {
        method: 'POST',
        body: formData,
      });
      return res.json();
    });
  },

  async batchImport(formData: FormData) {
    return withAiConsent(async () => {
      const res = await authFetch('/api/media/ocr/batch-import', {
        method: 'POST',
        body: formData,
      });
      return res.json();
    });
  },
};

// ============ AI CONSENT (Apple 5.1.2(i)) ============
// Before any personal data goes to Anthropic or OpenAI the user sees the
// disclosure (AiConsentDialog) and agrees. The answer is stored on the server,
// so it follows the user across devices; held here in memory only.

/** The disclosure version this build shows (backend CURRENT_AI_CONSENT_VERSION). */
export const AI_CONSENT_VERSION = '2026-12-v1';

export type AiConsentState = 'granted' | 'outdated' | 'withdrawn' | 'none' | 'unknown';
export interface AiConsentStatus {
  state: AiConsentState;
  version?: string | null;
  current_version?: string;
}

let aiConsentStatus: AiConsentStatus = { state: 'unknown' };
let aiConsentUi: (() => Promise<boolean>) | null = null;
let aiConsentPending: Promise<boolean> | null = null;
const aiConsentListeners = new Set<() => void>();

function setAiConsent(status: AiConsentStatus) {
  aiConsentStatus = status;
  aiConsentListeners.forEach(cb => cb());
}

export function getAiConsentStatus(): AiConsentStatus {
  return aiConsentStatus;
}

export function subscribeAiConsent(cb: () => void): () => void {
  aiConsentListeners.add(cb);
  return () => { aiConsentListeners.delete(cb); };
}

export function isAiConsentGranted(): boolean {
  return aiConsentStatus.state === 'granted'
    && (aiConsentStatus.current_version ?? AI_CONSENT_VERSION) === AI_CONSENT_VERSION;
}

/** The server asks for a newer disclosure than this build shows. */
export function aiConsentNeedsRefresh(): boolean {
  return !!aiConsentStatus.current_version && aiConsentStatus.current_version !== AI_CONSENT_VERSION;
}

export function resetAiConsent() {
  setAiConsent({ state: 'unknown' });
}

// Whether the AI keeps memory notes about this user (server `ai_memory.has_notes`);
// null until the server has said. Shares the consent listeners.
let aiMemoryHasNotes: boolean | null = null;

function setAiMemory(json: any) {
  if (typeof json?.has_notes !== 'boolean') return;
  aiMemoryHasNotes = json.has_notes;
  aiConsentListeners.forEach(cb => cb());
}

export function getAiMemoryHasNotes(): boolean | null {
  return aiMemoryHasNotes;
}

export function resetAiMemory() {
  aiMemoryHasNotes = null;
}

/** Called once by AiConsentDialog: shows the disclosure, resolves with the answer. */
export function registerAiConsentUi(show: (() => Promise<boolean>) | null) {
  aiConsentUi = show;
}

export const aiConsentApi = {
  async refresh(): Promise<AiConsentStatus> {
    const res = await authFetch('/api/user/ai-consent');
    const json = await res.json();
    setAiMemory(json?.ai_memory);
    if (json?.ai_consent) setAiConsent(json.ai_consent);
    return aiConsentStatus;
  },
  /** Records consent to AI_CONSENT_VERSION. Throws on failure. */
  async grant(): Promise<void> {
    const res = await authFetch('/api/user/ai-consent', {
      method: 'POST',
      body: JSON.stringify({ version: AI_CONSENT_VERSION, platform: 'web' }),
    });
    const json = await res.json();
    if (json?.ai_consent) setAiConsent(json.ai_consent);
    if (!res.ok || !isAiConsentGranted()) throw new Error(json?.error?.code || 'CONSENT_FAILED');
  },
  /** Turns AI off on every device. A pause: the AI's memory notes stay
   * (keep_memory) until deleteMemory(). Throws on failure. */
  async withdraw(): Promise<void> {
    const res = await authFetch('/api/user/ai-consent', {
      method: 'DELETE',
      body: JSON.stringify({ platform: 'web', keep_memory: true }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error?.code || 'WITHDRAW_FAILED');
    setAiMemory(json?.ai_memory);
    if (json?.ai_consent) setAiConsent(json.ai_consent);
  },
  /** Deletes the AI's memory notes, AI on or off. Throws on failure. */
  async deleteMemory(): Promise<void> {
    const res = await authFetch('/api/user/ai-memory', {
      method: 'DELETE',
      body: JSON.stringify({ platform: 'web' }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.success !== true) throw new Error(json?.error?.code || 'MEMORY_DELETE_FAILED');
    setAiMemory(json?.ai_memory ?? { has_notes: false });
  },
};

/** True once the user allows AI. With prompt false, never shows the dialog. */
export async function ensureAiConsent({ prompt = true } = {}): Promise<boolean> {
  if (isAiConsentGranted()) return true;
  if (aiConsentStatus.state === 'unknown') {
    try { await aiConsentApi.refresh(); } catch { /* offline: ask anyway */ }
    if (isAiConsentGranted()) return true;
  }
  if (!prompt || !aiConsentUi) return false;
  aiConsentPending ??= aiConsentUi().finally(() => { aiConsentPending = null; });
  return aiConsentPending;
}

function aiConsentDeclined() {
  return {
    success: false,
    error: { code: 'AI_CONSENT_DECLINED', message: i18n.t('aiConsent_declinedNotice') },
  };
}

/** Runs an AI request after consent; if the server still says consent is
 * missing (withdrawn on another device), asks again and retries once. */
async function withAiConsent(request: () => Promise<any>): Promise<any> {
  if (!(await ensureAiConsent())) return aiConsentDeclined();
  const json = await request();
  if (json?.error?.code !== 'AI_CONSENT_REQUIRED') return json;
  resetAiConsent();
  if (!(await ensureAiConsent())) return aiConsentDeclined();
  return request();
}
