import 'server-only';
import { cookies } from 'next/headers';

export type Membership = {
  businessId: string;
  role: 'owner' | 'editor' | 'agent';
};
export type Identity = { accountId: string; memberships: Membership[] };
export type CommercialAccount = {
  enrollment: {
    id: string;
    package_key: string;
    package_version: number;
    package_name: string;
    agreed_price: string;
    currency: string;
    pilot_days: number;
    channels: string[];
    allowances: Record<string, number>;
    per_request_ai_tokens: number;
    support_coverage: Record<string, unknown>;
    agreement_version: string;
    status: string;
    accepted_at: string | null;
    pilot_start_at: string | null;
    pilot_end_at: string | null;
  } | null;
  invoices: Array<{
    id: string;
    invoice_reference: string;
    currency: string;
    amount: string;
    paid_amount: string;
    due_at: string;
    status: string;
    description: string;
    created_at: string;
  }>;
  payments: Array<{
    id: string;
    invoice_id: string;
    currency: string;
    amount: string;
    method: string;
    external_reference: string;
    received_at: string;
    status: string;
  }>;
  entitlement_events: Array<{ created_at: string }>;
};
export type MerchantAnalyticsReport = {
  generatedAt: string;
  range: { from: string; to: string; toExclusive: string; timezone: string };
  engagement: {
    inboundConversations: number;
    inboundMessages: number;
    acceptedReplies: number;
    activeConversations: number;
    awaitingResponse: number;
    resolvedEvents: number;
    reopenedEvents: number;
    trend: Array<{ date: string; conversations: number }>;
  };
  responses: {
    aiOnly: number;
    humanOnly: number;
    mixed: number;
    unanswered: number;
    answered: number;
    medianFirstResponseSeconds: number | null;
    medianAiFirstResponseSeconds: number | null;
    medianHumanFirstResponseSeconds: number | null;
  };
  ai: {
    failedGenerations: number;
    insufficientEvidence: number;
    suppressed: number;
    eligible?: number;
    accepted?: number;
    acceptanceRate?: number | null;
  };
  handoffs: {
    recordedEvents: number;
    conversations: number;
    awaitingHuman: number;
    reasons: Array<{ reason: string; count: number }>;
  };
  sales: {
    leadsCreated: number;
    qualifiedLeads: number;
    qualificationRate: number | null;
    cohortWon: number;
    cohortConversionRate: number | null;
    openOpportunities: number;
    won: number;
    lost: number;
    recordedValuesByCurrency: Array<{ currency: string; value: string }>;
    leadTrend: Array<{ date: string; leads: number }>;
    revenueAvailability: string;
  };
  knowledge: {
    occurrences: number;
    topics: number;
    openTopics: number;
    reviewedTopics: number;
    topTopics: Array<{ topic: string; count: number }>;
    publishedImprovements: number;
    failedIndexing: number;
    completedEvaluations: number;
    evaluationCases: number;
    groundedValidCases: number;
  };
  usage: Array<{
    category: string;
    purpose: string;
    consumed: number;
    reserved: number;
    uncertain: number;
  }>;
  team: {
    canView: boolean;
    agents: Array<{
      name: string;
      conversationsHandled: number;
      acceptedReplies: number;
      resolvedConversations: number;
      medianResponseSeconds: number | null;
    }>;
  };
  channels: Array<{
    channel: 'WHATSAPP' | 'WEBSITE';
    inboundConversations: number;
    acceptedAiResponses: number;
    humanResponses: number;
    medianFirstResponseSeconds: number | null;
    leadsCreated: number;
    qualifiedLeads: number;
    recordedConversions: number;
  }>;
  monthlyAllowances: Record<
    string,
    { limit: number | null; quotaCounted: number; remaining: number | null }
  >;
  trendGrouping?: 'daily' | 'weekly';
  availability: Record<string, string>;
};
export type TeamMember = {
  id: string;
  accountId: string;
  name: string | null;
  email: string | null;
  role: 'owner' | 'editor' | 'agent' | 'staff';
  status: 'active' | 'inactive';
  joinedAt: string;
  revokedAt: string | null;
  version: number;
};
export type TeamInvitation = {
  id: string;
  recipient_email: string;
  invited_role: 'editor' | 'agent';
  status: string;
  delivery_status: 'PENDING' | 'QUEUED' | 'FAILED';
  invited_by: string;
  created_at: string;
  expires_at: string;
  resend_count: number;
};
export type TeamAuditEvent = {
  id: string;
  actor_account_id: string | null;
  target_account_id: string | null;
  target_id: string | null;
  event_kind: string;
  previous_value: Record<string, unknown> | null;
  next_value: Record<string, unknown> | null;
  correlation_id: string | null;
  created_at: string;
};
export type OnboardingStep =
  | 'business_profile'
  | 'whatsapp'
  | 'products_faq'
  | 'ai_assistant'
  | 'dashboard';
