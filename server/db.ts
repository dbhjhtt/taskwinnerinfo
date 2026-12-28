import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { hashToken } from './security.ts';

export type UserRole = 'user' | 'admin';
export type PaymentMode = 'sandbox' | 'production';
export type TransactionStatus =
  | 'initiated'
  | 'pending'
  | 'authorized'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'refunded'
  | 'manual_review';

export interface UserRecord {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  role: UserRole;
  balance_paisa: number;
  created_at: string;
}

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  balancePaisa: number;
  balanceBdt: string;
  createdAt: string;
}

export interface TransactionRecord {
  id: string;
  user_id: string;
  provider: string;
  mode: PaymentMode;
  is_simulated: number;
  merchant_invoice_number: string;
  payment_id: string | null;
  trx_id: string | null;
  payer_reference: string;
  amount_paisa: number;
  currency: string;
  status: TransactionStatus;
  bkash_status_code: string | null;
  bkash_status_message: string | null;
  customer_msisdn: string | null;
  failure_reason: string | null;
  raw_verify_json: string | null;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublicTransaction {
  id: string;
  userId: string;
  userName?: string;
  userEmail?: string;
  provider: string;
  mode: PaymentMode;
  isSimulated: boolean;
  merchantInvoiceNumber: string;
  paymentId: string | null;
  trxId: string | null;
  payerReference: string;
  amountPaisa: number;
  amountBdt: string;
  currency: string;
  status: TransactionStatus;
  bkashStatusCode: string | null;
  bkashStatusMessage: string | null;
  customerMsisdn: string | null;
  failureReason: string | null;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'takavault.sqlite');
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'admin')),
    balance_paisa INTEGER NOT NULL DEFAULT 0 CHECK(balance_paisa >= 0),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    provider TEXT NOT NULL DEFAULT 'bkash',
    mode TEXT NOT NULL CHECK(mode IN ('sandbox', 'production')),
    is_simulated INTEGER NOT NULL DEFAULT 0 CHECK(is_simulated IN (0, 1)),
    merchant_invoice_number TEXT NOT NULL UNIQUE,
    payment_id TEXT UNIQUE,
    trx_id TEXT UNIQUE,
    payer_reference TEXT NOT NULL,
    amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
    currency TEXT NOT NULL DEFAULT 'BDT',
    status TEXT NOT NULL CHECK(
      status IN (
        'initiated',
        'pending',
        'authorized',
        'completed',
        'failed',
        'cancelled',
        'refunded',
        'manual_review'
      )
    ),
    bkash_status_code TEXT,
    bkash_status_message TEXT,
    customer_msisdn TEXT,
    failure_reason TEXT,
    raw_verify_json TEXT,
    verified_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_transactions_user_created ON transactions(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_transactions_status ON transactions(status);

  CREATE TABLE IF NOT EXISTS wallet_ledger (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
    entry_type TEXT NOT NULL CHECK(entry_type IN ('deposit_credit', 'refund_debit')),
    amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
    balance_after_paisa INTEGER NOT NULL CHECK(balance_after_paisa >= 0),
    note TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(transaction_id, entry_type)
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT,
    details_json TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
`);

export function toPublicUser(row: UserRecord): PublicUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    balancePaisa: row.balance_paisa,
    balanceBdt: (row.balance_paisa / 100).toFixed(2),
    createdAt: row.created_at,
  };
}

export function toPublicTransaction(
  row: TransactionRecord & { user_name?: string; user_email?: string }
): PublicTransaction {
  return {
    id: row.id,
    userId: row.user_id,
    ...(row.user_name ? { userName: row.user_name } : {}),
    ...(row.user_email ? { userEmail: row.user_email } : {}),
    provider: row.provider,
    mode: row.mode,
    isSimulated: row.is_simulated === 1,
    merchantInvoiceNumber: row.merchant_invoice_number,
    paymentId: row.payment_id,
    trxId: row.trx_id,
    payerReference: row.payer_reference,
    amountPaisa: row.amount_paisa,
    amountBdt: (row.amount_paisa / 100).toFixed(2),
    currency: row.currency,
    status: row.status,
    bkashStatusCode: row.bkash_status_code,
    bkashStatusMessage: row.bkash_status_message,
    customerMsisdn: row.customer_msisdn,
    failureReason: row.failure_reason,
    verifiedAt: row.verified_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function recordAuditLog(params: {
  actorUserId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  details?: Record<string, unknown>;
}): void {
  const stmt = db.prepare(`
    INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    crypto.randomUUID(),
    params.actorUserId ?? null,
    params.action,
    params.targetType,
    params.targetId ?? null,
    params.details ? JSON.stringify(params.details) : null,
    new Date().toISOString()
  );
}

