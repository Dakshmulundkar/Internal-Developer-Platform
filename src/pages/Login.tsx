import React, { useState, useEffect } from 'react';
import { usePlatform } from '../context/PlatformContext';
import { isApiAvailable, api } from '../services/api';
import { apiUrl } from '../services/endpoints';
import { Terminal, Lock, Mail, User, Loader2, Sun, Moon, Monitor, Eye, EyeOff, ArrowLeft, KeyRound, MailCheck, LockKeyhole } from 'lucide-react';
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
  const [notice, setNotice] = useState('');
  const [step, setStep] = useState<'account' | 'confirm' | 'forgot' | 'reset'>('account');
  const [code, setCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const verifying = step === 'confirm' || step === 'reset';
  const account = step === 'account';
  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setTimeout(() => setCooldown(value => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);
  useEffect(() => {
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
    const hash = window.location.hash;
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

    if (hash.startsWith('#/auth/github/')) {
      const params = new URLSearchParams(hash.split('?')[1]);
      window.history.replaceState({}, '', '/');
      const state = sessionStorage.getItem('gh_state');
      const verifier = sessionStorage.getItem('gh_verifier');
      sessionStorage.removeItem('gh_state');
      sessionStorage.removeItem('gh_verifier');
      const code = params.get('code');
      if (!code || !state || params.get('state') !== state || !verifier) {
        setError('GitHub sign-in expired. Please start again in this tab.');
        return;
      }
      setGithubLoading(true);
      fetch(apiUrl('/auth/github/exchange'), {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, verifier }),
      }).then(async response => {
        if (!response.ok) throw Error('Exchange failed');
        const { token, email, name, avatar, github } = await response.json();
        if (!token) throw Error('Missing session');
        await loginUser(`__oauth__${token}__${email}__${name}__${avatar}__${github}__`, 'GitHubOAuth');
      }).catch(() => setError('GitHub login failed. Please try again.'))
        .finally(() => setGithubLoading(false));
      return;
    }

    // Error fallback
    const urlParams = new URLSearchParams(window.location.search);
    const githubError = urlParams.get('github_error');
    if (githubError) {
      setError(`GitHub login failed: ${githubError}`);
      window.history.replaceState({}, '', '/');
    }
    const chatgptError = urlParams.get('chatgpt_error');
    if (chatgptError) {
      setError(`ChatGPT login failed: ${chatgptError}`);
      window.history.replaceState({}, '', '/');
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── GitHub OAuth ──────────────────────────────────────────────────────────
  const handleGithubLogin = async () => {
    if (!isApiAvailable()) {
      setError('Backend unreachable. Start the API server and try again.');
      return;
    }
    try {
      const random = () => Array.from(crypto.getRandomValues(new Uint8Array(32)),
        byte => byte.toString(16).padStart(2, '0')).join('');
      const state = random();
      const verifier = random();
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
      const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
      sessionStorage.setItem('gh_state', state);
      sessionStorage.setItem('gh_verifier', verifier);
      window.location.href = apiUrl('/auth/github/oauth') + '?' + new URLSearchParams({ state, challenge });
    } catch {
      setError('GitHub sign-in needs a secure browser tab with session storage enabled.');
    }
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

  const enterCode = (purpose: 'confirm' | 'reset') => {
    setStep(purpose);
    setCode('');
    setPassword('');
    setShowPassword(false);
    setCooldown(60);
  };

  const resend = async () => {
    if (loading || cooldown) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      if (step === 'confirm') await api.auth.resendSignup(email);
      else await api.auth.forgotPassword(email);
      setCode('');
      setNotice('Check your inbox and spam folder for the latest code.');
      setCooldown(60);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend the code.');
    } finally { setLoading(false); }
  };

  const handleEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (account && signingUp && !name.trim()) { setError('Name is required.'); return; }
    if (!email) { setError('Email is required.'); return; }
    if (verifying && !/^[0-9]{6}$/.test(code)) { setError('Enter the latest 6-digit code from your email.'); return; }
    if ((account || step === 'reset') && password.length < 6) { setError('Password must be at least 6 characters.'); return; }
    setLoading(true);
    try {
      if (!isApiAvailable()) throw Error('Email sign-in is unavailable.');
      if (step === 'forgot') {
        await api.auth.forgotPassword(email);
        enterCode('reset');
      } else if (step === 'reset') {
        await api.auth.resetPassword(email, code, password);
        resetForm();
        setMode('signin');
        setNotice('Password updated. Sign in with your new password.');
      } else if (step === 'confirm') {
        const session = await api.auth.verifySignup(email, code);
        await loginUser(email, undefined, session);
      } else if (signingUp) {
        const result = await api.auth.register(email, password, name.trim());
        if (!result.access_token) {
          enterCode('confirm');
          return;
        }
        await loginUser(email, undefined, { ...result, access_token: result.access_token });
      } else {
        await loginUser(email, password);
      }
    } catch (err) {
      if (account && !signingUp && (err as { status?: number })?.status === 403) {
        enterCode('confirm');
        setCooldown(0);
      } else setError(err instanceof Error ? err.message : 'Could not sign in. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const resetForm = () => {
    setStep('account');
    setCode('');
    setCooldown(0);
    setShowPassword(false);
    setError('');
    setNotice('');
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
          {!account && <header className="auth-recovery">
            <span aria-hidden="true">
              {step === 'forgot' ? <KeyRound /> : step === 'confirm' ? <MailCheck /> : <LockKeyhole />}
            </span>
            <h1>{step === 'confirm' ? 'Verify your email' : step === 'forgot' ? 'Forgot password?' : 'Reset your password'}</h1>
            <p>{step === 'forgot' ? 'Enter your account email to get a reset code.'
              : step === 'confirm' ? 'Enter the latest 6-digit code sent to'
              : 'If you have an account, we sent a 6-digit reset code to'}
              {verifying && <strong>{email}</strong>}
            </p>
          </header>}
          {account && <>
          <h1>{signingUp ? 'Create your account' : 'Welcome back'}</h1>
          <p>{signingUp ? 'Get started with Aether Developer Portal.' : 'Sign in to Aether Developer Portal.'}</p>
          <div className="portal-segments" role="group" aria-label="Account access">
            {(['signin', 'signup'] as const).map(value => (
              <button key={value} disabled={loading} aria-pressed={mode === value} onClick={() => {
                setMode(value);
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
            <p id="chatgpt-info">ChatGPT sign-in is unavailable on this site.</p>
          )}

          <div className="auth-divider">or continue with email</div>
          </>}
          {error && <p className="auth-error" role="alert">{error}</p>}
          {notice && <p className="auth-notice" role="status">{notice}</p>}
          <form onSubmit={handleEmail}>
            {account && signingUp && (
              <label>Full Name
                <span className="auth-input">
                  <User size={16} />
                  <input type="text" required autoComplete="name" value={name}
                    onChange={e => setName(e.target.value)} placeholder="Your name" />
                </span>
              </label>
            )}
            {verifying ? <label>{step === 'reset' ? 'Reset code' : 'Verification code'}
              <span className="auth-input auth-code">
                <input autoFocus inputMode="numeric" autoComplete="one-time-code" required maxLength={6}
                  value={code} placeholder="000000" onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
                  onPaste={e => {
                    const digits = e.clipboardData.getData('text').replace(/\D/g, '');
                    if (digits.length < 6) return;
                    e.preventDefault();
                    setCode(digits.length === 6 ? digits : '');
                    setError(digits.length === 6 ? '' : 'Use a 6-digit code. Select Resend code if your email has an older code.');
                  }} />
              </span>
            </label> : <label>Email
              <span className="auth-input">
                <Mail size={16} />
                <input type="email" required autoComplete="email" value={email}
                  onChange={e => setEmail(e.target.value)} placeholder="you@company.com" />
              </span>
            </label>}
            {(account || step === 'reset') && <div className="auth-password-field">
              <label htmlFor="auth-password">{step === 'reset' ? 'New password' : 'Password'}</label>
              <div className="auth-input">
                <Lock size={16} />
                <input id="auth-password" type={showPassword ? 'text' : 'password'} required value={password}
                  onChange={e => setPassword(e.target.value)} autoComplete={signingUp || step === 'reset' ? 'new-password' : 'current-password'}
                  placeholder={signingUp || step === 'reset' ? 'At least 6 characters' : '••••••••'} />
                <button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword(!showPassword)}>
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {account && !signingUp && <button className="auth-link" type="button" disabled={loading}
                onClick={() => { resetForm(); setStep('forgot'); }}>Forgot password?</button>}
            </div>}
            <button className="portal-primary" type="submit" disabled={loading}>
              {loading && <Loader2 size={15} className="animate-spin" />}
              {step === 'confirm' ? 'Verify email' : step === 'forgot' ? 'Send reset code' : step === 'reset'
                ? 'Update password' : signingUp ? (loading ? 'Creating account…' : 'Create Account') : (loading ? 'Signing in…' : 'Sign In')}
            </button>
            {!account && <div className="auth-actions">
              <button className="auth-link" type="button" disabled={loading} onClick={() => { resetForm(); setMode('signin'); }}><ArrowLeft size={15} aria-hidden="true" />Back to sign in</button>
              {verifying && <button className="auth-link" type="button" disabled={loading || cooldown > 0}
                onClick={resend}>{cooldown ? `Resend in ${cooldown}s` : 'Resend code'}</button>}
            </div>}
          </form>
        </section>
      </div>
    </>
  );
};
