import 'dotenv/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import {
  appConfig,
  billingConfig,
  merchantAuthConfig,
  merchantEmailAuthConfig,
  websiteAbuseConfig,
  whatsappCredentialConfig,
} from './config/env';
import { ApplicationLogger, correlateRequest } from './config/logging';

async function bootstrap() {
  let config: ReturnType<typeof appConfig>;
  try {
    config = appConfig();
    // Validate settings currently consumed by provider constructors as well,
    // so failures are reported before Nest wraps them as a generic startup error.
    merchantAuthConfig();
    merchantEmailAuthConfig();
    websiteAbuseConfig();
    whatsappCredentialConfig();
    billingConfig();
  } catch (error) {
    // Configuration errors report variable names and expected formats.
    console.error(
      error instanceof Error
        ? error.message
        : 'Invalid application configuration.',
    );
    process.exitCode = 1;
    return;
  }

  const logger = new ApplicationLogger(config.logLevels);
  let app: NestExpressApplication | undefined;
  try {
    app = await NestFactory.create<NestExpressApplication>(AppModule, {
      rawBody: true,
      abortOnError: false,
      logger,
    });
    app.enableShutdownHooks();
    app.use(correlateRequest);
    app.useBodyParser('raw', {
      limit: '256kb',
      inflate: false,
      type: (request) =>
        request.method === 'POST' &&
        /^\/webhooks\/(?:whatsapp|paystack)\/?(?:\?|$)/i.test(
          request.url ?? '',
        ),
    });
    await app.listen(config.port);
  } catch (error) {
    logger.error(error, 'Bootstrap');
    process.exitCode = 1;
    await app?.close().catch((closeError: unknown) => {
      logger.error(closeError, 'Shutdown');
    });
  }
}
void bootstrap();
