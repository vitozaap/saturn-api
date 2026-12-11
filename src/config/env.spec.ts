import { describe, expect, it } from "vitest"
import { schema } from "./env.schema"
import z from "zod"

describe("Production environment secrets validation", () => {
    it("Should successfully parse actual runtime environment secrets", () => {
        const parse = schema.safeParse(process.env)
        if (!parse.success) {
            // will show a pretty error message telling which env variable failed
            expect.fail(z.prettifyError(parse.error))
        }
        expect(parse.success).toBeTruthy()
    })
})