export function createSession(userId: string, rawToken: string, ttlHours = 24): string {
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000).toISOString();
  const stmt = db.prepare(`
    INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
    VALUES (?, ?, ?, ?)
  `);
  stmt.run(hashToken(rawToken), userId, expiresAt, new Date().toISOString());
  return expiresAt;
}

export function getUserBySessionToken(rawToken: string): UserRecord | null {
  const hashed = hashToken(rawToken);
  const row = db
    .prepare(
      `
      SELECT u.id, u.name, u.email, u.password_hash, u.role, u.balance_paisa, u.created_at, s.expires_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `
    )
    .get(hashed) as unknown as (UserRecord & { expires_at: string }) | undefined;

  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashed);
    return null;
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    password_hash: row.password_hash,
    role: row.role,
    balance_paisa: row.balance_paisa,
    created_at: row.created_at,
  };
}

export function deleteSession(rawToken: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(rawToken));
}

export function hasAdminUser(): boolean {
  const row = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'").get() as unknown as { cnt: number };
  return row.cnt > 0;
}

export interface AtomicCreditResult {
  outcome: 'credited' | 'already_completed' | 'duplicate_trx_id' | 'mismatch_review' | 'not_found';
  transaction?: TransactionRecord;
  newBalancePaisa?: number;
  message: string;
}

/**
 * Atomically verifies invariants and credits the user's wallet inside a SQLite BEGIN IMMEDIATE
 * transaction. Guarantees a paymentID or trxID can never credit a wallet more than once.
 */
