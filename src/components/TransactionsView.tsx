import { useState, useEffect, useCallback } from 'react';
import { Search, RefreshCw, X } from 'lucide-react';
import { apiRequest, formatBdt, formatDateTime } from '../lib/api';
import { StatusText } from './StatusText';
import type { PublicTransaction, PublicUser } from '../types';

const STATUS_TABS = [
  { key: 'all', label: 'All' },
  { key: 'completed', label: 'Completed' },
  { key: 'pending', label: 'Pending' },
  { key: 'failed', label: 'Failed' },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'refunded', label: 'Refunded' },
];

interface TransactionsViewProps {
  onBalanceUpdated: (user: PublicUser) => void;
  onNotify: (message: string, tone: 'success' | 'error' | 'info') => void;
  refreshKey: number;
}

export function TransactionsView({
  onBalanceUpdated,
  onNotify,
  refreshKey,
}: TransactionsViewProps) {
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [transactions, setTransactions] = useState<PublicTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<PublicTransaction | null>(null);

  const loadTransactions = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (search.trim()) params.set('search', search.trim());
      const res = await apiRequest<{ transactions: PublicTransaction[] }>(
        `/api/transactions?${params.toString()}`
      );
      setTransactions(res.transactions);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load transactions.', 'error');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search, onNotify]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadTransactions();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadTransactions, refreshKey]);

  async function handleQueryVerify(tx: PublicTransaction) {
    if (!tx.paymentId) return;
    setVerifyingId(tx.id);
    try {
      const res = await apiRequest<{
        outcome: string;
        message: string;
        transaction: PublicTransaction;
        user: PublicUser;
      }>('/api/payments/bkash/query', {
        method: 'POST',
        body: JSON.stringify({ paymentID: tx.paymentId }),
      });
      onBalanceUpdated(res.user);
      setTransactions((prev) => prev.map((item) => (item.id === tx.id ? res.transaction : item)));
      if (selected?.id === tx.id) setSelected(res.transaction);
      onNotify(res.message, res.outcome === 'credited' ? 'success' : 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Verification check failed.', 'error');
    } finally {
      setVerifyingId(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* Filter Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-lg overflow-x-auto">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                statusFilter === tab.key
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2.5">
          <div className="relative flex-1 md:w-64">
            <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search invoice, TrxID, ID..."
              className="w-full h-9 pl-9 pr-3 text-xs bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E2136E]/25 focus:border-[#E2136E]"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadTransactions()}
            className="h-9 px-3 text-xs font-medium text-[#475569] bg-white border border-[#CBD5E1] hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Transactions Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        {loading && transactions.length === 0 ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : transactions.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-medium text-[#0F172A]">No matching transactions</p>
            <p className="text-xs text-[#64748B] mt-1">
              {search || statusFilter !== 'all'
                ? 'Try clearing your search or status filter.'
                : 'Your verified bKash deposits and receipts will appear here.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-xs font-medium text-[#64748B]">
                  <th className="py-3 px-6">Invoice</th>
                  <th className="py-3 px-4">Payment ID</th>
                  <th className="py-3 px-4">TrxID</th>
                  <th className="py-3 px-4">Mode</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Created</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-6 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-sm">
                {transactions.map((tx) => (
                  <tr
                    key={tx.id}
                    onClick={() => setSelected(tx)}
                    className="hover:bg-[#F8FAFC] transition-colors cursor-pointer"
                  >
                    <td className="py-3 px-6 font-mono text-xs text-[#0F172A] whitespace-nowrap">
                      {tx.merchantInvoiceNumber}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-[#64748B] whitespace-nowrap">
                      {tx.paymentId || '—'}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-[#0F172A] whitespace-nowrap">
                      {tx.trxId || '—'}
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
                    <td
                      className="py-3 px-6 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {['initiated', 'pending', 'authorized'].includes(tx.status) && tx.paymentId ? (
                        <button
                          type="button"
                          disabled={verifyingId === tx.id}
                          onClick={() => void handleQueryVerify(tx)}
                          className="text-xs font-medium text-[#E2136E] hover:text-[#C2105E] disabled:opacity-50 cursor-pointer"
                        >
                          {verifyingId === tx.id ? 'Checking...' : 'Verify Status'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setSelected(tx)}
                          className="text-xs font-medium text-[#475569] hover:text-[#0F172A] cursor-pointer"
                        >
                          Receipt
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

      {/* Receipt Detail Drawer Modal */}
      {selected && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-end"
          role="dialog"
          aria-modal="true"
          onClick={() => setSelected(null)}
        >
          <div
            className="w-full max-w-md h-full bg-white border-l border-[#E2E8F0] p-6 overflow-y-auto flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 border-b border-[#E2E8F0]">
              <div>
                <h3 className="font-display font-semibold text-base text-[#0F172A]">Transaction Receipt</h3>
                <p className="text-xs font-mono text-[#64748B] mt-0.5">{selected.merchantInvoiceNumber}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded-md cursor-pointer"
                aria-label="Close receipt"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="py-6 border-b border-[#E2E8F0]">
              <p className="text-xs text-[#64748B]">Deposit Amount</p>
              <p className="font-mono text-3xl font-semibold text-[#0F172A] tabular-nums mt-1">
                {formatBdt(selected.amountBdt)}
              </p>
              <div className="mt-2.5">
                <StatusText status={selected.status} />
              </div>
            </div>

            <dl className="divide-y divide-[#E2E8F0] text-xs flex-1">
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-[#64748B]">Payment Method</dt>
                <dd className="font-medium text-[#0F172A]">bKash Tokenized Checkout</dd>
              </div>
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-[#64748B]">Environment</dt>
                <dd className="font-medium text-[#0F172A]">
                  {selected.mode === 'production'
                    ? 'Live Production'
                    : selected.isSimulated
                      ? 'Sandbox Test Preview'
                      : 'Official bKash Sandbox'}
                </dd>
              </div>
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-[#64748B]">bKash Payment ID</dt>
                <dd className="font-mono text-[#0F172A] break-all text-right">{selected.paymentId || '—'}</dd>
              </div>
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-[#64748B]">bKash TrxID</dt>
                <dd className="font-mono font-medium text-[#0F172A] text-right">{selected.trxId || '—'}</dd>
              </div>
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-[#64748B]">Payer Reference</dt>
                <dd className="font-mono text-[#0F172A] text-right">{selected.payerReference}</dd>
              </div>
              {selected.customerMsisdn && (
                <div className="py-3 flex justify-between gap-4">
                  <dt className="text-[#64748B]">Customer Number</dt>
                  <dd className="font-mono text-[#0F172A]">{selected.customerMsisdn}</dd>
                </div>
              )}
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-[#64748B]">Gateway Code</dt>
                <dd className="font-mono text-[#0F172A]">{selected.bkashStatusCode || '—'}</dd>
              </div>
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-[#64748B]">Gateway Message</dt>
                <dd className="text-[#0F172A] text-right">{selected.bkashStatusMessage || '—'}</dd>
              </div>
              {selected.failureReason && (
                <div className="py-3 flex justify-between gap-4">
                  <dt className="text-[#64748B]">Note</dt>
                  <dd className="text-red-700 text-right">{selected.failureReason}</dd>
                </div>
              )}
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-[#64748B]">Created</dt>
                <dd className="font-mono text-[#0F172A] tabular-nums">{formatDateTime(selected.createdAt)}</dd>
              </div>
              <div className="py-3 flex justify-between gap-4">
                <dt className="text-[#64748B]">Verified</dt>
                <dd className="font-mono text-[#0F172A] tabular-nums">{formatDateTime(selected.verifiedAt)}</dd>
              </div>
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}
