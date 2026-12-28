import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import {
  db,
  toPublicUser,
  toPublicTransaction,
  recordAuditLog,
  createSession,
  getUserBySessionToken,
  deleteSession,
  hasAdminUser,
  completeTransactionAndCreditWallet,
  refundTransactionAndDebitWallet,
  type UserRecord,
  type TransactionRecord,
} from './server/db.ts';
import {
  hashPassword,
  verifyPassword,
  constantTimeStringEqual,
  generateSessionToken,
  generateInvoiceNumber,
  parseBdtAmountToPaisa,
  formatPaisaToBdtString,
  isValidEmail,
  isValidPayerReference,
  sanitizeCsvCell,
  getSafeBaseAppUrl,
  isSafeHttpRedirect,
  createRateLimiter,
} from './server/security.ts';
import {
  getBkashConfig,
  createBkashPayment,
  executeBkashPayment,
  queryBkashPayment,
  refundBkashPayment,
  generateSandboxPaymentId,
  generateSandboxTrxId,
  type BkashPaymentStatusResponse,
} from './server/bkash.ts';

interface AuthenticatedRequest extends Request {
  user?: UserRecord;
  rawToken?: string;
}

const PORT = Number(process.env.PORT) || 3000;
const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));

// Baseline security headers (avoid X-Frame-Options so iframe preview works cleanly)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// Rate limiters
const authLimiter = createRateLimiter({ windowMs: 60_000, max: 20, keyPrefix: 'auth' });
const paymentLimiter = createRateLimiter({ windowMs: 60_000, max: 25, keyPrefix: 'payment' });

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length >= 32 ? token : null;
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const user = getUserBySessionToken(token);
  if (!user) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }
  req.user = user;
  req.rawToken = token;
  next();
}

function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (!req.user || req.user.role !== 'admin') {
      res.status(403).json({ error: 'Administrator access required.' });
      return;
    }
    next();
  });
}

function getEnvAdminCredentials(): { email: string; password: string } | null {
  const password = process.env.ADMIN_PASSWORD?.trim();
  if (!password) return null;
  const email = (process.env.ADMIN_EMAIL?.trim() || 'admin@takavault.local').toLowerCase();
  return { email, password };
}

function parseReturnedAmountToPaisa(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const str = String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(str)) return null;
  const num = Number(str);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num * 100);
}

/**
 * Shared server-side verification flow for real bKash Execute + Query responses.
 */
async function verifyAndSettleRealBkashPayment(params: {
  tx: TransactionRecord;
  trigger: 'execute' | 'query' | 'callback';
  actorUserId?: string | null;
}): Promise<{
  outcome: 'credited' | 'already_completed' | 'duplicate_trx_id' | 'mismatch_review' | 'failed' | 'cancelled' | 'pending';
  message: string;
  transaction: TransactionRecord;
  newBalancePaisa?: number;
}> {
  const { tx, trigger, actorUserId } = params;
  if (!tx.payment_id) {
    return { outcome: 'failed', message: 'Transaction is missing bKash paymentID.', transaction: tx };
  }

  let response: BkashPaymentStatusResponse;
  if (trigger === 'query') {
    response = await queryBkashPayment(tx.payment_id);
  } else {
    try {
      response = await executeBkashPayment(tx.payment_id);
      // If execute returned an uncertain/non-0000 code, query bKash server-to-server to verify true state
      if (response.statusCode !== '0000' || response.transactionStatus !== 'Completed') {
        const queried = await queryBkashPayment(tx.payment_id);
        if (queried.transactionStatus === 'Completed' && queried.statusCode === '0000') {
          response = queried;
        }
      }
    } catch {
      // Network timeout or uncertain execute response: fall back to official Query Payment API
      response = await queryBkashPayment(tx.payment_id);
    }
  }

  const now = new Date().toISOString();
  const statusCode = String(response.statusCode || '');
  const statusMessage = String(response.statusMessage || response.transactionStatus || 'Unknown response');
  const rawJson = JSON.stringify(response);

  if (statusCode === '0000' && response.transactionStatus === 'Completed') {
    const returnedAmountPaisa = parseReturnedAmountToPaisa(response.amount);
    const returnedCurrency = String(response.currency || '');
    const returnedInvoice = String(response.merchantInvoiceNumber || '');
    const trxId = String(response.trxID || '').trim();

    if (!trxId || returnedAmountPaisa === null) {
      db.prepare(
        `UPDATE transactions SET status = 'manual_review', bkash_status_code = ?, bkash_status_message = ?, failure_reason = ?, raw_verify_json = ?, updated_at = ? WHERE id = ?`
      ).run(
        statusCode,
        statusMessage,
        'Completed response missing trxID or valid amount.',
        rawJson,
        now,
        tx.id
      );
      const updated = db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) as unknown as TransactionRecord;
      return {
        outcome: 'mismatch_review',
        message: 'Payment flagged for manual verification due to incomplete gateway payload.',
        transaction: updated,
      };
    }

    const creditResult = completeTransactionAndCreditWallet({
      transactionId: tx.id,
      trxId,
      returnedAmountPaisa,
      returnedCurrency,
      returnedInvoiceNumber: returnedInvoice,
      bkashStatusCode: statusCode,
      bkashStatusMessage: statusMessage,
      customerMsisdn: response.customerMsisdn ?? null,
      rawVerifyJson: rawJson,
      actorUserId: actorUserId ?? tx.user_id,
      source: `bkash_${trigger}`,
    });

    const latestTx =
      creditResult.transaction ||
      (db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) as unknown as TransactionRecord);

    if (creditResult.outcome === 'credited' || creditResult.outcome === 'already_completed') {
      return {
        outcome: creditResult.outcome,
        message: creditResult.message,
        transaction: latestTx,
        newBalancePaisa: creditResult.newBalancePaisa,
      };
    }
    if (creditResult.outcome === 'duplicate_trx_id') {
      return { outcome: 'duplicate_trx_id', message: creditResult.message, transaction: latestTx };
    }
    return { outcome: 'mismatch_review', message: creditResult.message, transaction: latestTx };
  }

  const txStatusLower = String(response.transactionStatus || '').toLowerCase();
  if (txStatusLower === 'cancelled' || txStatusLower === 'canceled') {
    db.prepare(
      `UPDATE transactions SET status = 'cancelled', bkash_status_code = ?, bkash_status_message = ?, failure_reason = ?, raw_verify_json = ?, updated_at = ? WHERE id = ? AND status IN ('initiated','pending','authorized')`
    ).run(statusCode, statusMessage, 'Payment cancelled by customer.', rawJson, now, tx.id);
    const updated = db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) as unknown as TransactionRecord;
    return { outcome: 'cancelled', message: statusMessage, transaction: updated };
  }

  if (txStatusLower === 'initiated' || txStatusLower === 'pending') {
    db.prepare(
      `UPDATE transactions SET status = 'pending', bkash_status_code = ?, bkash_status_message = ?, raw_verify_json = ?, updated_at = ? WHERE id = ? AND status IN ('initiated','pending')`
    ).run(statusCode, statusMessage, rawJson, now, tx.id);
    const updated = db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) as unknown as TransactionRecord;
    return {
      outcome: 'pending',
      message: 'Payment is still awaiting completion on bKash.',
      transaction: updated,
    };
  }

  db.prepare(
    `UPDATE transactions SET status = 'failed', bkash_status_code = ?, bkash_status_message = ?, failure_reason = ?, raw_verify_json = ?, updated_at = ? WHERE id = ? AND status IN ('initiated','pending','authorized')`
  ).run(statusCode, statusMessage, statusMessage, rawJson, now, tx.id);
  const updated = db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) as unknown as TransactionRecord;
  return { outcome: 'failed', message: statusMessage || 'bKash verification failed.', transaction: updated };
}

