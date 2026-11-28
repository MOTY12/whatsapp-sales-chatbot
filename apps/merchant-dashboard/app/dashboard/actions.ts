'use server';

import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { ApiError, api, type OnboardingStep } from '@/lib/api';

export type ActionState = { error?: string; success?: string };

export async function createBusiness(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const key = String(form.get('idempotencyKey') ?? '');
  const body = {
    name: String(form.get('name') ?? '').trim(),
    industry: String(form.get('industry') ?? '').trim(),
    phone: String(form.get('phone') ?? '').trim(),
    timezone: String(form.get('timezone') ?? '').trim(),
    description: String(form.get('description') ?? '').trim() || null,
    openingHours: String(form.get('openingHours') ?? '').trim() || null,
  };
  if (!/^[0-9a-f-]{36}$/i.test(key))
    return { error: 'Please reload the page and submit again.' };
  if (!body.name || !body.industry || !body.phone || !body.timezone)
    return { error: 'Complete all required fields.' };
  if (!/^\+[1-9]\d{6,14}$/.test(body.phone.replace(/[ ()-]/g, '')))
    return {
      error: 'Use an international phone number, including country code.',
    };
  try {
    const business = await api.createBusiness(body, key);
    redirect(`/onboarding?businessId=${encodeURIComponent(business.id)}`);
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'digest' in error &&
      String(error.digest).startsWith('NEXT_REDIRECT')
    )
      throw error;
    return {
      error:
        error instanceof ApiError
          ? error.message
          : 'Could not create your business. Please try again.',
    };
  }
}

export async function saveOnboardingStep(form: FormData) {
  const step = String(form.get('currentStep') ?? '') as OnboardingStep;
  const allowed: OnboardingStep[] = [
    'business_profile',
    'whatsapp',
    'products_faq',
    'ai_assistant',
    'dashboard',
  ];
  if (!allowed.includes(step)) redirect('/onboarding?error=step');
  try {
    await api.updateOnboarding(step);
  } catch {
    redirect('/onboarding?error=save');
  }
  redirect(`/onboarding?step=${step}`);
}

export async function requestAiPilotReview(form: FormData) {
  const businessId = String(form.get('businessId') ?? '');
  const connectionId = String(form.get('connectionId') ?? '');
  if (
    !businessId ||
    !/^[0-9a-f-]{36}$/i.test(connectionId) ||
    form.get('aiProviderDisclosureAccepted') !== 'on' ||
    form.get('humanEscalationAccepted') !== 'on'
  ) {
    redirect('/onboarding?error=pilot');
  }
  try {
    await api.enrollPilot(businessId, connectionId, true, true);
  } catch {
    redirect('/onboarding?error=pilot');
  }
  redirect('/onboarding');
}

function pilotPage(businessId: string, result: 'requested' | 'revoked' | 'error') {
  const query = new URLSearchParams({
    businessId,
    pilot: result,
  });
  redirect(`/dashboard/whatsapp?${query.toString()}`);
}

export async function requestPilotReviewFromDashboard(form: FormData) {
  const businessId = String(form.get('businessId') ?? '');
  const connectionId = String(form.get('connectionId') ?? '');
  if (
    !/^[0-9a-f-]{36}$/i.test(businessId) ||
    !/^[0-9a-f-]{36}$/i.test(connectionId) ||
    form.get('aiProviderDisclosureAccepted') !== 'on' ||
    form.get('humanEscalationAccepted') !== 'on'
  ) {
    pilotPage(businessId, 'error');
  }
  try {
    await api.enrollPilot(businessId, connectionId, true, true);
  } catch {
    pilotPage(businessId, 'error');
  }
  pilotPage(businessId, 'requested');
}

export async function revokePilotFromDashboard(form: FormData) {
  const businessId = String(form.get('businessId') ?? '');
  const enrollmentId = String(form.get('enrollmentId') ?? '');
  if (
    !/^[0-9a-f-]{36}$/i.test(businessId) ||
    !/^[0-9a-f-]{36}$/i.test(enrollmentId) ||
    form.get('confirmRevocation') !== 'on'
  ) {
    pilotPage(businessId, 'error');
  }
  try {
    await api.revokePilot(businessId, enrollmentId);
  } catch {
    pilotPage(businessId, 'error');
  }
  pilotPage(businessId, 'revoked');
}

export async function updateBusiness(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = String(form.get('businessId') ?? '');
  if (!id) return { error: 'Select a business before saving.' };
  const body = {
    name: String(form.get('name') ?? '').trim(),
    industry: String(form.get('industry') ?? '').trim(),
    phone: String(form.get('phone') ?? '').trim(),
    timezone: String(form.get('timezone') ?? '').trim(),
    description: String(form.get('description') ?? '').trim() || null,
    openingHours: String(form.get('openingHours') ?? '').trim() || null,
  };
  if (!body.name || !body.industry || !body.phone || !body.timezone)
    return { error: 'Complete all required fields.' };
  try {
    await api.updateBusiness(id, body);
    return { success: 'Business profile saved.' };
  } catch (error) {
    return {
      error:
        error instanceof ApiError
          ? error.message
          : 'Could not save your profile. Please try again.',
    };
  }
}

export async function logout() {
  try {
    await api.logout();
  } catch {
    /* Expired sessions are cleared by returning to login. */
  }
  redirect('/login');
}

export async function acceptCommercialOffer(form: FormData) {
  const businessId = String(form.get('businessId') ?? '');
  const offerId = String(form.get('offerId') ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(businessId) || !/^[0-9a-f-]{36}$/i.test(offerId))
    redirect('/dashboard/commercial?result=error');
  try {
    await api.acceptCommercialOffer(businessId, offerId, randomUUID());
  } catch {
    redirect(`/dashboard/commercial?businessId=${encodeURIComponent(businessId)}&result=error`);
  }
  redirect(`/dashboard/commercial?businessId=${encodeURIComponent(businessId)}&result=accepted`);
}

export async function startBillingCheckout(form: FormData) {
  const businessId = String(form.get('businessId') ?? '');
  const invoiceId = String(form.get('invoiceId') ?? '');
  const billingEmail = String(form.get('billingEmail') ?? '').trim();
  if (
    !/^[0-9a-f-]{36}$/i.test(businessId) ||
    !/^[0-9a-f-]{36}$/i.test(invoiceId) ||
    !/^[^\s@]{1,128}@[^\s@.]{1,63}(?:\.[^\s@.]{1,63})+$/.test(billingEmail)
  )
    redirect(
      `/dashboard/commercial?businessId=${encodeURIComponent(businessId)}&checkout=error`,
    );
  try {
    const intent = await api.billingCheckout(
      businessId,
      invoiceId,
      randomUUID(),
      billingEmail,
    );
    if (intent.status === 'CHECKOUT_READY' && intent.checkout_url)
      redirect(intent.checkout_url);
    redirect(
      `/dashboard/commercial?businessId=${encodeURIComponent(businessId)}&checkout=${encodeURIComponent(intent.status.toLowerCase())}`,
    );
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'digest' in error &&
      String(error.digest).startsWith('NEXT_REDIRECT')
    )
      throw error;
    redirect(
      `/dashboard/commercial?businessId=${encodeURIComponent(businessId)}&checkout=error`,
    );
  }
}

export async function newBusinessKey() {
  return randomUUID();
}
