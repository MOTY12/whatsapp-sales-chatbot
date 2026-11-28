import { Module } from '@nestjs/common';
import { merchantAuthConfig, merchantTeamConfig } from '../config/env';
import { MerchantAuthController } from './auth.controller';
import { MerchantCsrfGuard, MerchantSessionGuard } from './auth.guards';
import { MerchantAuthService } from './auth.service';
import { MerchantAccess } from './merchant-access.service';
import { MERCHANT_AUTH_CONFIG, MerchantDatabase } from './merchant-database';
import { MerchantBusinessController } from './merchant-business.controller';
import { MerchantBusinessService } from './merchant-business.service';
import { MerchantOidcClient } from './oidc-client';

import { CredentialCipherModule } from '../channels/secure-whatsapp/credential-cipher.module';
import { MerchantWhatsAppController } from '../channels/secure-whatsapp/merchant-whatsapp.controller';
import { MerchantWhatsAppService } from '../channels/secure-whatsapp/merchant-whatsapp.service';
import { MetaWhatsAppVerifier } from '../channels/secure-whatsapp/meta-verifier';
import { OutboundModule } from '../whatsapp/outbound.module';
import { MerchantInboxController } from './merchant-inbox.controller';
import { MerchantInboxService } from './merchant-inbox.service';
import { KnowledgeController } from '../knowledge/knowledge.controller';
import { KnowledgeFaqService } from '../knowledge/knowledge-faq.service';
import { ProductController } from '../catalog/product.controller';
import { ProductService } from '../catalog/product.service';
import { MerchantLeadsController } from './merchant-leads.controller';
import { MerchantLeadsService } from './merchant-leads.service';
import { MerchantSalesPolicyController } from './merchant-sales-policy.controller';
import { MerchantPilotController } from './merchant-pilot.controller';
import { MerchantPilotService } from './merchant-pilot.service';
import { MerchantCommercialController } from './merchant-commercial.controller';
import { MerchantCommercialService } from './merchant-commercial.service';
import { MerchantPasswordAuthService } from './merchant-password-auth.service';
import { EmailModule } from '../Email/email.module';
import { AssistantModule } from '../assistant/assistant.module';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { UsageModule } from '../metering/usage.module';
import { MerchantAssistantController } from './merchant-assistant.controller';
import { MerchantAssistantService } from './merchant-assistant.service';
import { AgentToolsModule } from '../agent-tools/agent-tools.module';
import {
  MerchantLearningController,
  MerchantLearningSuggestionsController,
} from './merchant-learning.controller';
import { MerchantLearningService } from './merchant-learning.service';
import { MerchantWebsiteWidgetController } from './merchant-website-widget.controller';
import { MerchantWebsiteWidgetService } from './merchant-website-widget.service';
import { WebsiteChatModule } from '../website-chat/website-chat.module';
import { KnowledgeDocumentController } from '../knowledge/knowledge-document.controller';
import { KnowledgeDocumentUploadService } from '../knowledge/knowledge-document-upload.service';
import { KnowledgeIndexingService } from '../knowledge/knowledge-indexing-api.service';
import {
  MerchantTeamController,
  MerchantInvitationController,
} from './merchant-team.controller';
import {
  MERCHANT_TEAM_CONFIG,
  MerchantTeamService,
} from './merchant-team.service';
import {
  PlatformAdminController,
  PlatformAdminCsrfGuard,
  PlatformAdminSessionGuard,
} from './platform-admin.controller';
import { PlatformAdminService } from './platform-admin.service';
import { WebsiteKnowledgeController } from '../knowledge/website/website-knowledge.controller';
import { WebsiteKnowledgeService } from '../knowledge/website/website-knowledge.service';
import {
  MerchantBillingController,
  PaystackWebhookController,
} from '../billing/billing.controller';
import { BillingService } from '../billing/billing.service';
import { PaystackProvider } from '../billing/providers/paystack.provider';

@Module({
  imports: [
    CredentialCipherModule,
    OutboundModule,
    EmailModule,
    AssistantModule,
    KnowledgeModule,
    UsageModule,
    AgentToolsModule,
    WebsiteChatModule,
  ],
  controllers: [
    MerchantAuthController,
    MerchantBusinessController,
    MerchantWhatsAppController,
    MerchantInboxController,
    KnowledgeController,
    ProductController,
    MerchantLeadsController,
    MerchantSalesPolicyController,
    MerchantPilotController,
    MerchantCommercialController,
    MerchantAssistantController,
    MerchantLearningController,
    MerchantLearningSuggestionsController,
    MerchantWebsiteWidgetController,
    KnowledgeDocumentController,
    MerchantTeamController,
    MerchantInvitationController,
    PlatformAdminController,
    WebsiteKnowledgeController,
    MerchantBillingController,
    PaystackWebhookController,
  ],
  providers: [
    { provide: MERCHANT_AUTH_CONFIG, useFactory: () => merchantAuthConfig() },
    MerchantDatabase,
    MerchantOidcClient,
    MerchantAuthService,
    MerchantPasswordAuthService,
    MerchantAccess,
    MerchantBusinessService,
    MerchantWhatsAppService,
    MerchantInboxService,
    KnowledgeFaqService,
    KnowledgeDocumentUploadService,
    ProductService,
    MerchantLeadsService,
    MerchantPilotService,
    MerchantCommercialService,
    MerchantAssistantService,
    MerchantLearningService,
    MerchantWebsiteWidgetService,
    MerchantTeamService,
    PlatformAdminService,
    WebsiteKnowledgeService,
    BillingService,
    PaystackProvider,
    { provide: MERCHANT_TEAM_CONFIG, useFactory: () => merchantTeamConfig() },
    KnowledgeIndexingService,
    MetaWhatsAppVerifier,
    MerchantSessionGuard,
    MerchantCsrfGuard,
    PlatformAdminSessionGuard,
    PlatformAdminCsrfGuard,
  ],
  exports: [
    MerchantAccess,
    MerchantAuthService,
    MerchantSessionGuard,
    MerchantCsrfGuard,
    BillingService,
  ],
})
export class AuthModule {}