// =============================================================================
// Public Configuration Route (no secrets exposed)
// =============================================================================
app.get('/api/config/public', (_req, res) => {
  const cfg = getBkashConfig();
  const envAdmin = getEnvAdminCredentials();
  res.json({
    bkashMode: cfg.mode,
    credentialsConfigured: cfg.credentialsConfigured,
    sandboxPreviewAvailable: cfg.sandboxPreviewAvailable,
    minDepositBdt: 10,
    maxDepositBdt: 50000,
    currency: 'BDT',
    needsAdminSetup: !envAdmin && !hasAdminUser(),
  });
});

// =============================================================================
// Authentication Routes
// =============================================================================
app.post('/api/auth/register', authLimiter, (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const emailRaw = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (name.length < 2 || name.length > 80) {
    res.status(400).json({ error: 'Please enter a valid full name (2–80 characters).' });
    return;
  }
  if (!isValidEmail(emailRaw)) {
    res.status(400).json({ error: 'Please enter a valid email address.' });
    return;
  }
  if (password.length < 8 || password.length > 128) {
    res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
    return;
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(emailRaw) as unknown as { id: string } | undefined;
  if (existing) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const userId = crypto.randomUUID();
  const now = new Date().toISOString();
  const passwordHash = hashPassword(password);

  db.prepare(
    `INSERT INTO users (id, name, email, password_hash, role, balance_paisa, created_at) VALUES (?, ?, ?, ?, 'user', 0, ?)`
  ).run(userId, name, emailRaw, passwordHash, now);

  const token = generateSessionToken();
  const expiresAt = createSession(userId, token);

  recordAuditLog({
    actorUserId: userId,
    action: 'user.registered',
    targetType: 'user',
    targetId: userId,
    details: { email: emailRaw },
  });

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as unknown as UserRecord;
  res.status(201).json({
    token,
    expiresAt,
    user: toPublicUser(user),
  });
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const emailRaw = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!isValidEmail(emailRaw) || !password) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(emailRaw) as unknown as UserRecord | undefined;
  if (!user || !verifyPassword(password, user.password_hash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const token = generateSessionToken();
  const expiresAt = createSession(user.id, token);

  res.json({
    token,
    expiresAt,
    user: toPublicUser(user),
  });
});

app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
  if (req.rawToken) {
    deleteSession(req.rawToken);
  }
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: toPublicUser(req.user!) });
});

