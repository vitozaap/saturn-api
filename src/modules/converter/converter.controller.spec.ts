import { Test } from "@nestjs/testing"
import type { UserSession } from "@thallesp/nestjs-better-auth"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ConverterController } from "./converter.controller"
import { ConverterService } from "./converter.service"
import type { RequestConversionDto } from "./dto/request-conversion.dto"

const ID = "018f8a1e-7b2c-7000-8000-1c2d3e4f5a6b"
const session = (id: string) => ({ user: { id } }) as unknown as UserSession

describe("ConverterController", () => {
    let controller: ConverterController
    const mockService = {
        listFormats: vi.fn().mockReturnValue([]),
        requestConversion: vi.fn().mockResolvedValue({ conversionId: ID, uploadUrl: "https://url", sourceKey: "k" }),
        confirmUpload: vi.fn().mockResolvedValue(undefined),
        requestDownload: vi.fn().mockResolvedValue("https://download"),
        streamConversion: vi.fn(),
        deleteConversion: vi.fn().mockResolvedValue(undefined),
    }

    beforeEach(async () => {
        vi.clearAllMocks()
        const moduleRef = await Test.createTestingModule({
            controllers: [ConverterController],
            providers: [{ provide: ConverterService, useValue: mockService }],
        }).compile()
        controller = moduleRef.get(ConverterController)
    })

    it("Should take the userId from the session, never from the body", async () => {
        const evilDto = {
            filename: "a.png",
            contentType: "image/png",
            targetFormat: "JPG",
            userId: "evil",
        } as RequestConversionDto
        await controller.requestConversion(evilDto, session("from-session"))
        expect(mockService.requestConversion).toHaveBeenCalledWith("from-session", evilDto)

        await controller.confirmUpload({ conversionId: ID }, session("from-session"))
        expect(mockService.confirmUpload).toHaveBeenCalledWith("from-session", { conversionId: ID })

        await controller.download({ conversionId: ID }, session("from-session"))
        expect(mockService.requestDownload).toHaveBeenCalledWith("from-session", { conversionId: ID })
    })

    it("Should pass the route id and the session user on stream and delete", async () => {
        await controller.stream(ID, session("u1"))
        expect(mockService.streamConversion).toHaveBeenCalledWith("u1", ID)
        await controller.deleteConversion(ID, session("u1"))
        expect(mockService.deleteConversion).toHaveBeenCalledWith("u1", ID)
    })
})
