import React, { useState, useEffect } from 'react';
import { usePlatform } from '../context/PlatformContext';
import { isApiAvailable, api } from '../services/api';
import { apiUrl } from '../services/endpoints';
import { emailDriver, emailProvider } from '../services/emailAuth';
import { Terminal, Lock, Mail, User, Loader2, Sun, Moon, Monitor, Eye, EyeOff } from 'lucide-react';
import { SiGithub, SiOpenai } from 'react-icons/si';
import './Login.css';

export const Login: React.FC = () => {
  const { loginUser, theme, setTheme } = usePlatform();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [clerkEnabled, setClerkEnabled] = useState(false);
  const [legacy, setLegacy] = useState(false);
  const [verify, setVerify] = useState(false);
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (isApiAvailable()) void emailProvider().then(key => setClerkEnabled(Boolean(key))).catch(() => {});
    const warn = () => setError('Signed out here. We could not confirm server sign-out. Check your connection.');
    window.addEventListener('aether:logout-unconfirmed', warn);
    return () => window.removeEventListener('aether:logout-unconfirmed', warn);
  }, []);
  const [loading, setLoading] = useState(false);
  const [githubLoading, setGithubLoading] = useState(false);
  const [chatgptLoading, setChatgptLoading] = useState(false);
  const [chatgptAvailable, setChatgptAvailable] = useState(false);
  // Only the development backend can currently complete a ChatGPT callback.
  useEffect(() => {
    if (!import.meta.env.DEV || !isApiAvailable()) return;
    let cancelled = false;
    api.chatgpt.availability()
      .then(res => { if (!cancelled) setChatgptAvailable(Boolean(res.available)); })
      .catch(() => { if (!cancelled) setChatgptAvailable(false); });
    return () => { cancelled = true; };
  }, []);

  // ── Handle OAuth callbacks (GitHub + ChatGPT) ──────────────────────────────
  useEffect(() => {
    // Hash-based callback: http://localhost:5173/#/auth/github/success?token=...
    const hash = window.location.hash; // e.g. "#/auth/github/success?token=..."
    if (hash.startsWith('#/auth/chatgpt/success')) {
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
    if (!isApiAvailable()) {
      setError('Backend unreachable. Start the API server and try again.');
      return;
    }
    window.location.href = apiUrl('/auth/chatgpt/oauth');
  };

  const signingUp = mode === 'signup';

  const handleEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (signingUp && !name.trim()) { setError('Name is required.'); return; }
    if (!email) { setError('Email is required.'); return; }
    if (!verify && password.length < 6) { setError('Password must be at least 6 characters.'); return; }
    setLoading(true);
    try {
      if (!isApiAvailable()) throw Error('Email sign-in is unavailable.');
      const key = await emailProvider();
      if (key && !legacy) {
        const result = await (await emailDriver()).submit({
          signup: signingUp, email, name: name.trim(), password, code: verify ? code.trim() : undefined,
        });
        if (result === 'code') {
          setVerify(true);
          setPassword('');
          setCode('');
          return;
        }
        await loginUser(email, undefined, result);
      } else if (signingUp) {
        const result = await api.auth.register(email, password, name.trim());
        if (!result.access_token) {
          setMode('signin');
          setNotice('Check your email for a confirmation link, then sign in.');
          setPassword('');
          return;
        }
        await loginUser(email, undefined, { ...result, access_token: result.access_token });
      } else {
        await loginUser(email, password);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const resetForm = () => {
    setShowPassword(false);
    setError('');
    setNotice('');
    setCode('');
    setVerify(false);
    setPassword('');
  };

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
              <button key={value} disabled={loading} aria-pressed={mode === value} onClick={() => {
                setMode(value);
                setLegacy(false);
                resetForm();
              }}>{value === 'signin' ? 'Sign In' : 'Sign Up'}</button>
            ))}
          </div>

          <button className="provider-button" onClick={handleGithubLogin} disabled={loading}>
            <SiGithub aria-hidden="true" size={20} /> Continue with GitHub
          </button>
          <button type="button" className="provider-button" data-oai-siwc-button=""
            onClick={handleChatGPTLogin} disabled={loading || !chatgptAvailable}
            aria-describedby={chatgptAvailable ? undefined : 'chatgpt-info'}>
            <SiOpenai aria-hidden="true" size={20} /> Continue with ChatGPT
          </button>
          {!chatgptAvailable && (
            <p id="chatgpt-info">ChatGPT sign-in is unavailable on this site. Use GitHub or email.</p>
          )}

          <div className="auth-divider">or continue with email</div>
          {clerkEnabled && !signingUp && (
            <button type="button" className="text-xs underline" disabled={loading}
              onClick={() => { resetForm(); setLegacy(!legacy); }}>
              {legacy ? 'Return to Clerk email sign-in' : 'Use an existing Aether password'}
            </button>
          )}
          {error && <p className="auth-error" role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          <form onSubmit={handleEmail}>
            {verify ? <>
              <label>Verification code sent to {email}
                <span className="auth-input">
                  <input required autoComplete="one-time-code" inputMode="numeric" value={code}
                    onChange={e => setCode(e.target.value)} />
                </span>
              </label>
              <button type="button" disabled={loading} onClick={async () => {
                setLoading(true);
                setError('');
                try {
                  await (await emailDriver()).resend(signingUp);
                  setNotice('New code sent.');
                } catch { setError('Could not resend the code. Please try again later.'); }
                finally { setLoading(false); }
              }}>Resend code</button>
              <button type="button" disabled={loading} onClick={resetForm}>Change email</button>
            </> : <>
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
            </>}
            {clerkEnabled && signingUp && <div id="clerk-captcha" />}
            <button className="portal-primary" type="submit" disabled={loading}>
              {loading && <Loader2 size={15} className="animate-spin" />}
              {verify ? 'Verify code' : signingUp ? (loading ? 'Creating account…' : 'Create Account') : (loading ? 'Signing in…' : 'Sign In')}
            </button>
          </form>
        </section>
      </div>
    </>
  );
};