// One-time Admin Setup / Claim route (only enabled when ADMIN_PASSWORD env var is unset and no admin exists yet)
app.post('/api/admin/claim', authLimiter, (req, res) => {
  const envAdmin = getEnvAdminCredentials();
  if (envAdmin) {
    res.status(403).json({
      error: 'Admin credentials are managed via backend environment variables (ADMIN_PASSWORD).',
    });
    return;
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : 'Portal Administrator';
  const emailRaw = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!isValidEmail(emailRaw)) {
    res.status(400).json({ error: 'Please provide a valid admin email address.' });
    return;
  }
  if (password.length < 8 || password.length > 128) {
    res.status(400).json({ error: 'Admin password must be at least 8 characters.' });
    return;
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    if (hasAdminUser()) {
      db.exec('ROLLBACK');
      res.status(409).json({ error: 'Admin account has already been claimed. Please sign in.' });
      return;
    }

    const existingEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(emailRaw) as
      | { id: string }
      | undefined;
    if (existingEmail) {
      db.exec('ROLLBACK');
      res.status(409).json({ error: 'This email is already registered as a regular account. Use a separate admin email.' });
      return;
    }

    const adminId = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, name, email, password_hash, role, balance_paisa, created_at) VALUES (?, ?, ?, ?, 'admin', 0, ?)`
    ).run(adminId, name.slice(0, 80) || 'Portal Administrator', emailRaw, hashPassword(password), now);

    recordAuditLog({
      actorUserId: adminId,
      action: 'admin.claimed',
      targetType: 'user',
      targetId: adminId,
      details: { email: emailRaw },
    });

    db.exec('COMMIT');

    const token = generateSessionToken();
    const expiresAt = createSession(adminId, token);
    const adminUser = db.prepare('SELECT * FROM users WHERE id = ?').get(adminId) as unknown as UserRecord;
    res.status(201).json({ token, expiresAt, user: toPublicUser(adminUser) });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    res.status(500).json({ error: 'Failed to claim administrator account.' });
  }
});

app.post('/api/admin/login', authLimiter, (req, res) => {
  const emailRaw = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const envAdmin = getEnvAdminCredentials();

  if (envAdmin) {
    const emailMatch = !emailRaw || constantTimeStringEqual(emailRaw, envAdmin.email);
    const passMatch = constantTimeStringEqual(password, envAdmin.password);
    if (!emailMatch || !passMatch) {
      res.status(401).json({ error: 'Invalid administrator credentials.' });
      return;
    }

    let adminUser = db.prepare('SELECT * FROM users WHERE email = ?').get(envAdmin.email) as unknown as UserRecord | undefined;
    if (!adminUser) {
      const adminId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO users (id, name, email, password_hash, role, balance_paisa, created_at) VALUES (?, 'Portal Administrator', ?, ?, 'admin', 0, ?)`
      ).run(adminId, envAdmin.email, hashPassword(envAdmin.password), new Date().toISOString());
      adminUser = db.prepare('SELECT * FROM users WHERE id = ?').get(adminId) as unknown as UserRecord;
    } else if (adminUser.role !== 'admin') {
      db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(adminUser.id);
      adminUser = db.prepare('SELECT * FROM users WHERE id = ?').get(adminUser.id) as unknown as UserRecord;
    }

    const token = generateSessionToken();
    const expiresAt = createSession(adminUser.id, token);
    res.json({ token, expiresAt, user: toPublicUser(adminUser) });
    return;
  }

  if (!isValidEmail(emailRaw) || !password) {
    res.status(400).json({ error: 'Admin email and password are required.' });
    return;
  }

  const user = db.prepare("SELECT * FROM users WHERE email = ? AND role = 'admin'").get(emailRaw) as
    | UserRecord
    | undefined;
  if (!user || !verifyPassword(password, user.password_hash)) {
    res.status(401).json({ error: 'Invalid administrator credentials.' });
    return;
  }

  const token = generateSessionToken();
  const expiresAt = createSession(user.id, token);
  res.json({ token, expiresAt, user: toPublicUser(user) });
});

// =============================================================================
// User Wallet & Transaction History
// =============================================================================
app.get('/api/wallet/summary', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as unknown as UserRecord;

  const stats = db
    .prepare(
      `
      SELECT
        COALESCE(SUM(CASE WHEN status = 'completed' THEN amount_paisa ELSE 0 END), 0) AS total_deposited_paisa,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed_count,
        COALESCE(SUM(CASE WHEN status IN ('initiated', 'pending', 'authorized') THEN 1 ELSE 0 END), 0) AS pending_count,
        COALESCE(SUM(CASE WHEN status = 'refunded' THEN amount_paisa ELSE 0 END), 0) AS total_refunded_paisa
      FROM transactions
      WHERE user_id = ?
    `
    )
    .get(userId) as unknown as {
    total_deposited_paisa: number;
    completed_count: number;
    pending_count: number;
    total_refunded_paisa: number;
  };

  const recentRows = db
    .prepare('SELECT * FROM transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 5')
    .all(userId) as unknown as TransactionRecord[];

  res.json({
    user: toPublicUser(user),
    totalDepositedPaisa: stats.total_deposited_paisa,
    totalDepositedBdt: formatPaisaToBdtString(stats.total_deposited_paisa),
    totalRefundedPaisa: stats.total_refunded_paisa,
    totalRefundedBdt: formatPaisaToBdtString(stats.total_refunded_paisa),
    completedCount: stats.completed_count,
    pendingCount: stats.pending_count,
    recentTransactions: recentRows.map(toPublicTransaction),
  });
});

app.get('/api/transactions', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const limitRaw = Number(req.query.limit) || 100;
  const limit = Math.min(Math.max(limitRaw, 1), 200);

  const conditions: string[] = ['user_id = ?'];
  const params: Array<string | number> = [userId];

  const allowedStatuses = new Set([
    'initiated',
    'pending',
    'authorized',
    'completed',
    'failed',
    'cancelled',
    'refunded',
    'manual_review',
  ]);
  if (statusFilter !== 'all' && allowedStatuses.has(statusFilter)) {
    conditions.push('status = ?');
    params.push(statusFilter);
  }

  if (search) {
    conditions.push('(merchant_invoice_number LIKE ? OR payment_id LIKE ? OR trx_id LIKE ? OR payer_reference LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like, like);
  }

  params.push(limit);
  const rows = db
    .prepare(`SELECT * FROM transactions WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC LIMIT ?`)
    .all(...params) as unknown as TransactionRecord[];

  res.json({
    transactions: rows.map(toPublicTransaction),
  });
});

app.get('/api/transactions/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id || '');
  const row = db
    .prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ?')
    .get(id, req.user!.id) as unknown as TransactionRecord | undefined;

  if (!row) {
    res.status(404).json({ error: 'Transaction not found.' });
    return;
  }
  res.json({ transaction: toPublicTransaction(row) });
});

