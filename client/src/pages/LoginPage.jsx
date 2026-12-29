import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import { Mail, Lock, ArrowRight } from 'lucide-react';
import { GlassCard } from '@/components/ui/GlassCard';
import { ParticleSphere } from '@/components/ui/ParticleSphere';
import { GlowButton, PageShell } from '@/components/ui/MotionPrimitives';
import { login, register } from '@/api/client';

export default function LoginPage({ onAuth }) {
  const navigate = useNavigate();
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const user = mode === 'login'
        ? await login(email, password)
        : await register(email, password);
      onAuth?.(user);
      navigate('/');
    } catch (err) {
      setError(err.response?.data?.error || 'Request failed');
    } finally {
      setSubmitting(false);
    }
  };

  const toggleMode = () => {
    setError('');
    setMode((prev) => (prev === 'login' ? 'register' : 'login'));
  };

  return (
    <PageShell>
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex min-h-screen flex-col items-center justify-center px-4"
      >
        <GlassCard className="w-full max-w-md p-8 sm:p-12">
          <div className="flex items-center gap-2 mb-6">
            <Mail className="w-6 h-6 text-primary" />
            <h2 className="text-xl font-bold text-foreground">File Share</h2>
          </div>

          <ParticleSphere className="w-12 h-12 mb-6 mx-auto opacity-60" status="idle" />

          <h3 className="mb-2 text-lg font-semibold text-foreground tracking-tight">
            {mode === 'login' ? 'Welcome back' : 'Create account'}
          </h3>
          <p className="mb-6 text-sm text-muted-foreground">
            {mode === 'login'
              ? 'Sign in to upload and share files.'
              : 'Join to start sharing files through temporary codes.'}
          </p>

          {error && (
            <div className="mb-4 p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-400 text-sm">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="flex items-center gap-2">
              <Mail className="w-5 h-5 text-muted-foreground" />
              <input
                type="email"
                placeholder="Email"
                required
                disabled={submitting}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="flex-1 bg-surface placeholder:text-muted-foreground border border-border rounded-xl px-4 py-2.5 text-foreground focus:ring-2 focus:ring-primary outline-none transition-colors"
              />
            </div>
            <div className="flex items-center gap-2">
              <Lock className="w-5 h-5 text-muted-foreground" />
              <input
                type="password"
                placeholder="Password"
                required
                disabled={submitting}
                minLength={mode === 'register' ? 8 : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="flex-1 bg-surface placeholder:text-muted-foreground border border-border rounded-xl px-4 py-2.5 text-foreground focus:ring-2 focus:ring-primary outline-none transition-colors"
              />
            </div>
            <GlowButton
              type="submit"
              variant="primary"
              className="w-full"
              disabled={submitting}
            >
              {submitting ? 'Please wait...' : mode === 'login' ? 'Sign in' : 'Create account'}
            </GlowButton>
          </form>

          <button
            type="button"
            onClick={toggleMode}
            className="mt-6 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            {mode === 'login' ? "Don't have an account? Create one" : 'Already have an account? Sign in'}
          </button>

          <div className="mt-8 pt-6 border-t border-border">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <span className="flex-1 border-t" />
              <span>Have a share code?</span>
              <span className="flex-1 border-t" />
            </div>
            <GlowButton
              variant="ghost"
              className="w-full"
              onClick={() => navigate('/share')}
            >
              <ArrowRight className="w-4 h-4 mr-2" /> Enter share code
            </GlowButton>
          </div>
        </GlassCard>
      </motion.div>
    </PageShell>
  );
}