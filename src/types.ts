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

export interface PublicConfig {
  bkashMode: PaymentMode;
  credentialsConfigured: boolean;
  sandboxPreviewAvailable: boolean;
  minDepositBdt: number;
  maxDepositBdt: number;
  currency: string;
  needsAdminSetup: boolean;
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

export interface WalletSummary {
  user: PublicUser;
  totalDepositedPaisa: number;
  totalDepositedBdt: string;
  totalRefundedPaisa: number;
  totalRefundedBdt: string;
  completedCount: number;
  pendingCount: number;
  recentTransactions: PublicTransaction[];
}

export interface AdminOverview {
  totalTransactions: number;
  completedVolumeBdt: string;
  refundedVolumeBdt: string;
  completedCount: number;
  pendingCount: number;
  reviewCount: number;
  failedCount: number;
  userCount: number;
  totalWalletLiabilityBdt: string;
}

export interface AdminUserRow extends PublicUser {
  totalDepositedBdt: string;
  completedTxCount: number;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  actorEmail: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface GatewayStatus {
  mode: PaymentMode;
  baseUrl: string;
  credentialsConfigured: boolean;
  sandboxPreviewAvailable: boolean;
  envFlags: {
    BKASH_APP_KEY: boolean;
    BKASH_APP_SECRET: boolean;
    BKASH_USERNAME: boolean;
    BKASH_PASSWORD: boolean;
    ADMIN_PASSWORD: boolean;
  };
  callbackURL: string;
}

export interface CreatePaymentResponse {
  mode: PaymentMode;
  isSimulated: boolean;
  paymentID: string;
  bkashURL?: string;
  merchantInvoiceNumber: string;
  amountBdt: string;
  transaction: PublicTransaction;
}
