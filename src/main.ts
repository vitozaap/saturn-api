import "reflect-metadata"
import "./config/dotenv"

import { NestFactory } from "@nestjs/core"
import { AppModule } from "./app.module"
import { ObserveInstrument } from "./observe"
import { Logger, ValidationPipe } from "@nestjs/common"
import { env } from "./config/env"
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger"
import { apiReference } from "@scalar/nestjs-api-reference"
import { join } from "node:path"
import type { Response } from "express"

async function bootstrap() {
    const app = await NestFactory.create(AppModule, {
        bodyParser: false,
        instrument: ObserveInstrument,
    })
    // Runs the shutdown hooks on SIGTERM (Railway deploys), so Observe flushes
    // the telemetry it still holds instead of dropping it.
    app.enableShutdownHooks()
    const logger = new Logger(AppModule.name)
    const rawPort = (process.env.PORT ?? "").trim()
    app.useGlobalPipes(new ValidationPipe())
    app.enableCors({
        origin: env.WEB_URL,
        credentials: true,
    })
    const parsedPort = rawPort.length > 0 ? Number(rawPort) : Number.NaN
    const port = Number.isFinite(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 3000
    const config = new DocumentBuilder()
        .setTitle("Saturn")
        .setDescription("Saturn Project API Docs")
        .setVersion("0.1")
        .build()
    const document = SwaggerModule.createDocument(app, config)
    // Same icon as the web app (frontend app/favicon.ico), copied to dist/assets
    // by nest-cli.json. Browsers ask for it on /reference and any other page.
    app.use("/favicon.ico", (_req: unknown, res: Response) =>
        res.sendFile(join(__dirname, "assets", "favicon.ico"), { maxAge: "7d" }),
    )
    app.use(
        "/reference",
        apiReference({
            pageTitle: "Saturn API",
            sources: [
                {
                    default: true,
                    content: document,
                },
                {
                    url: "/api/auth/open-api/generate-schema",
                },
            ],
        }),
    )
    await app.listen(port, "0.0.0.0")
    logger.log(`Server running at http://localhost:${port}`)
}

bootstrap().catch((error) => {
    console.error("Failed to start server", error)
    process.exit(1)
})
