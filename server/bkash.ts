import crypto from 'node:crypto';
import type { PaymentMode } from './db.ts';

const OFFICIAL_SANDBOX_BASE = 'https://tokenized.sandbox.bka.sh/v1.2.0-beta';
const OFFICIAL_PRODUCTION_BASE = 'https://tokenized.pay.bka.sh/v1.2.0-beta';

const ALLOWED_BKASH_HOSTS = new Set([
  'tokenized.sandbox.bka.sh',
  'tokenized.pay.bka.sh',
  'checkout.sandbox.bka.sh',
  'checkout.pay.bka.sh',
]);

export interface BkashRuntimeConfig {
  mode: PaymentMode;
  baseUrl: string;
  hasAppKey: boolean;
  hasAppSecret: boolean;
  hasUsername: boolean;
  hasPassword: boolean;
  credentialsConfigured: boolean;
  sandboxPreviewAvailable: boolean;
}

interface TokenCache {
  idToken: string;
  refreshToken: string;
  expiresAtMs: number;
  mode: PaymentMode;
  baseUrl: string;
}

let cachedToken: TokenCache | null = null;

function resolveBaseUrl(mode: PaymentMode): string {
  const custom = process.env.BKASH_BASE_URL?.trim();
  if (custom) {
    try {
      const parsed = new URL(custom);
      if (parsed.protocol === 'https:' && ALLOWED_BKASH_HOSTS.has(parsed.hostname)) {
        return custom.replace(/\/+$/, '');
      }
    } catch {
      // Ignore invalid override and use official default
    }
  }
  return mode === 'production' ? OFFICIAL_PRODUCTION_BASE : OFFICIAL_SANDBOX_BASE;
}

export function getBkashConfig(): BkashRuntimeConfig {
  const rawMode = (process.env.BKASH_MODE || 'sandbox').trim().toLowerCase();
  const mode: PaymentMode = rawMode === 'production' || rawMode === 'live' ? 'production' : 'sandbox';
  const baseUrl = resolveBaseUrl(mode);

  const hasAppKey = Boolean(process.env.BKASH_APP_KEY?.trim());
  const hasAppSecret = Boolean(process.env.BKASH_APP_SECRET?.trim());
  const hasUsername = Boolean(process.env.BKASH_USERNAME?.trim());
  const hasPassword = Boolean(process.env.BKASH_PASSWORD?.trim());
  const credentialsConfigured = hasAppKey && hasAppSecret && hasUsername && hasPassword;

  // Interactive sandbox test checkout is strictly restricted to non-production when keys are absent
  const sandboxPreviewAvailable = mode === 'sandbox' && !credentialsConfigured;

  return {
    mode,
    baseUrl,
    hasAppKey,
    hasAppSecret,
    hasUsername,
    hasPassword,
    credentialsConfigured,
    sandboxPreviewAvailable,
  };
}

function requireCredentials() {
  const cfg = getBkashConfig();
  const appKey = process.env.BKASH_APP_KEY?.trim() || '';
  const appSecret = process.env.BKASH_APP_SECRET?.trim() || '';
  const username = process.env.BKASH_USERNAME?.trim() || '';
  const password = process.env.BKASH_PASSWORD?.trim() || '';

  if (!appKey || !appSecret || !username || !password) {
    throw new Error(
      'bKash API credentials are not configured in backend environment variables (BKASH_APP_KEY, BKASH_APP_SECRET, BKASH_USERNAME, BKASH_PASSWORD).'
    );
  }
  return { ...cfg, appKey, appSecret, username, password };
}

async function fetchBkashJson<T>(url: string, options: RequestInit): Promise<{ ok: boolean; status: number; data: T }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: T;
    try {
      parsed = JSON.parse(text) as T;
    } catch {
      parsed = { statusCode: String(response.status), statusMessage: text.slice(0, 200) } as T;
    }
    return { ok: response.ok, status: response.status, data: parsed };
  } finally {
    clearTimeout(timeout);
  }
}

export interface BkashGrantTokenResponse {
  statusCode?: string;
  statusMessage?: string;
  id_token?: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
}

