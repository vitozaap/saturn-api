import { plainToInstance } from "class-transformer"
import { validate } from "class-validator"
import { describe, expect, it } from "vitest"
import { RequestConversionDto } from "./request-conversion.dto"

async function validateDto(payload: unknown) {
    return validate(plainToInstance(RequestConversionDto, payload))
}

describe("RequestConversionDto", () => {
    const valid: RequestConversionDto = { filename: "IMG_4821.HEIC", contentType: "image/heic", targetFormat: "JPG" }

    it("Should accept image and video payloads", async () => {
        expect(await validateDto(valid)).toHaveLength(0)
        expect(
            await validateDto({ filename: "a.mov", contentType: "video/quicktime", targetFormat: "MP4" }),
        ).toHaveLength(0)
    })

    it("Should refuse a contentType that is not video/* or image/*", async () => {
        const errors = await validateDto({ ...valid, contentType: "application/pdf" })
        expect(errors[0].property).toBe("contentType")
        expect(errors[0].constraints).toHaveProperty("matches")
    })

    it("Should refuse an unknown or missing targetFormat", async () => {
        expect((await validateDto({ ...valid, targetFormat: "PDF" }))[0].constraints).toHaveProperty("isEnum")
        expect((await validateDto({ filename: "a.png", contentType: "image/png" })).map((e) => e.property)).toContain(
            "targetFormat",
        )
    })

    it("Should refuse an empty or too long filename", async () => {
        expect((await validateDto({ ...valid, filename: "" }))[0].constraints).toHaveProperty("isNotEmpty")
        expect((await validateDto({ ...valid, filename: "a".repeat(256) }))[0].constraints).toHaveProperty("maxLength")
    })
})