// =============================================================================
// Official bKash Checkout API Payment Routes
// =============================================================================
app.post('/api/payments/bkash/create', requireAuth, paymentLimiter, async (req: AuthenticatedRequest, res) => {
  const amountPaisa = parseBdtAmountToPaisa(req.body?.amount);
  if (amountPaisa === null) {
    res.status(400).json({ error: 'Deposit amount must be between ৳10.00 and ৳50,000.00 (up to 2 decimal places).' });
    return;
  }

  const payerReference = isValidPayerReference(req.body?.payerReference || req.user!.email);
  const amountBdt = formatPaisaToBdtString(amountPaisa);
  const invoiceNumber = generateInvoiceNumber();
  const cfg = getBkashConfig();
  const now = new Date().toISOString();
  const txId = crypto.randomUUID();

  // Official bKash Tokenized Checkout API (when credentials are configured)
  if (cfg.credentialsConfigured) {
    db.prepare(
      `
      INSERT INTO transactions (
        id, user_id, provider, mode, is_simulated, merchant_invoice_number,
        payer_reference, amount_paisa, currency, status, created_at, updated_at
      ) VALUES (?, ?, 'bkash', ?, 0, ?, ?, ?, 'BDT', 'initiated', ?, ?)
    `
    ).run(txId, req.user!.id, cfg.mode, invoiceNumber, payerReference, amountPaisa, now, now);

    const callbackURL = `${getSafeBaseAppUrl(req)}/api/payments/bkash/callback`;
    try {
      const created = await createBkashPayment({
        amountBdt,
        merchantInvoiceNumber: invoiceNumber,
        payerReference,
        callbackURL,
      });

      if (created.statusCode !== '0000' || !created.paymentID || !created.bkashURL) {
        const msg = created.statusMessage || 'bKash failed to initialize checkout session.';
        db.prepare(
          `UPDATE transactions SET status = 'failed', bkash_status_code = ?, bkash_status_message = ?, failure_reason = ?, updated_at = ? WHERE id = ?`
        ).run(created.statusCode || null, msg, msg, new Date().toISOString(), txId);
        res.status(502).json({ error: msg });
        return;
      }

      if (!isSafeHttpRedirect(created.bkashURL)) {
        throw new Error('Gateway returned an invalid checkout URL.');
      }

      db.prepare(
        `UPDATE transactions SET payment_id = ?, bkash_status_code = ?, bkash_status_message = ?, updated_at = ? WHERE id = ?`
      ).run(created.paymentID, created.statusCode, created.statusMessage || 'Initiated', new Date().toISOString(), txId);

      recordAuditLog({
        actorUserId: req.user!.id,
        action: 'payment.created',
        targetType: 'transaction',
        targetId: txId,
        details: {
          mode: cfg.mode,
          simulated: false,
          invoice: invoiceNumber,
          paymentId: created.paymentID,
          amountBdt,
        },
      });

      const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(txId) as unknown as TransactionRecord;
      res.status(201).json({
        mode: cfg.mode,
        isSimulated: false,
        paymentID: created.paymentID,
        bkashURL: created.bkashURL,
        merchantInvoiceNumber: invoiceNumber,
        amountBdt,
        transaction: toPublicTransaction(tx),
      });
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to reach bKash Checkout API.';
      db.prepare(
        `UPDATE transactions SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?`
      ).run(message, new Date().toISOString(), txId);
      res.status(502).json({ error: message });
      return;
    }
  }

  // Sandbox Preview Mode (only allowed when BKASH_MODE=sandbox and API keys are not set yet)
  if (!cfg.sandboxPreviewAvailable) {
    res.status(503).json({
      error:
        'Live bKash production credentials are not configured on the server. Set BKASH_APP_KEY, BKASH_APP_SECRET, BKASH_USERNAME, and BKASH_PASSWORD in environment variables.',
    });
    return;
  }

  const sandboxPaymentId = generateSandboxPaymentId();
  db.prepare(
    `
    INSERT INTO transactions (
      id, user_id, provider, mode, is_simulated, merchant_invoice_number,
      payment_id, payer_reference, amount_paisa, currency, status,
      bkash_status_code, bkash_status_message, created_at, updated_at
    ) VALUES (?, ?, 'bkash', 'sandbox', 1, ?, ?, ?, ?, 'BDT', 'initiated', '0000', 'Sandbox checkout initiated', ?, ?)
  `
  ).run(txId, req.user!.id, invoiceNumber, sandboxPaymentId, payerReference, amountPaisa, now, now);

  recordAuditLog({
    actorUserId: req.user!.id,
    action: 'payment.created',
    targetType: 'transaction',
    targetId: txId,
    details: {
      mode: 'sandbox',
      simulated: true,
      invoice: invoiceNumber,
      paymentId: sandboxPaymentId,
      amountBdt,
    },
  });

  const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(txId) as unknown as TransactionRecord;
  res.status(201).json({
    mode: 'sandbox',
    isSimulated: true,
    paymentID: sandboxPaymentId,
    merchantInvoiceNumber: invoiceNumber,
    amountBdt,
    transaction: toPublicTransaction(tx),
  });
});

