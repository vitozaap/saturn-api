import { beforeEach, describe, vi, it, expect } from "vitest"
import { firstValueFrom, Subject, toArray } from "rxjs"
import { ConflictException, NotFoundException } from "@nestjs/common"
import { CompressorService } from "./compressor.service"
import { Test } from "@nestjs/testing"
import { S3Service } from "../cloud/s3.service"
import { CompressorContract } from "./compressor.contract"
import { getQueueToken } from "@nestjs/bullmq"
import { Compression } from "../../db/generated/prisma/client"
import { RequestCompressionDto } from "./dto/request-compression.dto"
import { CompressionProducer } from "./compression.producer"
import { CompressionEventsListener } from "./compression.listener"
import type { JobQueueEvent } from "../jobs/job-events.host"
import { COMPRESSIONS_QUEUE } from "./compressor.queue"

function makeRow(overrides: Partial<Compression> = {}): Compression {
    return {
        id: "comp-1",
        userId: "u1",
        filename: "v.mp4",
        status: "QUEUED",
        contentType: "video/mp4",
        sourceKey: "uploads/u1/k/v.mp4",
        sourceSize: null,
        outputKey: null,
        outputSize: null,
        preset: "MID",
        error: null,
        createdAt: new Date("2026-01-01"),
        updatedAt: new Date("2026-01-01"),
        completedAt: null,
        ...overrides,
    }
}

