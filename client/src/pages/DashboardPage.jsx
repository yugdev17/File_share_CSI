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
} from 'lucide-react';
import { GlassCard } from '@/components/ui/GlassCard';
import { GlowButton, PageShell } from '@/components/ui/MotionPrimitives';
import { ParticleSphere } from '@/components/ui/ParticleSphere';
import { cn, copyToClipboard } from '@/lib/utils';
import {
  formatBytes,
  uploadFile,
} from '@/utils/upload';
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
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState('');
  const [completedFile, setCompletedFile] = useState(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [expiresInHours, setExpiresInHours] = useState(24);
  const [dragActive, setDragActive] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [copiedKey, setCopiedKey] = useState(null);
  const uploadControllerRef = useRef(null);
  const activeFileIdRef = useRef(null);
  const fileInputRef = useRef(null);
  const copyTimerRef = useRef(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      uploadControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    loadFiles();
  }, []);

  useEffect(() => () => clearTimeout(copyTimerRef.current), []);

  const loadFiles = async () => {
    try {
      if (isMountedRef.current) setLoading(true);
      const data = await listFiles();
      if (!isMountedRef.current) return;
      setFiles(data);
    } catch (err) {
      if (!isMountedRef.current || err?.response?.status === 401) return;
      setError('Failed to load files');
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    setDragActive(true);
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    setDragActive(false);
  };

  const handleDrop = async (e) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files[0];
    if (file) startUpload(file);
  };

  const handleFileInput = async (e) => {
    const file = e.target.files[0];
    if (file) startUpload(file);
    e.target.value = '';
  };

  const startUpload = async (file) => {
    if (file.size <= 0) {
      setUploadError('File cannot be empty (0 bytes)');
      return;
    }
    if (file.size > 500 * 1024 * 1024) {
      setUploadError('File must be 500 MB or smaller');
      return;
    }
    setUploadError('');
    setSelectedFile(file);
    setUploading(true);
    setUploadProgress(0);
    setCompletedFile(null);
    activeFileIdRef.current = null;
    uploadControllerRef.current = new AbortController();

    try {
      const upload = await uploadFile({
        file,
        expiresInHours,
        onProgress: (pct) => {
          if (isMountedRef.current) setUploadProgress(pct);
        },
        onInit: (fileRecord) => {
          activeFileIdRef.current = fileRecord?.id || null;
        },
        signal: uploadControllerRef.current.signal,
      });
      if (!isMountedRef.current) return;
      setCompletedFile(upload.file);
      loadFiles();
    } catch (err) {
      if (!isMountedRef.current || err?.response?.status === 401) return;
      if (err.name === 'AbortError') {
        setUploadError('Upload cancelled');
      } else {
        setUploadError(err.response?.data?.error || err.message || 'Upload failed');
      }
    } finally {
      if (isMountedRef.current) setUploading(false);
      activeFileIdRef.current = null;
      uploadControllerRef.current = null;
    }
  };

  const cancelUpload = async () => {
    const fileId = activeFileIdRef.current;
    if (uploadControllerRef.current) {
      uploadControllerRef.current.abort();
    }
    setUploading(false);
    setUploadProgress(0);
    if (fileId) {
      try {
        await abortUpload(fileId);
        if (isMountedRef.current) loadFiles();
      } catch {
        // Ignore abort cleanup errors if already cancelled/deleted
      }
    }
  };

  const handleAbort = async (fileId) => {
    try {
      await abortUpload(fileId);
      if (isMountedRef.current) loadFiles();
    } catch (err) {
      if (!isMountedRef.current || err?.response?.status === 401) return;
      setError('Failed to abort upload');
    }
  };

  const handleDelete = async (fileId) => {
    if (!window.confirm('Delete this file? This cannot be undone.')) return;
    try {
      await deleteFile(fileId);
      if (isMountedRef.current) loadFiles();
    } catch (err) {
      if (!isMountedRef.current || err?.response?.status === 401) return;
      setError('Failed to delete file');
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
                  : 'border-border bg-muted/30 hover:border-primary/50'
              )}
            >
              <input ref={fileInputRef} type="file" onChange={handleFileInput} className="hidden" accept="*" />
              <div className="flex flex-col items-center gap-2">
                <ArrowRight className="w-6 h-6 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">
                  Drag and drop a file here, or{' '}
                  <span
                    className="text-primary cursor-pointer hover:underline"
                    onClick={() => fileInputRef.current?.click()}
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
                      onClick={() => setExpiresInHours(opt.value)}
                      className={cn(
                        'px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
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
                    <ParticleSphere className="w-5 h-5 shrink-0" status="active" />
                    <span className="truncate">Uploading chunks…</span>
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
                {files.map((file) => (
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
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0 sm:justify-end">
                      <span
                        className={cn(
                          'px-2 py-0.5 rounded text-xs font-mono shrink-0',
                          file.status === 'ready'
                            ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                            : file.status === 'uploading'
                              ? 'bg-primary/10 text-primary border border-primary/20'
                              : 'bg-muted/50 text-muted-foreground border border-border/30'
                        )}
                      >
                        {file.status}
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
                        <GlowButton
                          variant="destructive"
                          size="sm"
                          onClick={() => handleAbort(file.id)}
                        >
                          <RefreshCw className="w-3 h-3" /> Abort
                        </GlowButton>
                      )}

                      <GlowButton
                        variant="destructive"
                        size="sm"
                        onClick={() => handleDelete(file.id)}
                        title="Delete file"
                      >
                        <X className="w-3 h-3" />
                      </GlowButton>
                    </div>
                  </motion.div>
                ))}
              </div>
            )}
          </GlassCard>
        </GlassCard>
      </div>
    </PageShell>
  );
}
