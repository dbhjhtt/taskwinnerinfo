import { useState, useEffect, useCallback } from 'react';
import {
  LayoutDashboard,
  Wallet,
  History,
  Shield,
  LogOut,
  Menu,
  X,
  CheckCircle2,
  AlertCircle,
  Info,
} from 'lucide-react';
import { apiRequest, setAuthToken, formatBdt } from './lib/api';
import { AuthView } from './components/AuthView';
import { OverviewView } from './components/OverviewView';
import { DepositView } from './components/DepositView';
import { TransactionsView } from './components/TransactionsView';
import { AdminView } from './components/AdminView';
import type { PublicConfig, PublicTransaction, PublicUser, WalletSummary } from './types';

type ViewKey = 'overview' | 'deposit' | 'transactions' | 'admin';

interface ToastState {
  message: string;
  tone: 'success' | 'error' | 'info';
}

export default function App() {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [view, setView] = useState<ViewKey>('overview');
  const [summary, setSummary] = useState<WalletSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [txRefreshKey, setTxRefreshKey] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [callbackBanner, setCallbackBanner] = useState<{
    result: string;
    invoice: string | null;
  } | null>(null);

  const notify = useCallback((message: string, tone: 'success' | 'error' | 'info') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  const loadConfig = useCallback(async () => {
    try {
      const res = await apiRequest<PublicConfig>('/api/config/public');
      setConfig(res);
    } catch {
      // Keep null config gracefully
    }
  }, []);

  const loadSummary = useCallback(async () => {
    if (!user) return;
    setSummaryLoading(true);
    try {
      const res = await apiRequest<WalletSummary>('/api/wallet/summary');
      setSummary(res);
      setUser(res.user);
    } catch {
      // Handled on explicit actions
    } finally {
      setSummaryLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    void loadConfig();
    // Inspect return query from official bKash server callback redirect
    const params = new URLSearchParams(window.location.search);
    const paymentResult = params.get('paymentResult');
    if (paymentResult) {
      setCallbackBanner({
        result: paymentResult,
        invoice: params.get('invoice'),
      });
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [loadConfig]);

  useEffect(() => {
    if (user && user.role !== 'admin') {
      void loadSummary();
    } else if (user) {
      void loadSummary();
    }
  }, [user?.id, loadSummary]);

  function handleAuthenticated(authenticatedUser: PublicUser, destination: 'overview' | 'admin') {
    setUser(authenticatedUser);
    setView(destination);
    setTxRefreshKey((k) => k + 1);
  }

  async function handleLogout() {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setSummary(null);
    setView('overview');
  }

  function handlePaymentSettled(updatedUser: PublicUser, _tx: PublicTransaction) {
    setUser(updatedUser);
    setTxRefreshKey((k) => k + 1);
    void loadSummary();
  }

  if (!user) {
    return (
      <AuthView
        config={config}
        onAuthenticated={handleAuthenticated}
        onConfigRefresh={() => void loadConfig()}
      />
    );
  }

  const navItems: Array<{ key: ViewKey; label: string; Icon: typeof LayoutDashboard; adminOnly?: boolean }> = [
    { key: 'overview', label: 'Overview', Icon: LayoutDashboard },
    { key: 'deposit', label: 'Deposit', Icon: Wallet },
    { key: 'transactions', label: 'Transactions', Icon: History },
    ...(user.role === 'admin'
      ? [{ key: 'admin' as ViewKey, label: 'Admin Panel', Icon: Shield, adminOnly: true }]
      : []),
  ];

  const pageMeta: Record<ViewKey, { title: string; breadcrumb: string }> = {
    overview: { title: 'Wallet Overview', breadcrumb: 'Wallet / Overview' },
    deposit: { title: 'Deposit Funds', breadcrumb: 'Wallet / Deposit' },
    transactions: { title: 'Transaction History', breadcrumb: 'Wallet / Transactions' },
    admin: { title: 'Payment Management', breadcrumb: 'Admin / Payments' },
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-50 h-screen w-[240px] shrink-0 bg-white border-r border-[#E2E8F0] flex flex-col transition-transform duration-150 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-16 px-5 border-b border-[#E2E8F0] flex items-center justify-between">
          <div className="flex items-center gap-2.5 whitespace-nowrap">
            <span className="w-7 h-7 rounded-md bg-[#0F172A] text-white flex items-center justify-center font-display font-bold text-sm">
              T
            </span>
            <span className="font-display font-semibold text-base text-[#0F172A] tracking-tight">
              TakaVault
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden p-1 text-[#64748B] hover:text-[#0F172A]"
            aria-label="Close navigation"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1">
          {navItems.map(({ key, label, Icon }) => {
            const active = view === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setView(key);
                  setSidebarOpen(false);
                }}
                className={`w-full h-10 px-3 rounded-lg text-sm font-medium flex items-center gap-2.5 transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#F1F5F9] text-[#0F172A]'
                    : 'text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A]'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#E2136E]' : 'text-[#64748B]'}`} />
                {label}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#E2E8F0] space-y-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#0F172A] truncate">{user.name}</p>
            <p className="text-[11px] text-[#64748B] truncate">{user.email}</p>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="w-full h-9 px-3 text-xs font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 h-16 px-4 sm:px-8 bg-white border-b border-[#E2E8F0] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 -ml-2 text-[#475569] hover:text-[#0F172A]"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-xs text-[#64748B] whitespace-nowrap truncate">
              {pageMeta[view].breadcrumb}
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <div className="hidden sm:flex items-center gap-2 text-xs text-[#475569] whitespace-nowrap">
              <span>Balance</span>
              <span className="font-mono font-semibold text-[#0F172A] tabular-nums">
                {formatBdt(user.balanceBdt)}
              </span>
            </div>
            {view !== 'deposit' && (
              <button
                type="button"
                onClick={() => setView('deposit')}
                className="h-9 px-4 text-xs font-medium text-white bg-[#E2136E] hover:bg-[#C2105E] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Deposit
              </button>
            )}
          </div>
        </header>

        {/* Page Container */}
        <main className="flex-1 px-4 sm:px-8 py-8 w-full max-w-[1200px]">
          {/* Redirect Callback Status Banner */}
          {callbackBanner && (
            <div
              className={`mb-6 px-4 py-3 rounded-lg border text-xs flex items-center justify-between gap-4 ${
                callbackBanner.result === 'completed'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : callbackBanner.result === 'cancelled' || callbackBanner.result === 'failed'
                    ? 'bg-red-50 border-red-200 text-red-800'
                    : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
            >
              <span>
                {callbackBanner.result === 'completed' &&
                  `bKash payment${callbackBanner.invoice ? ` (${callbackBanner.invoice})` : ''} verified on server and credited to your wallet.`}
                {callbackBanner.result === 'cancelled' &&
                  `bKash payment${callbackBanner.invoice ? ` (${callbackBanner.invoice})` : ''} was cancelled.`}
                {callbackBanner.result === 'failed' &&
                  `bKash payment${callbackBanner.invoice ? ` (${callbackBanner.invoice})` : ''} could not be completed.`}
                {callbackBanner.result === 'pending' &&
                  `bKash payment${callbackBanner.invoice ? ` (${callbackBanner.invoice})` : ''} is pending final verification. Check Transaction History.`}
                {callbackBanner.result === 'review' &&
                  `bKash payment${callbackBanner.invoice ? ` (${callbackBanner.invoice})` : ''} has been flagged for administrator review.`}
              </span>
              <button
                type="button"
                onClick={() => setCallbackBanner(null)}
                className="text-current opacity-75 hover:opacity-100 cursor-pointer"
                aria-label="Dismiss banner"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <div className="mb-6">
            <h1 className="font-display font-bold text-2xl text-[#0F172A] tracking-tight">
              {pageMeta[view].title}
            </h1>
            <p className="text-xs text-[#64748B] mt-1">
              {view === 'overview' && 'Monitor your BDT balance and verified bKash deposit activity.'}
              {view === 'deposit' && 'Add funds securely via official bKash Tokenized Checkout API.'}
              {view === 'transactions' && 'Review receipts, TrxIDs, and verify pending transactions.'}
              {view === 'admin' && 'Verify payments, manage refunds, inspect wallets, and monitor gateway configuration.'}
            </p>
          </div>

          {view === 'overview' && (
            <OverviewView
              summary={summary}
              loading={summaryLoading}
              config={config}
              onNavigateDeposit={() => setView('deposit')}
              onNavigateTransactions={() => setView('transactions')}
            />
          )}

          {view === 'deposit' && (
            <DepositView
              config={config}
              user={user}
              onPaymentSettled={handlePaymentSettled}
              onNotify={notify}
            />
          )}

          {view === 'transactions' && (
            <TransactionsView
              onBalanceUpdated={(updated) => {
                setUser(updated);
                void loadSummary();
              }}
              onNotify={notify}
              refreshKey={txRefreshKey}
            />
          )}

          {view === 'admin' && user.role === 'admin' && <AdminView onNotify={notify} />}
        </main>
      </div>

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 max-w-sm px-4 py-3 rounded-lg border shadow-md bg-white flex items-center gap-2.5 text-xs font-medium ${
            toast.tone === 'success'
              ? 'border-emerald-200 text-emerald-800'
              : toast.tone === 'error'
                ? 'border-red-200 text-red-800'
                : 'border-[#E2E8F0] text-[#0F172A]'
          }`}
        >
          {toast.tone === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />}
          {toast.tone === 'error' && <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />}
          {toast.tone === 'info' && <Info className="w-4 h-4 text-[#64748B] shrink-0" />}
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  );
}
