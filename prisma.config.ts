import { config } from "dotenv"
import { defineConfig } from "prisma/config"

// Same as src/config/dotenv.ts (inlined: the production image ships this file
// without src/). Local runs read .env.local; production uses the environment.
config({ path: ".env.local", quiet: true })

export default defineConfig({
    schema: "prisma/schema.prisma",
    migrations: {
        path: "prisma/migrations",
    },
    datasource: {
        // Migrations go through Neon's direct (non-pooled) connection when it's
        // set (DATABASE_URL_DIRECT, Railway pre-deploy); the app itself always
        // uses DATABASE_URL. Non-connecting commands (generate/format) work
        // without a real URL — fall back to a dummy so CI/Docker don't need one
        // just to run `prisma generate`.
        url: process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL ?? "postgresql://u:p@localhost:5432/db",
    },
})
