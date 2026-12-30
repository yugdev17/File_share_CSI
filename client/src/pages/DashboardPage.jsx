import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  Mail,
  Share2,
  Copy,
  Check,
  X,
  RefreshCw,
  Lock,
  Upload,
  ShieldOff,
  Download,
  Folder,
  Clock,
  ChevronDown,
  LogOut,
} from 'lucide-react';
import { GlassCard } from '@/components/ui/GlassCard';
import { GlowButton, PageShell } from '@/components/ui/MotionPrimitives';
import { ParticleSphere } from '@/components/ui/ParticleSphere';
import { cn, copyToClipboard } from '@/lib/utils';
import {
  formatBytes,
  uploadFile,
  resumeUpload,
  resumeCachedUpload,
} from '@/utils/upload';
import {
  listCachedUploadIds,
  pruneUserUploadCache,
  deleteCachedUpload,
} from '@/utils/uploadCache';
import {
  listFiles,
  abortUpload,
  revokeFile,
  deleteFile,
  listHistory,
} from '@/api/client';

const USER_QUOTA_BYTES = 2 * 1024 * 1024 * 1024;
const ACTIVE_QUOTA_STATUSES = new Set(['uploading', 'completing', 'ready']);
const NAV_TABS = [
  { id: 'upload', label: 'Upload', icon: Upload },
  { id: 'files', label: 'My files', icon: Folder },
  { id: 'history', label: 'Transfer history', mobileLabel: 'History', icon: Clock },
];

const EXPIRY_OPTIONS = [
  { label: '1 hour', value: 1 },
  { label: '24 hours', value: 24 },
  { label: '7 days', value: 168 },
];