export function completeTransactionAndCreditWallet(params: {
  transactionId: string;
  trxId: string;
  returnedAmountPaisa: number;
  returnedCurrency: string;
  returnedInvoiceNumber: string;
  bkashStatusCode: string;
  bkashStatusMessage: string;
  customerMsisdn?: string | null;
  rawVerifyJson: string;
  actorUserId?: string | null;
  source: string;
}): AtomicCreditResult {
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const tx = db
      .prepare('SELECT * FROM transactions WHERE id = ?')
      .get(params.transactionId) as unknown as TransactionRecord | undefined;

    if (!tx) {
      db.exec('ROLLBACK');
      return { outcome: 'not_found', message: 'Transaction record not found.' };
    }

    if (tx.status === 'completed') {
      const user = db
        .prepare('SELECT balance_paisa FROM users WHERE id = ?')
        .get(tx.user_id) as unknown as { balance_paisa: number } | undefined;
      db.exec('COMMIT');
      return {
        outcome: 'already_completed',
        transaction: tx,
        newBalancePaisa: user?.balance_paisa,
        message: 'Payment was already verified and credited.',
      };
    }

    if (!['initiated', 'pending', 'authorized'].includes(tx.status)) {
      db.exec('ROLLBACK');
      return {
        outcome: 'mismatch_review',
        transaction: tx,
        message: `Transaction cannot be credited from status "${tx.status}".`,
      };
    }

    // Strict server-side integrity checks against stored order record
    const amountMatches = tx.amount_paisa === params.returnedAmountPaisa;
    const currencyMatches = params.returnedCurrency.toUpperCase() === tx.currency.toUpperCase();
    const invoiceMatches = tx.merchant_invoice_number === params.returnedInvoiceNumber;

    if (!amountMatches || !currencyMatches || !invoiceMatches) {
      const reason = !amountMatches
        ? `Amount mismatch: expected ${(tx.amount_paisa / 100).toFixed(2)}, got ${(params.returnedAmountPaisa / 100).toFixed(2)}`
        : !currencyMatches
          ? `Currency mismatch: expected ${tx.currency}, got ${params.returnedCurrency}`
          : `Invoice mismatch: expected ${tx.merchant_invoice_number}, got ${params.returnedInvoiceNumber}`;

      db.prepare(
        `
        UPDATE transactions
        SET status = 'manual_review',
            trx_id = ?,
            bkash_status_code = ?,
            bkash_status_message = ?,
            customer_msisdn = ?,
            failure_reason = ?,
            raw_verify_json = ?,
            updated_at = ?
        WHERE id = ?
      `
      ).run(
        params.trxId || null,
        params.bkashStatusCode,
        params.bkashStatusMessage,
        params.customerMsisdn ?? null,
        reason,
        params.rawVerifyJson,
        now,
        tx.id
      );

      recordAuditLog({
        actorUserId: params.actorUserId ?? tx.user_id,
        action: 'payment.flagged_manual_review',
        targetType: 'transaction',
        targetId: tx.id,
        details: { source: params.source, reason, trxId: params.trxId },
      });

      const updated = db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) as unknown as TransactionRecord;
      db.exec('COMMIT');
      return {
        outcome: 'mismatch_review',
        transaction: updated,
        message: reason,
      };
    }

    // Check duplicate trxID across other transactions
    const existingTrx = db
      .prepare('SELECT id FROM transactions WHERE trx_id = ? AND id != ?')
      .get(params.trxId, tx.id) as unknown as { id: string } | undefined;

    if (existingTrx) {
      db.exec('ROLLBACK');
      recordAuditLog({
        actorUserId: params.actorUserId ?? tx.user_id,
        action: 'payment.duplicate_trx_blocked',
        targetType: 'transaction',
        targetId: tx.id,
        details: { trxId: params.trxId, existingTransactionId: existingTrx.id },
      });
      return {
        outcome: 'duplicate_trx_id',
        message: 'Duplicate bKash trxID detected and blocked.',
      };
    }

    const updateResult = db
      .prepare(
        `
        UPDATE transactions
        SET status = 'completed',
            trx_id = ?,
            bkash_status_code = ?,
            bkash_status_message = ?,
            customer_msisdn = ?,
            failure_reason = NULL,
            raw_verify_json = ?,
            verified_at = ?,
            updated_at = ?
        WHERE id = ? AND status IN ('initiated', 'pending', 'authorized')
      `
      )
      .run(
        params.trxId,
        params.bkashStatusCode,
        params.bkashStatusMessage,
        params.customerMsisdn ?? null,
        params.rawVerifyJson,
        now,
        now,
        tx.id
      );

    if (updateResult.changes !== 1) {
      db.exec('ROLLBACK');
      return {
        outcome: 'already_completed',
        message: 'Payment was already processed concurrently.',
      };
    }

    // Atomically credit wallet and insert immutable ledger entry
    db.prepare('UPDATE users SET balance_paisa = balance_paisa + ? WHERE id = ?').run(
      tx.amount_paisa,
      tx.user_id
    );

    const updatedUser = db
      .prepare('SELECT balance_paisa FROM users WHERE id = ?')
      .get(tx.user_id) as unknown as { balance_paisa: number };

    db.prepare(
      `
      INSERT INTO wallet_ledger (id, user_id, transaction_id, entry_type, amount_paisa, balance_after_paisa, note, created_at)
      VALUES (?, ?, ?, 'deposit_credit', ?, ?, ?, ?)
    `
    ).run(
      crypto.randomUUID(),
      tx.user_id,
      tx.id,
      tx.amount_paisa,
      updatedUser.balance_paisa,
      `Verified bKash deposit ${tx.merchant_invoice_number} (TrxID: ${params.trxId})`,
      now
    );

    recordAuditLog({
      actorUserId: params.actorUserId ?? tx.user_id,
      action: 'payment.verified_and_credited',
      targetType: 'transaction',
      targetId: tx.id,
      details: {
        source: params.source,
        invoice: tx.merchant_invoice_number,
        trxId: params.trxId,
        amountBdt: (tx.amount_paisa / 100).toFixed(2),
        mode: tx.mode,
        simulated: tx.is_simulated === 1,
      },
    });

    const completedTx = db
      .prepare('SELECT * FROM transactions WHERE id = ?')
      .get(tx.id) as unknown as TransactionRecord;

    db.exec('COMMIT');
    return {
      outcome: 'credited',
      transaction: completedTx,
      newBalancePaisa: updatedUser.balance_paisa,
      message: 'Payment verified and wallet credited successfully.',
    };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    const message = err instanceof Error ? err.message : 'Database transaction failed';
    if (message.includes('UNIQUE constraint failed')) {
      return {
        outcome: 'duplicate_trx_id',
        message: 'Duplicate transaction reference blocked.',
      };
    }
    throw err;
  }
}