// Sandbox Checkout authorization step (strictly server-checked, unavailable in production or when live keys exist)
app.post('/api/payments/bkash/sandbox-authorize', requireAuth, paymentLimiter, (req: AuthenticatedRequest, res) => {
  const cfg = getBkashConfig();
  if (!cfg.sandboxPreviewAvailable) {
    res.status(403).json({ error: 'Sandbox test checkout is disabled when live credentials or production mode are active.' });
    return;
  }

  const paymentID = typeof req.body?.paymentID === 'string' ? req.body.paymentID.trim() : '';
  const action = typeof req.body?.action === 'string' ? req.body.action.trim() : 'authorize';
  const walletNumber = typeof req.body?.walletNumber === 'string' ? req.body.walletNumber.trim() : '';
  const otp = typeof req.body?.otp === 'string' ? req.body.otp.trim() : '';
  const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';

  const tx = db
    .prepare('SELECT * FROM transactions WHERE payment_id = ? AND user_id = ? AND is_simulated = 1')
    .get(paymentID, req.user!.id) as unknown as TransactionRecord | undefined;

  if (!tx) {
    res.status(404).json({ error: 'Sandbox payment session not found.' });
    return;
  }

  if (!['initiated', 'pending'].includes(tx.status)) {
    res.status(409).json({ error: `Payment is already in status "${tx.status}".` });
    return;
  }

  const now = new Date().toISOString();
  if (action === 'cancel') {
    db.prepare(
      `UPDATE transactions SET status = 'cancelled', bkash_status_message = 'Cancelled in sandbox checkout', failure_reason = 'User cancelled payment.', updated_at = ? WHERE id = ?`
    ).run(now, tx.id);
    const updated = db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) as unknown as TransactionRecord;
    res.json({ status: 'cancelled', transaction: toPublicTransaction(updated) });
    return;
  }

  if (action === 'fail') {
    db.prepare(
      `UPDATE transactions SET status = 'failed', bkash_status_code = '2029', bkash_status_message = 'Insufficient sandbox balance', failure_reason = 'Simulated gateway failure.', updated_at = ? WHERE id = ?`
    ).run(now, tx.id);
    const updated = db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) as unknown as TransactionRecord;
    res.json({ status: 'failed', transaction: toPublicTransaction(updated) });
    return;
  }

  // Match official bKash Sandbox test credentials documented by bKash
  if (!/^01[3-9]\d{8}$/.test(walletNumber)) {
    res.status(400).json({ error: 'Enter a valid 11-digit Bangladeshi mobile number (e.g. 01770618575).' });
    return;
  }
  if (otp !== '123456') {
    res.status(400).json({ error: 'Invalid sandbox OTP. Official bKash test OTP is 123456.' });
    return;
  }
  if (pin !== '12121') {
    res.status(400).json({ error: 'Invalid sandbox PIN. Official bKash test PIN is 12121.' });
    return;
  }

  db.prepare(
    `UPDATE transactions SET status = 'authorized', customer_msisdn = ?, bkash_status_message = 'Authorized — awaiting Execute Payment verification', updated_at = ? WHERE id = ? AND status IN ('initiated','pending')`
  ).run(walletNumber, now, tx.id);

  const updated = db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) as unknown as TransactionRecord;
  res.json({
    authorized: true,
    paymentID,
    transaction: toPublicTransaction(updated),
  });
});

