import React, { useEffect, useState } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence } from 'motion/react';
import axios from 'axios';
import { PageShell } from '@/components/ui/MotionPrimitives';
import LoginPage from '@/pages/LoginPage';
import DashboardPage from '@/pages/DashboardPage';
import SharePage from '@/pages/SharePage';

const API = import.meta.env.VITE_API_BASE_URL || '/api';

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

  useEffect(() => {
    let active = true;
    axios
      .get(`${API}/auth/me`, { withCredentials: true })
      .then((res) => {
        if (active) setUser(res.data.user);
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleLogout = async () => {
    await axios.post(`${API}/auth/logout`, {}, { withCredentials: true });
    setUser(null);
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-sm font-mono text-muted-foreground">Loading...</p>
      </div>
    );
  }

  return (
    <PageShell>
      <AnimatePresence mode="wait">
        <Routes location={location} key={location.pathname}>
          <Route
            path="/login"
            element={user ? <Navigate to="/" replace /> : <LoginPage onAuth={setUser} />}
          />
          <Route path="/logout" element={<LogoutHandler onLogout={handleLogout} />} />
          <Route path="/share" element={<SharePage />} />
          <Route path="/s/:code" element={<SharePage />} />
          <Route
            path="/"
            element={user ? <DashboardPage user={user} onLogout={handleLogout} /> : <Navigate to="/login" replace />}
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AnimatePresence>
    </PageShell>
  );
}
