import { Test } from "@nestjs/testing"
import type { UserSession } from "@thallesp/nestjs-better-auth"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { HistoryController } from "./history.controller"
import { HistoryService } from "./history.service"

describe("HistoryController", () => {
    let controller: HistoryController
    const mockService = { listHistory: vi.fn().mockResolvedValue({ items: [], nextCursor: null }) }

    beforeEach(async () => {
        vi.clearAllMocks()
        const moduleRef = await Test.createTestingModule({
            controllers: [HistoryController],
            providers: [{ provide: HistoryService, useValue: mockService }],
        }).compile()
        controller = moduleRef.get(HistoryController)
    })

    it("Should list the session user's history with the query's cursor and limit", async () => {
        const session = { user: { id: "u-session" } } as unknown as UserSession
        await controller.list(session, "018f8a1e-7b2c-7000-8000-1c2d3e4f5a6b", 10)
        expect(mockService.listHistory).toHaveBeenCalledWith("u-session", "018f8a1e-7b2c-7000-8000-1c2d3e4f5a6b", 10)
    })
})