export default function DashboardPage({ user, onLogout }) {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('upload');
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef(null);
  const accountTriggerRef = useRef(null);
  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Upload state
  const [uploading, setUploading] = useState(false);
  const [activeFileId, setActiveFileId] = useState(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadBytes, setUploadBytes] = useState({ uploaded: 0, total: 0 });
  const [uploadStatus, setUploadStatus] = useState('uploading');
  const [uploadError, setUploadError] = useState('');
  const [completedFile, setCompletedFile] = useState(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [expiresInHours, setExpiresInHours] = useState(24);
  const [dragActive, setDragActive] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [copiedKey, setCopiedKey] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const deletingIdRef = useRef(null);
  const [abortingId, setAbortingId] = useState(null);
  const abortingIdRef = useRef(null);
  const [revokingId, setRevokingId] = useState(null);
  const revokingIdRef = useRef(null);
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyRefreshing, setHistoryRefreshing] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const historySeqRef = useRef(0);
  const resumableFilesRef = useRef(new Map());
  const [cachedResumeIds, setCachedResumeIds] = useState(() => new Set());
  const [resumingFileId, setResumingFileId] = useState(null);
  const uploadControllerRef = useRef(null);
  const activeFileIdRef = useRef(null);
  const lastActiveStatusRef = useRef('uploading');
  const uploadActiveRef = useRef(false);
  const fileInputRef = useRef(null);
  const resumeInputRef = useRef(null);
  const resumeTargetRef = useRef(null);
  const copyTimerRef = useRef(null);
  const loadFilesSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  const applyUploadStatus = (status) => {
    if (status !== 'paused') {
      lastActiveStatusRef.current = status;
    }
    if (isMountedRef.current) {
      setUploadStatus(status);
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      uploadControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const handleOffline = () => {
      if (
        uploadActiveRef.current &&
        lastActiveStatusRef.current !== 'preparing' &&
        isMountedRef.current
      ) {
        setUploadStatus('paused');
      }
    };
    const handleOnline = () => {
      if (uploadActiveRef.current && isMountedRef.current) {
        setUploadStatus((prev) => (prev === 'paused' ? lastActiveStatusRef.current : prev));
      }
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  useEffect(() => {
    loadFiles();
    loadHistory();
  }, []);

  useEffect(() => () => clearTimeout(copyTimerRef.current), []);

  useEffect(() => {
    if (!accountMenuOpen) return;
    const handleMouseDown = (e) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target)) {
        setAccountMenuOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setAccountMenuOpen(false);
        accountTriggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [accountMenuOpen]);

  const cacheResumableFile = (id, file) => {
    if (!id || !file) return;
    resumableFilesRef.current.set(id, file);
    if (isMountedRef.current) {
      setCachedResumeIds((prev) => {
        if (prev.has(id)) return prev;
        const next = new Set(prev);
        next.add(id);
        return next;
      });
    }
  };

  const clearResumableFile = (id) => {
    if (!id) return;
    resumableFilesRef.current.delete(id);
    if (isMountedRef.current) {
      setCachedResumeIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const loadFiles = async ({ silent = false } = {}) => {
    const reqSeq = ++loadFilesSeqRef.current;
    try {
      if (!silent && isMountedRef.current) setLoading(true);
      const data = await listFiles();
      if (!isMountedRef.current || reqSeq !== loadFilesSeqRef.current) return;
      setFiles(data);
      const activeUploadingIds = new Set(
        data.filter((f) => f.status === 'uploading').map((f) => f.id)
      );
      for (const id of resumableFilesRef.current.keys()) {
        if (!activeUploadingIds.has(id) && id !== activeFileIdRef.current) {
          resumableFilesRef.current.delete(id);
        }
      }
      await pruneUserUploadCache({
        userId: user.id,
        activeUploadingIds,
        excludeFileId: activeFileIdRef.current,
      });
      const persistedIds = await listCachedUploadIds(user.id);
      if (!isMountedRef.current || reqSeq !== loadFilesSeqRef.current) return;
      const mergedIds = new Set(resumableFilesRef.current.keys());
      for (const id of persistedIds) {
        if (activeUploadingIds.has(id)) {
          mergedIds.add(id);
        }
      }
      setCachedResumeIds(mergedIds);
    } catch (err) {
      if (
        !isMountedRef.current ||
        reqSeq !== loadFilesSeqRef.current ||
        err?.response?.status === 401
      ) return;
      setError('Failed to load files');
    } finally {
      if (!silent && isMountedRef.current && reqSeq === loadFilesSeqRef.current) {
        setLoading(false);
      }
    }
  };

  const loadHistory = async ({ silent = false } = {}) => {
    const reqSeq = ++historySeqRef.current;
    if (isMountedRef.current) {
      setHistoryError('');
      if (!silent) {
        setHistoryLoading(true);
      } else {
        setHistoryRefreshing(true);
      }
    }
    try {
      const events = await listHistory();
      if (!isMountedRef.current || reqSeq !== historySeqRef.current) return;
      setHistory(Array.isArray(events) ? events : []);
    } catch (err) {
      if (
        !isMountedRef.current ||
        reqSeq !== historySeqRef.current ||
        err?.response?.status === 401
      ) return;
      setHistoryError('Failed to load transfer history');
    } finally {
      if (isMountedRef.current && reqSeq === historySeqRef.current) {
        setHistoryLoading(false);
        setHistoryRefreshing(false);
      }
    }
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    if (uploadActiveRef.current) return;
    setDragActive(true);
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    setDragActive(false);
  };

  const handleDrop = async (e) => {
    e.preventDefault();
    setDragActive(false);
    if (uploadActiveRef.current) return;
    const file = e.dataTransfer.files[0];
    if (file) startUpload(file);
  };

  const handleFileInput = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (uploadActiveRef.current) return;
    if (file) startUpload(file);
  };

  const triggerResume = (file) => {
    if (uploadActiveRef.current) return;
    const cachedFile = resumableFilesRef.current.get(file.id);
    if (cachedFile) {
      startResume(file, cachedFile);
      return;
    }
    if (cachedResumeIds.has(file.id)) {
      startCachedResume(file);
      return;
    }
    resumeTargetRef.current = file;
    resumeInputRef.current?.click();
  };

  const handleResumeFileInput = (e) => {
    const localFile = e.target.files[0];
    const targetFile = resumeTargetRef.current;
    e.target.value = '';
    resumeTargetRef.current = null;
    if (
      uploadActiveRef.current ||
      !targetFile ||
      !localFile ||
      abortingIdRef.current === targetFile.id ||
      revokingIdRef.current === targetFile.id ||
      deletingIdRef.current === targetFile.id
    ) return;
    startResume(targetFile, localFile);
  };

  const runTransfer = async (
    file,
    execute,
    { initialStatus = 'preparing', resumeId = null, cacheInMemory = true } = {}
  ) => {
    if (uploadActiveRef.current) return;
    if (file.size <= 0) {
      setUploadError('File cannot be empty (0 bytes)');
      return;
    }
    if (file.size > 500 * 1024 * 1024) {
      setUploadError('File must be 500 MB or smaller');
      return;
    }

    uploadActiveRef.current = true;
    setActiveTab('upload');
    setConfirmDeleteId(null);
    setResumingFileId(resumeId);
    setUploadError('');
    setSelectedFile(file);
    setUploading(true);
    setUploadProgress(0);
    setUploadBytes({ uploaded: 0, total: file.size });
    applyUploadStatus(initialStatus);
    setCompletedFile(null);
    activeFileIdRef.current = null;
    setActiveFileId(null);
    uploadControllerRef.current = new AbortController();

    try {
      const upload = await execute({
        signal: uploadControllerRef.current.signal,
        onProgress: (pct, details) => {
          if (!isMountedRef.current) return;
          setUploadProgress(pct);
          if (details && Number.isFinite(details.uploadedBytes) && Number.isFinite(details.totalBytes)) {
            setUploadBytes({ uploaded: details.uploadedBytes, total: details.totalBytes });
          }
        },
        onStatusChange: (status) => {
          applyUploadStatus(status);
        },
        onInit: (fileRecord) => {
          const nextId = fileRecord?.id || null;
          activeFileIdRef.current = nextId;
          if (nextId && cacheInMemory) cacheResumableFile(nextId, file);
          if (isMountedRef.current) setActiveFileId(nextId);
        },
      });
      if (!isMountedRef.current) return;
      clearResumableFile(upload?.file?.id || activeFileIdRef.current);
      setCompletedFile(upload.file);
      loadFiles({ silent: true });
      loadHistory({ silent: true });
    } catch (err) {
      if (!isMountedRef.current || err?.response?.status === 401) return;
      const isAborted =
        err?.name === 'AbortError' || err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED';
      if (isAborted) {
        setUploadError('Upload cancelled');
        loadFiles({ silent: true });
      } else if (err?.code === 'CACHE_INCOMPLETE') {
        const targetId = resumeId || activeFileIdRef.current;
        if (targetId) clearResumableFile(targetId);
        setUploadError(
          'Local resume cache is unavailable or expired. Click Resume again to re-select the original file.'
        );
        loadFiles({ silent: true });
      } else {
        setUploadError(err.response?.data?.error || err.message || 'Upload failed');
        if (activeFileIdRef.current) {
          loadFiles({ silent: true });
          loadHistory({ silent: true });
        }
      }
    } finally {
      uploadActiveRef.current = false;
      activeFileIdRef.current = null;
      if (isMountedRef.current) {
        setActiveFileId(null);
        setResumingFileId(null);
        setUploading(false);
      }
      uploadControllerRef.current = null;
    }
  };

  const startUpload = (file) =>
    runTransfer(
      file,
      (callbacks) => uploadFile({ file, userId: user.id, expiresInHours, ...callbacks }),
      { initialStatus: 'preparing' }
    );

  const startResume = (targetFile, localFile) =>
    runTransfer(
      localFile,
      (callbacks) =>
        resumeUpload({ fileId: targetFile.id, file: localFile, userId: user.id, ...callbacks }),
      { initialStatus: 'reconciling', resumeId: targetFile.id }
    );

  const startCachedResume = (targetFile) =>
    runTransfer(
      { name: targetFile.name, size: Number(targetFile.size) },
      (callbacks) =>
        resumeCachedUpload({ fileId: targetFile.id, userId: user.id, ...callbacks }),
      { initialStatus: 'reconciling', resumeId: targetFile.id, cacheInMemory: false }
    );

  const cancelUpload = async () => {
    const fileId = activeFileIdRef.current;
    if (uploadControllerRef.current) {
      uploadControllerRef.current.abort();
    }
    if (fileId) {
      try {
        await abortUpload(fileId);
        await deleteCachedUpload(user.id, fileId);
        clearResumableFile(fileId);
        if (isMountedRef.current) {
          loadFiles({ silent: true });
          loadHistory({ silent: true });
        }
      } catch (err) {
        const status = err?.response?.status;
        if (status === 404 || status === 409) {
          await deleteCachedUpload(user.id, fileId);
          clearResumableFile(fileId);
          if (isMountedRef.current) {
            loadFiles({ silent: true });
            loadHistory({ silent: true });
          }
        }
      }
    }
  };

  const handleAbort = async (fileId) => {
    if (
      abortingIdRef.current !== null ||
      revokingIdRef.current !== null ||
      deletingIdRef.current !== null
    ) return;
    if (resumeTargetRef.current?.id === fileId) {
      resumeTargetRef.current = null;
    }
    abortingIdRef.current = fileId;
    setAbortingId(fileId);
    setError('');
    setConfirmDeleteId((prev) => (prev === fileId ? null : prev));
    try {
      const res = await abortUpload(fileId);
      await deleteCachedUpload(user.id, fileId);
      if (!isMountedRef.current) return;
      loadFilesSeqRef.current++;
      setFiles((prev) =>
        prev.map((f) =>
          f.id === fileId
            ? { ...f, ...(res?.file || {}), status: res?.file?.status || 'cancelled' }
            : f
        )
      );
      clearResumableFile(fileId);
      loadHistory({ silent: true });
    } catch (err) {
      if (!isMountedRef.current || err?.response?.status === 401) return;
      setError(err.response?.data?.error || 'Failed to abort upload');
    } finally {
      abortingIdRef.current = null;
      if (isMountedRef.current) {
        setAbortingId((prev) => (prev === fileId ? null : prev));
      }
    }
  };

  const handleRevoke = async (fileId) => {
    if (
      abortingIdRef.current !== null ||
      revokingIdRef.current !== null ||
      deletingIdRef.current !== null
    ) return;
    if (resumeTargetRef.current?.id === fileId) {
      resumeTargetRef.current = null;
    }
    revokingIdRef.current = fileId;
    setRevokingId(fileId);
    setError('');
    setConfirmDeleteId((prev) => (prev === fileId ? null : prev));
    try {
      const res = await revokeFile(fileId);
      if (!isMountedRef.current) return;
      loadFilesSeqRef.current += 1;
      setFiles((prev) =>
        prev.map((f) =>
          f.id === fileId
            ? { ...f, ...(res?.file || {}), status: res?.file?.status || 'revoked' }
            : f
        )
      );
      setCompletedFile((prev) => (prev?.id === fileId ? null : prev));
      loadHistory({ silent: true });
    } catch (err) {
      if (!isMountedRef.current || err?.response?.status === 401) return;
      setError(err.response?.data?.error || 'Failed to revoke file');
    } finally {
      revokingIdRef.current = null;
      if (isMountedRef.current) {
        setRevokingId((prev) => (prev === fileId ? null : prev));
      }
    }
  };

  const confirmDelete = async (fileId) => {
    if (
      abortingIdRef.current !== null ||
      revokingIdRef.current !== null ||
      deletingIdRef.current !== null
    ) return;
    if (resumeTargetRef.current?.id === fileId) {
      resumeTargetRef.current = null;
    }
    deletingIdRef.current = fileId;
    setError('');
    setDeletingId(fileId);
    try {
      await deleteFile(fileId);
      await deleteCachedUpload(user.id, fileId);
      if (!isMountedRef.current) return;
      loadFilesSeqRef.current++;
      clearResumableFile(fileId);
      setFiles((prev) => prev.filter((f) => f.id !== fileId));
      setConfirmDeleteId((prev) => (prev === fileId ? null : prev));
      setCompletedFile((prev) => (prev?.id === fileId ? null : prev));
      loadHistory({ silent: true });
    } catch (err) {
      if (!isMountedRef.current || err?.response?.status === 401) return;
      setError(err.response?.data?.error || 'Failed to delete file');
    } finally {
      deletingIdRef.current = null;
      if (isMountedRef.current) {
        setDeletingId((prev) => (prev === fileId ? null : prev));
      }
    }
  };

  const triggerCopy = async (text, key) => {
    const ok = await copyToClipboard(text);
    if (!isMountedRef.current) return;
    if (ok) {
      setCopiedKey(key);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        if (isMountedRef.current) setCopiedKey(null);
      }, 2000);
    } else {
      setError('Could not copy to clipboard');
    }
  };

  const handleLogout = async () => {
    setAccountMenuOpen(false);
    setLoggingOut(true);
    try {
      await onLogout();
    } catch (err) {
      if (!isMountedRef.current || err?.response?.status === 401) return;
      setError('Logout failed');
    } finally {
      if (isMountedRef.current) setLoggingOut(false);
    }
  };

  const usedStorageBytes = files.reduce(
    (sum, f) => (ACTIVE_QUOTA_STATUSES.has(f.status) ? sum + (Number(f.size) || 0) : sum),
    0
  );
  const storagePercent = Math.min(100, Math.round((usedStorageBytes / USER_QUOTA_BYTES) * 100));
  const accountInitial = (user?.email?.[0] || 'U').toUpperCase();
  const accountHandle = user?.email ? user.email.split('@')[0] : 'Account';

  if (loading) {
    return (
      <PageShell>
        <motion.div className="flex min-h-screen items-center justify-center">
          <p className="text-muted-foreground">Loading files...</p>
        </motion.div>
      </PageShell>
    );
  }

  return (
    <PageShell>
      <div className="flex min-h-screen flex-col items-center justify-start py-6 sm:py-10 px-4">
        <div className="w-full max-w-3xl">
          {/* Header bar */}
          <div className="relative z-20 flex items-center justify-between gap-3 mb-6">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center shrink-0">
                <Mail className="w-4 h-4 text-primary" />
              </div>
              <h1 className="text-lg sm:text-xl font-bold text-foreground tracking-tight truncate">
                File Share
              </h1>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <GlowButton variant="ghost" size="sm" onClick={() => navigate('/share')}>
                <Share2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Receive file</span>
                <span className="sm:hidden">Code</span>
              </GlowButton>

              <div ref={accountMenuRef} className="relative">
                <button
                  ref={accountTriggerRef}
                  type="button"
                  aria-expanded={accountMenuOpen}
                  aria-haspopup="dialog"
                  onClick={() => setAccountMenuOpen((prev) => !prev)}
                  className="inline-flex items-center gap-2 rounded-xl border border-border bg-card hover:bg-surface px-2.5 py-1.5 text-xs sm:text-sm text-foreground transition-colors focus-ring"
                >
                  <span className="w-6 h-6 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-xs font-semibold flex items-center justify-center uppercase shrink-0">
                    {accountInitial}
                  </span>
                  <span className="hidden sm:inline max-w-[140px] truncate text-xs font-medium text-foreground">
                    {accountHandle}
                  </span>
                  <ChevronDown
                    className={cn(
                      'w-3.5 h-3.5 text-muted-foreground transition-transform duration-200',
                      accountMenuOpen && 'rotate-180'
                    )}
                  />
                </button>

                {accountMenuOpen && (
                  <div
                    role="dialog"
                    aria-label="Account menu"
                    className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-border bg-card p-4 z-30 shadow-2xl space-y-4"
                  >
                    <div className="min-w-0">
                      <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                        Signed in as
                      </p>
                      <p className="text-sm font-medium text-foreground truncate mt-0.5" title={user.email}>
                        {user.email}
                      </p>
                    </div>
                    <div className="rounded-xl border border-border bg-surface p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-muted-foreground">Storage used</span>
                        <span className="font-mono text-foreground">{formatBytes(usedStorageBytes)} / 2 GB</span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden">
                        <div
                          className="h-full rounded-full bg-primary transition-all duration-300"
                          style={{ width: `${storagePercent}%` }}
                        />
                      </div>
                    </div>
                    <div className="pt-2 border-t border-border">
                      <GlowButton
                        variant="destructive"
                        size="sm"
                        className="w-full"
                        onClick={handleLogout}
                        disabled={loggingOut}
                        loading={loggingOut}
                      >
                        <LogOut className="w-3.5 h-3.5" /> {loggingOut ? 'Logging out...' : 'Log out'}
                      </GlowButton>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Segmented Tab Bar */}
          <div className="mb-5">
            <div
              role="tablist"
              aria-label="Dashboard sections"
              className="inline-flex w-full sm:w-auto items-center gap-1 rounded-xl border border-border bg-card p-1 overflow-x-auto"
            >
              {NAV_TABS.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setActiveTab(tab.id)}
                    className={cn(
                      'flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 sm:gap-2 rounded-lg px-2.5 sm:px-4 py-2 text-xs sm:text-sm font-medium whitespace-nowrap transition-colors focus-ring',
                      isActive
                        ? 'bg-surface text-foreground border border-border'
                        : 'text-muted-foreground hover:text-foreground border border-transparent'
                    )}
                  >
                    <Icon className={cn('w-3.5 h-3.5 shrink-0', isActive && 'text-primary')} />
                    <span className="sm:hidden">{tab.mobileLabel || tab.label}</span>
                    <span className="hidden sm:inline">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Compact Background Upload Strip */}
          {uploading && activeTab !== 'upload' && (
            <div className="mb-4 rounded-xl border border-border bg-card px-4 py-2.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <ParticleSphere
                  className="w-4 h-4 shrink-0"
                  status={uploadStatus === 'paused' ? 'idle' : 'active'}
                />
                <span className="text-xs text-foreground truncate">
                  {selectedFile?.name || 'Uploading…'}
                </span>
                <span className="text-xs font-mono text-muted-foreground shrink-0">
                  {uploadProgress}%
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('upload')}
                className="text-xs font-medium text-primary hover:underline shrink-0"
              >
                View
              </button>
            </div>
          )}

          {/* Compact Upload Error Strip when off Upload tab */}
          {uploadError && activeTab !== 'upload' && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-rose-500/20 bg-rose-500/10 px-4 py-2.5 flex items-center justify-between gap-3 text-rose-400"
            >
              <span className="text-xs truncate min-w-0">{uploadError}</span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveTab('upload')}
                  className="text-xs font-medium text-rose-400 hover:underline"
                >
                  View
                </button>
                <button
                  type="button"
                  onClick={() => setUploadError('')}
                  aria-label="Dismiss upload error"
                  title="Dismiss"
                  className="p-0.5 rounded hover:bg-rose-500/20 transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Global error banner */}
          {error && (
            <div className="mb-4 p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-400 text-sm">
              {error}
            </div>
          )}

          {/* Single Main Workspace GlassCard */}
          <GlassCard className="p-6 sm:p-8">
            <input
              ref={resumeInputRef}
              type="file"
              onChange={handleResumeFileInput}
              className="hidden"
              accept="*"
            />

            {activeTab === 'upload' && (
              <div role="tabpanel" aria-label="Upload">
                <div className="mb-5">
                  <h2 className="text-lg font-semibold text-foreground">Upload a file</h2>
                  <p className="text-xs text-muted-foreground mt-1">
                    Direct cloud transfer with integrity verification · up to 500 MB
                  </p>
                </div>

                <div
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                  className={cn(
                    'rounded-2xl border-2 border-dashed bg-surface p-7 sm:p-10 text-center transition-colors duration-200',
                    dragActive
                      ? 'border-primary'
                      : 'border-border hover:border-primary/50',
                    uploading && 'opacity-60 pointer-events-none'
                  )}
                >
                  <input ref={fileInputRef} type="file" onChange={handleFileInput} className="hidden" accept="*" />
                  <div className="flex flex-col items-center gap-2">
                    <div className="w-11 h-11 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mb-1">
                      <Upload className="w-5 h-5 text-primary" />
                    </div>
                    <p className="text-sm text-muted-foreground">
                      Drag and drop a file here, or{' '}
                      <span
                        className="text-primary cursor-pointer hover:underline"
                        onClick={() => {
                          if (!uploadActiveRef.current) fileInputRef.current?.click();
                        }}
                      >
                        browse files
                      </span>
                    </p>
                    <p className="text-xs text-muted-foreground">Max 500 MB · multipart upload</p>
                  </div>

                  <div className="mt-6 pt-5 border-t border-border flex flex-col sm:flex-row items-center justify-center gap-3">
                    <span className="text-xs text-muted-foreground">
                      Link expires after
                    </span>
                    <div className="inline-flex rounded-xl border border-border bg-card p-1 gap-1">
                      {EXPIRY_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          disabled={uploading}
                          onClick={() => setExpiresInHours(opt.value)}
                          className={cn(
                            'px-3 py-1.5 rounded-lg text-xs font-medium transition-colors disabled:opacity-50',
                            expiresInHours === opt.value
                              ? 'bg-primary text-primary-foreground'
                              : 'text-muted-foreground hover:text-foreground'
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {uploading && (
                  <div className="mt-6 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-muted-foreground truncate min-w-0 mr-3">
                        {selectedFile?.name || 'Uploading...'}
                      </span>
                      <span className="text-sm font-mono text-foreground shrink-0">{uploadProgress}%</span>
                    </div>
                    <div className="w-full bg-muted rounded-full h-2">
                      <div
                        className="bg-primary h-2 rounded-full transition-all duration-300"
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4 text-xs text-muted-foreground">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ParticleSphere
                          className="w-5 h-5 shrink-0"
                          status={uploadStatus === 'paused' ? 'idle' : 'active'}
                        />
                        <span className="truncate">
                          {uploadStatus === 'reconciling'
                            ? 'Checking saved progress…'
                            : uploadStatus === 'preparing'
                              ? 'Verifying file…'
                              : uploadStatus === 'paused'
                                ? 'Connection lost — waiting to reconnect…'
                                : uploadStatus === 'completing'
                                  ? 'Generating share link…'
                                  : uploadBytes.total > 0
                                    ? `${formatBytes(uploadBytes.uploaded)} of ${formatBytes(uploadBytes.total)}`
                                    : 'Uploading…'}
                        </span>
                      </div>
                      <GlowButton variant="destructive" size="sm" className="shrink-0" onClick={cancelUpload}>
                        Cancel
                      </GlowButton>
                    </div>
                  </div>
                )}

                {uploadError && (
                  <div className="mt-4 p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-400 text-sm">
                    {uploadError}
                  </div>
                )}

                {completedFile && (
                  <div className="mt-6 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                    <div className="flex items-center gap-3 mb-3">
                      <Check className="w-5 h-5 text-emerald-400" />
                      <h4 className="font-semibold text-foreground">Upload complete</h4>
                    </div>
                    <p className="text-sm text-muted-foreground mb-3">
                      {completedFile.name} ({formatBytes(completedFile.size)})
                    </p>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        readOnly
                        value={window.location.origin + '/s/' + completedFile.share_code}
                        className="flex-1 bg-surface border border-border rounded-xl px-3 py-2 text-xs font-mono text-foreground outline-none"
                      />
                      <GlowButton
                        variant="primary"
                        size="sm"
                        onClick={() =>
                          triggerCopy(
                            `${window.location.origin}/s/${completedFile.share_code}`,
                            'banner-link'
                          )
                        }
                      >
                        {copiedKey === 'banner-link' ? (
                          <>
                            <Check className="w-4 h-4" /> Copied!
                          </>
                        ) : (
                          <>
                            <Copy className="w-4 h-4" /> Copy link
                          </>
                        )}
                      </GlowButton>
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'files' && (
              <div role="tabpanel" aria-label="My files">
                <div className="flex items-center justify-between gap-3 mb-6">
                  <h2 className="text-lg font-semibold text-foreground">My files</h2>
                  <GlowButton variant="primary" size="sm" onClick={() => setActiveTab('upload')}>
                    <Upload className="w-3.5 h-3.5" /> Upload
                  </GlowButton>
                </div>

                {files.length === 0 ? (
                  <div className="text-center py-8">
                    <ParticleSphere className="w-8 h-8 mx-auto opacity-40" status="idle" />
                    <p className="mt-3 text-sm text-muted-foreground">
                      No files yet. Upload your first file to get started.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {files.map((file) => {
                      const isActivelyUploading =
                        uploading && (activeFileId === file.id || resumingFileId === file.id);
                      const isIncomplete = file.status === 'uploading' && !isActivelyUploading;
                      const hasCachedFile = cachedResumeIds.has(file.id);
                      return (
                        <motion.div
                          key={file.id}
                          initial={{ opacity: 0, y: 10 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -10 }}
                          className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-3.5 sm:p-4 rounded-xl border border-border bg-surface"
                        >
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <Lock className="w-4 h-4 text-muted-foreground shrink-0" />
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium text-foreground" title={file.name}>
                                {file.name}
                              </p>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                                <span>{formatBytes(file.size)}</span>
                                {file.expires_at && (
                                  <>
                                    <span aria-hidden="true">•</span>
                                    <span>Expires {new Date(file.expires_at).toLocaleDateString()}</span>
                                  </>
                                )}
                                {isIncomplete && !hasCachedFile && (
                                  <>
                                    <span aria-hidden="true">•</span>
                                    <span>Re-select file to resume</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 max-w-full sm:justify-end">
                            <span
                              className={cn(
                                'px-2 py-0.5 rounded text-xs font-mono shrink-0',
                                file.status === 'ready'
                                  ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                  : file.status === 'revoked'
                                    ? 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                                    : isActivelyUploading
                                      ? 'bg-emerald-500/10 text-primary border border-emerald-500/20'
                                      : 'bg-muted text-muted-foreground border border-border'
                              )}
                            >
                              {isIncomplete ? 'incomplete' : isActivelyUploading ? 'uploading' : file.status}
                            </span>

                            {file.share_code && file.status === 'ready' && (
                              <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1">
                                <span className="text-xs font-mono text-foreground tracking-wide">
                                  {file.share_code}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => triggerCopy(file.share_code, `code-${file.id}`)}
                                  className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                                  title="Copy share code"
                                >
                                  {copiedKey === `code-${file.id}` ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                            )}

                            {file.status === 'uploading' && (
                              <>
                                {isIncomplete && (
                                  <GlowButton
                                    variant="primary"
                                    size="sm"
                                    disabled={
                                      uploading ||
                                      abortingId !== null ||
                                      revokingId !== null ||
                                      deletingId !== null
                                    }
                                    onClick={() => triggerResume(file)}
                                    title={
                                      hasCachedFile
                                        ? 'Resume upload immediately'
                                        : 'Re-select the original file to resume missing chunks'
                                    }
                                  >
                                    <Upload className="w-3 h-3" /> Resume
                                  </GlowButton>
                                )}
                                <GlowButton
                                  variant="destructive"
                                  size="sm"
                                  loading={abortingId === file.id}
                                  disabled={
                                    isActivelyUploading ||
                                    abortingId !== null ||
                                    revokingId !== null ||
                                    deletingId !== null
                                  }
                                  onClick={() => handleAbort(file.id)}
                                >
                                  <RefreshCw className="w-3 h-3" /> Abort
                                </GlowButton>
                              </>
                            )}

                            {file.status === 'ready' && (
                              <GlowButton
                                variant="ghost"
                                size="sm"
                                loading={revokingId === file.id}
                                disabled={
                                  isActivelyUploading ||
                                  abortingId !== null ||
                                  revokingId !== null ||
                                  deletingId !== null
                                }
                                onClick={() => handleRevoke(file.id)}
                                title="Revoke share access immediately"
                              >
                                <ShieldOff className="w-3 h-3" /> Revoke
                              </GlowButton>
                            )}

                            {confirmDeleteId === file.id ? (
                              <>
                                <GlowButton
                                  variant="destructive"
                                  size="sm"
                                  loading={deletingId === file.id}
                                  disabled={
                                    isActivelyUploading ||
                                    abortingId !== null ||
                                    revokingId !== null ||
                                    deletingId !== null
                                  }
                                  onClick={() => confirmDelete(file.id)}
                                >
                                  Delete
                                </GlowButton>
                                <GlowButton
                                  variant="ghost"
                                  size="sm"
                                  disabled={deletingId === file.id}
                                  onClick={() => setConfirmDeleteId(null)}
                                >
                                  Cancel
                                </GlowButton>
                              </>
                            ) : (
                              <GlowButton
                                variant="destructive"
                                size="sm"
                                disabled={
                                  isActivelyUploading ||
                                  abortingId !== null ||
                                  revokingId !== null ||
                                  deletingId !== null
                                }
                                onClick={() => setConfirmDeleteId(file.id)}
                                title="Delete file"
                                aria-label="Delete file"
                              >
                                <X className="w-3 h-3" />
                              </GlowButton>
                            )}
                          </div>
                        </motion.div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'history' && (
              <div role="tabpanel" aria-label="Transfer history">
                <div className="flex items-center justify-between gap-3 mb-6">
                  <h2 className="text-lg font-semibold text-foreground">Transfer history</h2>
                  <GlowButton
                    variant="ghost"
                    size="sm"
                    loading={historyRefreshing}
                    disabled={historyLoading || historyRefreshing}
                    onClick={() => loadHistory({ silent: true })}
                    title="Refresh transfer history"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Refresh
                  </GlowButton>
                </div>

                {historyError && (
                  <div className="mb-4 p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-400 text-sm">
                    {historyError}
                  </div>
                )}

                {historyLoading ? (
                  <p className="text-center py-6 text-sm text-muted-foreground">Loading history...</p>
                ) : history.length === 0 ? (
                  <p className="text-center py-6 text-sm text-muted-foreground">
                    No transfer activity yet.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-[480px] overflow-y-auto pr-1">
                    {history.map((event) => {
                      const ActionIcon =
                        event.type === 'download'
                          ? Download
                          : event.type === 'revoke'
                            ? ShieldOff
                            : Upload;
                      const actionLabel =
                        event.type === 'download'
                          ? 'Download'
                          : event.type === 'revoke'
                            ? 'Revoke'
                            : event.type === 'upload'
                              ? 'Upload'
                              : typeof event.type === 'string' && event.type.length > 0
                                ? `${event.type.charAt(0).toUpperCase()}${event.type.slice(1)}`
                                : 'Event';
                      const createdAtDate = event.created_at ? new Date(event.created_at) : null;
                      const fileLabel = event.file_name || 'Deleted file';

                      return (
                        <div
                          key={event.id}
                          className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 p-3 sm:p-3.5 rounded-xl border border-border bg-surface"
                        >
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <ActionIcon className="w-4 h-4 text-muted-foreground shrink-0" />
                            <div className="min-w-0 flex-1">
                              <p
                                className="truncate text-sm font-medium text-foreground"
                                title={fileLabel}
                              >
                                {fileLabel}
                              </p>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                                <span>{actionLabel}</span>
                                {event.type === 'download' && event.is_anonymous && (
                                  <>
                                    <span aria-hidden="true">•</span>
                                    <span>Anonymous recipient</span>
                                  </>
                                )}
                                {createdAtDate && !Number.isNaN(createdAtDate.getTime()) && (
                                  <>
                                    <span aria-hidden="true">•</span>
                                    <span>{createdAtDate.toLocaleString()}</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <span
                            className={cn(
                              'px-2 py-0.5 rounded text-xs font-mono shrink-0 self-start sm:self-center',
                              event.result === 'success'
                                ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                : event.result === 'failed'
                                  ? 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                                  : 'bg-muted text-muted-foreground border border-border'
                            )}
                          >
                            {event.result || 'unknown'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </GlassCard>
        </div>
      </div>
    </PageShell>
  );
}