export interface AtomicRefundResult {
  outcome: 'refunded' | 'invalid_status' | 'insufficient_balance' | 'not_found';
  transaction?: TransactionRecord;
  message: string;
}

export function refundTransactionAndDebitWallet(params: {
  transactionId: string;
  adminUserId: string;
  reason: string;
  bkashRefundCode?: string | null;
  bkashRefundMessage?: string | null;
}): AtomicRefundResult {
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const tx = db
      .prepare('SELECT * FROM transactions WHERE id = ?')
      .get(params.transactionId) as unknown as TransactionRecord | undefined;

    if (!tx) {
      db.exec('ROLLBACK');
      return { outcome: 'not_found', message: 'Transaction not found.' };
    }

    if (tx.status !== 'completed') {
      db.exec('ROLLBACK');
      return {
        outcome: 'invalid_status',
        message: `Only completed transactions can be refunded (current: ${tx.status}).`,
      };
    }

    const user = db
      .prepare('SELECT balance_paisa FROM users WHERE id = ?')
      .get(tx.user_id) as unknown as { balance_paisa: number } | undefined;

    if (!user || user.balance_paisa < tx.amount_paisa) {
      db.exec('ROLLBACK');
      return {
        outcome: 'insufficient_balance',
        message: 'User wallet balance is insufficient to cover this refund.',
      };
    }

    const txUpdate = db
      .prepare(
        `
        UPDATE transactions
        SET status = 'refunded',
            bkash_status_code = COALESCE(?, bkash_status_code),
            bkash_status_message = COALESCE(?, bkash_status_message),
            failure_reason = ?,
            updated_at = ?
        WHERE id = ? AND status = 'completed'
      `
      )
      .run(
        params.bkashRefundCode ?? null,
        params.bkashRefundMessage ?? 'Refunded by admin',
        params.reason,
        now,
        tx.id
      );

    if (txUpdate.changes !== 1) {
      db.exec('ROLLBACK');
      return { outcome: 'invalid_status', message: 'Transaction could not be refunded.' };
    }

    db.prepare('UPDATE users SET balance_paisa = balance_paisa - ? WHERE id = ?').run(
      tx.amount_paisa,
      tx.user_id
    );

    const updatedUser = db
      .prepare('SELECT balance_paisa FROM users WHERE id = ?')
      .get(tx.user_id) as unknown as { balance_paisa: number };

    db.prepare(
      `
      INSERT INTO wallet_ledger (id, user_id, transaction_id, entry_type, amount_paisa, balance_after_paisa, note, created_at)
      VALUES (?, ?, ?, 'refund_debit', ?, ?, ?, ?)
    `
    ).run(
      crypto.randomUUID(),
      tx.user_id,
      tx.id,
      tx.amount_paisa,
      updatedUser.balance_paisa,
      `Admin refund for ${tx.merchant_invoice_number}: ${params.reason}`,
      now
    );

    recordAuditLog({
      actorUserId: params.adminUserId,
      action: 'payment.refunded',
      targetType: 'transaction',
      targetId: tx.id,
      details: {
        invoice: tx.merchant_invoice_number,
        trxId: tx.trx_id,
        amountBdt: (tx.amount_paisa / 100).toFixed(2),
        reason: params.reason,
      },
    });

    const updatedTx = db
      .prepare('SELECT * FROM transactions WHERE id = ?')
      .get(tx.id) as unknown as TransactionRecord;

    db.exec('COMMIT');
    return {
      outcome: 'refunded',
      transaction: updatedTx,
      message: 'Refund processed and user wallet adjusted.',
    };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }
}
