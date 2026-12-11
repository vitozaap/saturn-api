import z from "zod"

export const schema = z
    .object({
        DATABASE_URL: z.url().nonempty(),
        BETTER_AUTH_SECRET: z.string().nonempty(),
        BETTER_AUTH_URL: z.url().nonempty(),
        WEB_URL: z.url().nonempty(),
        BUCKET: z.string().nonempty(),
        UPLOADS_PATH: z.string().nonempty(),
        NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
        // Cloudflare R2 (S3 API): https://<ACCOUNT_ID>.r2.cloudflarestorage.com and
        // the access key pair of an R2 API token scoped to BUCKET.
        S3_ENDPOINT: z.url().nonempty(),
        S3_ACCESS_KEY_ID: z.string().nonempty(),
        S3_SECRET_ACCESS_KEY: z.string().nonempty(),
        // Queue Redis on the VPS (owned by the worker repo): BullMQ producer +
        // QueueEvents (SSE status/progress). Prod: rediss://api:<pass>@<vps>:6380.
        REDIS_QUEUE_URL: z.url().nonempty(),
        // PEM of the private CA that signed the Redis TLS cert. Required with
        // rediss:// (the cert isn't publicly trusted); unset for the plain dev Redis.
        // Escaped "\n" (single-line env UIs) is turned back into newlines.
        REDIS_TLS_CA: z
            .string()
            .transform((pem) => pem.replace(/\\n/g, "\n").trim())
            .pipe(z.string().startsWith("-----BEGIN CERTIFICATE-----"))
            .optional(),
        PRESIGN_DOWNLOAD_TTL: z.coerce.number().int().positive().default(300),
        PRESIGN_UPLOAD_TTL: z.coerce.number().int().positive().default(900),
        // Required in production (see below). Unset in dev: OTP codes are logged
        // instead of emailed (ResendService).
        RESEND_API_KEY: z.string().nonempty().optional(),
        // NestJS Observe key pair (src/observe.ts). Required in production
        // (see below); the agent is off elsewhere.
        OBSERVE_APP_KEY: z.string().nonempty().optional(),
        OBSERVE_APP_SECRET: z.string().nonempty().optional(),
    })
    .superRefine((env, ctx) => {
        if (env.NODE_ENV !== "production") return
        for (const key of ["RESEND_API_KEY", "OBSERVE_APP_KEY", "OBSERVE_APP_SECRET"] as const) {
            if (!env[key]) ctx.addIssue({ code: "custom", path: [key], message: `${key} is required in production` })
        }
        if (env.REDIS_QUEUE_URL.startsWith("rediss://") && !env.REDIS_TLS_CA) {
            ctx.addIssue({ code: "custom", path: ["REDIS_TLS_CA"], message: "REDIS_TLS_CA is required with rediss://" })
        }
    })