/**
 * Official bKash Grant Token API:
 * POST {baseUrl}/tokenized/checkout/token/grant
 */
export async function grantToken(forceFresh = false): Promise<string> {
  const creds = requireCredentials();
  const now = Date.now();

  if (
    !forceFresh &&
    cachedToken &&
    cachedToken.mode === creds.mode &&
    cachedToken.baseUrl === creds.baseUrl &&
    cachedToken.expiresAtMs > now + 60_000
  ) {
    return cachedToken.idToken;
  }

  // Attempt Refresh Token first if we have a cached refresh token for the same environment
  if (
    !forceFresh &&
    cachedToken &&
    cachedToken.refreshToken &&
    cachedToken.mode === creds.mode &&
    cachedToken.baseUrl === creds.baseUrl
  ) {
    try {
      const refreshed = await refreshToken(cachedToken.refreshToken);
      if (refreshed) return refreshed;
    } catch {
      // Fall through to fresh Grant Token
    }
  }

  const endpoint = `${creds.baseUrl}/tokenized/checkout/token/grant`;
  const result = await fetchBkashJson<BkashGrantTokenResponse>(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      username: creds.username,
      password: creds.password,
    },
    body: JSON.stringify({
      app_key: creds.appKey,
      app_secret: creds.appSecret,
    }),
  });

  if (!result.ok || !result.data.id_token) {
    throw new Error(
      result.data.statusMessage || `bKash Grant Token failed (HTTP ${result.status}).`
    );
  }

  const expiresInSec = Number(result.data.expires_in) || 3600;
  cachedToken = {
    idToken: result.data.id_token,
    refreshToken: result.data.refresh_token || '',
    expiresAtMs: now + Math.max(expiresInSec - 300, 60) * 1000,
    mode: creds.mode,
    baseUrl: creds.baseUrl,
  };
  return cachedToken.idToken;
}

/**
 * Official bKash Refresh Token API:
 * POST {baseUrl}/tokenized/checkout/token/refresh
 */
export async function refreshToken(existingRefreshToken: string): Promise<string | null> {
  const creds = requireCredentials();
  const endpoint = `${creds.baseUrl}/tokenized/checkout/token/refresh`;
  const result = await fetchBkashJson<BkashGrantTokenResponse>(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      username: creds.username,
      password: creds.password,
    },
    body: JSON.stringify({
      app_key: creds.appKey,
      app_secret: creds.appSecret,
      refresh_token: existingRefreshToken,
    }),
  });

  if (!result.ok || !result.data.id_token) {
    return null;
  }

  const expiresInSec = Number(result.data.expires_in) || 3600;
  cachedToken = {
    idToken: result.data.id_token,
    refreshToken: result.data.refresh_token || existingRefreshToken,
    expiresAtMs: Date.now() + Math.max(expiresInSec - 300, 60) * 1000,
    mode: creds.mode,
    baseUrl: creds.baseUrl,
  };
  return cachedToken.idToken;
}

export interface BkashCreatePaymentResponse {
  statusCode?: string;
  statusMessage?: string;
  paymentID?: string;
  bkashURL?: string;
  callbackURL?: string;
  successCallbackURL?: string;
  failureCallbackURL?: string;
  cancelledCallbackURL?: string;
  amount?: string;
  intent?: string;
  currency?: string;
  paymentCreateTime?: string;
  transactionStatus?: string;
  merchantInvoiceNumber?: string;
}

/**
 * Official bKash Create Payment API:
 * POST {baseUrl}/tokenized/checkout/create
 */
