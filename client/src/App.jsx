import React, { useEffect, useState } from 'react';
import { Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import axios from 'axios';

const API = import.meta.env.VITE_API_BASE_URL || '/api';

function LoginPage({ onAuth }) {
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
      const res = await axios.post(
        `${API}/auth/${mode}`,
        { email, password },
        { withCredentials: true }
      );
      onAuth(res.data.user);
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
    <div style={{ padding: '2rem', maxWidth: '400px', margin: '0 auto' }}>
      <h2>{mode === 'login' ? 'Log in' : 'Register'}</h2>
      {error && <p style={{ color: 'red' }}>{error}</p>}
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        <input
          type="email"
          placeholder="Email"
          required
          disabled={submitting}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <input
          type="password"
          placeholder="Password"
          required
          disabled={submitting}
          minLength={mode === 'register' ? 8 : undefined}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button type="submit" disabled={submitting}>
          {submitting ? 'Please wait...' : mode === 'login' ? 'Log in' : 'Register'}
        </button>
        <button type="button" onClick={toggleMode} disabled={submitting}>
          {mode === 'login' ? 'Create an account' : 'Already have an account'}
        </button>
      </form>
    </div>
  );
}

function Dashboard({ user, onLogout }) {
  const [error, setError] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);

  const handleLogout = async () => {
    setError('');
    setLoggingOut(true);
    try {
      await onLogout();
    } catch (err) {
      setError(err.response?.data?.error || 'Logout failed. Please try again.');
      setLoggingOut(false);
    }
  };

  return (
    <div style={{ padding: '2rem', maxWidth: '500px', margin: '0 auto', textAlign: 'center' }}>
      <h2>Welcome, {user.email}</h2>
      {error && <p style={{ color: 'red' }}>{error}</p>}
      <button type="button" onClick={handleLogout} disabled={loggingOut}>
        {loggingOut ? 'Logging out...' : 'Log out'}
      </button>
      <p>You are signed in.</p>
    </div>
  );
}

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

  return <p style={{ padding: '2rem', textAlign: 'center' }}>Logging out...</p>;
}

export default function App() {
  const navigate = useNavigate();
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
    return <p style={{ padding: '2rem', textAlign: 'center' }}>Loading...</p>;
  }

  return (
    <Routes>
      <Route
        path="/login"
        element={user ? <Navigate to="/" replace /> : <LoginPage onAuth={setUser} />}
      />
      <Route path="/logout" element={<LogoutHandler onLogout={handleLogout} />} />
      <Route
        path="/"
        element={user ? <Dashboard user={user} onLogout={handleLogout} /> : <Navigate to="/login" replace />}
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}