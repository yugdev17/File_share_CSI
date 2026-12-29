import React, { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { motion } from 'motion/react';
import { Share2, Copy, Check, ArrowLeft } from 'lucide-react';
import { GlassCard } from '@/components/ui/GlassCard';
import { GlowButton, PageShell } from '@/components/ui/MotionPrimitives';
import { ShareCodeInput } from '@/components/ui/ShareCodeInput';
import { lookupShareCode, getDownloadLink } from '@/api/client';
import { copyToClipboard } from '@/lib/utils';
import { formatBytes } from '@/utils/upload';

export default function SharePage() {
  const { code: codeFromUrl } = useParams();
  const navigate = useNavigate();
  const [code, setCode] = useState(codeFromUrl ? String(codeFromUrl).toUpperCase() : '');
  const [status, setStatus] = useState('idle');
  const [file, setFile] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [copied, setCopied] = useState(false);

  const lookup = useCallback(async (c) => {
    const clean = String(c || '').trim().toUpperCase();
    if (clean.length !== 8) return;
    setLoading(true);
    setErrorMessage('');
    setFile(null);
    try {
      const data = await lookupShareCode(clean);
      setFile(data);
      setStatus('success');
      if (codeFromUrl?.toUpperCase() !== clean) {
        navigate(`/s/${clean}`, { replace: true });
      }
    } catch (err) {
      const statusCode = err.response?.status || 0;
      setStatus('error');
      setErrorMessage(
        statusCode === 410
          ? 'This share code has expired.'
          : 'Invalid share code. Please check and try again.'
      );
    } finally {
      setLoading(false);
    }
  }, [codeFromUrl, navigate]);

  useEffect(() => {
    if (codeFromUrl) {
      const upper = String(codeFromUrl).trim().toUpperCase();
      setCode(upper);
      if (upper.length === 8) {
        lookup(upper);
      }
    }
  }, [codeFromUrl, lookup]);

  const handleCodeChange = useCallback((upper) => {
    setCode(upper);
    setErrorMessage('');
    setCopied(false);
    if (upper.length < 8) {
      setFile(null);
      setStatus('idle');
    }
  }, []);

  const handleCodeComplete = useCallback((upper) => {
    lookup(upper);
  }, [lookup]);

  const handleCopy = async () => {
    const ok = await copyToClipboard(`${window.location.origin}/s/${code}`);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } else {
      setErrorMessage('Could not copy link to clipboard.');
    }
  };

  const handleDownload = async () => {
    if (!file || code.length !== 8) return;
    setDownloading(true);
    setErrorMessage('');
    try {
      const data = await getDownloadLink(code);
      const a = document.createElement('a');
      a.href = data.url;
      a.download = data.name || file.name || 'download';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (err) {
      setErrorMessage('Failed to start download. Please try again.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <PageShell>
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex min-h-screen flex-col items-center justify-center px-4 py-12"
      >
        <div className="w-full max-w-xl mb-4">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft className="w-4 h-4" /> Back
          </Link>
        </div>

        <GlassCard className="w-full max-w-xl p-4 sm:p-10">
          <div className="flex items-center gap-2 mb-6">
            <Share2 className="w-6 h-6 text-primary" />
            <h2 className="text-xl font-bold text-foreground">Enter Share Code</h2>
          </div>

          <ShareCodeInput
            value={code}
            onChange={handleCodeChange}
            onComplete={handleCodeComplete}
            status={loading ? 'loading' : status}
            title={status === 'success' ? 'Share Key Verified' : 'Enter share code'}
            subtitle="Paste or type the 8-character code to unlock the file."
            errorMessage={errorMessage}
            disabled={loading}
          />

          {file && status === 'success' && (
            <div className="mt-6 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
              <div className="flex items-center gap-3 mb-3">
                <Check className="w-5 h-5 text-emerald-400" />
                <h4 className="font-semibold text-foreground">File ready to download</h4>
              </div>
              <div className="space-y-2">
                <div className="flex justify-between gap-4 text-sm">
                  <span className="text-muted-foreground">File name</span>
                  <span className="text-foreground truncate">{file.name}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Size</span>
                  <span className="text-foreground font-mono">{formatBytes(Number(file.size))}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Expires</span>
                  <span className="text-foreground">
                    {file.expires_at ? new Date(file.expires_at).toLocaleString() : '—'}
                  </span>
                </div>
                <div className="flex justify-between items-center text-sm mt-2 pt-2 border-t border-border/30">
                  <span className="text-muted-foreground">Share code</span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-mono text-primary">{code}</span>
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="p-1.5 rounded hover:bg-muted/50 text-muted-foreground"
                      title="Copy link"
                    >
                      {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    </button>
                  </div>
                </div>
              </div>
              <GlowButton
                variant="primary"
                className="w-full mt-4"
                onClick={handleDownload}
                loading={downloading}
              >
                Download file
              </GlowButton>
              {errorMessage && <p className="text-xs text-rose-400 mt-2">{errorMessage}</p>}
            </div>
          )}
        </GlassCard>
      </motion.div>
    </PageShell>
  );
}
