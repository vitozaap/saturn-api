import { getQueueToken } from "@nestjs/bullmq"
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common"
import { Test } from "@nestjs/testing"
import { firstValueFrom, Subject, toArray } from "rxjs"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Conversion } from "../../db/generated/prisma/client"
import { S3Service } from "../cloud/s3.service"
import type { JobQueueEvent } from "../jobs/job-events.host"
import { ConversionEventsListener } from "./conversion.listener"
import { ConversionProducer } from "./conversion.producer"
import { ConverterContract } from "./converter.contract"
import { CONVERSIONS_QUEUE } from "./converter.queue"
import { ConverterService } from "./converter.service"

function makeRow(overrides: Partial<Conversion> = {}): Conversion {
    return {
        id: "conv-1",
        userId: "u1",
        filename: "IMG_4821.HEIC",
        status: "QUEUED",
        contentType: "image/heic",
        sourceFormat: "HEIC",
        targetFormat: "JPG",
        sourceKey: "uploads/u1/k/IMG_4821.HEIC",
        sourceSize: null,
        outputKey: null,
        outputSize: null,
        error: null,
        createdAt: new Date("2026-01-01"),
        updatedAt: new Date("2026-01-01"),
        completedAt: null,
        ...overrides,
    }
}

describe("ConverterService", () => {
    let service: ConverterService
    const mockS3 = {
        getUploadUrl: vi.fn(),
        generateSourceKey: vi.fn(),
        getObjectSourceSize: vi.fn(),
        getDownloadUrl: vi.fn(),
        deleteKeys: vi.fn(),
    }
    const mockRepository = {
        saveConversion: vi.fn(),
        deleteConversion: vi.fn(),
        findKeysById: vi.fn(),
        findOwnedById: vi.fn(),
        findSourceKeyById: vi.fn(),
        findOutputById: vi.fn(),
        updateStatusById: vi.fn(),
    } satisfies ConverterContract
    let queueEvents: Subject<JobQueueEvent>
    const mockEvents = { forJob: vi.fn(() => queueEvents.asObservable()) }
    const mockQueue = { getJob: vi.fn() }
    const mockProducer = { enqueue: vi.fn() }

    beforeEach(async () => {
        vi.clearAllMocks()
        queueEvents = new Subject<JobQueueEvent>()
        mockQueue.getJob.mockResolvedValue(undefined)
        mockRepository.saveConversion.mockResolvedValue({ id: "conv-1" })
        const moduleRef = await Test.createTestingModule({
            providers: [
                ConverterService,
                { provide: S3Service, useValue: mockS3 },
                { provide: ConverterContract, useValue: mockRepository },
                { provide: ConversionProducer, useValue: mockProducer },
                { provide: ConversionEventsListener, useValue: mockEvents },
                { provide: getQueueToken(CONVERSIONS_QUEUE), useValue: mockQueue },
            ],
        }).compile()
        service = moduleRef.get(ConverterService)
    })

    describe("requestConversion", () => {
        it("Should derive the source format, save the row and return a presigned upload URL", async () => {
            mockS3.generateSourceKey.mockReturnValue("uploads/u1/k/IMG_4821.HEIC")
            mockS3.getUploadUrl.mockResolvedValue("https://signed")
            const result = await service.requestConversion("u1", {
                filename: "IMG_4821.HEIC",
                contentType: "image/heic",
                targetFormat: "JPG",
            })
            expect(mockRepository.saveConversion).toHaveBeenCalledWith("u1", "uploads/u1/k/IMG_4821.HEIC", {
                filename: "IMG_4821.HEIC",
                contentType: "image/heic",
                sourceFormat: "HEIC",
                targetFormat: "JPG",
            })
            expect(mockS3.getUploadUrl).toHaveBeenCalledWith({
                key: "uploads/u1/k/IMG_4821.HEIC",
                contentType: "image/heic",
            })
            expect(result).toEqual({
                conversionId: "conv-1",
                uploadUrl: "https://signed",
                sourceKey: "uploads/u1/k/IMG_4821.HEIC",
            })
        })

        it.each([
            ["an unsupported extension", { filename: "contrato.pdf", contentType: "image/png", targetFormat: "JPG" }],
            [
                "a MIME that contradicts the extension",
                { filename: "a.mp4", contentType: "image/png", targetFormat: "WEBM" },
            ],
            ["a pair outside the matrix", { filename: "a.jpg", contentType: "image/jpeg", targetFormat: "MP3" }],
            ["the same format", { filename: "a.png", contentType: "image/png", targetFormat: "PNG" }],
        ] as const)("Should refuse %s before touching the DB or S3", async (_, dto) => {
            await expect(service.requestConversion("u1", dto)).rejects.toBeInstanceOf(BadRequestException)
            expect(mockRepository.saveConversion).not.toHaveBeenCalled()
            expect(mockS3.getUploadUrl).not.toHaveBeenCalled()
        })
    })

    describe("confirmUpload", () => {
        it("Should store the size, set QUEUED and enqueue", async () => {
            mockRepository.findSourceKeyById.mockResolvedValue({ sourceKey: "uploads/u1/k/a.png" })
            mockS3.getObjectSourceSize.mockResolvedValue(2_400_000n)
            await service.confirmUpload("u1", { conversionId: "conv-1" })
            expect(mockRepository.updateStatusById).toHaveBeenCalledWith("u1", "conv-1", 2_400_000n)
            expect(mockProducer.enqueue).toHaveBeenCalledWith("conv-1")
        })

        it("Should throw NotFound when the conversion is unknown", async () => {
            mockRepository.findSourceKeyById.mockResolvedValue(null)
            await expect(service.confirmUpload("u1", { conversionId: "conv-1" })).rejects.toBeInstanceOf(
                NotFoundException,
            )
            expect(mockProducer.enqueue).not.toHaveBeenCalled()
        })

        it("Should throw NotFound when the upload is missing or empty", async () => {
            mockRepository.findSourceKeyById.mockResolvedValue({ sourceKey: "uploads/u1/k/a.png" })
            for (const size of [null, 0n]) {
                mockS3.getObjectSourceSize.mockResolvedValue(size)
                await expect(service.confirmUpload("u1", { conversionId: "conv-1" })).rejects.toBeInstanceOf(
                    NotFoundException,
                )
            }
            expect(mockRepository.updateStatusById).not.toHaveBeenCalled()
            expect(mockProducer.enqueue).not.toHaveBeenCalled()
        })

        it("Should not enqueue when the row already left PENDING_UPLOAD", async () => {
            mockRepository.findSourceKeyById.mockResolvedValue({ sourceKey: "uploads/u1/k/a.png" })
            mockS3.getObjectSourceSize.mockResolvedValue(10n)
            mockRepository.updateStatusById.mockRejectedValue(new ConflictException())
            await expect(service.confirmUpload("u1", { conversionId: "conv-1" })).rejects.toBeInstanceOf(
                ConflictException,
            )
            expect(mockProducer.enqueue).not.toHaveBeenCalled()
        })
    })

    describe("requestDownload", () => {
        it("Should sign the output with the original name and the target's extension", async () => {
            mockRepository.findOutputById.mockResolvedValue({
                outputKey: "converted/u1/conv-1.jpg",
                filename: "IMG_4821.HEIC",
                targetFormat: "JPG",
            })
            mockS3.getDownloadUrl.mockResolvedValue("https://signed-download")
            const url = await service.requestDownload("u1", { conversionId: "conv-1" })
            expect(mockS3.getDownloadUrl).toHaveBeenCalledWith("converted/u1/conv-1.jpg", "IMG_4821.jpg")
            expect(url).toBe("https://signed-download")
        })

        it("Should throw NotFound when missing, foreign or not COMPLETED", async () => {
            mockRepository.findOutputById.mockResolvedValue(null)
            await expect(service.requestDownload("u1", { conversionId: "conv-1" })).rejects.toBeInstanceOf(
                NotFoundException,
            )
            expect(mockS3.getDownloadUrl).not.toHaveBeenCalled()
        })
    })

    describe("deleteConversion", () => {
        it("Should throw NotFound when the conversion is missing or not owned", async () => {
            mockRepository.findKeysById.mockResolvedValue(null)
            await expect(service.deleteConversion("u1", "conv-1")).rejects.toBeInstanceOf(NotFoundException)
            expect(mockS3.deleteKeys).not.toHaveBeenCalled()
        })

        it("Should throw Conflict while the worker owns the row", async () => {
            for (const status of ["QUEUED", "PROCESSING"] as const) {
                mockRepository.findKeysById.mockResolvedValue(makeRow({ status }))
                await expect(service.deleteConversion("u1", "conv-1")).rejects.toBeInstanceOf(ConflictException)
            }
            expect(mockS3.deleteKeys).not.toHaveBeenCalled()
            expect(mockRepository.deleteConversion).not.toHaveBeenCalled()
        })

        it("Should delete the source and the output, then the row", async () => {
            mockRepository.findKeysById.mockResolvedValue(
                makeRow({ status: "COMPLETED", outputKey: "converted/u1/conv-1.jpg" }),
            )
            await service.deleteConversion("u1", "conv-1")
            expect(mockS3.deleteKeys).toHaveBeenCalledWith(["uploads/u1/k/IMG_4821.HEIC", "converted/u1/conv-1.jpg"])
            expect(mockRepository.deleteConversion).toHaveBeenCalledWith("u1", "conv-1")
        })

        it("Should keep the row when S3 refuses the delete", async () => {
            mockRepository.findKeysById.mockResolvedValue(makeRow({ status: "FAILED" }))
            mockS3.deleteKeys.mockRejectedValue(new Error("S3 down"))
            await expect(service.deleteConversion("u1", "conv-1")).rejects.toThrow("S3 down")
            expect(mockRepository.deleteConversion).not.toHaveBeenCalled()
        })
    })

    describe("streamConversion", () => {
        it("Should throw NotFound when the conversion is missing or not owned", async () => {
            mockRepository.findOwnedById.mockResolvedValue(null)
            await expect(service.streamConversion("u1", "x")).rejects.toBeInstanceOf(NotFoundException)
        })

        it("Should emit the snapshot and close when already terminal", async () => {
            mockRepository.findOwnedById.mockResolvedValue(
                makeRow({ status: "COMPLETED", sourceSize: 3_800_000n, outputSize: 1_100_000n }),
            )
            const events = await firstValueFrom((await service.streamConversion("u1", "conv-1")).pipe(toArray()))
            expect(events).toHaveLength(1)
            expect(events[0].data).toMatchObject({
                status: "COMPLETED",
                progress: null,
                conversion: { outputFilename: "IMG_4821.jpg", sourceSize: "3800000", outputSize: "1100000" },
            })
            expect(mockEvents.forJob).toHaveBeenCalledWith("conv-1")
        })

        it("Should relay progress from the conversions queue and close on completed", async () => {
            mockRepository.findOwnedById
                .mockResolvedValueOnce(makeRow({ status: "QUEUED" })) // ownership check
                .mockResolvedValueOnce(makeRow({ status: "QUEUED" })) // snapshot
                .mockResolvedValue(makeRow({ status: "COMPLETED" }))

            const obs = await service.streamConversion("u1", "conv-1")
            const collected: { status: string; progress: number | null }[] = []
            const done = new Promise<void>((resolve) =>
                obs.subscribe({ next: (e) => collected.push(e.data as (typeof collected)[number]), complete: resolve }),
            )
            await new Promise((r) => setTimeout(r, 0))
            queueEvents.next({ jobId: "conv-1", type: "progress", data: 50 })
            queueEvents.next({ jobId: "conv-1", type: "completed" })
            await done

            expect(collected.map(({ status, progress }) => ({ status, progress }))).toEqual([
                { status: "QUEUED", progress: null },
                { status: "PROCESSING", progress: 50 },
                { status: "COMPLETED", progress: null },
            ])
            expect(mockQueue.getJob).toHaveBeenCalledWith("conv-1")
        })
    })
})
