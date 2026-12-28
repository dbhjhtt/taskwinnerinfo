import { CheckCircle2, Clock, XCircle, RotateCcw, AlertTriangle } from 'lucide-react';
import type { TransactionStatus } from '../types';

const STATUS_CONFIG: Record<
  TransactionStatus,
  { label: string; colorClass: string; Icon: typeof CheckCircle2 }
> = {
  completed: { label: 'Completed', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  initiated: { label: 'Initiated', colorClass: 'text-amber-700', Icon: Clock },
  pending: { label: 'Pending', colorClass: 'text-amber-700', Icon: Clock },
  authorized: { label: 'Authorized', colorClass: 'text-sky-700', Icon: Clock },
  manual_review: { label: 'Review Needed', colorClass: 'text-amber-800', Icon: AlertTriangle },
  failed: { label: 'Failed', colorClass: 'text-red-700', Icon: XCircle },
  cancelled: { label: 'Cancelled', colorClass: 'text-slate-600', Icon: XCircle },
  refunded: { label: 'Refunded', colorClass: 'text-slate-700', Icon: RotateCcw },
};

export function StatusText({ status }: { status: TransactionStatus }) {
  const cfg = STATUS_CONFIG[status] || STATUS_CONFIG.pending;
  const Icon = cfg.Icon;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${cfg.colorClass}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
      {cfg.label}
    </span>
  );
}
