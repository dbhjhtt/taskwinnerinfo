import { ArrowUpRight, Plus, ArrowRight } from 'lucide-react';
import { formatBdt, formatDateTime } from '../lib/api';
import { BkashMark } from './BkashMark';
import { StatusText } from './StatusText';
import type { PublicConfig, WalletSummary } from '../types';

interface OverviewViewProps {
  summary: WalletSummary | null;
  loading: boolean;
  config: PublicConfig | null;
  onNavigateDeposit: () => void;
  onNavigateTransactions: () => void;
}

export function OverviewView({
  summary,
  loading,
  config,
  onNavigateDeposit,
  onNavigateTransactions,
}: OverviewViewProps) {
  const balanceBdt = summary?.user.balanceBdt ?? '0.00';
  const totalDepositedBdt = summary?.totalDepositedBdt ?? '0.00';
  const completedCount = summary?.completedCount ?? 0;
  const pendingCount = summary?.pendingCount ?? 0;
  const recent = summary?.recentTransactions ?? [];

  return (
    <div className="space-y-8">
      {/* Primary Balance Anchor + Action */}
      <section className="bg-white border border-[#E2E8F0] rounded-xl p-6 sm:p-8">
        <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-6 pb-7 border-b border-[#E2E8F0]">
          <div>
            <p className="text-xs font-medium text-[#64748B]">Available Wallet Balance</p>
            {loading && !summary ? (
              <div className="h-11 w-48 bg-slate-100 rounded-md animate-pulse mt-2" />
            ) : (
              <div className="mt-1.5 flex items-baseline gap-2.5">
                <span className="font-mono text-4xl sm:text-[42px] font-semibold tracking-tight text-[#0F172A] tabular-nums">
                  {formatBdt(balanceBdt)}
                </span>
                <span className="text-sm font-medium text-[#64748B]">BDT</span>
              </div>
            )}
            <p className="text-xs text-[#64748B] mt-2">
              Updated automatically after server-side bKash Execute Payment verification
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onNavigateDeposit}
              className="h-11 px-5 text-sm font-medium text-white bg-[#E2136E] hover:bg-[#C2105E] rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Deposit via bKash
            </button>
          </div>
        </div>

        {/* Clean 3-column real database metric strip separated by vertical hairlines */}
        <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#E2E8F0] pt-6">
          <div className="pb-4 sm:pb-0 sm:pr-6">
            <p className="text-xs text-[#64748B]">Total Deposited</p>
            <p className="font-mono text-xl font-semibold text-[#0F172A] tabular-nums mt-1">
              {formatBdt(totalDepositedBdt)}
            </p>
          </div>
          <div className="py-4 sm:py-0 sm:px-6">
            <p className="text-xs text-[#64748B]">Verified Transactions</p>
            <p className="font-mono text-xl font-semibold text-[#0F172A] tabular-nums mt-1">
              {completedCount}
            </p>
          </div>
          <div className="pt-4 sm:pt-0 sm:pl-6">
            <p className="text-xs text-[#64748B]">Pending Verification</p>
            <p className="font-mono text-xl font-semibold text-[#0F172A] tabular-nums mt-1">
              {pendingCount}
            </p>
          </div>
        </div>
      </section>

      {/* Active payment rail row */}
      <section className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 px-6 py-4 bg-white border border-[#E2E8F0] rounded-xl">
        <div className="flex items-center gap-3.5">
          <BkashMark size="md" />
          <div>
            <p className="text-sm font-semibold text-[#0F172A]">bKash Tokenized Checkout</p>
            <p className="text-xs text-[#64748B] mt-0.5">
              {config?.credentialsConfigured
                ? config.bkashMode === 'production'
                  ? 'Live Production API connected'
                  : 'Official bKash Sandbox API connected'
                : 'Sandbox preview mode active — add bKash env credentials to connect live API'}
              <span aria-hidden="true"> · </span>
              Min ৳10.00 / Max ৳50,000.00
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onNavigateDeposit}
          className="text-sm font-medium text-[#E2136E] hover:text-[#C2105E] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
        >
          Open Deposit
          <ArrowUpRight className="w-4 h-4" />
        </button>
      </section>

      {/* Recent transactions */}
      <section className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-4">
          <h2 className="font-display font-semibold text-base text-[#0F172A]">Recent Deposits</h2>
          <button
            type="button"
            onClick={onNavigateTransactions}
            className="text-xs font-medium text-[#475569] hover:text-[#0F172A] inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
          >
            View All History
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {loading && !summary ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : recent.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-[#0F172A]">No deposits yet</p>
            <p className="text-xs text-[#64748B] mt-1">
              Initiate your first bKash deposit to verify the payment flow and fund your wallet.
            </p>
            <button
              type="button"
              onClick={onNavigateDeposit}
              className="mt-4 h-10 px-4 text-xs font-medium text-white bg-[#E2136E] hover:bg-[#C2105E] rounded-lg transition-colors cursor-pointer"
            >
              Make First Deposit
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-xs font-medium text-[#64748B]">
                  <th className="py-3 px-6">Invoice</th>
                  <th className="py-3 px-4">TrxID</th>
                  <th className="py-3 px-4">Mode</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-6 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-sm">
                {recent.map((tx) => (
                  <tr key={tx.id} className="hover:bg-[#F8FAFC] transition-colors">
                    <td className="py-3 px-6 font-mono text-xs text-[#0F172A] whitespace-nowrap">
                      {tx.merchantInvoiceNumber}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-[#475569] whitespace-nowrap">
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
                    <td className="py-3 px-6 text-right font-mono text-sm font-medium text-[#0F172A] whitespace-nowrap tabular-nums">
                      {formatBdt(tx.amountBdt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
