import { config } from "dotenv"

// Local development reads .env.local only (`cp .env.example .env.local`), the
// same file compose.dev.yml uses. Never .env: a stray file there with production
// values must not leak into a local run. In production the variables come from
// the environment (Railway) and this file doesn't exist.
config({ path: ".env.local", quiet: true })
