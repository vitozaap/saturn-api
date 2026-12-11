import { Module } from "@nestjs/common"
import { ConfigModule, ConfigService } from "@nestjs/config"
import { Env, validate } from "./config/env"
import { AuthModule } from "@thallesp/nestjs-better-auth"
import { AUTH_CONFIG } from "./config/auth/symbols"
import { AuthConfigModule } from "./config/auth/auth.config.module"
import type { BetterAuthOptions } from "better-auth"
import { CompressorModule } from "./modules/compressor/compressor.module"
import { PrismaModule } from "./db/prisma.module"
import { SentryGlobalFilter, SentryModule } from "@sentry/nestjs/setup"
import { APP_FILTER } from "@nestjs/core"
import { BullModule } from "@nestjs/bullmq"
import { ScheduleModule } from "@nestjs/schedule"
import { CleanupModule } from "./modules/cleanup/cleanup.module"
import { ConverterModule } from "./modules/converter/converter.module"
import { HistoryModule } from "./modules/history/history.module"
@Module({
    imports: [
        SentryModule.forRoot(),
        ConfigModule.forRoot({
            isGlobal: true,
            // Production: no file, everything comes from Railway's environment.
            // Elsewhere: .env.local only (the same file src/config/dotenv.ts
            // loads), never the default .env — a stray .env with production
            // values (e.g. REDIS_TLS_CA) would otherwise leak into local runs.
            ignoreEnvFile: process.env.NODE_ENV === "production",
            envFilePath: ".env.local",
            validate: validate,
        }),
        ScheduleModule.forRoot(),
        BullModule.forRootAsync({
            inject: [ConfigService],
            useFactory: async (configService: ConfigService<Env>) => {
                // Prod: rediss://api:<pass>@<vps>:6380, a cert signed by our own
                // CA (worker repo, scripts/redis-tls.sh) — trust exactly that CA.
                // Dev: plain redis://localhost:6379, no CA. Shared by the
                // producer, the QueueEvents listener and getJob().
                const ca = configService.get("REDIS_TLS_CA", { infer: true })
                return {
                    connection: {
                        url: configService.getOrThrow("REDIS_QUEUE_URL"),
                        maxRetriesPerRequest: null,
                        ...(ca ? { tls: { ca } } : {}),
                    },
                }
            },
        }),
        CompressorModule,
        ConverterModule,
        HistoryModule,
        CleanupModule,
        PrismaModule,
        AuthModule.forRootAsync({
            isGlobal: true,
            imports: [AuthConfigModule],
            inject: [AUTH_CONFIG],
            useFactory: (config: BetterAuthOptions) => ({ auth: config }),
        }),
    ],
    controllers: [],
    providers: [
        {
            provide: APP_FILTER,
            useClass: SentryGlobalFilter,
        },
    ],
})
export class AppModule {}
