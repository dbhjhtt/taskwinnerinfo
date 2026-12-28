import { useState, useEffect, useCallback } from 'react';
import {
  Search,
  RefreshCw,
  Download,
  CheckCircle2,
  XCircle,
  Copy,
  Check,
  X,
} from 'lucide-react';
import {
  apiRequest,
  downloadAuthenticatedCsv,
  formatBdt,
  formatDateTime,
} from '../lib/api';
import { StatusText } from './StatusText';
import type {
  AdminOverview,
  AdminUserRow,
  AuditLogEntry,
  GatewayStatus,
  PublicTransaction,
} from '../types';

type AdminTab = 'payments' | 'users' | 'gateway' | 'audit';

interface AdminViewProps {
  onNotify: (message: string, tone: 'success' | 'error' | 'info') => void;
}

export function AdminView({ onNotify }: AdminViewProps) {
  const [tab, setTab] = useState<AdminTab>('payments');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [transactions, setTransactions] = useState<PublicTransaction[]>([]);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [gateway, setGateway] = useState<GatewayStatus | null>(null);

  const [statusFilter, setStatusFilter] = useState('all');
  const [modeFilter, setModeFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedCallback, setCopiedCallback] = useState(false);

  // Refund modal state
  const [refundTarget, setRefundTarget] = useState<PublicTransaction | null>(null);
  const [refundReason, setRefundReason] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const txParams = new URLSearchParams();
      if (statusFilter !== 'all') txParams.set('status', statusFilter);
      if (modeFilter !== 'all') txParams.set('mode', modeFilter);
      if (search.trim()) txParams.set('search', search.trim());

      const [ov, txRes] = await Promise.all([
        apiRequest<AdminOverview>('/api/admin/overview'),
        apiRequest<{ transactions: PublicTransaction[] }>(
          `/api/admin/transactions?${txParams.toString()}`
        ),
      ]);
      setOverview(ov);
      setTransactions(txRes.transactions);

      if (tab === 'users') {
        const uRes = await apiRequest<{ users: AdminUserRow[] }>('/api/admin/users');
        setUsers(uRes.users);
      } else if (tab === 'gateway') {
        const gRes = await apiRequest<GatewayStatus>('/api/admin/gateway-status');
        setGateway(gRes);
      } else if (tab === 'audit') {
        const aRes = await apiRequest<{ logs: AuditLogEntry[] }>('/api/admin/audit-logs');
        setAuditLogs(aRes.logs);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load admin data.', 'error');
    } finally {
      setLoading(false);
    }
  }, [tab, statusFilter, modeFilter, search, onNotify]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadAll();
    }, 120);
    return () => clearTimeout(timer);
  }, [loadAll]);

  async function handleVerify(tx: PublicTransaction) {
    setBusyId(tx.id);
    try {
      const res = await apiRequest<{ message: string; transaction: PublicTransaction }>(
        `/api/admin/transactions/${tx.id}/verify`,
        { method: 'POST' }
      );
      onNotify(res.message, 'success');
      void loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Verification failed.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleReject(tx: PublicTransaction) {
    setBusyId(tx.id);
    try {
      const res = await apiRequest<{ message: string }>(
        `/api/admin/transactions/${tx.id}/resolve`,
        {
          method: 'POST',
          body: JSON.stringify({ decision: 'reject', note: 'Rejected by admin during payment review.' }),
        }
      );
      onNotify(res.message, 'info');
      void loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update transaction.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function submitRefund() {
    if (!refundTarget) return;
    if (refundReason.trim().length < 3) {
      onNotify('Enter a refund reason (minimum 3 characters).', 'error');
      return;
    }
    setBusyId(refundTarget.id);
    try {
      const res = await apiRequest<{ message: string }>(
        `/api/admin/transactions/${refundTarget.id}/refund`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: refundReason.trim() }),
        }
      );
      onNotify(res.message, 'success');
      setRefundTarget(null);
      setRefundReason('');
      void loadAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Refund failed.', 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleExportCsv() {
    try {
      const query = statusFilter !== 'all' ? `?status=${encodeURIComponent(statusFilter)}` : '';
      await downloadAuthenticatedCsv(`/api/admin/transactions/export${query}`, 'bkash-transactions.csv');
      onNotify('Transaction CSV exported.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Export failed.', 'error');
    }
  }

  async function copyCallback(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCallback(true);
      setTimeout(() => setCopiedCallback(false), 1800);
    } catch {
      onNotify('Copy failed — please select and copy manually.', 'info');
    }
  }

  return (
    <div className="space-y-6">
      {/* Real SQLite Aggregate KPI Strip */}
      <section className="bg-white border border-[#E2E8F0] rounded-xl p-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 lg:gap-0 lg:divide-x divide-[#E2E8F0]">
          <div className="lg:pr-6">
            <p className="text-xs text-[#64748B]">Verified Deposit Volume</p>
            <p className="font-mono text-2xl font-semibold text-[#0F172A] tabular-nums mt-1">
              {formatBdt(overview?.completedVolumeBdt ?? '0.00')}
            </p>
            <p className="text-xs text-[#64748B] mt-1 tabular-nums">
              {overview?.completedCount ?? 0} completed
            </p>
          </div>
          <div className="lg:px-6">
            <p className="text-xs text-[#64748B]">Pending / Review</p>
            <p className="font-mono text-2xl font-semibold text-[#0F172A] tabular-nums mt-1">
              {(overview?.pendingCount ?? 0) + (overview?.reviewCount ?? 0)}
            </p>
            <p className="text-xs text-[#64748B] mt-1 tabular-nums">
              {overview?.reviewCount ?? 0} flagged for review
            </p>
          </div>
          <div className="lg:px-6">
            <p className="text-xs text-[#64748B]">Total Wallet Liabilities</p>
            <p className="font-mono text-2xl font-semibold text-[#0F172A] tabular-nums mt-1">
              {formatBdt(overview?.totalWalletLiabilityBdt ?? '0.00')}
            </p>
            <p className="text-xs text-[#64748B] mt-1 tabular-nums">
              {overview?.userCount ?? 0} registered users
            </p>
          </div>
          <div className="lg:pl-6">
            <p className="text-xs text-[#64748B]">Refunded Volume</p>
            <p className="font-mono text-2xl font-semibold text-[#0F172A] tabular-nums mt-1">
              {formatBdt(overview?.refundedVolumeBdt ?? '0.00')}
            </p>
            <p className="text-xs text-[#64748B] mt-1 tabular-nums">
              {overview?.failedCount ?? 0} failed / cancelled
            </p>
          </div>
        </div>
      </section>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-[#E2E8F0]">
        <nav className="flex items-center gap-6 overflow-x-auto">
          {(
            [
              { key: 'payments', label: 'Payments' },
              { key: 'users', label: 'Users & Wallets' },
              { key: 'gateway', label: 'Gateway & Environment' },
              { key: 'audit', label: 'Audit Log' },
            ] as Array<{ key: AdminTab; label: string }>
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === item.key
                  ? 'border-[#E2136E] text-[#0F172A]'
                  : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="pb-2 flex items-center gap-2">
          {tab === 'payments' && (
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              className="h-9 px-3 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadAll()}
            className="h-9 px-3 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Payments Tab */}
      {tab === 'payments' && (
        <div className="space-y-4">
          <div className="flex flex-col md:flex-row md:items-center gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search email, invoice, paymentID, TrxID..."
                className="w-full h-9 pl-9 pr-3 text-xs bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E2136E]/25 focus:border-[#E2136E]"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
              className="h-9 px-3 text-xs bg-white border border-[#CBD5E1] rounded-lg text-[#0F172A]"
            >
              <option value="all">All Statuses</option>
              <option value="completed">Completed</option>
              <option value="pending">Pending</option>
              <option value="initiated">Initiated</option>
              <option value="authorized">Authorized</option>
              <option value="manual_review">Manual Review</option>
              <option value="failed">Failed</option>
              <option value="cancelled">Cancelled</option>
              <option value="refunded">Refunded</option>
            </select>
            <select
              value={modeFilter}
              onChange={(e) => setModeFilter(e.target.value)}
              aria-label="Filter by mode"
              className="h-9 px-3 text-xs bg-white border border-[#CBD5E1] rounded-lg text-[#0F172A]"
            >
              <option value="all">All Modes</option>
              <option value="production">Live Production</option>
              <option value="sandbox">Sandbox</option>
            </select>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
            {transactions.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm font-medium text-[#0F172A]">No payment records found</p>
                <p className="text-xs text-[#64748B] mt-1">
                  User deposits initiated through bKash Checkout will appear here in real time.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] text-xs font-medium text-[#64748B]">
                      <th className="py-3 px-5">User</th>
                      <th className="py-3 px-4">Invoice / TrxID</th>
                      <th className="py-3 px-4">Mode</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4 text-right">Amount</th>
                      <th className="py-3 px-5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0] text-sm">
                    {transactions.map((tx) => (
                      <tr key={tx.id} className="hover:bg-[#F8FAFC]">
                        <td className="py-3 px-5">
                          <p className="text-xs font-medium text-[#0F172A]">{tx.userName || '—'}</p>
                          <p className="text-[11px] text-[#64748B]">{tx.userEmail}</p>
                        </td>
                        <td className="py-3 px-4 font-mono text-xs">
                          <p className="text-[#0F172A]">{tx.merchantInvoiceNumber}</p>
                          <p className="text-[11px] text-[#64748B]">{tx.trxId || tx.paymentId || '—'}</p>
                        </td>
                        <td className="py-3 px-4 text-xs text-[#64748B] whitespace-nowrap">
                          {tx.mode === 'production' ? 'Live' : tx.isSimulated ? 'Sandbox Test' : 'Sandbox API'}
                        </td>
                        <td className="py-3 px-4">
                          <StatusText status={tx.status} />
                        </td>
                        <td className="py-3 px-4 text-xs text-[#64748B] whitespace-nowrap tabular-nums">
                          {formatDateTime(tx.createdAt)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-medium text-[#0F172A] whitespace-nowrap tabular-nums">
                          {formatBdt(tx.amountBdt)}
                        </td>
                        <td className="py-3 px-5 text-right whitespace-nowrap space-x-3">
                          {['initiated', 'pending', 'authorized'].includes(tx.status) && (
                            <button
                              type="button"
                              disabled={busyId === tx.id}
                              onClick={() => void handleVerify(tx)}
                              className="text-xs font-medium text-[#E2136E] hover:text-[#C2105E] disabled:opacity-50 cursor-pointer"
                            >
                              Re-verify
                            </button>
                          )}
                          {['manual_review', 'pending', 'initiated'].includes(tx.status) && (
                            <button
                              type="button"
                              disabled={busyId === tx.id}
                              onClick={() => void handleReject(tx)}
                              className="text-xs font-medium text-red-700 hover:text-red-800 disabled:opacity-50 cursor-pointer"
                            >
                              Reject
                            </button>
                          )}
                          {tx.status === 'completed' && (
                            <button
                              type="button"
                              disabled={busyId === tx.id}
                              onClick={() => {
                                setRefundTarget(tx);
                                setRefundReason('');
                              }}
                              className="text-xs font-medium text-[#475569] hover:text-[#0F172A] disabled:opacity-50 cursor-pointer"
                            >
                              Refund
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Users Tab */}
      {tab === 'users' && (
        <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-xs font-medium text-[#64748B]">
                  <th className="py-3 px-6">Account</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4 text-right">Verified Deposits</th>
                  <th className="py-3 px-4 text-right">Total Deposited</th>
                  <th className="py-3 px-6 text-right">Wallet Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-sm">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-[#F8FAFC]">
                    <td className="py-3 px-6">
                      <p className="text-xs font-medium text-[#0F172A]">{u.name}</p>
                      <p className="text-[11px] text-[#64748B]">{u.email}</p>
                    </td>
                    <td className="py-3 px-4 text-xs text-[#64748B] capitalize">{u.role}</td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-[#475569] tabular-nums">
                      {u.completedTxCount}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-[#475569] tabular-nums">
                      {formatBdt(u.totalDepositedBdt)}
                    </td>
                    <td className="py-3 px-6 text-right font-mono font-semibold text-[#0F172A] tabular-nums">
                      {formatBdt(u.balanceBdt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Gateway & Environment Status Tab (no secret values exposed) */}
      {tab === 'gateway' && gateway && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-4">
            <div>
              <h3 className="font-display font-semibold text-base text-[#0F172A]">
                bKash Backend Environment Status
              </h3>
              <p className="text-xs text-[#64748B] mt-1">
                Credentials are read exclusively from backend environment variables and are never exposed to browsers.
              </p>
            </div>

            <dl className="divide-y divide-[#E2E8F0] text-sm">
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="text-[#64748B]">Active Mode (BKASH_MODE)</dt>
                <dd className="font-mono text-xs font-semibold text-[#0F172A]">{gateway.mode}</dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="text-[#64748B]">Resolved API Base URL</dt>
                <dd className="font-mono text-xs text-[#0F172A] break-all text-right">{gateway.baseUrl}</dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="text-[#64748B]">Callback URL</dt>
                <dd className="flex items-center gap-2">
                  <span className="font-mono text-xs text-[#0F172A] break-all">{gateway.callbackURL}</span>
                  <button
                    type="button"
                    onClick={() => void copyCallback(gateway.callbackURL)}
                    className="p-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer shrink-0"
                    aria-label="Copy callback URL"
                  >
                    {copiedCallback ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </dd>
              </div>
            </dl>
          </div>

          <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-4">
            <h3 className="font-display font-semibold text-base text-[#0F172A]">
              Environment Variables Checklist
            </h3>
            <ul className="divide-y divide-[#E2E8F0] text-xs">
              {Object.entries(gateway.envFlags).map(([key, isSet]) => (
                <li key={key} className="py-2.5 flex items-center justify-between">
                  <span className="font-mono text-[#334155]">{key}</span>
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${
                      isSet ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {isSet ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Configured
                      </>
                    ) : (
                      <>
                        <XCircle className="w-3.5 h-3.5" />
                        Not set
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-[#64748B]">
              To switch from Sandbox Test Preview to live bKash API calls, set the variables above in your backend environment and restart the server.
            </p>
          </div>
        </div>
      )}

      {/* Audit Log Tab */}
      {tab === 'audit' && (
        <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
          {auditLogs.length === 0 ? (
            <div className="px-6 py-12 text-center text-xs text-[#64748B]">No audit events recorded yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E2E8F0] text-xs font-medium text-[#64748B]">
                    <th className="py-3 px-6">Time</th>
                    <th className="py-3 px-4">Event</th>
                    <th className="py-3 px-4">Actor</th>
                    <th className="py-3 px-6">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] text-xs">
                  {auditLogs.map((entry) => (
                    <tr key={entry.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3 px-6 font-mono text-[#64748B] whitespace-nowrap tabular-nums">
                        {formatDateTime(entry.createdAt)}
                      </td>
                      <td className="py-3 px-4 font-mono font-medium text-[#0F172A] whitespace-nowrap">
                        {entry.action}
                      </td>
                      <td className="py-3 px-4 text-[#475569] whitespace-nowrap">{entry.actorEmail}</td>
                      <td className="py-3 px-6 font-mono text-[#64748B] max-w-md truncate">
                        {entry.details ? JSON.stringify(entry.details) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Refund Confirmation Modal */}
      {refundTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-display font-semibold text-base text-[#0F172A]">Issue Payment Refund</h3>
                <p className="text-xs font-mono text-[#64748B] mt-0.5">
                  {refundTarget.merchantInvoiceNumber} · {formatBdt(refundTarget.amountBdt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="p-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                aria-label="Close refund modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-[#475569]">
              {refundTarget.isSimulated
                ? 'This will atomically debit the user wallet and record a refund ledger entry.'
                : 'This calls the official bKash Refund API and atomically debits the user wallet balance.'}
            </p>

            <div>
              <label htmlFor="refund-reason" className="block text-xs font-medium text-[#334155] mb-1">
                Refund Reason
              </label>
              <input
                id="refund-reason"
                type="text"
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="e.g. Duplicate order or customer request"
                className="w-full h-10 px-3 text-sm border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E2136E]/25 focus:border-[#E2136E]"
              />
            </div>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="h-9 px-4 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === refundTarget.id}
                onClick={() => void submitRefund()}
                className="h-9 px-4 text-xs font-medium text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-lg cursor-pointer"
              >
                {busyId === refundTarget.id ? 'Processing...' : 'Confirm Refund'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
