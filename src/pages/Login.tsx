import React, { useState, useEffect } from 'react';
import { usePlatform } from '../context/PlatformContext';
import { isApiAvailable, api } from '../services/api';
import { apiUrl } from '../services/endpoints';
import { Terminal, Lock, Mail, User, Loader2, Sun, Moon, Monitor, Eye, EyeOff } from 'lucide-react';
import { SiGithub, SiOpenai } from 'react-icons/si';
import './Login.css';

const portal = 'https://aetheridp.onrender.com';
const pendingAttempt = 'aether_chatgpt_attempt';

export const Login: React.FC = () => {
  const { loginUser, theme, setTheme } = usePlatform();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [githubLoading, setGithubLoading] = useState(false);
  const [chatgptLoading, setChatgptLoading] = useState(false);
  const [chatgptAvailable, setChatgptAvailable] = useState(false);
  const [companionLink, setCompanionLink] = useState('');
  const useCompanion = window.location.origin === portal;

  // Show "Continue with ChatGPT" only when the local backend exposes it.
  useEffect(() => {
    if (!isApiAvailable() || useCompanion) return;
    let cancelled = false;
    api.chatgpt.availability()
      .then(res => { if (!cancelled) setChatgptAvailable(Boolean(res.available)); })
      .catch(() => { if (!cancelled) setChatgptAvailable(false); });
    return () => { cancelled = true; };
  }, [useCompanion]);

  // ── Handle OAuth callbacks (GitHub + ChatGPT) ──────────────────────────────
  useEffect(() => {
    // Hash-based callback: http://localhost:5173/#/auth/github/success?token=...
    const hash = window.location.hash; // e.g. "#/auth/github/success?token=..."
    if (useCompanion && hash.startsWith('#/auth/companion?')) {
      const params = new URLSearchParams(hash.slice(hash.indexOf('?') + 1));
      window.history.replaceState({}, '', '/');
      const [expected, expires] = (sessionStorage.getItem(pendingAttempt) || '').split('.');
      sessionStorage.removeItem(pendingAttempt);
      if (!expected || params.get('attempt') !== expected || !(Number(expires) > Date.now())) {
        setError('This sign-in expired. Start again in this tab.');
        return;
      }
      const token = params.get('token');
      if (!token) {
        setError(params.get('error') === 'cancelled' ? 'ChatGPT sign-in cancelled.' :
          'ChatGPT sign-in failed. If this email already uses another sign-in method, use that method.');
        return;
      }
      // Restore through the existing, server-validated /auth/me boot path.
      localStorage.removeItem('idp_user');
      localStorage.removeItem('idp_refresh_token');
      localStorage.setItem('idp_jwt', token);
      window.location.replace('/');
      return;
    }
    if (!useCompanion && hash.startsWith('#/auth/chatgpt/success')) {
      const queryStr = hash.includes('?') ? hash.split('?')[1] : '';
      const params = new URLSearchParams(queryStr);

      const token = params.get('token');
      const cgId = params.get('id') || '';
      const cgName = params.get('name') || 'Developer';
      const cgEmail = params.get('email') || '';
      const cgAvatar = params.get('avatar') || '';

      if (token) {
        setChatgptLoading(true);
        window.history.replaceState({}, '', '/');
        localStorage.setItem('idp_jwt', token);
        loginUser(`__oauth__${token}__${cgEmail}__${cgName}__${cgAvatar}__${cgId}__`, 'ChatGPTOAuth')
          .catch(() => setError('ChatGPT login failed after redirect. Please try again.'))
          .finally(() => setChatgptLoading(false));
      }
      return;
    }

    if (hash.startsWith('#/auth/github/success')) {
      const queryStr = hash.includes('?') ? hash.split('?')[1] : '';
      const params = new URLSearchParams(queryStr);

      const token = params.get('token');
      const ghName = params.get('name') || 'Developer';
      const ghEmail = params.get('email') || '';
      const ghAvatar = params.get('avatar') || '';
      const ghUsername = params.get('github') || '';
      // gh_token is intentionally NOT passed through the redirect URL anymore
      // (security fix: GitHub access token is stored server-side during OAuth callback)

      if (token) {
        setGithubLoading(true);
        window.history.replaceState({}, '', '/');
        localStorage.setItem('idp_jwt', token);
        loginUser(`__oauth__${token}__${ghEmail}__${ghName}__${ghAvatar}__${ghUsername}__`, 'GitHubOAuth')
          .catch(() => setError('GitHub login failed after redirect. Please try again.'))
          .finally(() => setGithubLoading(false));
      }
      return;
    }

    // Error fallback
    const urlParams = new URLSearchParams(window.location.search);
    const githubError = urlParams.get('github_error');
    if (githubError) {
      setError(`GitHub login failed: ${decodeURIComponent(githubError)}`);
      window.history.replaceState({}, '', '/');
    }
    const chatgptError = urlParams.get('chatgpt_error');
    if (chatgptError) {
      setError(`ChatGPT login failed: ${chatgptError}`);
      window.history.replaceState({}, '', '/');
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── GitHub OAuth ──────────────────────────────────────────────────────────
  const handleGithubLogin = () => {
    if (!isApiAvailable()) {
      setError('Backend unreachable. Start the API server and try again.');
      return;
    }
    window.location.href = apiUrl('/auth/github/oauth');
  };

  // ── ChatGPT OAuth — local-only, redirects through the backend ─────────────
  const handleChatGPTLogin = () => {
    if (useCompanion) {
      if (companionLink) {
        setCompanionLink('');
        sessionStorage.removeItem(pendingAttempt);
        return;
      }
      const attempt = Array.from(crypto.getRandomValues(new Uint8Array(32)),
        byte => byte.toString(16).padStart(2, '0')).join('');
      sessionStorage.setItem(pendingAttempt, attempt + '.' + (Date.now() + 600_000));
      setCompanionLink('http://127.0.0.1:8012/login?attempt=' + attempt);
      return;
    }
    if (!isApiAvailable()) {
      setError('Backend unreachable. Start the API server and try again.');
      return;
    }
    window.location.href = apiUrl('/auth/chatgpt/oauth');
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!email) { setError('Email is required.'); return; }
    if (password.length < 6) { setError('Password must be at least 6 characters.'); return; }
    setLoading(true);
    try {
      await loginUser(email, password);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Sign in failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!name.trim()) { setError('Name is required.'); return; }
    if (!email) { setError('Email is required.'); return; }
    if (password.length < 6) { setError('Password must be at least 6 characters.'); return; }
    setLoading(true);
    try {
      if (isApiAvailable()) {
        await api.auth.register(email, password, name.trim());
        await loginUser(email, password);
      } else {
        await loginUser(email, password);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Sign up failed.';
      if (msg.includes('confirm') || msg.includes('verification') || msg.includes('email')) {
        setError('Account created! Check your email for a confirmation link, then sign in.');
        setMode('signin');
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  const signingUp = mode === 'signup';

  if (githubLoading || chatgptLoading) {
    return (
      <div role="status" className="flex flex-1 flex-col items-center justify-center gap-4">
        {chatgptLoading ? <SiOpenai size={36} /> : <SiGithub size={36} />}
        <p className="flex items-center gap-2">
          <Loader2 size={16} className="animate-spin" />
          Completing {chatgptLoading ? 'ChatGPT' : 'GitHub'} sign-in…
        </p>
        <p className="text-[var(--dim)] text-xs">Setting up your workspace</p>
      </div>
    );
  }

  return (
    <>
      <div className="auth-bar">
        <div className="workspace-brand"><Terminal size={26} /> Aether <span>IDP</span></div>
        <div className="portal-segments" role="group" aria-label="Appearance">
          {([
            { value: 'light', icon: Sun, label: 'Light' },
            { value: 'dark', icon: Moon, label: 'Dark' },
            { value: 'system', icon: Monitor, label: 'System' },
          ] as const).map(({ value, icon: Icon, label }) => (
            <button key={value} onClick={() => setTheme(value)} title={label}
              aria-label={label} aria-pressed={theme === value}><Icon size={16} /></button>
          ))}
        </div>
      </div>
      <div className="auth-body">
        <section className="portal-panel auth-card" aria-label="Aether Developer Portal">
          <h1>{signingUp ? 'Create your account' : 'Welcome back'}</h1>
          <p>{signingUp ? 'Get started with Aether Developer Portal.' : 'Sign in to Aether Developer Portal.'}</p>
          <div className="portal-segments" role="group" aria-label="Account access">
            {(['signin', 'signup'] as const).map(value => (
              <button key={value} aria-pressed={mode === value} onClick={() => {
                setMode(value);
                setShowPassword(false);
                setError('');
              }}>{value === 'signin' ? 'Sign In' : 'Sign Up'}</button>
            ))}
          </div>

          <button className="provider-button" onClick={handleGithubLogin} disabled={loading}>
            <SiGithub aria-hidden="true" size={20} /> Continue with GitHub
          </button>
          {(chatgptAvailable || useCompanion) && (
            <button className="provider-button" data-oai-siwc-button="" onClick={handleChatGPTLogin}
              aria-expanded={useCompanion ? Boolean(companionLink) : undefined} disabled={loading}>
              <SiOpenai aria-hidden="true" size={21} /> Continue with ChatGPT
            </button>
          )}
          {companionLink && (
            <div className="companion-help">
              <strong>Use ChatGPT on this computer</strong>
              <p>Start the local companion with <code>npm run chatgpt</code> in your configured Aether project.
                Keep it running while you sign in. Your ChatGPT credentials stay on this device.</p>
              <a href={companionLink} referrerPolicy="origin">Open local companion →</a>
            </div>
          )}

          <div className="auth-divider">or continue with email</div>
          {error && <p className="auth-error" role="alert">{error}</p>}

          <form onSubmit={signingUp ? handleSignUp : handleSignIn}>
            {signingUp && (
              <label>Full Name
                <span className="auth-input">
                  <User size={16} />
                  <input type="text" required autoComplete="name" value={name}
                    onChange={e => setName(e.target.value)} placeholder="Your name" />
                </span>
              </label>
            )}
            <label>Email
              <span className="auth-input">
                <Mail size={16} />
                <input type="email" required autoComplete="email" value={email}
                  onChange={e => setEmail(e.target.value)} placeholder="you@company.com" />
              </span>
            </label>
            <div>
              <label htmlFor="auth-password">Password</label>
              <div className="auth-input">
                <Lock size={16} />
                <input id="auth-password" type={showPassword ? 'text' : 'password'} required value={password}
                  onChange={e => setPassword(e.target.value)} autoComplete={signingUp ? 'new-password' : 'current-password'}
                  placeholder={signingUp ? 'Min 6 characters' : '••••••••'} />
                <button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword(!showPassword)}>
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
            <button className="portal-primary" type="submit" disabled={loading}>
              {loading && <Loader2 size={15} className="animate-spin" />}
              {signingUp ? (loading ? 'Creating account…' : 'Create Account') : (loading ? 'Signing in…' : 'Sign In')}
            </button>
          </form>
        </section>
      </div>
    </>
  );
};
