import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  MerchantCsrfGuard,
  MerchantSessionGuard,
  principal,
  type MerchantRequest,
} from '../Auth/auth.guards';
import { BillingService } from './billing.service';

@Controller('merchant/businesses/:businessId/billing')
@UseGuards(MerchantSessionGuard)
export class MerchantBillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('status')
  @Header('Cache-Control', 'no-store')
  status(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
  ) {
    return this.billing.status(principal(request), businessId);
  }

  @Post('checkout')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(MerchantCsrfGuard)
  checkout(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
    @Body() body: unknown,
  ) {
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw new BadRequestException('Invalid checkout request.');
    const input = body as Record<string, unknown>;
    if (
      Object.keys(input).some(
        (key) => !['invoiceId', 'idempotencyKey', 'billingEmail'].includes(key),
      ) ||
      typeof input.invoiceId !== 'string' ||
      typeof input.idempotencyKey !== 'string' ||
      typeof input.billingEmail !== 'string'
    )
      throw new BadRequestException('Invalid checkout request.');
    return this.billing.startCheckout(
      principal(request),
      businessId,
      input.invoiceId,
      input.idempotencyKey,
      input.billingEmail,
    );
  }

  @Get('payment-intents/:intentId')
  @Header('Cache-Control', 'no-store')
  readIntent(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
    @Param('intentId') intentId: string,
  ) {
    return this.billing.readIntent(principal(request), businessId, intentId);
  }
}

@Controller('webhooks')
export class PaystackWebhookController {
  constructor(private readonly billing: BillingService) {}

  @Post('paystack')
  @HttpCode(200)
  async receive(@Req() request: Request & { rawBody?: Buffer }) {
    const rawBody = request.rawBody;
    if (
      request.headers['content-encoding'] &&
      request.headers['content-encoding'] !== 'identity'
    )
      throw new BadRequestException('Unsupported webhook encoding.');
    const signature = request.get('x-paystack-signature');
    const timestampedSignature = request.get('paystack-signature');
    if (
      !rawBody ||
      !this.billing.verifyWebhook(rawBody, signature, timestampedSignature)
    )
      throw new ForbiddenException('Invalid payment webhook signature.');
    return this.billing.acceptWebhook(rawBody);
  }
}
