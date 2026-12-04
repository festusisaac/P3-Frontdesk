import { Emitter } from '@socket.io/redis-emitter';
import { Global, Inject, Injectable, Logger, Module, OnModuleDestroy } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { JwtService } from '@nestjs/jwt';
import { OnGatewayConnection, WebSocketGateway } from '@nestjs/websockets';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import type { Server, ServerOptions, Socket } from 'socket.io';
import { RT_NAMESPACE, RtEvent, rtRoom } from '@p3/shared';
import { PrismaService } from '../common/prisma/prisma.service';
import { sha256, safeEqual } from '../common/crypto/encryption.service';
import { REDIS } from '../common/redis/redis.module';
import type { AccessClaims } from '../common/auth/auth.guards';
import { AccessStatusService } from '../common/auth/access-status.service';

/**
 * Socket.IO adapter backed by Redis, so events published from the worker process
 * (via RealtimePublisher) reach browsers connected to the API process.
 */
export class RedisIoAdapter extends IoAdapter {
  private adapterFactory?: ReturnType<typeof createAdapter>;

  async connect(redisUrl: string) {
    const pub = new Redis(redisUrl);
    const sub = pub.duplicate();
    this.adapterFactory = createAdapter(pub, sub, { key: 'p3:rt' });
  }

  override createIOServer(port: number, options?: ServerOptions): Server {
    const server: Server = super.createIOServer(port, options);
    if (this.adapterFactory) server.adapter(this.adapterFactory);
    return server;
  }
}

/**
 * Namespace /rt (§12). Staff authenticate with their access JWT and join their tenant's rooms;
 * customers on the queue status page authenticate with ticketId + ticket token.
 */
@WebSocketGateway({ namespace: RT_NAMESPACE, cors: { origin: (process.env.CORS_ORIGINS ?? '').split(','), credentials: true } })
export class RealtimeGateway implements OnGatewayConnection {
  private readonly logger = new Logger(RealtimeGateway.name);

  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly access: AccessStatusService,
  ) {}

  async handleConnection(socket: Socket) {
    try {
      const { token, ticketId, ticketToken } = socket.handshake.auth as Record<string, string | undefined>;
      if (token) {
        // Same live checks as the HTTP guard: suspended business, disabled user, removed member
        const claims = await this.access.resolve(await this.jwt.verifyAsync<AccessClaims>(token));
        const rooms = claims.tid ? [rtRoom.inbox(claims.tid), rtRoom.queue(claims.tid), rtRoom.bookings(claims.tid)] : [];
        // P3 Hub staff also get platform alerts (usage caps)
        if (claims.pa && !claims.sup) rooms.push(rtRoom.platform());
        if (!rooms.length) throw new Error('no tenant selected');
        await socket.join(rooms);
        return;
      }
      if (ticketId && ticketToken) {
        const ticket = await this.prisma.system.queueTicket.findUnique({
          where: { id: ticketId },
          select: { accessTokenHash: true },
        });
        if (!ticket?.accessTokenHash || !safeEqual(ticket.accessTokenHash, sha256(ticketToken))) {
          throw new Error('bad ticket token');
        }
        await socket.join(rtRoom.ticket(ticketId));
        return;
      }
      throw new Error('no credentials');
    } catch (err) {
      this.logger.debug(`Socket rejected: ${(err as Error).message}`);
      socket.disconnect(true);
    }
  }
}

/** Publish realtime events from anywhere — API or worker — through Redis. */
@Injectable()
export class RealtimePublisher implements OnModuleDestroy {
  private readonly client: Redis;
  private readonly emitter: Emitter;

  constructor(@Inject(REDIS) redis: Redis) {
    this.client = redis.duplicate();
    this.emitter = new Emitter(this.client, { key: 'p3:rt' }).of(RT_NAMESPACE) as unknown as Emitter;
  }

  emit(room: string | string[], event: RtEvent, payload: unknown) {
    this.emitter.to(room).emit(event, payload);
  }

  async onModuleDestroy() {
    await this.client.quit();
  }
}

/** Publisher only — used by the worker. */
@Global()
@Module({ providers: [RealtimePublisher], exports: [RealtimePublisher] })
export class RealtimePublisherModule {}

/** Gateway + publisher — used by the API. */
@Global()
@Module({ providers: [RealtimeGateway, RealtimePublisher], exports: [RealtimePublisher] })
export class RealtimeModule {}
