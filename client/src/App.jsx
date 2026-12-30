import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence } from 'motion/react';
import { getMe, logout, onUnauthorized, subscribeAuthChanges } from '@/api/client';
import { clearUserUploadCache } from '@/utils/uploadCache';
import LoginPage from '@/pages/LoginPage';
import DashboardPage from '@/pages/DashboardPage';
import SharePage from '@/pages/SharePage';

function LogoutHandler({ onLogout }) {
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    Promise.resolve(onLogout())
      .catch(() => {})
      .finally(() => {
        if (active) navigate('/login', { replace: true });
      });
    return () => {
      active = false;
    };
  }, [onLogout, navigate]);

  return (
    <div className="min-h-screen flex items-center justify-center">
      <p className="text-sm font-mono text-muted-foreground">Logging out...</p>
    </div>
  );
}

export default function App() {
  const location = useLocation();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const userRef = useRef(user);
  const isMountedRef = useRef(true);
  const syncInFlightRef = useRef(false);
  const resyncQueuedRef = useRef(false);
  const syncSeqRef = useRef(0);

  const updateUser = useCallback((nextUser) => {
    userRef.current = nextUser;
    setUser(nextUser);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const syncSession = useCallback(async () => {
    if (syncInFlightRef.current) {
      resyncQueuedRef.current = true;
      return;
    }
    syncInFlightRef.current = true;
    try {
      do {
        resyncQueuedRef.current = false;
        const seq = ++syncSeqRef.current;
        try {
          const nextUser = await getMe();
          if (!isMountedRef.current) return;
          if (seq !== syncSeqRef.current) continue;
          const prev = userRef.current;
          if (prev && prev.id != null && prev.id !== nextUser.id) {
            clearUserUploadCache(prev.id);
          }
          if (!prev || prev.id !== nextUser.id || prev.email !== nextUser.email) {
            updateUser(nextUser);
          }
        } catch (err) {
          if (!isMountedRef.current) return;
          if (seq !== syncSeqRef.current) continue;
          if (err?.response?.status === 401) {
            clearUserUploadCache(userRef.current?.id);
            updateUser(null);
          }
        }
      } while (resyncQueuedRef.current && isMountedRef.current);
    } finally {
      if (!isMountedRef.current) resyncQueuedRef.current = false;
      syncInFlightRef.current = false;
    }
  }, [updateUser]);

  useEffect(() => {
    let active = true;
    const seq = ++syncSeqRef.current;
    getMe()
      .then((nextUser) => {
        if (active && seq === syncSeqRef.current) updateUser(nextUser);
      })
      .catch(() => {
        if (active && seq === syncSeqRef.current) updateUser(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [updateUser]);

  useEffect(() => {
    const unsubscribeAuth = subscribeAuthChanges((event) => {
      if (event?.type === 'logout') {
        clearUserUploadCache(userRef.current?.id);
        syncSeqRef.current += 1;
        resyncQueuedRef.current = false;
        updateUser(null);
      } else {
        syncSession();
      }
    });

    const unsubscribeUnauthorized = onUnauthorized(() => {
      syncSession();
    });

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncSession();
      }
    };

    const handleFocus = () => {
      syncSession();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);

    return () => {
      unsubscribeAuth();
      unsubscribeUnauthorized();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, [syncSession, updateUser]);

  const handleAuth = useCallback((nextUser) => {
    syncSeqRef.current += 1;
    resyncQueuedRef.current = false;
    updateUser(nextUser);
  }, [updateUser]);

  const handleLogout = useCallback(async () => {
    const currentUserId = userRef.current?.id;
    try {
      await logout();
    } catch (err) {
      if (err?.response?.status !== 401) {
        throw err;
      }
    }
    clearUserUploadCache(currentUserId);
    syncSeqRef.current += 1;
    resyncQueuedRef.current = false;
    updateUser(null);
  }, [updateUser]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-sm font-mono text-muted-foreground">Loading...</p>
      </div>
    );
  }

  const routeKey =
    location.pathname === '/share' || location.pathname.startsWith('/s/')
      ? '/share'
      : location.pathname;

  return (
    <AnimatePresence mode="wait">
      <Routes location={location} key={routeKey}>
        <Route
          path="/login"
          element={user ? <Navigate to="/" replace /> : <LoginPage onAuth={handleAuth} />}
        />
        <Route path="/logout" element={<LogoutHandler onLogout={handleLogout} />} />
        <Route path="/share" element={<SharePage />} />
        <Route path="/s/:code" element={<SharePage />} />
        <Route
          path="/"
          element={
            user ? (
              <DashboardPage key={user.id} user={user} onLogout={handleLogout} />
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AnimatePresence>
  );
}