// Execute Payment & verify server-side
app.post('/api/payments/bkash/execute', requireAuth, paymentLimiter, async (req: AuthenticatedRequest, res) => {
  const paymentID = typeof req.body?.paymentID === 'string' ? req.body.paymentID.trim() : '';
  if (!paymentID) {
    res.status(400).json({ error: 'paymentID is required.' });
    return;
  }

  const tx = db
    .prepare('SELECT * FROM transactions WHERE payment_id = ? AND user_id = ?')
    .get(paymentID, req.user!.id) as unknown as TransactionRecord | undefined;

  if (!tx) {
    res.status(404).json({ error: 'Payment session not found for this account.' });
    return;
  }

  if (tx.status === 'completed') {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as UserRecord;
    res.json({
      outcome: 'already_completed',
      message: 'Payment was already verified and credited to your wallet.',
      transaction: toPublicTransaction(tx),
      user: toPublicUser(user),
    });
    return;
  }

  // Simulated sandbox payment execution
  if (tx.is_simulated === 1) {
    const cfg = getBkashConfig();
    if (!cfg.sandboxPreviewAvailable) {
      res.status(403).json({ error: 'Sandbox preview execution is disabled in this environment.' });
      return;
    }
    if (tx.status !== 'authorized') {
      res.status(400).json({ error: 'Payment must be authorized before Execute Payment can verify and credit it.' });
      return;
    }

    const trxId = generateSandboxTrxId();
    const creditResult = completeTransactionAndCreditWallet({
      transactionId: tx.id,
      trxId,
      returnedAmountPaisa: tx.amount_paisa,
      returnedCurrency: tx.currency,
      returnedInvoiceNumber: tx.merchant_invoice_number,
      bkashStatusCode: '0000',
      bkashStatusMessage: 'Successful (Sandbox Test)',
      customerMsisdn: tx.customer_msisdn,
      rawVerifyJson: JSON.stringify({
        statusCode: '0000',
        statusMessage: 'Successful',
        paymentID: tx.payment_id,
        trxID: trxId,
        transactionStatus: 'Completed',
        amount: formatPaisaToBdtString(tx.amount_paisa),
        currency: 'BDT',
        merchantInvoiceNumber: tx.merchant_invoice_number,
        sandboxSimulated: true,
      }),
      actorUserId: req.user!.id,
      source: 'sandbox_execute',
    });

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as UserRecord;
    const updatedTx =
      creditResult.transaction ||
      (db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) as unknown as TransactionRecord);

    if (creditResult.outcome === 'duplicate_trx_id') {
      res.status(409).json({
        error: creditResult.message,
        outcome: creditResult.outcome,
        transaction: toPublicTransaction(updatedTx),
      });
      return;
    }

    res.json({
      outcome: creditResult.outcome,
      message: creditResult.message,
      transaction: toPublicTransaction(updatedTx),
      user: toPublicUser(user),
    });
    return;
  }

  // Real official bKash Tokenized Checkout Execute Payment
  try {
    const result = await verifyAndSettleRealBkashPayment({
      tx,
      trigger: 'execute',
      actorUserId: req.user!.id,
    });
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as UserRecord;
    const httpStatus =
      result.outcome === 'credited' || result.outcome === 'already_completed' || result.outcome === 'pending'
        ? 200
        : result.outcome === 'duplicate_trx_id'
          ? 409
          : 400;

    res.status(httpStatus).json({
      outcome: result.outcome,
      message: result.message,
      transaction: toPublicTransaction(result.transaction),
      user: toPublicUser(user),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to verify payment with bKash.';
    res.status(502).json({ error: message });
  }
});

// Query Payment status from backend
app.post('/api/payments/bkash/query', requireAuth, paymentLimiter, async (req: AuthenticatedRequest, res) => {
  const paymentID = typeof req.body?.paymentID === 'string' ? req.body.paymentID.trim() : '';
  if (!paymentID) {
    res.status(400).json({ error: 'paymentID is required.' });
    return;
  }

  const tx = db
    .prepare('SELECT * FROM transactions WHERE payment_id = ? AND user_id = ?')
    .get(paymentID, req.user!.id) as unknown as TransactionRecord | undefined;

  if (!tx) {
    res.status(404).json({ error: 'Transaction not found.' });
    return;
  }

  if (tx.status === 'completed' || tx.is_simulated === 1) {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as UserRecord;
    res.json({
      outcome: tx.status,
      message: tx.is_simulated === 1 ? 'Sandbox payment status loaded from server ledger.' : 'Payment already verified.',
      transaction: toPublicTransaction(tx),
      user: toPublicUser(user),
    });
    return;
  }

  try {
    const result = await verifyAndSettleRealBkashPayment({
      tx,
      trigger: 'query',
      actorUserId: req.user!.id,
    });
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as UserRecord;
    res.json({
      outcome: result.outcome,
      message: result.message,
      transaction: toPublicTransaction(result.transaction),
      user: toPublicUser(user),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Query Payment request failed.';
    res.status(502).json({ error: message });
  }
});

// Official bKash redirect callback target — NEVER trusts URL query status alone!
app.get('/api/payments/bkash/callback', async (req, res) => {
  const paymentID = typeof req.query.paymentID === 'string' ? req.query.paymentID.trim() : '';
  const statusParam = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';

  if (!paymentID) {
    res.redirect('/?paymentResult=failed');
    return;
  }

  const tx = db
    .prepare('SELECT * FROM transactions WHERE payment_id = ? AND is_simulated = 0')
    .get(paymentID) as unknown as TransactionRecord | undefined;

  if (!tx) {
    res.redirect('/?paymentResult=failed');
    return;
  }

  const invoiceParam = encodeURIComponent(tx.merchant_invoice_number);

  if (tx.status === 'completed') {
    res.redirect(`/?paymentResult=completed&invoice=${invoiceParam}`);
    return;
  }

  if (statusParam === 'cancel') {
    db.prepare(
      `UPDATE transactions SET status = 'cancelled', bkash_status_message = 'Customer cancelled at bKash checkout', failure_reason = 'Cancelled by customer.', updated_at = ? WHERE id = ? AND status IN ('initiated','pending')`
    ).run(new Date().toISOString(), tx.id);
    res.redirect(`/?paymentResult=cancelled&invoice=${invoiceParam}`);
    return;
  }

  if (statusParam === 'failure') {
    db.prepare(
      `UPDATE transactions SET status = 'failed', bkash_status_message = 'Payment failed at bKash checkout', failure_reason = 'Gateway reported failure.', updated_at = ? WHERE id = ? AND status IN ('initiated','pending')`
    ).run(new Date().toISOString(), tx.id);
    res.redirect(`/?paymentResult=failed&invoice=${invoiceParam}`);
    return;
  }

  try {
    const result = await verifyAndSettleRealBkashPayment({
      tx,
      trigger: 'callback',
      actorUserId: tx.user_id,
    });
    const mapped =
      result.outcome === 'credited' || result.outcome === 'already_completed'
        ? 'completed'
        : result.outcome === 'mismatch_review'
          ? 'review'
          : result.outcome === 'pending'
            ? 'pending'
            : result.outcome === 'cancelled'
              ? 'cancelled'
              : 'failed';
    res.redirect(`/?paymentResult=${mapped}&invoice=${invoiceParam}`);
  } catch {
    res.redirect(`/?paymentResult=pending&invoice=${invoiceParam}`);
  }
});

// =============================================================================
// Admin Payment Management Routes
// =============================================================================
app.get('/api/admin/overview', requireAdmin, (_req, res) => {
  const txStats = db
    .prepare(
      `
      SELECT
        COUNT(*) AS total_count,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN amount_paisa ELSE 0 END), 0) AS completed_volume_paisa,
        COALESCE(SUM(CASE WHEN status = 'refunded' THEN amount_paisa ELSE 0 END), 0) AS refunded_volume_paisa,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed_count,
        COALESCE(SUM(CASE WHEN status IN ('initiated', 'pending', 'authorized') THEN 1 ELSE 0 END), 0) AS pending_count,
        COALESCE(SUM(CASE WHEN status = 'manual_review' THEN 1 ELSE 0 END), 0) AS review_count,
        COALESCE(SUM(CASE WHEN status IN ('failed', 'cancelled') THEN 1 ELSE 0 END), 0) AS failed_count
      FROM transactions
    `
    )
    .get() as unknown as {
    total_count: number;
    completed_volume_paisa: number;
    refunded_volume_paisa: number;
    completed_count: number;
    pending_count: number;
    review_count: number;
    failed_count: number;
  };

  const userStats = db
    .prepare(
      `
      SELECT COUNT(*) AS user_count, COALESCE(SUM(balance_paisa), 0) AS total_wallet_liability_paisa
      FROM users WHERE role = 'user'
    `
    )
    .get() as unknown as { user_count: number; total_wallet_liability_paisa: number };

  res.json({
    totalTransactions: txStats.total_count,
    completedVolumeBdt: formatPaisaToBdtString(txStats.completed_volume_paisa),
    refundedVolumeBdt: formatPaisaToBdtString(txStats.refunded_volume_paisa),
    completedCount: txStats.completed_count,
    pendingCount: txStats.pending_count,
    reviewCount: txStats.review_count,
    failedCount: txStats.failed_count,
    userCount: userStats.user_count,
    totalWalletLiabilityBdt: formatPaisaToBdtString(userStats.total_wallet_liability_paisa),
  });
});

app.get('/api/admin/transactions', requireAdmin, (req, res) => {
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';
  const modeFilter = typeof req.query.mode === 'string' ? req.query.mode.trim().toLowerCase() : 'all';
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const limitRaw = Number(req.query.limit) || 150;
  const limit = Math.min(Math.max(limitRaw, 1), 300);

  const conditions: string[] = ['1=1'];
  const params: Array<string | number> = [];

  const allowedStatuses = new Set([
    'initiated',
    'pending',
    'authorized',
    'completed',
    'failed',
    'cancelled',
    'refunded',
    'manual_review',
  ]);
  if (statusFilter !== 'all' && allowedStatuses.has(statusFilter)) {
    conditions.push('t.status = ?');
    params.push(statusFilter);
  }
  if (modeFilter === 'sandbox' || modeFilter === 'production') {
    conditions.push('t.mode = ?');
    params.push(modeFilter);
  }
  if (search) {
    conditions.push(
      '(t.merchant_invoice_number LIKE ? OR t.payment_id LIKE ? OR t.trx_id LIKE ? OR u.email LIKE ? OR u.name LIKE ?)'
    );
    const like = `%${search}%`;
    params.push(like, like, like, like, like);
  }

  params.push(limit);
  const rows = db
    .prepare(
      `
      SELECT t.*, u.name AS user_name, u.email AS user_email
      FROM transactions t
      JOIN users u ON u.id = t.user_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY t.created_at DESC
      LIMIT ?
    `
    )
    .all(...params) as unknown as Array<TransactionRecord & { user_name: string; user_email: string }>;

  res.json({
    transactions: rows.map(toPublicTransaction),
  });
});

app.post('/api/admin/transactions/:id/verify', requireAdmin, async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id || '');
  const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as unknown as TransactionRecord | undefined;
  if (!tx) {
    res.status(404).json({ error: 'Transaction not found.' });
    return;
  }

  if (tx.status === 'completed') {
    res.json({ outcome: 'already_completed', message: 'Transaction is already verified.', transaction: toPublicTransaction(tx) });
    return;
  }

  if (tx.is_simulated === 1) {
    if (tx.status !== 'authorized') {
      res.status(400).json({ error: 'Simulated sandbox payment has not been authorized yet.' });
      return;
    }
    const trxId = generateSandboxTrxId();
    const credit = completeTransactionAndCreditWallet({
      transactionId: tx.id,
      trxId,
      returnedAmountPaisa: tx.amount_paisa,
      returnedCurrency: tx.currency,
      returnedInvoiceNumber: tx.merchant_invoice_number,
      bkashStatusCode: '0000',
      bkashStatusMessage: 'Admin verified (Sandbox Test)',
      customerMsisdn: tx.customer_msisdn,
      rawVerifyJson: JSON.stringify({ verifiedByAdmin: req.user!.id, sandboxSimulated: true, trxID: trxId }),
      actorUserId: req.user!.id,
      source: 'admin_verify_sandbox',
    });
    const latest =
      credit.transaction ||
      (db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) as unknown as TransactionRecord);
    res.json({
      outcome: credit.outcome,
      message: credit.message,
      transaction: toPublicTransaction(latest),
    });
    return;
  }

  try {
    const result = await verifyAndSettleRealBkashPayment({
      tx,
      trigger: 'query',
      actorUserId: req.user!.id,
    });
    res.json({
      outcome: result.outcome,
      message: result.message,
      transaction: toPublicTransaction(result.transaction),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to query bKash API.';
    res.status(502).json({ error: message });
  }
});

app.post('/api/admin/transactions/:id/resolve', requireAdmin, (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id || '');
  const decision = typeof req.body?.decision === 'string' ? req.body.decision.trim() : '';
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 240) : '';

  if (decision !== 'reject' && decision !== 'mark_failed') {
    res.status(400).json({ error: 'Only explicit rejection/mark_failed is allowed without a fresh verified bKash amount match.' });
    return;
  }

  const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as unknown as TransactionRecord | undefined;
  if (!tx) {
    res.status(404).json({ error: 'Transaction not found.' });
    return;
  }
  if (!['manual_review', 'initiated', 'pending', 'authorized'].includes(tx.status)) {
    res.status(409).json({ error: `Cannot reject transaction with status "${tx.status}".` });
    return;
  }

  const reason = note || 'Rejected by administrator during manual review.';
  db.prepare(
    `UPDATE transactions SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?`
  ).run(reason, new Date().toISOString(), tx.id);

  recordAuditLog({
    actorUserId: req.user!.id,
    action: 'payment.admin_rejected',
    targetType: 'transaction',
    targetId: tx.id,
    details: { reason },
  });

  const updated = db.prepare('SELECT * FROM transactions WHERE id = ?').get(tx.id) as unknown as TransactionRecord;
  res.json({ message: 'Transaction marked as failed.', transaction: toPublicTransaction(updated) });
});