describe("CompressorService", () => {
    let compressorService: CompressorService
    const mockS3 = {
        getUploadUrl: vi.fn(),
        generateSourceKey: vi.fn(),
        getObjectSourceSize: vi.fn(),
        getDownloadUrl: vi.fn(),
        deleteKeys: vi.fn(),
    }
    const mockCompressorRepository = {
        saveCompression: vi.fn().mockResolvedValue({ id: "comp-1" }),
        deleteCompression: vi.fn(),
        findKeysById: vi.fn(),
        findManyByUser: vi.fn(),
        findOwnedById: vi.fn(),
        updateStatusById: vi.fn(),
        findSourceKeyById: vi.fn(),
        findOutputKeyById: vi.fn(),
    } satisfies CompressorContract
    // Queue events for the job under test; tests push into it.
    let queueEvents: Subject<JobQueueEvent>
    const mockEvents = {
        forJob: vi.fn(() => queueEvents.asObservable()),
    }
    const mockQueue = {
        getJob: vi.fn(),
    }
    const mockProducer = {
        enqueue: vi.fn(),
    }

    beforeEach(async () => {
        vi.clearAllMocks()
        queueEvents = new Subject<JobQueueEvent>()
        mockQueue.getJob.mockResolvedValue(undefined)
        const moduleRef = await Test.createTestingModule({
            providers: [
                CompressorService,
                {
                    provide: S3Service,
                    useValue: mockS3,
                },
                {
                    provide: CompressorContract,
                    useValue: mockCompressorRepository,
                },
                {
                    provide: CompressionProducer,
                    useValue: mockProducer,
                },
                {
                    provide: CompressionEventsListener,
                    useValue: mockEvents,
                },
                {
                    provide: getQueueToken(COMPRESSIONS_QUEUE),
                    useValue: mockQueue,
                },
            ],
        }).compile()
        compressorService = moduleRef.get(CompressorService)
    })

    describe("requestCompression", () => {
        it("Should generates a key, save the compression into the db and request a upload Url, then returns it", async () => {
            const dto: RequestCompressionDto = { filename: "v.mp4", contentType: "video/mp4", preset: "MID" }
            mockS3.getUploadUrl.mockResolvedValue("https://signed")
            mockS3.generateSourceKey.mockReturnValue("tmp/u1/key/v.mp4")
            const result = await compressorService.requestCompression("u1", dto)
            expect(mockCompressorRepository.saveCompression).toHaveBeenCalledWith("u1", "tmp/u1/key/v.mp4", dto)
            expect(mockS3.getUploadUrl).toHaveBeenCalledWith({
                key: "tmp/u1/key/v.mp4",
                contentType: "video/mp4",
            })
            expect(result).toEqual({
                compressionId: "comp-1",
                uploadUrl: "https://signed",
                sourceKey: "tmp/u1/key/v.mp4",
            })
        })
    })

    describe("deleteCompression", () => {
        it("Should throw NotFound when the compression is missing or not owned", async () => {
            mockCompressorRepository.findKeysById.mockResolvedValue(null)
            await expect(compressorService.deleteCompression("u1", "comp-1")).rejects.toBeInstanceOf(NotFoundException)
            expect(mockS3.deleteKeys).not.toHaveBeenCalled()
            expect(mockCompressorRepository.deleteCompression).not.toHaveBeenCalled()
        })

        it("Should throw Conflict while the worker still owns the row", async () => {
            for (const status of ["QUEUED", "PROCESSING"] as const) {
                mockCompressorRepository.findKeysById.mockResolvedValue(
                    makeRow({ status, outputKey: "compressed/u1/comp-1" }),
                )
                await expect(compressorService.deleteCompression("u1", "comp-1")).rejects.toBeInstanceOf(
                    ConflictException,
                )
            }
            expect(mockS3.deleteKeys).not.toHaveBeenCalled()
            expect(mockCompressorRepository.deleteCompression).not.toHaveBeenCalled()
        })

        it("Should delete both the source and the output object of a COMPLETED compression", async () => {
            mockCompressorRepository.findKeysById.mockResolvedValue(
                makeRow({ status: "COMPLETED", outputKey: "compressed/u1/comp-1" }),
            )
            await compressorService.deleteCompression("u1", "comp-1")
            expect(mockS3.deleteKeys).toHaveBeenCalledWith(["uploads/u1/k/v.mp4", "compressed/u1/comp-1"])
            expect(mockCompressorRepository.deleteCompression).toHaveBeenCalledWith("u1", "comp-1")
        })

        it("Should delete only the source when there is no output yet", async () => {
            mockCompressorRepository.findKeysById.mockResolvedValue(makeRow({ status: "PENDING_UPLOAD" }))
            await compressorService.deleteCompression("u1", "comp-1")
            expect(mockS3.deleteKeys).toHaveBeenCalledWith(["uploads/u1/k/v.mp4"])
        })

        it("Should keep the row when S3 refuses the delete, so the user can retry", async () => {
            mockCompressorRepository.findKeysById.mockResolvedValue(makeRow({ status: "FAILED" }))
            mockS3.deleteKeys.mockRejectedValue(new Error("S3 down"))
            await expect(compressorService.deleteCompression("u1", "comp-1")).rejects.toThrow("S3 down")
            expect(mockCompressorRepository.deleteCompression).not.toHaveBeenCalled()
        })
    })

    describe("requestDownload", () => {
        it("Should return a presigned download URL for the compression's outputKey", async () => {
            mockCompressorRepository.findOutputKeyById.mockResolvedValue({
                outputKey: "compressed/u1/comp-1",
                filename: "vídeo final.mp4",
            })
            mockS3.getDownloadUrl.mockResolvedValue("https://signed-download")
            const result = await compressorService.requestDownload("u1", { compressionId: "comp-1" })
            expect(mockCompressorRepository.findOutputKeyById).toHaveBeenCalledWith("u1", "comp-1")
            expect(mockS3.getDownloadUrl).toHaveBeenCalledWith("compressed/u1/comp-1", "vídeo final.mp4")
            expect(result).toBe("https://signed-download")
        })

        it("Should throw NotFound when the compression is missing, not owned, or not COMPLETED", async () => {
            mockCompressorRepository.findOutputKeyById.mockResolvedValue(null)
            await expect(compressorService.requestDownload("u1", { compressionId: "comp-1" })).rejects.toBeInstanceOf(
                NotFoundException,
            )
            expect(mockS3.getDownloadUrl).not.toHaveBeenCalled()
        })
    })

    describe("listCompressions", () => {
        it("Should returns the user's compressions mapped to the response shape", async () => {
            mockCompressorRepository.findManyByUser.mockResolvedValue([makeRow({ status: "QUEUED", sourceSize: 100n })])
            const res = await compressorService.listCompressions("u1")
            expect(mockCompressorRepository.findManyByUser).toHaveBeenCalledWith("u1")
            expect(res[0]).toMatchObject({ status: "QUEUED", sourceSize: "100", outputSize: null, ratio: null })
        })
    })

    describe("streamCompression", () => {
        it("Should throw NotFound when the compression is missing or not owned", async () => {
            mockCompressorRepository.findOwnedById.mockResolvedValue(null)
            await expect(compressorService.streamCompression("u1", "x")).rejects.toBeInstanceOf(NotFoundException)
        })

        type StreamData = { status: string; progress: number | null; compression: Record<string, unknown> | null }
        const tick = () => new Promise((r) => setTimeout(r, 0))

        async function collect() {
            const obs = await compressorService.streamCompression("u1", "comp-1")
            const collected: StreamData[] = []
            const done = new Promise<void>((resolve) =>
                obs.subscribe({ next: (e) => collected.push(e.data as StreamData), complete: resolve }),
            )
            await tick() // let the snapshot read resolve
            return { collected, done }
        }
        const statuses = (c: StreamData[]) => c.map(({ status, progress }) => ({ status, progress }))

        it("Should emit the snapshot and close when the state is already terminal", async () => {
            const row = makeRow({ status: "COMPLETED", sourceSize: 100n, outputSize: 40n })
            mockCompressorRepository.findOwnedById.mockResolvedValue(row)
            const obs = await compressorService.streamCompression("u1", "comp-1")
            const events = await firstValueFrom(obs.pipe(toArray()))
            expect(events).toHaveLength(1)
            expect(events[0].data).toMatchObject({
                status: "COMPLETED",
                progress: null,
                compression: { status: "COMPLETED", sourceSize: "100", outputSize: "40", ratio: 0.4 },
            })
            expect(mockEvents.forJob).toHaveBeenCalledWith("comp-1")
        })

        it("Should relay progress without reading the DB, then close on completed", async () => {
            mockCompressorRepository.findOwnedById
                .mockResolvedValueOnce(makeRow({ status: "QUEUED" })) // ownership check
                .mockResolvedValueOnce(makeRow({ status: "QUEUED" })) // snapshot
                .mockResolvedValue(makeRow({ status: "COMPLETED", sourceSize: 100n, outputSize: 40n }))

            const { collected, done } = await collect()
            queueEvents.next({ jobId: "comp-1", type: "progress", data: 40 })
            queueEvents.next({ jobId: "comp-1", type: "progress", data: 80.4 })
            expect(mockCompressorRepository.findOwnedById).toHaveBeenCalledTimes(2)
            queueEvents.next({ jobId: "comp-1", type: "completed" })
            await done

            expect(statuses(collected)).toEqual([
                { status: "QUEUED", progress: null },
                { status: "PROCESSING", progress: 40 },
                { status: "PROCESSING", progress: 80 },
                { status: "COMPLETED", progress: null },
            ])
            expect(collected.at(-1)?.compression).toMatchObject({ outputSize: "40", ratio: 0.4 })
        })

        it("Should keep streaming after a non-final failed attempt and close on the final one", async () => {
            mockCompressorRepository.findOwnedById
                .mockResolvedValueOnce(makeRow({ status: "PROCESSING" })) // ownership check
                .mockResolvedValueOnce(makeRow({ status: "PROCESSING" })) // snapshot
                .mockResolvedValueOnce(makeRow({ status: "PROCESSING" })) // attempt 1 failed, retry pending
                .mockResolvedValue(makeRow({ status: "FAILED", error: "ffmpeg exited code=1" }))

            const { collected, done } = await collect()
            queueEvents.next({ jobId: "comp-1", type: "failed" })
            await tick()
            expect(collected.map((e) => e.status)).toEqual(["PROCESSING"])

            queueEvents.next({ jobId: "comp-1", type: "progress", data: 10 }) // retry running
            queueEvents.next({ jobId: "comp-1", type: "failed" })
            await done

            expect(statuses(collected)).toEqual([
                { status: "PROCESSING", progress: null },
                { status: "PROCESSING", progress: 10 },
                { status: "FAILED", progress: null },
            ])
            expect(collected.at(-1)?.compression).toMatchObject({ error: "ffmpeg exited code=1" })
        })

        it("Should give a late joiner the last progress stored on the job", async () => {
            mockCompressorRepository.findOwnedById.mockResolvedValue(makeRow({ status: "PROCESSING" }))
            mockQueue.getJob.mockResolvedValue({ progress: 55 })

            const { collected } = await collect()

            expect(collected).toEqual([{ status: "PROCESSING", progress: 55, compression: null }])
            expect(mockQueue.getJob).toHaveBeenCalledWith("comp-1")
        })

        it("Should still emit the snapshot when reading the job from Redis fails", async () => {
            mockCompressorRepository.findOwnedById.mockResolvedValue(makeRow({ status: "PROCESSING" }))
            mockQueue.getJob.mockRejectedValue(new Error("redis down"))

            const { collected } = await collect()

            expect(collected).toEqual([{ status: "PROCESSING", progress: null, compression: null }])
        })
    })

    describe("ConfirmUpload", () => {
        it("Should throws a NotFoundException when key does not exist", async () => {
            mockCompressorRepository.findSourceKeyById.mockResolvedValue(null)
            mockS3.getObjectSourceSize.mockResolvedValue(1_000_000)
            mockCompressorRepository.updateStatusById.mockResolvedValue(null)
            await expect(compressorService.confirmUpload("user-id", { compressionId: "comp-id" })).rejects.toThrow(
                NotFoundException,
            )
        })

        it("Should throws a NotFoundException when ContentLength is null or 0", async () => {
            mockCompressorRepository.findSourceKeyById.mockResolvedValue("/key/test")
            mockS3.getObjectSourceSize.mockResolvedValue(0)
            mockCompressorRepository.updateStatusById.mockResolvedValue(null)
            await expect(compressorService.confirmUpload("user-id", { compressionId: "comp-id" })).rejects.toThrow(
                NotFoundException,
            )
            mockS3.getObjectSourceSize.mockResolvedValue(null)
            await expect(compressorService.confirmUpload("user-id", { compressionId: "comp-id" })).rejects.toThrow(
                NotFoundException,
            )
        })
    })
})
