import axios from 'axios';

const BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';
const AUTH_CHANNEL_NAME = 'file_share_auth';
const AUTH_STORAGE_KEY = 'file_share_auth_event';
const AUTH_ENDPOINT_RE = /(?:^|\/)auth\/(login|register|me|logout)\/?$/i;
const MAX_SEEN_AUTH_EVENTS = 20;
const TAB_ID =
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`;

const unauthorizedListeners = new Set();

function createEventId() {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`;
}

function isAuthEndpoint(url) {
  if (!url || typeof url !== 'string') return false;
  let pathname = '';
  try {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    pathname = new URL(url, origin).pathname;
  } catch {
    pathname = url.replace(/[?#].*$/, '');
  }
  return AUTH_ENDPOINT_RE.test(pathname);
}

export function onUnauthorized(listener) {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

export function notifyAuthChanged(type) {
  const payload = {
    type,
    ts: Date.now(),
    sourceId: TAB_ID,
    eventId: createEventId(),
  };
  let channel = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
      channel.postMessage(payload);
    }
  } catch {
    // Ignore BroadcastChannel errors in unsupported or restricted environments
  } finally {
    if (channel) {
      try {
        channel.close();
      } catch {
        // Ignore close errors
      }
    }
  }
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export function subscribeAuthChanges(listener) {
  const seenEventIds = new Set();
  const dispatch = (payload) => {
    if (!payload || typeof payload !== 'object') return;
    if (payload.sourceId === TAB_ID) return;
    if (payload.eventId) {
      if (seenEventIds.has(payload.eventId)) return;
      seenEventIds.add(payload.eventId);
      if (seenEventIds.size > MAX_SEEN_AUTH_EVENTS) {
        const oldest = seenEventIds.values().next().value;
        seenEventIds.delete(oldest);
      }
    }
    listener(payload);
  };

  let channel = null;
  const handleMessage = (event) => {
    dispatch(event.data);
  };
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
      channel.addEventListener('message', handleMessage);
    }
  } catch {
    channel = null;
  }

  const handleStorage = (e) => {
    if (e.key !== AUTH_STORAGE_KEY || !e.newValue) return;
    try {
      const payload = JSON.parse(e.newValue);
      dispatch(payload);
    } catch {
      // Ignore malformed payloads
    }
  };
  window.addEventListener('storage', handleStorage);

  return () => {
    if (channel) {
      try {
        channel.removeEventListener('message', handleMessage);
        channel.close();
      } catch {
        // Ignore close errors
      }
    }
    window.removeEventListener('storage', handleStorage);
  };
}

export const api = axios.create({
  baseURL: BASE_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

api.interceptors.response.use(
  (response) => response,
  (err) => {
    if (err?.response?.status === 401) {
      const url = err?.config?.url || '';
      if (!isAuthEndpoint(url)) {
        for (const listener of unauthorizedListeners) {
          try {
            listener(err);
          } catch {
            // Keep notifying remaining listeners
          }
        }
      }
    }
    return Promise.reject(err);
  }
);

export async function getMe() {
  const res = await api.get('/auth/me');
  return res.data.user;
}

export async function login(email, password) {
  const res = await api.post('/auth/login', { email, password });
  notifyAuthChanged('login');
  return res.data.user;
}

export async function register(email, password) {
  const res = await api.post('/auth/register', { email, password });
  notifyAuthChanged('register');
  return res.data.user;
}

export async function logout() {
  try {
    const res = await api.post('/auth/logout');
    notifyAuthChanged('logout');
    return res.data;
  } catch (err) {
    if (err?.response?.status === 401) {
      notifyAuthChanged('logout');
      return { success: true };
    }
    throw err;
  }
}

export async function listFiles() {
  const res = await api.get('/files');
  return res.data.files;
}

export async function getFile(fileId, { signal } = {}) {
  const res = await api.get(`/files/${fileId}`, signal ? { signal } : undefined);
  return res.data;
}

export async function initUpload(
  { name, size, mimeType, partSize, idempotencyKey, expiresInHours, parts },
  { signal } = {}
) {
  const res = await api.post(
    '/files/init',
    {
      name,
      size,
      mimeType,
      partSize,
      idempotencyKey,
      expiresInHours,
      parts,
    },
    signal ? { signal } : undefined
  );
  return res.data;
}

export async function getPartUrl(fileId, partNumber, { signal } = {}) {
  const res = await api.post(
    `/files/${fileId}/part-url`,
    { partNumber },
    signal ? { signal } : undefined
  );
  return res.data;
}

export async function recordPart(fileId, { partNumber, size, md5, etag }, { signal } = {}) {
  const res = await api.post(
    `/files/${fileId}/parts`,
    { partNumber, size, md5, etag },
    signal ? { signal } : undefined
  );
  return res.data;
}

export async function completeUpload(fileId, { signal } = {}) {
  const res = await api.post(
    `/files/${fileId}/complete`,
    undefined,
    signal ? { signal } : undefined
  );
  return res.data;
}

export async function abortUpload(fileId, { signal } = {}) {
  const res = await api.post(
    `/files/${fileId}/abort`,
    undefined,
    signal ? { signal } : undefined
  );
  return res.data;
}

export async function revokeFile(fileId, { signal } = {}) {
  const res = await api.post(
    `/files/${fileId}/revoke`,
    undefined,
    signal ? { signal } : undefined
  );
  return res.data;
}

export async function deleteFile(fileId) {
  const res = await api.delete(`/files/${fileId}`);
  return res.data;
}

export async function listHistory({ signal } = {}) {
  const res = await api.get('/history', signal ? { signal } : undefined);
  return res.data.events;
}

export async function lookupShareCode(code) {
  const res = await api.get(`/share/${encodeURIComponent(code)}`);
  return res.data.file;
}

export async function getDownloadLink(code) {
  const res = await api.post(`/share/${encodeURIComponent(code)}/download`);
  return res.data;
}