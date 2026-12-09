import { Test } from "@nestjs/testing"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { S3Service } from "../cloud/s3.service"
import type { Stale } from "../cloud/types"
import { CleanupContract, type JobTable } from "./cleanup.contract"
import { CleanupService } from "./cleanup.service"

describe("CleanupService", () => {
    let service: CleanupService
    const mockRepository = {
        findExpirableBefore: vi.fn(),
        setExpiredRows: vi.fn(),
    } satisfies CleanupContract
    const mockS3 = { deleteMany: vi.fn() }

    const staleByTable: Record<JobTable, Stale[]> = {
        compression: [{ id: "comp-1", sourceKey: "uploads/u1/a/v.mp4", outputKey: null }],
        conversion: [{ id: "conv-1", sourceKey: "uploads/u1/b/IMG.HEIC", outputKey: "converted/u1/conv-1.jpg" }],
    }

    beforeEach(async () => {
        vi.clearAllMocks()
        mockRepository.findExpirableBefore.mockImplementation(async (table: JobTable) => staleByTable[table])
        mockS3.deleteMany.mockImplementation(async (stale: Stale[]) => stale.map((s) => s.id))
        const moduleRef = await Test.createTestingModule({
            providers: [
                CleanupService,
                { provide: CleanupContract, useValue: mockRepository },
                { provide: S3Service, useValue: mockS3 },
            ],
        }).compile()
        service = moduleRef.get(CleanupService)
    })

    it("Should expire unfinished rows of both tables by createdAt", async () => {
        await service.sweepUnfinished()
        for (const table of ["compression", "conversion"] as const) {
            expect(mockRepository.findExpirableBefore).toHaveBeenCalledWith(
                table,
                expect.any(Date),
                ["PENDING_UPLOAD", "FAILED"],
                "createdAt",
            )
        }
        expect(mockRepository.setExpiredRows).toHaveBeenCalledWith("compression", ["comp-1"])
        expect(mockRepository.setExpiredRows).toHaveBeenCalledWith("conversion", ["conv-1"])
    })

    it("Should expire completed rows of both tables by completedAt", async () => {
        await service.sweepCompleted()
        for (const table of ["compression", "conversion"] as const) {
            expect(mockRepository.findExpirableBefore).toHaveBeenCalledWith(
                table,
                expect.any(Date),
                ["COMPLETED"],
                "completedAt",
            )
        }
        expect(mockS3.deleteMany).toHaveBeenCalledWith(staleByTable.conversion)
    })

    it("Should only mark the rows whose objects S3 actually deleted", async () => {
        mockS3.deleteMany.mockResolvedValue([])
        await service.sweepCompleted()
        expect(mockRepository.setExpiredRows).toHaveBeenCalledWith("conversion", [])
    })

    it("Should skip S3 when a table has nothing to expire", async () => {
        mockRepository.findExpirableBefore.mockResolvedValue([])
        await service.sweepUnfinished()
        expect(mockS3.deleteMany).not.toHaveBeenCalled()
        expect(mockRepository.setExpiredRows).not.toHaveBeenCalled()
    })
})
