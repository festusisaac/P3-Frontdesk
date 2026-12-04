import { Global, Module } from '@nestjs/common';
import { AgentService } from './ai/agent.service';
import { AiProvider, LlmClient, SttClient } from './ai/llm.client';
import { AiTools } from './ai/tools';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { AdminAvailabilityController, AdminBookingsController } from './bookings/bookings.controller';
import { AvailabilityService } from './bookings/availability.service';
import { BookingsService } from './bookings/bookings.service';
import { BlackoutsController, RatePlansController, ResourcesController, ServicesController } from './catalog/catalog.controller';
import { CatalogService } from './catalog/catalog.service';
import { AuditService } from './common/audit.service';
import { ConversationStore } from './conversations/conversation.store';
import { ConversationsController } from './conversations/conversations.controller';
import { HandoffService } from './conversations/handoff.service';
import { CustomersController } from './customers/customers.controller';
import { CustomersService } from './customers/customers.service';
import { KnowledgeController } from './knowledge/knowledge.controller';
import { KnowledgeService } from './knowledge/knowledge.service';
import { DeliveryService } from './notifications/delivery.service';
import { NotificationsService } from './notifications/notifications.service';
import { TermiiClient } from './notifications/termii.client';
import { OtpService } from './public/otp.service';
import { PublicController, PublicTenantGuard } from './public/public.controller';
import { AdminQueueController } from './queue/queue.controller';
import { QueueService } from './queue/queue.service';
import { ReportsController, ReportsService } from './reports/reports';
import { PLATFORM_CONTROLLERS } from './platform/platform.controller';
import { PlatformService } from './platform/platform.service';
import { UsageService } from './platform/usage.service';
import { IntegrationsController, TeamController, TenantController } from './tenants/tenants.controller';
import { TenantsService } from './tenants/tenants.service';
import { InboundService } from './whatsapp/inbound.service';
import { WhatsAppClient } from './whatsapp/whatsapp.client';
import { TemplatesService } from './whatsapp/templates.service';
import { WhatsAppBillingService } from './whatsapp/billing.service';
import { WhatsAppOnboardingService } from './whatsapp/onboarding.service';

/**
 * Every domain service from §3 (auth, tenants, catalog, knowledge, customers, conversations,
 * whatsapp, ai, bookings, queue, notifications). Shared by the API and the worker so both
 * processes run exactly the same business rules.
 */
export const DOMAIN_PROVIDERS = [
  AuditService,
  AuthService,
  TenantsService,
  CatalogService,
  KnowledgeService,
  CustomersService,
  ConversationStore,
  HandoffService,
  WhatsAppClient,
  TemplatesService,
  WhatsAppBillingService,
  WhatsAppOnboardingService,
  InboundService,
  TermiiClient,
  DeliveryService,
  NotificationsService,
  AvailabilityService,
  BookingsService,
  QueueService,
  AiProvider,
  LlmClient,
  SttClient,
  AiTools,
  AgentService,
  OtpService,
  ReportsService,
  PublicTenantGuard,
  UsageService,
  PlatformService,
];

@Global()
@Module({ providers: DOMAIN_PROVIDERS, exports: DOMAIN_PROVIDERS })
export class DomainModule {}

/** HTTP controllers — API process only (§12). */
export const API_CONTROLLERS = [
  AuthController,
  TenantController,
  IntegrationsController,
  TeamController,
  ServicesController,
  ResourcesController,
  BlackoutsController,
  RatePlansController,
  KnowledgeController,
  CustomersController,
  ConversationsController,
  AdminAvailabilityController,
  AdminBookingsController,
  AdminQueueController,
  ReportsController,
  ...PLATFORM_CONTROLLERS,
  PublicController,
];