app.post('/api/admin/transactions/:id/refund', requireAdmin, async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id || '');
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
  if (reason.length < 3) {
    res.status(400).json({ error: 'Please enter a brief refund reason (at least 3 characters).' });
    return;
  }

  const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as unknown as TransactionRecord | undefined;
  if (!tx) {
    res.status(404).json({ error: 'Transaction not found.' });
    return;
  }
  if (tx.status !== 'completed') {
    res.status(409).json({ error: 'Only completed transactions can be refunded.' });
    return;
  }

  let refundCode: string | null = '0000';
  let refundMessage = 'Refund processed (Sandbox Test)';

  if (tx.is_simulated === 0) {
    if (!tx.payment_id || !tx.trx_id) {
      res.status(400).json({ error: 'Transaction is missing paymentID or trxID required by bKash Refund API.' });
      return;
    }
    try {
      const apiRes = await refundBkashPayment({
        paymentID: tx.payment_id,
        trxID: tx.trx_id,
        amountBdt: formatPaisaToBdtString(tx.amount_paisa),
        reason,
        sku: tx.merchant_invoice_number,
      });
      if (apiRes.statusCode !== '0000') {
        res.status(502).json({ error: apiRes.statusMessage || 'bKash Refund API declined the refund.' });
        return;
      }
      refundCode = apiRes.statusCode;
      refundMessage = apiRes.statusMessage || 'Refunded via bKash API';
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to reach bKash Refund API.';
      res.status(502).json({ error: message });
      return;
    }
  }

  const refundResult = refundTransactionAndDebitWallet({
    transactionId: tx.id,
    adminUserId: req.user!.id,
    reason,
    bkashRefundCode: refundCode,
    bkashRefundMessage: refundMessage,
  });

  if (refundResult.outcome !== 'refunded') {
    res.status(409).json({ error: refundResult.message });
    return;
  }

  res.json({
    message: refundResult.message,
    transaction: toPublicTransaction(refundResult.transaction!),
  });
});