export type OnboardingProgress = {
  current_step: OnboardingStep;
  completed_steps: string[];
  updated_at: string;
};
export type Business = {
  id: string;
  name: string;
  status: string;
  role: Membership['role'];
  industry: string;
  phone: string;
  timezone: string;
  description: string | null;
  openingHours: string | null;
};
export type WhatsAppStatus = {
  status: 'active' | 'inactive' | 'pending';
  connectionState?:
    'not_connected' | 'connecting' | 'action_required' | 'failed' | 'connected';
  id?: string;
  displayName?: string | null;
  displayPhoneNumber?: string | null;
  phoneNumberId?: string;
  wabaId?: string;
  signupFailure?: string | null;
  signupExpiresAt?: string | null;
  provisioningStage?: string | null;
  signupVersion?: number | null;
};
export type WebsiteWidget = {
  id: string;
  publicId: string;
  name: string;
  enabled: boolean;
  aiEnabled: boolean;
  aiAvailable: boolean;
  configuration: {
    primaryColor: string;
    assistantName: string;
    welcomeMessage: string;
    position: 'bottom-left' | 'bottom-right';
    theme: 'light' | 'dark';
    collectContact: boolean;
    requireContact: boolean;
    privacyNotice: string;
    offlineMessage: string;
    suggestedQuestions: string[];
    logoUrl: string | null;
    businessHours: {
      enabled: boolean;
      daysOfWeek: number[];
      opensAt: string;
      closesAt: string;
    };
  };
  availability: 'OPEN' | 'CLOSED';
  domains: string[];
  connectionStatus: string;
  installScript: string;
};
export type EmbeddedWhatsAppSignup = {
  attemptId: string;
  appId: string;
  configId: string;
  apiVersion: string;
};
export type EmbeddedWhatsAppSignupCompletion = {
  attemptId: string;
  code: string;
  wabaId: string;
  phoneNumberId: string;
  registrationPin: string;
};
export type MerchantPilotStatus = {
  enrollment_id?: string | null;
  connection_id?: string | null;
  consent_version?: string | null;
  status?: 'NOT_ENROLLED' | 'PENDING_REVIEW' | 'ACTIVE' | 'REVOKED';
  automation_status?: 'OFF' | 'PENDING_APPROVAL' | 'READY' | 'ACTIVE';
  activation_ready?: boolean;
  human_takeover_count?: number;
  assistant_ready?: boolean;
  prerequisites?: {
    businessActive: boolean;
    whatsappConnectedAndVerified: boolean;
    publishedKnowledge: boolean;
    assistantConfigured: boolean;
    pilotApproved: boolean;
    approvalMatchesConnection: boolean;
    aiResponsesEnabled: boolean;
    usageQuotaReady: boolean;
  };
};

export type InboxMode = 'AUTO' | 'HUMAN';
export type Conversation = {
  id: string;
  customer_name: string;
  customer_whatsapp_id: string | null;
  channel?: 'WHATSAPP' | 'WEBSITE';
  website_domain?: string | null;
  contact_email?: string | null;
  contact_phone?: string | null;
  last_activity: string;
  preview: string | null;
  status: string | null;
  control_mode: InboxMode;
  control_version: number | string;
  in_flight: number | string;
  handoff_needed?: boolean;
  assigned_to_account_id?: string | null;
  unread_count?: number | string;
};
export type ConversationDetail = Omit<
  Conversation,
  'last_activity' | 'preview'
