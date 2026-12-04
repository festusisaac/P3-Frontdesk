import './instrument';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { AppConfig } from './config/app-config';
import { RedisIoAdapter } from './realtime/realtime';

async function bootstrap() {
  // rawBody: true → req.rawBody for WhatsApp signature checks (§6.2)
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, bufferLogs: true });
  const cfg = app.get(AppConfig);

  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  app.set('trust proxy', 1); // behind Nginx
  app.use(helmet());
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '2mb' });
  app.enableCors({ origin: cfg.get('CORS_ORIGINS'), credentials: true });

  // Everything under /api except the Meta webhook (§12)
  app.setGlobalPrefix('api', { exclude: ['webhooks/whatsapp'] });

  const ioAdapter = new RedisIoAdapter(app);
  await ioAdapter.connect(cfg.get('REDIS_URL'));
  app.useWebSocketAdapter(ioAdapter);

  if (!cfg.isProd) {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('P3 FrontDesk API').setVersion('0.1').addBearerAuth().build(),
    );
    SwaggerModule.setup('api/docs', app, doc);
  }

  await app.listen(cfg.get('API_PORT'), '0.0.0.0');
}

void bootstrap();
