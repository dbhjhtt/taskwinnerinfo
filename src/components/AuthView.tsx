import { useState, type FormEvent } from 'react';
import { ShieldCheck, Lock, ArrowRight, KeyRound } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import { BkashMark } from './BkashMark';
import type { PublicConfig, PublicUser } from '../types';

type AuthMode = 'login' | 'register' | 'admin_login' | 'admin_claim';

interface AuthViewProps {
  config: PublicConfig | null;
  onAuthenticated: (user: PublicUser, destination: 'overview' | 'admin') => void;
  onConfigRefresh: () => void;
}

export function AuthView({ config, onAuthenticated, onConfigRefresh }: AuthViewProps) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsAdminSetup = Boolean(config?.needsAdminSetup);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await apiRequest<{ token: string; user: PublicUser }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user, res.user.role === 'admin' ? 'admin' : 'overview');
      } else if (mode === 'register') {
        const res = await apiRequest<{ token: string; user: PublicUser }>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ name, email, password }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user, 'overview');
      } else if (mode === 'admin_claim') {
        const res = await apiRequest<{ token: string; user: PublicUser }>('/api/admin/claim', {
          method: 'POST',
          body: JSON.stringify({ name: name || 'Portal Administrator', email, password }),
        });
        setAuthToken(res.token);
        onConfigRefresh();
        onAuthenticated(res.user, 'admin');
      } else {
        const res = await apiRequest<{ token: string; user: PublicUser }>('/api/admin/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user, 'admin');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  }

  function switchMode(next: AuthMode) {
    setMode(next);
    setError(null);
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col">
      {/* Minimal single-row top bar */}
      <header className="h-16 px-6 lg:px-10 border-b border-[#E2E8F0] bg-white flex items-center justify-between gap-8">
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <span className="w-7 h-7 rounded-md bg-[#0F172A] text-white flex items-center justify-center font-display font-bold text-sm">
            T
          </span>
          <span className="font-display font-semibold text-base text-[#0F172A] tracking-tight">
            TakaVault
          </span>
        </div>

        <nav className="flex items-center gap-6 text-sm font-medium text-[#475569]">
          <button
            type="button"
            onClick={() => switchMode('login')}
            className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              mode === 'login' || mode === 'register' ? 'text-[#0F172A]' : 'hover:text-[#0F172A]'
            }`}
          >
            User Wallet
          </button>
          <button
            type="button"
            onClick={() => switchMode(needsAdminSetup ? 'admin_claim' : 'admin_login')}
            className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              mode === 'admin_login' || mode === 'admin_claim' ? 'text-[#0F172A]' : 'hover:text-[#0F172A]'
            }`}
          >
            Admin Console
          </button>
        </nav>
      </header>

      {/* Main split layout */}
      <main className="flex-1 flex items-center justify-center px-6 py-12 lg:py-16">
        <div className="w-full max-w-[1040px] grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-center">
          {/* Left editorial column */}
          <div className="lg:col-span-6 space-y-6">
            <div className="flex items-center gap-3 text-xs font-medium text-[#64748B]">
              <span>bKash Tokenized Checkout</span>
              <span aria-hidden="true">·</span>
              <span>
                {config?.bkashMode === 'production' ? 'Live Production Mode' : 'Sandbox Ready'}
              </span>
            </div>

            <h1 className="font-display font-bold text-3xl sm:text-4xl lg:text-[42px] leading-[1.12] tracking-tight text-[#0F172A] text-balance">
              Server-verified bKash deposits and wallet ledger.
            </h1>

            <p className="text-[15px] leading-relaxed text-[#475569] max-w-lg">
              Every deposit runs through Grant Token, Create Payment, and Execute Payment verification on the Node.js backend before updating your BDT wallet balance.
            </p>

            <div className="pt-4 border-t border-[#E2E8F0] space-y-4">
              <div className="flex items-start gap-3">
                <BkashMark size="sm" className="mt-0.5" />
                <div>
                  <p className="text-sm font-medium text-[#0F172A]">Official Checkout API Flow</p>
                  <p className="text-xs text-[#64748B] mt-0.5">
                    Server-to-server Grant Token, Create Payment, Execute Payment, and Query fallback.
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-slate-100 text-slate-700 flex items-center justify-center shrink-0 mt-0.5">
                  <ShieldCheck className="w-4 h-4" />
                </span>
                <div>
                  <p className="text-sm font-medium text-[#0F172A]">Atomic Duplicate Protection</p>
                  <p className="text-xs text-[#64748B] mt-0.5">
                    Unique invoice numbers, paymentID, and trxID constraints eliminate double credits and forged confirmations.
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-slate-100 text-slate-700 flex items-center justify-center shrink-0 mt-0.5">
                  <Lock className="w-4 h-4" />
                </span>
                <div>
                  <p className="text-sm font-medium text-[#0F172A]">Backend-Only Credentials</p>
                  <p className="text-xs text-[#64748B] mt-0.5">
                    Merchant keys remain strictly in environment variables and are never sent to the browser.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Right auth card (single-level border, no nested cards) */}
          <div className="lg:col-span-6 w-full max-w-[440px] lg:ml-auto">
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-7 sm:p-8">
              {/* Segmented mode selector for User vs Admin */}
              <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-lg mb-6">
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    mode === 'login'
                      ? 'bg-white text-[#0F172A] shadow-xs'
                      : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    mode === 'register'
                      ? 'bg-white text-[#0F172A] shadow-xs'
                      : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  Create Account
                </button>
                <button
                  type="button"
                  onClick={() => switchMode(needsAdminSetup ? 'admin_claim' : 'admin_login')}
                  className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    mode === 'admin_login' || mode === 'admin_claim'
                      ? 'bg-white text-[#0F172A] shadow-xs'
                      : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  Admin
                </button>
              </div>

              <div className="mb-6">
                <h2 className="font-display font-semibold text-xl text-[#0F172A]">
                  {mode === 'login' && 'Sign in to your wallet'}
                  {mode === 'register' && 'Create a wallet account'}
                  {mode === 'admin_login' && 'Administrator sign in'}
                  {mode === 'admin_claim' && 'Claim administrator account'}
                </h2>
                <p className="text-sm text-[#64748B] mt-1">
                  {mode === 'login' && 'Access your BDT balance, bKash deposits, and payment history.'}
                  {mode === 'register' && 'Open an account to make verified bKash wallet deposits.'}
                  {mode === 'admin_login' && 'Manage all verified deposits, manual reviews, and refunds.'}
                  {mode === 'admin_claim' &&
                    'No ADMIN_PASSWORD env var is set yet. Create the first admin account now to lock setup.'}
                </p>
              </div>

              {error && (
                <div
                  role="alert"
                  className="mb-5 px-3.5 py-2.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg"
                >
                  {error}
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                {(mode === 'register' || mode === 'admin_claim') && (
                  <div>
                    <label htmlFor="auth-name" className="block text-xs font-medium text-[#334155] mb-1.5">
                      Full Name
                    </label>
                    <input
                      id="auth-name"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={mode === 'admin_claim' ? 'Portal Administrator' : 'Sabbir Ahmed'}
                      className="w-full h-11 px-3.5 text-sm text-[#0F172A] bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E2136E]/25 focus:border-[#E2136E]"
                    />
                  </div>
                )}

                <div>
                  <label htmlFor="auth-email" className="block text-xs font-medium text-[#334155] mb-1.5">
                    {mode === 'admin_login' ? 'Admin Email' : 'Email Address'}
                  </label>
                  <input
                    id="auth-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={mode === 'admin_login' || mode === 'admin_claim' ? 'admin@example.com' : 'you@example.com'}
                    className="w-full h-11 px-3.5 text-sm text-[#0F172A] bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E2136E]/25 focus:border-[#E2136E]"
                  />
                </div>

                <div>
                  <label htmlFor="auth-password" className="block text-xs font-medium text-[#334155] mb-1.5">
                    Password
                  </label>
                  <input
                    id="auth-password"
                    type="password"
                    required
                    minLength={mode === 'register' || mode === 'admin_claim' ? 8 : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === 'register' || mode === 'admin_claim' ? 'Minimum 8 characters' : 'Enter password'}
                    className="w-full h-11 px-3.5 text-sm text-[#0F172A] bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E2136E]/25 focus:border-[#E2136E]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-11 mt-2 px-4 text-sm font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] disabled:opacity-60 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  {mode === 'admin_claim' ? <KeyRound className="w-4 h-4" /> : null}
                  <span>
                    {loading
                      ? 'Please wait...'
                      : mode === 'login'
                        ? 'Sign In'
                        : mode === 'register'
                          ? 'Create Wallet Account'
                          : mode === 'admin_claim'
                            ? 'Claim Admin Account'
                            : 'Sign In to Admin'}
                  </span>
                  {!loading && <ArrowRight className="w-4 h-4" />}
                </button>
              </form>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
