import { describe, expect, it } from "vitest"
import { Compression } from "../../db/generated/prisma/client"
import { reduceStream, StreamState, toPercent } from "./compression.stream"

function row(status: Compression["status"]): Compression {
    return { id: "comp-1", status } as Compression
}

describe("reduceStream", () => {
    it("Should drop a stale snapshot that resolves after a progress event", () => {
        const processing: StreamState = { status: "PROCESSING", progress: 30, row: null }
        expect(reduceStream(processing, { kind: "row", row: row("QUEUED") })).toBe(processing)
    })

    it("Should keep live progress over the snapshot's stored value for the same status", () => {
        const processing: StreamState = { status: "PROCESSING", progress: 70, row: null }
        const next = reduceStream(processing, { kind: "row", row: row("PROCESSING"), progress: 50 })
        expect(next.progress).toBe(70)
    })

    it("Should ignore progress that arrives after a terminal state", () => {
        const done: StreamState = { status: "COMPLETED", progress: null, row: row("COMPLETED") }
        expect(reduceStream(done, { kind: "progress", progress: 99 })).toBe(done)
    })

    it("Should let progress go back down on a retry", () => {
        const processing: StreamState = { status: "PROCESSING", progress: 90, row: null }
        expect(reduceStream(processing, { kind: "progress", progress: 5 }).progress).toBe(5)
    })
})

describe("toPercent", () => {
    it("Should round and clamp numbers to 0..100", () => {
        expect(toPercent(42.6)).toBe(43)
        expect(toPercent(-3)).toBe(0)
        expect(toPercent(140)).toBe(100)
    })

    it("Should return null for anything that is not a finite number", () => {
        expect(toPercent(undefined)).toBeNull()
        expect(toPercent(Number.NaN)).toBeNull()
        expect(toPercent({ percent: 10 })).toBeNull()
        expect(toPercent("50")).toBeNull()
    })
})
