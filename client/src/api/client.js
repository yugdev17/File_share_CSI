import axios from 'axios';

const BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';

export const api = axios.create({
  baseURL: BASE_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

export async function getMe() {
  const res = await api.get('/auth/me');
  return res.data.user;
}

export async function login(email, password) {
  const res = await api.post('/auth/login', { email, password });
  return res.data.user;
}

export async function register(email, password) {
  const res = await api.post('/auth/register', { email, password });
  return res.data.user;
}

export async function logout() {
  const res = await api.post('/auth/logout');
  return res.data;
}

export async function listFiles() {
  const res = await api.get('/files');
  return res.data.files;
}

export async function initUpload({ name, size, mimeType, partSize, idempotencyKey, expiresInHours }) {
  const res = await api.post('/files/init', {
    name,
    size,
    mimeType,
    partSize,
    idempotencyKey,
    expiresInHours,
  });
  return res.data;
}

export async function getPartUrl(fileId, partNumber) {
  const res = await api.post(`/files/${fileId}/part-url`, { partNumber });
  return res.data;
}

export async function recordPart(fileId, { partNumber, size, md5, etag }) {
  const res = await api.post(`/files/${fileId}/parts`, { partNumber, size, md5, etag });
  return res.data;
}

export async function completeUpload(fileId) {
  const res = await api.post(`/files/${fileId}/complete`);
  return res.data;
}

export async function abortUpload(fileId) {
  const res = await api.post(`/files/${fileId}/abort`);
  return res.data;
}

export async function deleteFile(fileId) {
  const res = await api.delete(`/files/${fileId}`);
  return res.data;
}

export async function lookupShareCode(code) {
  const res = await api.get(`/share/${code}`);
  return res.data.file;
}

export async function getDownloadLink(code) {
  const res = await api.post(`/share/${code}/download`);
  return res.data;
}