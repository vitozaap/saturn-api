import { AUTH_CONFIG } from "./symbols"
import { PrismaService } from "../../db/prisma.service"
import { ConfigService } from "@nestjs/config"
import { betterAuth } from "better-auth/minimal"
import { anonymous, emailOTP, openAPI } from "better-auth/plugins"
import { prismaAdapter } from "@better-auth/prisma-adapter"
import type { Env } from "../env"
import { migrateAnonymousUserData } from "./migrate-anonymous"
import { ResendService } from "../../modules/resend/resend.service"

export const AuthConfigService = {
    provide: AUTH_CONFIG,
    inject: [PrismaService, ConfigService, ResendService],
    useFactory: (prisma: PrismaService, config: ConfigService<Env>, resend: ResendService) => {
        const auth = betterAuth({
            plugins: [
                anonymous({
                    onLinkAccount: async ({ anonymousUser, newUser }) => {
                        await migrateAnonymousUserData(prisma, anonymousUser.user.id, newUser.user.id)
                    },
                }),
                emailOTP({
                    overrideDefaultEmailVerification: true,
                    async sendVerificationOTP({ email, otp, type }) {
                        switch (type) {
                            case "email-verification":
                                await resend.sendOtp(email, otp)
                                break
                            case "forget-password":
                                await resend.sendOtp(email, otp)
                                break
                            case "change-email":
                                // TODO: "change email" email
                                break
                            case "sign-in":
                                // TODO: "sign-in" email
                                break
                        }
                    },
                }),
                openAPI({ disableDefaultReference: true }),
            ],
            trustedOrigins: [config.getOrThrow("WEB_URL")],
            secret: config.getOrThrow("BETTER_AUTH_SECRET"),
            // The web app sends EMAIL_NOT_VERIFIED sign-ins to /verify, so the
            // code has to go out here (default is false: nothing was sent).
            emailVerification: {
                sendOnSignIn: true,
            },
            emailAndPassword: {
                enabled: true,
                requireEmailVerification: true,
                // Signing up again with an existing email returns a generic
                // success (no enumeration) and sends nothing, but the web app
                // goes to /verify all the same: send a fresh code if the
                // account still isn't verified.
                async onExistingUserSignUp({ user }) {
                    if (user.emailVerified) return
                    await auth.api.sendVerificationOTP({ body: { email: user.email, type: "email-verification" } })
                },
            },

            advanced: {
                cookiePrefix: "squish",
            },
            database: prismaAdapter(prisma, {
                provider: "postgresql",
            }),
        })
        return auth
    },
}
