export type CheckoutInput = {
  email: string;
  amountMinor: number;
  currency: string;
  reference: string;
  callbackUrl: string;
  paymentIntentId: string;
};

export type ProviderTransaction = {
  status: string;
  amountMinor: number;
  currency: string;
  transactionId: number;
  reference: string;
  customerEmail?: string;
};

export interface PaymentProvider {
  initializeCheckout(
    input: CheckoutInput,
  ): Promise<{ authorizationUrl: string }>;
  verifyTransaction(reference: string): Promise<ProviderTransaction>;
  verifyWebhook(
    rawBody: Buffer,
    legacySignature: string | undefined,
    timestampedSignature: string | undefined,
  ): boolean;
}