export async function createBkashPayment(params: {
  amountBdt: string;
  merchantInvoiceNumber: string;
  payerReference: string;
  callbackURL: string;
}): Promise<BkashCreatePaymentResponse> {
  const creds = requireCredentials();
  let token = await grantToken();
  const endpoint = `${creds.baseUrl}/tokenized/checkout/create`;

  const body = JSON.stringify({
    mode: '0011',
    payerReference: params.payerReference,
    callbackURL: params.callbackURL,
    amount: params.amountBdt,
    currency: 'BDT',
    intent: 'sale',
    merchantInvoiceNumber: params.merchantInvoiceNumber,
  });

  let result = await fetchBkashJson<BkashCreatePaymentResponse>(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: token,
      'X-APP-Key': creds.appKey,
    },
    body,
  });

  // Retry once on expired token (HTTP 401)
  if (result.status === 401) {
    token = await grantToken(true);
    result = await fetchBkashJson<BkashCreatePaymentResponse>(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: token,
        'X-APP-Key': creds.appKey,
      },
      body,
    });
  }

  return result.data;
}

export interface BkashPaymentStatusResponse {
  statusCode?: string;
  statusMessage?: string;
  paymentID?: string;
  trxID?: string;
  transactionStatus?: string;
  amount?: string;
  currency?: string;
  intent?: string;
  paymentExecuteTime?: string;
  merchantInvoiceNumber?: string;
  payerReference?: string;
  customerMsisdn?: string;
  verificationStatus?: string;
}

/**
 * Official bKash Execute Payment API:
 * POST {baseUrl}/tokenized/checkout/execute
 */
export async function executeBkashPayment(paymentID: string): Promise<BkashPaymentStatusResponse> {
  const creds = requireCredentials();
  let token = await grantToken();
  const endpoint = `${creds.baseUrl}/tokenized/checkout/execute`;
  const body = JSON.stringify({ paymentID });

  let result = await fetchBkashJson<BkashPaymentStatusResponse>(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: token,
      'X-APP-Key': creds.appKey,
    },
    body,
  });

  if (result.status === 401) {
    token = await grantToken(true);
    result = await fetchBkashJson<BkashPaymentStatusResponse>(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: token,
        'X-APP-Key': creds.appKey,
      },
      body,
    });
  }

  return result.data;
}

/**
 * Official bKash Query Payment API:
 * POST {baseUrl}/tokenized/checkout/payment/query
 */
export async function queryBkashPayment(paymentID: string): Promise<BkashPaymentStatusResponse> {
  const creds = requireCredentials();
  let token = await grantToken();
  const endpoint = `${creds.baseUrl}/tokenized/checkout/payment/query`;
  const body = JSON.stringify({ paymentID });

  let result = await fetchBkashJson<BkashPaymentStatusResponse>(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: token,
      'X-APP-Key': creds.appKey,
    },
    body,
  });

  if (result.status === 401) {
    token = await grantToken(true);
    result = await fetchBkashJson<BkashPaymentStatusResponse>(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: token,
        'X-APP-Key': creds.appKey,
      },
      body,
    });
  }

  return result.data;
}

export interface BkashRefundResponse {
  statusCode?: string;
  statusMessage?: string;
  completedTime?: string;
  originalTrxID?: string;
  refundTrxID?: string;
  transactionStatus?: string;
  amount?: string;
  currency?: string;
}

/**
 * Official bKash Refund Payment API:
 * POST {baseUrl}/tokenized/checkout/payment/refund
 */
export async function refundBkashPayment(params: {
  paymentID: string;
  trxID: string;
  amountBdt: string;
  reason: string;
  sku: string;
}): Promise<BkashRefundResponse> {
  const creds = requireCredentials();
  let token = await grantToken();
  const endpoint = `${creds.baseUrl}/tokenized/checkout/payment/refund`;

  const body = JSON.stringify({
    paymentID: params.paymentID,
    amount: params.amountBdt,
    trxID: params.trxID,
    sku: params.sku,
    reason: params.reason.slice(0, 200),
  });

  let result = await fetchBkashJson<BkashRefundResponse>(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: token,
      'X-APP-Key': creds.appKey,
    },
    body,
  });

  if (result.status === 401) {
    token = await grantToken(true);
    result = await fetchBkashJson<BkashRefundResponse>(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: token,
        'X-APP-Key': creds.appKey,
      },
      body,
    });
  }

  return result.data;
}

export function generateSandboxPaymentId(): string {
  return `TR0011${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

export function generateSandboxTrxId(): string {
  return `SBX${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}