> & {
  control_changed_at: string;
  channel?: 'WHATSAPP' | 'WEBSITE';
  website_domain?: string | null;
};
export type InboxMessage = {
  id: string;
  direction: 'inbound' | 'outbound' | string;
  content: string;
  status: string;
  provider_message_id: string | null;
  created_at: string;
  authorization_kind: 'AI' | 'HUMAN' | 'SYSTEM' | string | null;
  error_classification: string | null;
};
export type CursorPage<T> = { items: T[]; nextCursor: string | null };
export type InboxControlResult = {
  conversationId: string;
  mode: InboxMode;
  controlVersion: number;
  changedAt: string;
  changed: boolean;
};
export type InboxMember = { account_id: string; role: 'owner' | 'agent' };
export type InboxNote = {
  id: string;
  body: string;
  actor_account_id: string;
  created_at: string;
};
export type QueuedReply = { outboundMessageId: string; status: 'QUEUED' };
export type KnowledgeFaq = {
  id: string;
  status: 'DRAFT' | 'PUBLISHED';
  revision: number;
  published_revision: number | null;
  has_unpublished_changes: boolean;
  question: string;
  answer: string;
  published_at: string | null;
  created_at: string;
  updated_at: string;
};
export type KnowledgeDocument = {
  id: string;
  title: string;
  status: 'PROCESSING' | 'DRAFT' | 'PUBLISHED' | 'FAILED' | 'EXPIRED';
  revision_id: string | null;
  revision_status:
    | 'UPLOADING'
    | 'QUEUED'
    | 'PROCESSING'
    | 'DRAFT'
    | 'PUBLISHED'
    | 'FAILED'
    | 'EXPIRED'
    | null;
  page_count: number | null;
  size_bytes: number | null;
  created_at: string;
  updated_at: string;
};
export type WebsiteKnowledgeSource = {
  id: string;
  display_name: string;
  origin: string;
  verification_method: 'DNS_TXT' | 'FILE';
  status:
    | 'PENDING_VERIFICATION'
    | 'VERIFIED'
    | 'AUTHORIZED'
    | 'FAILED'
    | 'REVOKED'
    | 'ARCHIVED';
  verified_at: string | null;
  authorized_at: string | null;
  authorization_version: number;
  last_crawl_at: string | null;
  last_successful_refresh_at: string | null;
  page_count: number;
  published_count: number;
  created_at: string;
};
export type WebsiteKnowledgePage = {
  id: string;
  canonical_url: string;
  depth: number;
  selected: boolean;
  status: string;
  title: string;
  content_preview: string | null;
  document_id: string;
  document_status: string;
  revision_id: string | null;
  content_checksum: string | null;
  fetched_at: string | null;
  review_status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | null;
};
export type KnowledgeIndexStatus = {
  generation_id: string;
  status:
    | 'PENDING'
    | 'INDEXING'
    | 'READY'
    | 'ACTIVE'
    | 'FAILED'
    | 'SUPERSEDED'
    | 'ARCHIVED';
  chunk_count: number;
  expected_chunks: number;
  indexed_at: string | null;
  failure_category: string | null;
  semantic_ready: boolean;
  semantic_search_enabled?: boolean;
};
export type KnowledgeUploadIntent = {
  documentId: string;
  revisionId: string;
  title: string;
  uploadUrl: string;
  expiresAt: string;
  headers: Record<string, string>;
};
export type KnowledgeGap = {
  id: string;
  category:
    | 'MISSING_KNOWLEDGE'
    | 'UNSUPPORTED_REQUEST'
    | 'CLARIFICATION_FAILURE'
    | 'STALE_KNOWLEDGE';
  topic_label: string;
  normalized_topic: string;
  status: 'OPEN' | 'REVIEWED' | 'DISMISSED';
  occurrence_count: number;
  first_seen_at: string;
  last_seen_at: string;
  last_reason_code: string;
  sample_question: string | null;
};
export type KnowledgeGapList = { items: KnowledgeGap[]; limit: number };
export type LearningSuggestion = {
  id: string;
  gap_cluster_id: string;
  status: string;
  origin: string;
  version: number;
  proposed_question: string;
  proposed_answer: string;
  approved_faq_id: string | null;
  approved_revision_id: string | null;
  generation_id: string | null;
  evaluation_status: string;
  created_at: string;
  updated_at: string;
};
export type MerchantProduct = {
  id: string;
  status: 'DRAFT' | 'PUBLISHED';
  revision: number;
  published_revision: number | null;
  has_unpublished_changes: boolean;
  name: string;
  description: string;
  sku: string | null;
  price: string | null;
  currency: string;
  availability: 'IN_STOCK' | 'OUT_OF_STOCK' | 'UNKNOWN';
  published_at: string | null;
  created_at: string;
  updated_at: string;
};
export type ProductPage = {
  items: MerchantProduct[];
  limit: number;
  offset: number;
  hasMore: boolean;
};
export type ProductDraft = {
  name: string;
  description: string;
  sku: string | null;
  price: string | null;
  currency: string;
  availability: MerchantProduct['availability'];
};
export type MerchantLead = {
  id: string;
  customer_id: string;
  conversation_id: string;
  customer_name: string;
  customer_whatsapp_id: string | null;
  source: 'WHATSAPP' | 'WEBSITE';
  status: 'NEW' | 'CONTACTED' | 'QUALIFIED' | 'WON' | 'LOST';
  first_contact_at: string;
  last_activity_at: string;
  version: number;
  updated_at: string;
};
export type SalesQualificationField = {
  id: string;
  label: string;
  type:
    'TEXT' | 'NUMBER' | 'SINGLE_SELECT' | 'MULTI_SELECT' | 'BOOLEAN' | 'DATE';
  required: boolean;
  validation: Record<string, unknown>;
  order: number;
  purpose: string;
  consentRequired: boolean;
};
export type SalesPolicy = {
  version: number;
  fields: SalesQualificationField[];
  changed_by: string | null;
  updated_at: string | null;
};
export type LeadQualification = {
  record: null | {
    id: string;
    lead_id: string;
    revision: number;
    policy_version: number;
    field_values: Record<string, unknown>;
    consent_evidence: Record<string, unknown>;
    qualification_status: 'IN_PROGRESS' | 'QUALIFIED';
    qualified_by: string | null;
    qualified_at: string | null;
    created_at: string;
  };
  history: Array<Record<string, unknown>>;
  conversions: Array<{
    id: string;
    outcome: 'WON' | 'LOST';
    reference: string | null;
    conversion_value: string | null;
    currency: string | null;
    conversion_date: string | null;
    loss_reason: string | null;
    converted_by: string;
    created_at: string;
  }>;
};

export type AssistantConfiguration = {
  businessId: string;
  revision: number;
  assistantName: string;
  greeting: string;
  tone: 'PROFESSIONAL' | 'FRIENDLY' | 'CASUAL';
  language: 'ENGLISH' | 'NIGERIAN_PIDGIN';
  responseLength: 'SHORT' | 'BALANCED' | 'DETAILED';
  handoffBehavior: 'OFFER_HUMAN' | 'PRIORITIZE_HUMAN';
  fallbackResponse: string;
  updatedAt: string | null;
};
export type PlaygroundResult = {
  reply: string;
  outcome:
    | 'ANSWERED'
    | 'CLARIFICATION'
    | 'HANDOFF'
    | 'INSUFFICIENT_EVIDENCE'
    | 'PROVIDER_FAILURE';
  sources: {
    id: string;
    revisionId: string;
    type: 'FAQ' | 'PRODUCT' | 'DOCUMENT';
    retrievalMethod: 'LEXICAL' | 'SEMANTIC' | 'HYBRID' | 'EXACT_IDENTIFIER';
    pageNumber?: number;
    title: string;
    excerpt: string;
  }[];
  tokenUsage: { input: number; output: number; kind: 'ACTUAL' | 'ESTIMATED' };
  durationMs: number;
  handoffRecommended: boolean;
  toolExecutions: Array<{
    requestedTool: string;
    validation: string;
    simulatedOutcome: string;
    reason?: string;
    sideEffects?: false;
    [key: string]: unknown;
  }>;
};
export type PlaygroundTurn = {
  role: 'customer' | 'assistant';
  content: string;
};

export type ApiErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'quota_exceeded'
  | 'whatsapp_disconnected'
  | 'service_window_closed'
  | 'control_required'
  | 'rate_limited'
  | 'validation'
  | 'unavailable';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: ApiErrorCode = 'unavailable',
  ) {
    super(message);
  }
}

function backendErrorMessage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const message = (payload as { message?: unknown }).message;
  if (typeof message === 'string') return message;
  if (
    Array.isArray(message) &&
    message.every((item) => typeof item === 'string')
  )
    return message.join(' ');
  return undefined;
}

