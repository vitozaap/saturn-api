import { BadRequestException } from "@nestjs/common"
import { Test } from "@nestjs/testing"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Compression, Conversion } from "../../db/generated/prisma/client"
import { HistoryContract } from "./history.contract"
import { HistoryService } from "./history.service"

// uuidv7-like ids: the leading hex is the timestamp, so a higher number is newer.
const id = (n: number) => `0190${n.toString(16).padStart(4, "0")}-0000-7000-8000-000000000000`

function compression(n: number, overrides: Partial<Compression> = {}): Compression {
    return {
        id: id(n),
        userId: "u1",
        filename: `video-${n}.mp4`,
        status: "COMPLETED",
        contentType: "video/mp4",
        sourceKey: `uploads/u1/${n}/video.mp4`,
        sourceSize: 200n,
        outputKey: `compressed/u1/${n}`,
        outputSize: 50n,
        error: null,
        preset: "MID",
        createdAt: new Date(n),
        updatedAt: new Date(n),
        completedAt: new Date(n),
        ...overrides,
    }
}

function conversion(n: number, overrides: Partial<Conversion> = {}): Conversion {
    return {
        id: id(n),
        userId: "u1",
        filename: `IMG_${n}.HEIC`,
        status: "COMPLETED",
        contentType: "image/heic",
        sourceFormat: "HEIC",
        targetFormat: "JPG",
        sourceKey: `uploads/u1/${n}/IMG.HEIC`,
        sourceSize: 3_800_000n,
        outputKey: `converted/u1/${n}.jpg`,
        outputSize: 1_100_000n,
        error: null,
        createdAt: new Date(n),
        updatedAt: new Date(n),
        completedAt: new Date(n),
        ...overrides,
    }
}

// Mimics the repository: each table newest first, `id < cursor`, `take` rows.
function fakeRepository(compressions: Compression[], conversions: Conversion[]) {
    const page = <T extends { id: string }>(rows: T[], cursor: string | undefined, take: number) =>
        rows
            .filter((r) => !cursor || r.id < cursor)
            .sort((a, b) => (a.id < b.id ? 1 : -1))
            .slice(0, take)
    return {
        listActionsByUserId: vi.fn(async (_userId: string, cursor: string | undefined, take: number) => ({
            compressions: page(compressions, cursor, take),
            conversions: page(conversions, cursor, take),
        })),
    } satisfies HistoryContract
}

async function makeService(repository: HistoryContract) {
    const moduleRef = await Test.createTestingModule({
        providers: [HistoryService, { provide: HistoryContract, useValue: repository }],
    }).compile()
    return moduleRef.get(HistoryService)
}

describe("HistoryService", () => {
    let repository: ReturnType<typeof fakeRepository>
    let service: HistoryService

    beforeEach(async () => {
        repository = fakeRepository(
            [compression(1), compression(4), compression(5), compression(8)],
            [conversion(2), conversion(3), conversion(6), conversion(7)],
        )
        service = await makeService(repository)
    })

    it("Should interleave both tables newest first", async () => {
        const page = await service.listHistory("u1", undefined, 10)
        expect(page.items.map((i) => [i.kind, i.id])).toEqual([
            ["COMPRESSION", id(8)],
            ["CONVERSION", id(7)],
            ["CONVERSION", id(6)],
            ["COMPRESSION", id(5)],
            ["COMPRESSION", id(4)],
            ["CONVERSION", id(3)],
            ["CONVERSION", id(2)],
            ["COMPRESSION", id(1)],
        ])
        expect(page.nextCursor).toBeNull()
    })

    it("Should ask each table for limit + 1 rows", async () => {
        await service.listHistory("u1", undefined, 3)
        expect(repository.listActionsByUserId).toHaveBeenCalledWith("u1", undefined, 4)
    })

    it("Should walk every row exactly once across pages", async () => {
        const seen: string[] = []
        let cursor: string | undefined
        let pages = 0
        do {
            const page = await service.listHistory("u1", cursor, 3)
            seen.push(...page.items.map((i) => i.id))
            cursor = page.nextCursor ?? undefined
            pages++
        } while (cursor)
        expect(pages).toBe(3)
        expect(seen).toEqual([8, 7, 6, 5, 4, 3, 2, 1].map(id))
    })

    it("Should return no cursor when the last page is exactly full", async () => {
        const page = await service.listHistory("u1", id(5), 4)
        expect(page.items.map((i) => i.id)).toEqual([4, 3, 2, 1].map(id))
        expect(page.nextCursor).toBeNull()
    })

    it("Should work when one table is empty", async () => {
        service = await makeService(fakeRepository([], [conversion(2), conversion(1)]))
        const page = await service.listHistory("u1", undefined, 1)
        expect(page.items.map((i) => i.id)).toEqual([id(2)])
        expect(page.nextCursor).toBe(id(2))
    })

    it("Should map each kind with its own fields", async () => {
        const page = await service.listHistory("u1", undefined, 10)
        expect(page.items.find((i) => i.id === id(8))).toMatchObject({
            kind: "COMPRESSION",
            outputFilename: "video-8.mp4",
            preset: "MID",
            ratio: 0.25,
            sourceSize: "200",
            sourceFormat: null,
            targetFormat: null,
        })
        expect(page.items.find((i) => i.id === id(7))).toMatchObject({
            kind: "CONVERSION",
            outputFilename: "IMG_7.jpg",
            sourceFormat: "HEIC",
            targetFormat: "JPG",
            outputSize: "1100000",
            preset: null,
            ratio: null,
        })
    })

    it.each([0, -1, 51, 2.5])("Should refuse limit %s", async (limit) => {
        await expect(service.listHistory("u1", undefined, limit)).rejects.toBeInstanceOf(BadRequestException)
        expect(repository.listActionsByUserId).not.toHaveBeenCalled()
    })

    it("Should default to 20 items", async () => {
        await service.listHistory("u1", undefined)
        expect(repository.listActionsByUserId).toHaveBeenCalledWith("u1", undefined, 21)
    })
})
