import { useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  ShieldCheck,
  ExternalLink,
  X,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { apiRequest, formatBdt } from '../lib/api';
import { BkashMark } from './BkashMark';
import type {
  CreatePaymentResponse,
  PublicConfig,
  PublicTransaction,
  PublicUser,
} from '../types';

const PRESET_AMOUNTS = [100, 500, 1000, 2500, 5000];

interface DepositViewProps {
  config: PublicConfig | null;
  user: PublicUser;
  onPaymentSettled: (user: PublicUser, tx: PublicTransaction) => void;
  onNotify: (message: string, tone: 'success' | 'error' | 'info') => void;
}

type CheckoutStep = 'authorize' | 'executing' | 'completed' | 'failed';

export function DepositView({ config, user, onPaymentSettled, onNotify }: DepositViewProps) {
  const [amount, setAmount] = useState('500');
  const [payerReference, setPayerReference] = useState(user.email);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Active official bKash redirect session
  const [redirectSession, setRedirectSession] = useState<CreatePaymentResponse | null>(null);

  // Active Sandbox Checkout Modal (only when server is in sandbox preview mode without credentials)
  const [sandboxSession, setSandboxSession] = useState<CreatePaymentResponse | null>(null);
  const [checkoutStep, setCheckoutStep] = useState<CheckoutStep>('authorize');
  const [walletNumber, setWalletNumber] = useState('01770618575');
  const [otp, setOtp] = useState('123456');
  const [pin, setPin] = useState('12121');
  const [modalLoading, setModalLoading] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [completedTx, setCompletedTx] = useState<PublicTransaction | null>(null);

  const numericAmount = Number(amount);
  const isValidAmount = Number.isFinite(numericAmount) && numericAmount >= 10 && numericAmount <= 50000;

  async function handleInitiateDeposit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setRedirectSession(null);

    if (!isValidAmount) {
      setFormError('Enter an amount between ৳10.00 and ৳50,000.00.');
      return;
    }

    setCreating(true);
    try {
      const created = await apiRequest<CreatePaymentResponse>('/api/payments/bkash/create', {
        method: 'POST',
        body: JSON.stringify({
          amount: Number(amount).toFixed(2),
          payerReference: payerReference.trim() || user.email,
        }),
      });

      if (!created.isSimulated && created.bkashURL) {
        setRedirectSession(created);
        onNotify('bKash checkout session created. Continue to authorize your payment.', 'info');
      } else {
        setSandboxSession(created);
        setCheckoutStep('authorize');
        setModalError(null);
        setCompletedTx(null);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to initialize bKash payment.';
      setFormError(message);
    } finally {
      setCreating(false);
    }
  }

  async function handleSandboxAuthorize(action: 'authorize' | 'cancel' | 'fail') {
    if (!sandboxSession) return;
    setModalError(null);
    setModalLoading(true);
    try {
      const authRes = await apiRequest<{
        authorized?: boolean;
        status?: string;
        transaction: PublicTransaction;
      }>('/api/payments/bkash/sandbox-authorize', {
        method: 'POST',
        body: JSON.stringify({
          paymentID: sandboxSession.paymentID,
          action,
          walletNumber,
          otp,
          pin,
        }),
      });

      if (action === 'cancel') {
        setCompletedTx(authRes.transaction);
        setCheckoutStep('failed');
        setModalError('Payment cancelled before execution.');
        onNotify('Sandbox deposit cancelled.', 'info');
        return;
      }
      if (action === 'fail') {
        setCompletedTx(authRes.transaction);
        setCheckoutStep('failed');
        setModalError('Simulated gateway failure (insufficient sandbox balance).');
        onNotify('Sandbox deposit failed.', 'error');
        return;
      }

      // Immediately execute server-side verification & atomic wallet credit
      setCheckoutStep('executing');
      const execRes = await apiRequest<{
        outcome: string;
        message: string;
        transaction: PublicTransaction;
        user: PublicUser;
      }>('/api/payments/bkash/execute', {
        method: 'POST',
        body: JSON.stringify({ paymentID: sandboxSession.paymentID }),
      });

      setCompletedTx(execRes.transaction);
      setCheckoutStep('completed');
      onPaymentSettled(execRes.user, execRes.transaction);
      onNotify(`Deposit of ${formatBdt(execRes.transaction.amountBdt)} verified and credited.`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Payment verification failed.';
      setModalError(msg);
      setCheckoutStep('authorize');
    } finally {
      setModalLoading(false);
    }
  }

  async function handleManualExecuteCheck(paymentID: string) {
    setFormError(null);
    setCreating(true);
    try {
      const res = await apiRequest<{
        outcome: string;
        message: string;
        transaction: PublicTransaction;
        user: PublicUser;
      }>('/api/payments/bkash/execute', {
        method: 'POST',
        body: JSON.stringify({ paymentID }),
      });
      if (res.outcome === 'credited' || res.outcome === 'already_completed') {
        onPaymentSettled(res.user, res.transaction);
        setRedirectSession(null);
        onNotify(res.message, 'success');
      } else {
        onNotify(res.message, 'info');
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to verify payment status.');
    } finally {
      setCreating(false);
    }
  }

  function closeModal() {
    if (modalLoading) return;
    setSandboxSession(null);
    setModalError(null);
    setCompletedTx(null);
    setCheckoutStep('authorize');
  }

  const modeLabel = config?.credentialsConfigured
    ? config.bkashMode === 'production'
      ? 'Live Production API'
      : 'Official Sandbox API'
    : config?.bkashMode === 'production'
      ? 'Production — Credentials Missing'
      : 'Sandbox Test Preview';

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Main Deposit Form */}
        <form
          onSubmit={handleInitiateDeposit}
          className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-xl p-6 sm:p-8 space-y-6"
        >
          <div>
            <h2 className="font-display font-semibold text-lg text-[#0F172A]">Select Payment Method</h2>
            <p className="text-xs text-[#64748B] mt-1">
              Choose bKash to deposit BDT directly into your verified wallet balance.
            </p>
          </div>

          {/* bKash Payment Method Selector */}
          <div className="p-4 border-2 border-[#E2136E] bg-[#FDF2F7]/50 rounded-xl flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <BkashMark size="lg" />
              <div>
                <p className="text-sm font-semibold text-[#0F172A]">bKash Checkout</p>
                <p className="text-xs text-[#475569] mt-0.5">
                  Tokenized Checkout API
                  <span aria-hidden="true"> · </span>
                  {modeLabel}
                </p>
              </div>
            </div>
            <span className="w-5 h-5 rounded-full border-2 border-[#E2136E] flex items-center justify-center shrink-0">
              <span className="w-2.5 h-2.5 rounded-full bg-[#E2136E]" />
            </span>
          </div>

          {/* Preset Amounts */}
          <div className="space-y-2.5">
            <label htmlFor="deposit-amount" className="block text-xs font-medium text-[#334155]">
              Deposit Amount (BDT)
            </label>
            <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
              {PRESET_AMOUNTS.map((preset) => {
                const active = Number(amount) === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setAmount(String(preset));
                      setFormError(null);
                    }}
                    className={`h-10 text-xs font-mono font-medium rounded-lg border transition-colors cursor-pointer tabular-nums ${
                      active
                        ? 'border-[#E2136E] bg-[#FDF2F7] text-[#E2136E]'
                        : 'border-[#E2E8F0] bg-white text-[#334155] hover:border-[#CBD5E1]'
                    }`}
                  >
                    ৳{preset.toLocaleString('en-BD')}
                  </button>
                );
              })}
            </div>

            <div className="relative pt-1">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-base font-mono font-semibold text-[#64748B] pt-1">
                ৳
              </span>
              <input
                id="deposit-amount"
                type="number"
                step="0.01"
                min="10"
                max="50000"
                required
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  setFormError(null);
                }}
                placeholder="500.00"
                className="w-full h-12 pl-9 pr-4 font-mono text-lg font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E2136E]/25 focus:border-[#E2136E] tabular-nums"
              />
            </div>
            <p className="text-xs text-[#64748B]">Minimum ৳10.00 · Maximum ৳50,000.00 per transaction</p>
          </div>

          {/* Payer Reference */}
          <div>
            <label htmlFor="payer-ref" className="block text-xs font-medium text-[#334155] mb-1.5">
              Payer Reference
            </label>
            <input
              id="payer-ref"
              type="text"
              maxLength={40}
              value={payerReference}
              onChange={(e) => setPayerReference(e.target.value)}
              placeholder="Account email or mobile number"
              className="w-full h-11 px-3.5 text-sm text-[#0F172A] bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E2136E]/25 focus:border-[#E2136E]"
            />
          </div>

          {formError && (
            <div
              role="alert"
              className="px-3.5 py-2.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {/* Official bKash redirect handoff panel (when real API keys are configured) */}
          {redirectSession && redirectSession.bkashURL && (
            <div className="p-4 border border-[#F5C2D9] bg-[#FDF2F7] rounded-xl space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-[#0F172A]">bKash Checkout Ready</p>
                  <p className="text-xs text-[#475569] mt-0.5 font-mono">
                    Invoice: {redirectSession.merchantInvoiceNumber} · ID: {redirectSession.paymentID}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <a
                  href={redirectSession.bkashURL}
                  rel="noopener noreferrer"
                  className="h-10 px-4 text-xs font-medium text-white bg-[#E2136E] hover:bg-[#C2105E] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  Open bKash Checkout
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <button
                  type="button"
                  onClick={() => handleManualExecuteCheck(redirectSession.paymentID)}
                  className="h-10 px-4 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  Verify Payment Status
                </button>
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={creating || !isValidAmount}
            className="w-full h-12 px-5 text-sm font-semibold text-white bg-[#E2136E] hover:bg-[#C2105E] disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
          >
            {creating ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Creating bKash Session...
              </>
            ) : (
              <>Pay {isValidAmount ? formatBdt(numericAmount) : ''} with bKash</>
            )}
          </button>
        </form>

        {/* Right Summary Column */}
        <aside className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-5">
          <h3 className="font-display font-semibold text-base text-[#0F172A]">Deposit Summary</h3>

          <dl className="divide-y divide-[#E2E8F0] text-sm">
            <div className="py-3 flex items-center justify-between">
              <dt className="text-[#64748B]">Payment Method</dt>
              <dd className="font-medium text-[#0F172A]">bKash Checkout</dd>
            </div>
            <div className="py-3 flex items-center justify-between">
              <dt className="text-[#64748B]">Gateway Mode</dt>
              <dd className="font-medium text-[#0F172A]">{modeLabel}</dd>
            </div>
            <div className="py-3 flex items-center justify-between">
              <dt className="text-[#64748B]">Deposit Amount</dt>
              <dd className="font-mono font-medium text-[#0F172A] tabular-nums">
                {isValidAmount ? formatBdt(numericAmount) : '—'}
              </dd>
            </div>
            <div className="py-3 flex items-center justify-between">
              <dt className="text-[#64748B]">Processing Fee</dt>
              <dd className="font-mono text-[#0F172A] tabular-nums">৳0.00</dd>
            </div>
            <div className="py-3 flex items-center justify-between">
              <dt className="font-medium text-[#0F172A]">Wallet Credit</dt>
              <dd className="font-mono text-base font-semibold text-[#0F172A] tabular-nums">
                {isValidAmount ? formatBdt(numericAmount) : '—'}
              </dd>
            </div>
          </dl>

          <div className="pt-4 border-t border-[#E2E8F0] space-y-2.5 text-xs text-[#64748B]">
            <div className="flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <p>
                Backend calls <span className="font-mono text-[#334155]">Grant Token</span>,{' '}
                <span className="font-mono text-[#334155]">Create Payment</span>, and{' '}
                <span className="font-mono text-[#334155]">Execute Payment</span> with strict amount, invoice, currency, and unique TrxID verification.
              </p>
            </div>
            {!config?.credentialsConfigured && config?.bkashMode === 'sandbox' && (
              <p className="text-amber-800 pt-1">
                No bKash env credentials detected yet. The Sandbox Test Preview lets you verify the full server-side authorize, execute, and ledger flow using official bKash test OTP <span className="font-mono">123456</span> and PIN <span className="font-mono">12121</span>.
              </p>
            )}
          </div>
        </aside>
      </div>

      {/* Sandbox Checkout Authorization Modal */}
      {sandboxSession && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bkash-modal-title"
        >
          <div className="w-full max-w-[420px] bg-white rounded-xl overflow-hidden shadow-xl border border-[#E2E8F0]">
            {/* bKash Brand Header */}
            <div className="bg-[#E2136E] px-5 py-4 text-white flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <span className="w-8 h-8 rounded-md bg-white/15 flex items-center justify-center font-display font-bold text-sm">
                  bK
                </span>
                <div>
                  <h3 id="bkash-modal-title" className="font-display font-semibold text-sm leading-tight">
                    bKash Sandbox Checkout
                  </h3>
                  <p className="text-xs text-white/85 font-mono mt-0.5 tabular-nums">
                    {sandboxSession.merchantInvoiceNumber}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeModal}
                disabled={modalLoading}
                className="p-1.5 text-white/85 hover:text-white rounded-md cursor-pointer"
                aria-label="Close checkout"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 sm:p-6">
              {/* Amount Bar */}
              <div className="flex items-center justify-between pb-4 mb-4 border-b border-[#E2E8F0]">
                <div>
                  <p className="text-xs text-[#64748B]">Merchant: TakaVault Wallet</p>
                  <p className="text-[11px] font-mono text-[#94A3B8] mt-0.5">
                    ID: {sandboxSession.paymentID}
                  </p>
                </div>
                <p className="font-mono text-lg font-semibold text-[#0F172A] tabular-nums">
                  {formatBdt(sandboxSession.amountBdt)}
                </p>
              </div>

              {checkoutStep === 'authorize' && (
                <div className="space-y-4">
                  {modalError && (
                    <div className="px-3 py-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
                      {modalError}
                    </div>
                  )}

                  <div>
                    <label htmlFor="sbx-wallet" className="block text-xs font-medium text-[#334155] mb-1">
                      bKash Account Number
                    </label>
                    <input
                      id="sbx-wallet"
                      type="text"
                      value={walletNumber}
                      onChange={(e) => setWalletNumber(e.target.value)}
                      className="w-full h-10 px-3 font-mono text-sm border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E2136E]/25 focus:border-[#E2136E]"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="sbx-otp" className="block text-xs font-medium text-[#334155] mb-1">
                        Verification OTP
                      </label>
                      <input
                        id="sbx-otp"
                        type="text"
                        value={otp}
                        onChange={(e) => setOtp(e.target.value)}
                        className="w-full h-10 px-3 font-mono text-sm border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E2136E]/25 focus:border-[#E2136E]"
                      />
                    </div>
                    <div>
                      <label htmlFor="sbx-pin" className="block text-xs font-medium text-[#334155] mb-1">
                        bKash PIN
                      </label>
                      <input
                        id="sbx-pin"
                        type="password"
                        value={pin}
                        onChange={(e) => setPin(e.target.value)}
                        className="w-full h-10 px-3 font-mono text-sm border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E2136E]/25 focus:border-[#E2136E]"
                      />
                    </div>
                  </div>

                  <p className="text-[11px] text-[#64748B]">
                    Official bKash sandbox test OTP: <span className="font-mono text-[#0F172A]">123456</span> · PIN: <span className="font-mono text-[#0F172A]">12121</span>
                  </p>

                  <button
                    type="button"
                    disabled={modalLoading}
                    onClick={() => handleSandboxAuthorize('authorize')}
                    className="w-full h-11 text-sm font-semibold text-white bg-[#E2136E] hover:bg-[#C2105E] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                  >
                    {modalLoading ? 'Authorizing...' : 'Confirm Payment'}
                  </button>

                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <button
                      type="button"
                      disabled={modalLoading}
                      onClick={() => handleSandboxAuthorize('cancel')}
                      className="h-9 text-xs font-medium text-[#475569] border border-[#E2E8F0] hover:bg-slate-50 rounded-lg cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={modalLoading}
                      onClick={() => handleSandboxAuthorize('fail')}
                      className="h-9 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-lg cursor-pointer"
                    >
                      Simulate Failure
                    </button>
                  </div>
                </div>
              )}

              {checkoutStep === 'executing' && (
                <div className="py-8 text-center space-y-3">
                  <Loader2 className="w-8 h-8 text-[#E2136E] animate-spin mx-auto" />
                  <p className="text-sm font-semibold text-[#0F172A]">Executing & Verifying Payment</p>
                  <p className="text-xs text-[#64748B]">
                    Backend is confirming invoice, exact amount, currency, and unique TrxID before crediting wallet.
                  </p>
                </div>
              )}

              {checkoutStep === 'completed' && completedTx && (
                <div className="space-y-4">
                  <div className="text-center py-2">
                    <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
                    <p className="font-display font-semibold text-base text-[#0F172A] mt-2">
                      Payment Verified & Credited
                    </p>
                    <p className="text-xs text-[#64748B] mt-1">
                      Wallet balance updated atomically on the server.
                    </p>
                  </div>

                  <dl className="divide-y divide-[#E2E8F0] text-xs border-t border-b border-[#E2E8F0]">
                    <div className="py-2 flex justify-between">
                      <dt className="text-[#64748B]">TrxID</dt>
                      <dd className="font-mono font-medium text-[#0F172A]">{completedTx.trxId}</dd>
                    </div>
                    <div className="py-2 flex justify-between">
                      <dt className="text-[#64748B]">Invoice</dt>
                      <dd className="font-mono text-[#0F172A]">{completedTx.merchantInvoiceNumber}</dd>
                    </div>
                    <div className="py-2 flex justify-between">
                      <dt className="text-[#64748B]">Amount Credited</dt>
                      <dd className="font-mono font-semibold text-emerald-700 tabular-nums">
                        {formatBdt(completedTx.amountBdt)}
                      </dd>
                    </div>
                  </dl>

                  <button
                    type="button"
                    onClick={closeModal}
                    className="w-full h-10 text-sm font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-lg cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              )}

              {checkoutStep === 'failed' && (
                <div className="space-y-4">
                  <div className="text-center py-2">
                    <AlertCircle className="w-10 h-10 text-red-600 mx-auto" />
                    <p className="font-display font-semibold text-base text-[#0F172A] mt-2">
                      Payment Not Completed
                    </p>
                    <p className="text-xs text-[#64748B] mt-1">
                      {modalError || 'No funds were credited to your wallet.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={closeModal}
                    className="w-full h-10 text-sm font-medium text-[#0F172A] border border-[#CBD5E1] hover:bg-slate-50 rounded-lg cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
