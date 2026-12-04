import { InjectQueue } from '@nestjs/bullmq';
import {
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Logger,
  Module,
  Post,
  Query,
  RawBodyRequest,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import type { Request } from 'express';
import { QueueName } from '@p3/shared';
import { AppConfig } from '../config/app-config';
import { firstEventId, verifySignature } from './whatsapp-signature';

/**
 * The webhook only verifies, enqueues and returns 200 — all real work happens in the
 * whatsapp-inbound worker so Meta never times out and retries (§6).
 */
@ApiExcludeController()
@SkipThrottle()
@Controller('webhooks/whatsapp')
export class WhatsAppWebhookController {
  private readonly logger = new Logger(WhatsAppWebhookController.name);

  constructor(
    private readonly cfg: AppConfig,
    @InjectQueue(QueueName.whatsappInbound) private readonly inbound: Queue,
  ) {}

  /** §6.1 Meta verification handshake */
  @Get()
  verify(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
  ): string {
    if (mode === 'subscribe' && token === this.cfg.get('META_VERIFY_TOKEN')) return challenge;
    throw new ForbiddenException();
  }

  /** §6.2 Receive inbound messages and statuses */
  @Post()
  @HttpCode(200)
  async receive(@Req() req: RawBodyRequest<Request>, @Headers('x-hub-signature-256') sig: string) {
    if (!verifySignature(req.rawBody, sig, this.cfg.get('META_APP_SECRET'))) {
      this.logger.warn({ ip: req.ip }, 'WhatsApp webhook signature mismatch');
      throw new UnauthorizedException();
    }
    await this.inbound.add('event', req.body, { jobId: firstEventId(req.body) });
    return 'OK';
  }
}

@Module({ controllers: [WhatsAppWebhookController] })
export class WhatsAppWebhookModule {}
