import 'reflect-metadata';
import {Logger} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {NestExpressApplication} from '@nestjs/platform-express';
import {DocumentBuilder, SwaggerModule} from '@nestjs/swagger';
import {cleanupOpenApiDoc} from 'nestjs-zod';
import {AppModule} from './app.module';
import {pool} from './database';
import {runMigrations} from './database/migrate';
import {environment} from './environment';

async function bootstrap() {
    const logger = new Logger('Bootstrap');

    if (environment.MIGRATE_ON_START) await runMigrations();

    const app = await NestFactory.create<NestExpressApplication>(AppModule, {bodyParser: false});
    // A first sync lists every file of the bridge: up to 150,000 entries.
    app.useBodyParser('json', {limit: '64mb'});
    app.enableCors({origin: environment.PORTAL_ORIGIN, credentials: true});
    app.enableShutdownHooks();

    const document = SwaggerModule.createDocument(app, new DocumentBuilder()
        .setTitle('Curify API: bridges and files')
        .setDescription('A simplified, runnable version of the bridge and files part of the Curify API.')
        .setVersion('1.0.0')
        .addBearerAuth({type: 'http', scheme: 'bearer', description: 'ADMIN_TOKEN'}, 'admin')
        .build());
    SwaggerModule.setup('docs', app, cleanupOpenApiDoc(document));

    app.getHttpServer().on('close', () => void pool.end());

    await app.listen(environment.PORT, '0.0.0.0');
    logger.log(`listening on :${environment.PORT} (Swagger UI at /docs)`);
}

void bootstrap().catch(e => {
    console.error(e);
    process.exit(1);
});