app.get('/api/admin/users', requireAdmin, (_req, res) => {
  const rows = db
    .prepare(
      `
      SELECT
        u.id, u.name, u.email, u.role, u.balance_paisa, u.created_at,
        COALESCE(SUM(CASE WHEN t.status = 'completed' THEN t.amount_paisa ELSE 0 END), 0) AS deposited_paisa,
        COALESCE(SUM(CASE WHEN t.status = 'completed' THEN 1 ELSE 0 END), 0) AS completed_tx_count
      FROM users u
      LEFT JOIN transactions t ON t.user_id = u.id
      GROUP BY u.id
      ORDER BY u.created_at DESC
      LIMIT 200
    `
    )
    .all() as unknown as Array<
    UserRecord & { deposited_paisa: number; completed_tx_count: number }
  >;

  res.json({
    users: rows.map((r) => ({
      ...toPublicUser(r),
      totalDepositedBdt: formatPaisaToBdtString(r.deposited_paisa),
      completedTxCount: r.completed_tx_count,
    })),
  });
});

app.get('/api/admin/audit-logs', requireAdmin, (_req, res) => {
  const rows = db
    .prepare(
      `
      SELECT a.id, a.action, a.target_type, a.target_id, a.details_json, a.created_at, u.email AS actor_email
      FROM audit_logs a
      LEFT JOIN users u ON u.id = a.actor_user_id
      ORDER BY a.created_at DESC
      LIMIT 100
    `
    )
    .all() as unknown as Array<{
    id: string;
    action: string;
    target_type: string;
    target_id: string | null;
    details_json: string | null;
    created_at: string;
    actor_email: string | null;
  }>;

  res.json({
    logs: rows.map((r) => ({
      id: r.id,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      actorEmail: r.actor_email || 'system',
      details: r.details_json ? JSON.parse(r.details_json) : null,
      createdAt: r.created_at,
    })),
  });
});

app.get('/api/admin/gateway-status', requireAdmin, (req, res) => {
  const cfg = getBkashConfig();
  res.json({
    mode: cfg.mode,
    baseUrl: cfg.baseUrl,
    credentialsConfigured: cfg.credentialsConfigured,
    sandboxPreviewAvailable: cfg.sandboxPreviewAvailable,
    envFlags: {
      BKASH_APP_KEY: cfg.hasAppKey,
      BKASH_APP_SECRET: cfg.hasAppSecret,
      BKASH_USERNAME: cfg.hasUsername,
      BKASH_PASSWORD: cfg.hasPassword,
      ADMIN_PASSWORD: Boolean(process.env.ADMIN_PASSWORD?.trim()),
    },
    callbackURL: `${getSafeBaseAppUrl(req)}/api/payments/bkash/callback`,
  });
});

app.get('/api/admin/transactions/export', requireAdmin, (req, res) => {
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';
  const allowedStatuses = new Set([
    'initiated',
    'pending',
    'authorized',
    'completed',
    'failed',
    'cancelled',
    'refunded',
    'manual_review',
  ]);
  const where = statusFilter !== 'all' && allowedStatuses.has(statusFilter) ? 'WHERE t.status = ?' : '';
  const params = where ? [statusFilter] : [];

  const rows = db
    .prepare(
      `
      SELECT t.*, u.name AS user_name, u.email AS user_email
      FROM transactions t
      JOIN users u ON u.id = t.user_id
      ${where}
      ORDER BY t.created_at DESC
      LIMIT 1000
    `
    )
    .all(...params) as unknown as Array<TransactionRecord & { user_name: string; user_email: string }>;

  const header = [
    'Invoice',
    'User Email',
    'User Name',
    'Provider',
    'Mode',
    'Simulated',
    'Amount (BDT)',
    'Currency',
    'Status',
    'Payment ID',
    'TrxID',
    'Created At',
    'Verified At',
  ].join(',');

  const lines = rows.map((r) =>
    [
      r.merchant_invoice_number,
      r.user_email,
      r.user_name,
      r.provider,
      r.mode,
      r.is_simulated === 1 ? 'Yes' : 'No',
      formatPaisaToBdtString(r.amount_paisa),
      r.currency,
      r.status,
      r.payment_id || '',
      r.trx_id || '',
      r.created_at,
      r.verified_at || '',
    ]
      .map(sanitizeCsvCell)
      .join(',')
  );

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="bkash-transactions.csv"');
  res.send([header, ...lines].join('\n'));
});

// JSON 404 for unknown API paths
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Mount Vite in development or static dist/ in production
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    const cfg = getBkashConfig();
    console.log(
      `TakaVault server listening on http://localhost:${PORT} (bKash mode: ${cfg.mode}, API credentials: ${
        cfg.credentialsConfigured ? 'configured' : 'awaiting env vars'
      })`
    );
  });
}

startServer().catch((err) => {
  console.error('Server startup failed:', err);
  process.exit(1);
});