const backend = () => {
  const raw = process.env.KLEVA_BACKEND_ORIGIN;
  if (!raw) throw new Error('KLEVA_BACKEND_ORIGIN is required.');
  const url = new URL(raw);
  if (
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error(
      'KLEVA_BACKEND_ORIGIN must be an origin without credentials or path.',
    );
  }
  return url.origin;
};

async function request<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = 8000,
): Promise<T> {
  const jar = await cookies();
  const cookieHeader = jar
    .getAll()
    .map(({ name, value }) => `${name}=${value}`)
    .join('; ');
  const csrf = jar.getAll().find(({ name }) => /csrf/i.test(name))?.value;
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body) headers.set('Content-Type', 'application/json');
  if (cookieHeader) headers.set('Cookie', cookieHeader);
  if (['POST', 'PATCH', 'DELETE'].includes(init.method ?? 'GET')) {
    if (!csrf)
      throw new ApiError(403, 'Your session has expired. Sign in again.');
    headers.set('X-CSRF-Token', csrf);
    headers.set(
      'Origin',
      process.env.DASHBOARD_PUBLIC_ORIGIN ?? 'http://localhost:3001',
    );
  }

  let response: Response | undefined;
  const safeRead = (init.method ?? 'GET') === 'GET';
  for (let attempt = 0; attempt < (safeRead ? 2 : 1); attempt += 1) {
    try {
      response = await fetch(`${backend()}${path}`, {
        ...init,
        headers,
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (
        !safeRead ||
        ![502, 503, 504].includes(response.status) ||
        attempt === 1
      )
        break;
    } catch {
      if (attempt === 1 || !safeRead)
        throw new ApiError(
          0,
          'Kleva is temporarily unavailable. Please try again.',
        );
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  if (!response)
    throw new ApiError(
      0,
      'Kleva is temporarily unavailable. Please try again.',
    );
  if (!response.ok) {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    const backendMessage = backendErrorMessage(payload);
    if (response.status === 401)
      throw new ApiError(
        401,
        'Your session has expired. Sign in again.',
        'unauthorized',
      );
    if (response.status === 403)
      throw new ApiError(
        403,
        'You do not have permission to access this inbox.',
        'forbidden',
      );
    if (response.status === 404)
      throw new ApiError(
        404,
        'This conversation is no longer available.',
        'not_found',
      );
    if (response.status === 409)
      throw new ApiError(
        409,
        'This request conflicts with a recent change. Refresh and try again.',
        'conflict',
      );
    if (response.status === 429)
      if (backendMessage?.startsWith('Playground limit reached'))
        throw new ApiError(429, backendMessage, 'rate_limited');
      else
        throw new ApiError(
          429,
          'Your WhatsApp message allowance has been reached. Try again after your allowance resets.',
          'quota_exceeded',
        );
    if (
      response.status === 400 &&
      backendMessage === 'Verified WhatsApp connection is unavailable.'
    ) {
      throw new ApiError(
        400,
        'WhatsApp is disconnected. Contact your Kleva support representative to restore the connection.',
        'whatsapp_disconnected',
      );
    }
    if (
      response.status === 400 &&
      (backendMessage?.includes('window is closed') ||
        backendMessage?.includes('open customer-service window'))
    ) {
      throw new ApiError(
        400,
        'The 24-hour WhatsApp service window has closed. Wait for the customer to message again before replying.',
        'service_window_closed',
      );
    }
    if (
      response.status === 400 &&
      backendMessage === 'Take over this conversation before replying.'
    ) {
      throw new ApiError(
        400,
        'Take over the conversation before sending a reply.',
        'control_required',
      );
    }
    const message =
      response.status >= 500
        ? 'Kleva could not complete that request. Please try again.'
        : 'Please check the information and try again.';
    throw new ApiError(
      response.status,
      message,
      response.status >= 500 ? 'unavailable' : 'validation',
    );
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

async function inboxEventStream(businessId: string, signal: AbortSignal) {
  const jar = await cookies();
  const cookieHeader = jar
    .getAll()
    .map(({ name, value }) => `${name}=${value}`)
    .join('; ');
  return fetch(
    `${backend()}/merchant/businesses/${encodeURIComponent(businessId)}/conversations/events`,
    {
      headers: {
        Accept: 'text/event-stream',
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      cache: 'no-store',
      signal,
    },
  );
}

export const api = {
  inboxEventStream,
  identity: () => request<Identity>('/auth/me'),
  onboarding: () => request<OnboardingProgress>('/auth/onboarding'),
  updateOnboarding: (currentStep: OnboardingStep) =>
    request<OnboardingProgress>('/auth/onboarding', {
      method: 'POST',
      body: JSON.stringify({ currentStep }),
    }),
  business: (id: string) =>
    request<Business>(`/merchant/businesses/${encodeURIComponent(id)}`),
  analytics: (id: string, query: Record<string, string | undefined> = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query))
      if (value) params.set(key, value);
    const suffix = params.size ? `?${params.toString()}` : '';
    return request<MerchantAnalyticsReport>(
      `/merchant/businesses/${encodeURIComponent(id)}/analytics${suffix}`,
    );
  },
  commercial: (id: string) =>
    request<CommercialAccount>(
      `/merchant/businesses/${encodeURIComponent(id)}/commercial`,
    ),
  commercialReadiness: (id: string) =>
    request<{
      enrollmentStatus: string | null;
      checklist: Record<string, boolean>;
      blockers: string[];
      aiActivationIsSeparate: boolean;
      websiteWidgetInstallationVerificationAvailable: boolean;
    }>(`/merchant/businesses/${encodeURIComponent(id)}/commercial/readiness`),
  acceptCommercialOffer: (
    businessId: string,
    offerId: string,
    requestKey: string,
  ) =>
    request(
      `/merchant/businesses/${encodeURIComponent(businessId)}/commercial/offers/${encodeURIComponent(offerId)}/accept`,
      {
        method: 'POST',
        body: JSON.stringify({ requestKey }),
      },
    ),
  billingCheckout: (
    businessId: string,
    invoiceId: string,
    idempotencyKey: string,
    billingEmail: string,
  ) =>
    request<{ status: string; checkout_url?: string | null }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/billing/checkout`,
      {
        method: 'POST',
        body: JSON.stringify({ invoiceId, idempotencyKey, billingEmail }),
      },
    ),
  billingStatus: (businessId: string) =>
    request<{
      automatedCheckoutEnabled: boolean;
      recurringBillingEnabled: boolean;
      prepaidTopupsEnabled: boolean;
    }>(`/merchant/businesses/${encodeURIComponent(businessId)}/billing/status`),
  team: (
    id: string,
    status = 'active',
    options: { search?: string; limit?: number; offset?: number } = {},
  ) => {
    const query = new URLSearchParams({
      status,
      limit: String(options.limit ?? 100),
      offset: String(options.offset ?? 0),
    });
    if (options.search?.trim()) query.set('search', options.search.trim());
    return request<{
      items: TeamMember[];
      limit: number;
      offset: number;
      total: number;
    }>(
      `/merchant/businesses/${encodeURIComponent(id)}/team?${query.toString()}`,
    );
  },
  teamMember: (businessId: string, membershipId: string) =>
    request<TeamMember>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/team/${encodeURIComponent(membershipId)}`,
    ),
  teamInvitations: (id: string) =>
    request<{ items: TeamInvitation[] }>(
      `/merchant/businesses/${encodeURIComponent(id)}/team/invitations`,
    ),
  teamAudit: (id: string) =>
    request<{ items: TeamAuditEvent[] }>(
      `/merchant/businesses/${encodeURIComponent(id)}/team/audit`,
    ),
  createTeamInvitation: (
    id: string,
    email: string,
    role: 'editor' | 'agent',
    key: string,
  ) =>
    request<{
      id: string;
      email: string;
      role: string;
      expiresAt: string;
      deliveryStatus: string;
    }>(`/merchant/businesses/${encodeURIComponent(id)}/team/invitations`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify({ email, role }),
    }),
  resendTeamInvitation: (businessId: string, invitationId: string) =>
    request<{ id: string; deliveryStatus: string; expiresAt: string }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/team/invitations/${encodeURIComponent(invitationId)}/resend`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  revokeTeamInvitation: (businessId: string, invitationId: string) =>
    request<{ revoked: boolean }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/team/invitations/${encodeURIComponent(invitationId)}/revoke`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  updateTeamRole: (
    businessId: string,
    membershipId: string,
    role: 'editor' | 'agent',
    version: number,
  ) =>
    request<{ changed: boolean; version: number }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/team/${encodeURIComponent(membershipId)}`,
      { method: 'PATCH', body: JSON.stringify({ role, version }) },
    ),
  revokeTeamMember: (
    businessId: string,
    membershipId: string,
    version: number,
  ) =>
    request<{ revoked: boolean; version: number }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/team/${encodeURIComponent(membershipId)}/revoke`,
      { method: 'POST', body: JSON.stringify({ version }) },
    ),
  acceptTeamInvitation: (token: string) =>
    request<{
      businessId: string;
      businessName: string;
      role: string;
      accepted: boolean;
    }>('/merchant/invitations/accept', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
  createBusiness: (
    body: Omit<Business, 'id' | 'status' | 'role'>,
    key: string,
  ) =>
    request<Business>('/merchant/businesses', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify(body),
    }),
  updateBusiness: (
    id: string,
    body: Partial<
      Pick<
        Business,
        | 'name'
        | 'industry'
        | 'phone'
        | 'timezone'
        | 'description'
        | 'openingHours'
      >
    >,
  ) =>
    request<Business>(`/merchant/businesses/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  whatsapp: (id: string) =>
    request<WhatsAppStatus>(
      `/merchant/businesses/${encodeURIComponent(id)}/whatsapp`,
    ),
  websiteWidgets: (businessId: string) =>
    request<WebsiteWidget[]>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-widget`,
    ),
  createWebsiteWidget: (businessId: string, name: string) =>
    request<{ id: string; publicId: string }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-widget`,
      { method: 'POST', body: JSON.stringify({ name }) },
    ),
  updateWebsiteWidget: (businessId: string, widgetId: string, body: unknown) =>
    request<{ enabled: boolean; aiEnabled: boolean }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-widget/${encodeURIComponent(widgetId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    ),
  setWebsiteWidgetDomains: (
    businessId: string,
    widgetId: string,
    origins: string[],
  ) =>
    request<{ count: number }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-widget/${encodeURIComponent(widgetId)}/domains`,
      { method: 'PATCH', body: JSON.stringify({ origins }) },
    ),
  rotateWebsiteWidget: (businessId: string, widgetId: string) =>
    request<{ publicId: string }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-widget/${encodeURIComponent(widgetId)}/rotate`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  disconnectWhatsApp: (id: string) =>
    request<WhatsAppStatus>(
      `/merchant/businesses/${encodeURIComponent(id)}/whatsapp`,
      { method: 'DELETE' },
    ),
  getWhatsAppStatus: (id: string) =>
    request<WhatsAppStatus>(
      `/merchant/businesses/${encodeURIComponent(id)}/whatsapp`,
    ),
  startWhatsAppSignup: (id: string) =>
    request<EmbeddedWhatsAppSignup>(
      `/merchant/businesses/${encodeURIComponent(id)}/whatsapp/embedded-signup/start`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  completeWhatsAppSignup: (
    id: string,
    body: EmbeddedWhatsAppSignupCompletion,
  ) =>
    request<WhatsAppStatus>(
      `/merchant/businesses/${encodeURIComponent(id)}/whatsapp/embedded-signup/complete`,
      { method: 'POST', body: JSON.stringify(body) },
      30000,
    ),
  reportWhatsAppSignup: (
    id: string,
    attemptId: string,
    outcome: 'action_required' | 'failed' | 'cancelled',
  ) =>
    request<{ ok: boolean }>(
      `/merchant/businesses/${encodeURIComponent(id)}/whatsapp/embedded-signup/report`,
      { method: 'POST', body: JSON.stringify({ attemptId, outcome }) },
    ),
  pilot: (id: string) =>
    request<MerchantPilotStatus>(
      `/merchant/businesses/${encodeURIComponent(id)}/pilot`,
    ),
  enrollPilot: (
    businessId: string,
    connectionId: string,
    aiProviderDisclosureAccepted: boolean,
    humanEscalationAccepted: boolean,
  ) =>
    request<{ status: string }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/pilot/enroll`,
      {
        method: 'POST',
        body: JSON.stringify({
          connectionId,
          consentVersion: 'pilot-merchant-v1',
          aiProviderDisclosureAccepted,
          humanEscalationAccepted,
        }),
      },
    ),
  revokePilot: (businessId: string, enrollmentId: string) =>
    request<{ revoked: boolean }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/pilot/${encodeURIComponent(enrollmentId)}/revoke`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  conversations: (
    businessId: string,
    limit = 30,
    cursor?: string,
    status: 'all' | 'open' | 'closed' = 'all',
    search?: string,
    channel: 'all' | 'WHATSAPP' | 'WEBSITE' = 'all',
  ) => {
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set('cursor', cursor);
    query.set('status', status);
    if (search?.trim()) query.set('search', search.trim());
    query.set('channel', channel);
    return request<CursorPage<Conversation>>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations?${query}`,
    );
  },
  conversation: (businessId: string, conversationId: string) =>
    request<ConversationDetail>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(conversationId)}`,
    ),
  inboxMembers: (businessId: string) =>
    request<InboxMember[]>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations/members`,
    ),
  markConversationRead: (businessId: string, conversationId: string) =>
    request<{ last_read_at: string }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(conversationId)}/read`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  assignConversation: (
    businessId: string,
    conversationId: string,
    accountId: string | null,
  ) =>
    request<{ assigned_to_account_id: string | null; changed: boolean }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(conversationId)}/assignee`,
      { method: 'POST', body: JSON.stringify({ accountId }) },
    ),
  conversationNotes: (businessId: string, conversationId: string) =>
    request<InboxNote[]>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(conversationId)}/notes`,
    ),
  addConversationNote: (
    businessId: string,
    conversationId: string,
    text: string,
  ) =>
    request<InboxNote>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(conversationId)}/notes`,
      { method: 'POST', body: JSON.stringify({ text }) },
    ),
  setConversationStatus: (
    businessId: string,
    conversationId: string,
    status: 'open' | 'closed',
  ) =>
    request<{ status: string; updated_at: string }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(conversationId)}/status`,
      { method: 'POST', body: JSON.stringify({ status }) },
    ),
  messages: (
    businessId: string,
    conversationId: string,
    limit = 30,
    cursor?: string,
  ) => {
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set('cursor', cursor);
    return request<CursorPage<InboxMessage>>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(conversationId)}/messages?${query}`,
    );
  },
  takeover: (businessId: string, conversationId: string) =>
    request<InboxControlResult>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(conversationId)}/takeover`,
      { method: 'POST' },
    ),
  release: (businessId: string, conversationId: string) =>
    request<InboxControlResult>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(conversationId)}/release`,
      { method: 'POST' },
    ),
  inboxTyping: (businessId: string, conversationId: string, active: boolean) =>
    request<{ accepted: boolean }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(conversationId)}/typing`,
      { method: 'POST', body: JSON.stringify({ active }) },
    ),
  reply: (
    businessId: string,
    conversationId: string,
    text: string,
    idempotencyKey: string,
  ) =>
    request<QueuedReply>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(conversationId)}/replies`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ text }),
      },
    ),
  faqs: (businessId: string) =>
    request<KnowledgeFaq[]>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/faqs`,
    ),
  faq: (businessId: string, faqId: string) =>
    request<KnowledgeFaq>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/faqs/${encodeURIComponent(faqId)}`,
    ),
  createFaq: (
    businessId: string,
    question: string,
    answer: string,
    idempotencyKey: string,
  ) =>
    request<KnowledgeFaq>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/faqs`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ question, answer }),
      },
    ),
  updateFaq: (
    businessId: string,
    faqId: string,
    question: string,
    answer: string,
    expectedRevision: number,
  ) =>
    request<KnowledgeFaq>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/faqs/${encodeURIComponent(faqId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ question, answer, expectedRevision }),
      },
    ),
  publishFaq: (businessId: string, faqId: string) =>
    request<KnowledgeFaq>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/faqs/${encodeURIComponent(faqId)}/publish`,
      { method: 'POST' },
    ),
  unpublishFaq: (businessId: string, faqId: string) =>
    request<KnowledgeFaq>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/faqs/${encodeURIComponent(faqId)}/unpublish`,
      { method: 'POST' },
    ),
  knowledgeDocuments: (businessId: string) =>
    request<KnowledgeDocument[]>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/knowledge-documents`,
    ),
  websiteKnowledgeSources: (businessId: string) =>
    request<WebsiteKnowledgeSource[]>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-knowledge/sources`,
    ),
  createWebsiteKnowledgeSource: (
    businessId: string,
    body: {
      displayName: string;
      url: string;
      verificationMethod: 'DNS_TXT' | 'FILE';
    },
  ) =>
    request<
      WebsiteKnowledgeSource & {
        verification: {
          type: string;
          name?: string;
          url?: string;
          value: string;
        };
      }
    >(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-knowledge/sources`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  verifyWebsiteKnowledgeSource: (
    businessId: string,
    sourceId: string,
    challenge: string,
  ) =>
    request<{ status: string }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-knowledge/sources/${encodeURIComponent(sourceId)}/verify`,
      { method: 'POST', body: JSON.stringify({ challenge }) },
    ),
  renewWebsiteKnowledgeChallenge: (businessId: string, sourceId: string) =>
    request<{
      verification: {
        type: string;
        name?: string;
        url?: string;
        value: string;
      };
    }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-knowledge/sources/${encodeURIComponent(sourceId)}/challenge`,
      { method: 'POST' },
    ),
  authorizeWebsiteKnowledgeSource: (
    businessId: string,
    sourceId: string,
    body: {
      confirmPermission: boolean;
      includePaths: string[];
      excludePaths: string[];
    },
  ) =>
    request<{ status: string }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-knowledge/sources/${encodeURIComponent(sourceId)}/authorize`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  crawlWebsiteKnowledgeSource: (
    businessId: string,
    sourceId: string,
    urls: string[],
    discoverSitemap: boolean,
    key: string,
    mode: 'DISCOVER' | 'CRAWL' = 'DISCOVER',
  ) =>
    request<{ id: string; status: string }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-knowledge/sources/${encodeURIComponent(sourceId)}/crawl`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: JSON.stringify({ urls, discoverSitemap, mode }),
      },
    ),
  websiteKnowledgePages: (businessId: string, sourceId: string) =>
    request<WebsiteKnowledgePage[]>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-knowledge/sources/${encodeURIComponent(sourceId)}/pages`,
    ),
  selectWebsiteKnowledgePage: (
    businessId: string,
    sourceId: string,
    pageId: string,
    selected: boolean,
  ) =>
    request<{ selected: boolean }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-knowledge/sources/${encodeURIComponent(sourceId)}/pages/${encodeURIComponent(pageId)}`,
      { method: 'PATCH', body: JSON.stringify({ selected }) },
    ),
  publishWebsiteKnowledgePage: (
    businessId: string,
    sourceId: string,
    pageId: string,
  ) =>
    request<{ status: string }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-knowledge/sources/${encodeURIComponent(sourceId)}/pages/${encodeURIComponent(pageId)}/publish`,
      { method: 'POST' },
    ),
  revokeWebsiteKnowledgeSource: (businessId: string, sourceId: string) =>
    request<{ revoked: boolean }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/website-knowledge/sources/${encodeURIComponent(sourceId)}/revoke`,
      { method: 'POST' },
    ),
  createKnowledgeDocumentUpload: (
    businessId: string,
    details: {
      title: string;
      fileName: string;
      contentType: string;
      sizeBytes: number;
      sha256: string;
    },
    idempotencyKey: string,
  ) =>
    request<KnowledgeUploadIntent>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/knowledge-documents/uploads`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(details),
      },
    ),
  completeKnowledgeDocumentUpload: (businessId: string, revisionId: string) =>
    request<{ documentId: string; revisionId: string; status: string }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/knowledge-documents/uploads/${encodeURIComponent(revisionId)}/complete`,
      { method: 'POST' },
    ),
  publishKnowledgeDocument: (businessId: string, documentId: string) =>
    request<KnowledgeDocument>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/knowledge-documents/${encodeURIComponent(documentId)}/publish`,
      { method: 'POST' },
    ),
  unpublishKnowledgeDocument: (businessId: string, documentId: string) =>
    request<KnowledgeDocument>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/knowledge-documents/${encodeURIComponent(documentId)}/unpublish`,
      { method: 'POST' },
    ),
  knowledgeDocumentIndexStatus: (businessId: string, documentId: string) =>
    request<KnowledgeIndexStatus[]>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/knowledge-documents/${encodeURIComponent(documentId)}/index-status`,
    ),
  reindexKnowledgeDocument: (
    businessId: string,
    documentId: string,
    key: string,
  ) =>
    request<{
      generation_id: string;
      status: string;
      source_revision_id: string;
    }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/knowledge-documents/${encodeURIComponent(documentId)}/reindex`,
      { method: 'POST', headers: { 'Idempotency-Key': key } },
    ),
  knowledgeFaqIndexStatus: (businessId: string, faqId: string) =>
    request<KnowledgeIndexStatus[]>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/faqs/${encodeURIComponent(faqId)}/index-status`,
    ),
  reindexKnowledgeFaq: (businessId: string, faqId: string, key: string) =>
    request<{
      generation_id: string;
      status: string;
      source_revision_id: string;
    }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/faqs/${encodeURIComponent(faqId)}/reindex`,
      { method: 'POST', headers: { 'Idempotency-Key': key } },
    ),
  knowledgeGaps: (businessId: string, status?: string) => {
    const query = new URLSearchParams({ limit: '50' });
    if (status) query.set('status', status);
    return request<KnowledgeGapList>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/learning/gaps?${query}`,
    );
  },
  updateKnowledgeGap: (
    businessId: string,
    gapId: string,
    status: KnowledgeGap['status'],
  ) =>
    request<{ id: string; status: KnowledgeGap['status']; updated_at: string }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/learning/gaps/${encodeURIComponent(gapId)}`,
      { method: 'PATCH', body: JSON.stringify({ status }) },
    ),
  learningSuggestions: (businessId: string, status?: string) => {
    const query = status ? `?status=${encodeURIComponent(status)}` : '';
    return request<{ items: LearningSuggestion[] }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/learning/suggestions${query}`,
    );
  },
  learningEvaluations: (businessId: string, id: string) =>
    request<{ items: Array<Record<string, unknown>> }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/learning/suggestions/${encodeURIComponent(id)}/evaluations`,
    ),
  createLearningSuggestion: (
    businessId: string,
    gapId: string,
    body: { question: string; answer: string },
  ) =>
    request<{ id: string; status: string; version: number }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/learning/gaps/${encodeURIComponent(gapId)}/suggestions`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  draftLearningSuggestion: (businessId: string, gapId: string) =>
    request<{ id: string; status: string; version: number }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/learning/gaps/${encodeURIComponent(gapId)}/suggestions/ai-draft`,
      { method: 'POST', body: '{}' },
    ),
  updateLearningSuggestion: (
    businessId: string,
    id: string,
    body: { expectedVersion: number; question: string; answer: string },
  ) =>
    request<{ id: string; status: string; version: number }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/learning/suggestions/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    ),
  submitLearningSuggestion: (
    businessId: string,
    id: string,
    expectedVersion: number,
  ) =>
    request(
      `/merchant/businesses/${encodeURIComponent(businessId)}/learning/suggestions/${encodeURIComponent(id)}/submit`,
      { method: 'POST', body: JSON.stringify({ expectedVersion }) },
    ),
  approveLearningSuggestion: (
    businessId: string,
    id: string,
    expectedVersion: number,
    idempotencyKey: string,
  ) =>
    request(
      `/merchant/businesses/${encodeURIComponent(businessId)}/learning/suggestions/${encodeURIComponent(id)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify({ expectedVersion, idempotencyKey }),
      },
    ),
  products: (businessId: string, limit = 50, offset = 0) =>
    request<ProductPage>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/products?limit=${limit}&offset=${offset}`,
    ),
  leads: (businessId: string, status?: string, limit = 50, cursor?: string) => {
    const query = new URLSearchParams({ limit: String(limit) });
    if (status) query.set('status', status);
    if (cursor) query.set('cursor', cursor);
    return request<CursorPage<MerchantLead>>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/leads?${query}`,
    );
  },
  lead: (businessId: string, leadId: string) =>
    request<MerchantLead>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/leads/${encodeURIComponent(leadId)}`,
    ),
  updateLead: (
    businessId: string,
    leadId: string,
    body: { status: MerchantLead['status']; expectedVersion: number },
  ) =>
    request<{
      leadId: string;
      status: MerchantLead['status'];
      version: number;
      updatedAt: string;
      changed: boolean;
    }>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/leads/${encodeURIComponent(leadId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    ),
  salesPolicy: (businessId: string) =>
    request<{
      policy: SalesPolicy;
      history: Array<Record<string, unknown>>;
      templates: {
        retail: SalesQualificationField[];
        service: SalesQualificationField[];
      };
    }>(`/merchant/businesses/${encodeURIComponent(businessId)}/sales-policy`),
  saveSalesPolicy: (
    businessId: string,
    expectedVersion: number,
    fields: SalesQualificationField[],
  ) =>
    request<SalesPolicy>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/sales-policy`,
      {
        method: 'PATCH',
        body: JSON.stringify({ expectedVersion, fields }),
      },
    ),
  leadQualification: (businessId: string, leadId: string) =>
    request<LeadQualification>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/leads/${encodeURIComponent(leadId)}/qualification`,
    ),
  saveLeadQualification: (
    businessId: string,
    leadId: string,
    body: {
      expectedLeadVersion: number;
      policyVersion: number;
      fieldValues: Record<string, unknown>;
      consentEvidence: Record<string, unknown>;
      markQualified: boolean;
    },
  ) =>
    request<Record<string, unknown>>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/leads/${encodeURIComponent(leadId)}/qualification`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    ),
  convertLead: (
    businessId: string,
    leadId: string,
    idempotencyKey: string,
    body: {
      expectedLeadVersion: number;
      outcome: 'WON' | 'LOST';
      details: Record<string, unknown>;
    },
  ) =>
    request<Record<string, unknown>>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/leads/${encodeURIComponent(leadId)}/convert`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(body),
      },
    ),
  product: (businessId: string, productId: string) =>
    request<MerchantProduct>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/products/${encodeURIComponent(productId)}`,
    ),
  createProduct: (
    businessId: string,
    product: ProductDraft,
    idempotencyKey: string,
  ) =>
    request<MerchantProduct>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/products`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(product),
      },
    ),
  updateProduct: (
    businessId: string,
    productId: string,
    product: ProductDraft,
    expectedRevision: number,
  ) =>
    request<MerchantProduct>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/products/${encodeURIComponent(productId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ ...product, expectedRevision }),
      },
    ),
  publishProduct: (businessId: string, productId: string) =>
    request<MerchantProduct>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/products/${encodeURIComponent(productId)}/publish`,
      { method: 'POST' },
    ),
  unpublishProduct: (businessId: string, productId: string) =>
    request<MerchantProduct>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/products/${encodeURIComponent(productId)}/unpublish`,
      { method: 'POST' },
    ),
  assistantConfiguration: (businessId: string) =>
    request<AssistantConfiguration>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/assistant/configuration`,
    ),
  updateAssistantConfiguration: (
    businessId: string,
    configuration: AssistantConfiguration,
  ) =>
    request<AssistantConfiguration>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/assistant/configuration`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          revision: configuration.revision,
          assistantName: configuration.assistantName,
          greeting: configuration.greeting,
          tone: configuration.tone,
          language: configuration.language,
          responseLength: configuration.responseLength,
          handoffBehavior: configuration.handoffBehavior,
          fallbackResponse: configuration.fallbackResponse,
        }),
      },
    ),
  testAssistantMessage: (
    businessId: string,
    message: string,
    history: PlaygroundTurn[],
  ) =>
    request<PlaygroundResult>(
      `/merchant/businesses/${encodeURIComponent(businessId)}/assistant/playground`,
      { method: 'POST', body: JSON.stringify({ message, history }) },
      35000,
    ),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
};
