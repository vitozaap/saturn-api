import { Injectable, Logger } from "@nestjs/common"
import { ConfigService } from "@nestjs/config"
import { Resend } from "resend"
import { Env } from "../../config/env"

const FROM = "Proteu <menezes.victorsantos@outlook.com>"

@Injectable()
export class ResendService {
    private readonly logger = new Logger(ResendService.name)
    // Only production sends email (RESEND_API_KEY is required there, see
    // env.schema.ts). Anywhere else codes go to the log, even with a key set,
    // so local sign-ups never email real addresses.
    private readonly client?: Resend

    constructor(configService: ConfigService<Env>) {
        const production = configService.get("NODE_ENV", { infer: true }) === "production"
        const key = configService.get("RESEND_API_KEY", { infer: true })
        this.client = production && key ? new Resend(key) : undefined
    }

    async sendOtp(email: string, otp: string) {
        if (!this.client) {
            this.logger.log(`[dev] OTP for ${email}: ${otp} (email not sent)`)
            return
        }
        await this.client.emails.send({
            from: FROM,
            to: email,
            subject: "Proteu - Código de Uso Único",
            template: { id: "otp-code", variables: { code: otp } },
        })
    }
}
