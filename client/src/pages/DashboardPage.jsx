import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  Mail,
  ArrowRight,
  Share2,
  Copy,
  Check,
  X,
  RefreshCw,
  Lock,
  Upload,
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
  deleteFile,
} from '@/api/client';

const EXPIRY_OPTIONS = [
  { label: '1 hour', value: 1 },
  { label: '24 hours (default)', value: 24 },
  { label: '7 days', value: 168 },
];

export default function DashboardPage({ user, onLogout }) {
  const navigate = useNavigate();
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
  }, []);

  useEffect(() => () => clearTimeout(copyTimerRef.current), []);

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
        if (isMountedRef.current) loadFiles({ silent: true });
      } catch (err) {
        const status = err?.response?.status;
        if (status === 404 || status === 409) {
          await deleteCachedUpload(user.id, fileId);
          clearResumableFile(fileId);
          if (isMountedRef.current) loadFiles({ silent: true });
        }
      }
    }
  };

  const handleAbort = async (fileId) => {
    if (abortingIdRef.current !== null || deletingIdRef.current !== null) return;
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

  const confirmDelete = async (fileId) => {
    if (deletingIdRef.current !== null || abortingIdRef.current !== null) return;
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
      <div className="flex min-h-screen flex-col items-center justify-start pt-8 px-4">
        <GlassCard className="w-full max-w-3xl p-8 sm:p-12">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
            <div className="flex items-center gap-2">
              <Mail className="w-6 h-6 text-primary" />
              <h2 className="text-xl font-bold text-foreground">File Share</h2>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">Signed in as</span>
              <span className="text-sm font-medium text-foreground">{user.email}</span>
            </div>
            <div className="flex gap-2">
              <GlowButton variant="ghost" size="sm" onClick={() => navigate('/share')}>
                <Share2 className="w-4 h-4 mr-2" /> Share code
              </GlowButton>
              <GlowButton variant="destructive" size="sm" onClick={handleLogout} disabled={loggingOut}>
                {loggingOut ? 'Logging out...' : 'Log out'}
              </GlowButton>
            </div>
          </div>

          {error && (
            <div className="mb-6 p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-400 text-sm">
              {error}
            </div>
          )}

          <GlassCard className="mb-8 p-6 sm:p-8">
            <h3 className="mb-4 text-lg font-semibold text-foreground">Upload a file</h3>

            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={cn(
                'border-2 border-dashed rounded-2xl p-6 text-center transition-colors duration-200',
                dragActive
                  ? 'border-primary bg-primary/5'
                  : 'border-border bg-muted/30 hover:border-primary/50',
                uploading && 'opacity-60 pointer-events-none'
              )}
            >
              <input ref={fileInputRef} type="file" onChange={handleFileInput} className="hidden" accept="*" />
              <div className="flex flex-col items-center gap-2">
                <ArrowRight className="w-6 h-6 text-muted-foreground" />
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
                <p className="text-xs text-muted-foreground">Max 500 MB • multipart upload</p>
              </div>

              <div className="mt-4 flex flex-col items-center gap-3">
                <span className="text-xs text-muted-foreground uppercase tracking-wider">
                  Expires after
                </span>
                <div className="flex gap-2">
                  {EXPIRY_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      disabled={uploading}
                      onClick={() => setExpiresInHours(opt.value)}
                      className={cn(
                        'px-3 py-1.5 rounded-lg text-xs font-medium transition-colors disabled:opacity-50',
                        expiresInHours === opt.value
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted/30 text-muted-foreground hover:bg-muted/50'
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
                <div className="w-full bg-muted/30 rounded-full h-2">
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
          </GlassCard>

          <GlassCard className="p-6 sm:p-8">
            <input
              ref={resumeInputRef}
              type="file"
              onChange={handleResumeFileInput}
              className="hidden"
              accept="*"
            />
            <div className="mb-6">
              <h3 className="text-lg font-semibold text-foreground">My files</h3>
            </div>

            {files.length === 0 ? (
              <div className="text-center py-8">
                <ParticleSphere className="w-8 h-8 mx-auto opacity-40" status="idle" />
                <p className="mt-3 text-sm text-muted-foreground">
                  No files yet. Upload your first file above.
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
                      className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-3.5 sm:p-4 rounded-xl border border-border bg-muted/30"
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
                              : isActivelyUploading
                                ? 'bg-primary/10 text-primary border border-primary/20'
                                : 'bg-muted/50 text-muted-foreground border border-border/30'
                          )}
                        >
                          {isIncomplete ? 'incomplete' : isActivelyUploading ? 'uploading' : file.status}
                        </span>

                        {file.share_code && (
                          <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1">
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
                                disabled={uploading || abortingId !== null || deletingId !== null}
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
                              disabled={isActivelyUploading || abortingId !== null || deletingId !== null}
                              onClick={() => handleAbort(file.id)}
                            >
                              <RefreshCw className="w-3 h-3" /> Abort
                            </GlowButton>
                          </>
                        )}

                        {confirmDeleteId === file.id ? (
                          <>
                            <GlowButton
                              variant="destructive"
                              size="sm"
                              loading={deletingId === file.id}
                              disabled={isActivelyUploading || abortingId !== null || deletingId !== null}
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
                            disabled={isActivelyUploading || abortingId !== null || deletingId !== null}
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
          </GlassCard>
        </GlassCard>
      </div>
    </PageShell>
  );
}
