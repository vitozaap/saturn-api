import { ApiProperty } from "@nestjs/swagger"
import type { JobProgress } from "bullmq"
import { Compression, CompressionStatus } from "../../db/generated/prisma/client"
import { CompressionResponseDto, isTerminal, toCompressionResponse } from "./compression.mapper"

export class CompressionStreamEventDto {
    @ApiProperty({ enum: CompressionStatus, example: CompressionStatus.PROCESSING })
    status: CompressionStatus

    @ApiProperty({
        type: Number,
        nullable: true,
        minimum: 0,
        maximum: 100,
        description: "Integer percentage while PROCESSING (null until the worker reports one). Always null otherwise.",
        example: 80,
    })
    progress: number | null

    @ApiProperty({
        type: CompressionResponseDto,
        nullable: true,
        description: "Full compression, present only on the final event (COMPLETED/FAILED). Null otherwise.",
    })
    compression: CompressionResponseDto | null
}

// What feeds the stream reducer: a row read from Postgres (snapshot, terminal
// confirmation, watchdog) or a progress number from the queue events.
export type StreamInput =
    | { kind: "row"; row: Compression; progress?: number | null }
    | { kind: "progress"; progress: number }

export type StreamState = {
    status: CompressionStatus
    progress: number | null
    row: Compression | null
}

// Status only moves forward. Ranks let the reducer drop a stale DB read that
// resolves after a newer queue event (e.g. snapshot says QUEUED but a progress
// event already moved the stream to PROCESSING).
const STATUS_RANK: Record<CompressionStatus, number> = {
    PENDING_UPLOAD: 0,
    QUEUED: 1,
    PROCESSING: 2,
    COMPLETED: 3,
    FAILED: 3,
    EXPIRED: 3,
}

export function reduceStream(state: StreamState | null, input: StreamInput): StreamState {
    if (input.kind === "progress") {
        // The worker only reports progress after claiming the job, so a
        // progress event means PROCESSING. Ignore stragglers after the end.
        if (state && STATUS_RANK[state.status] > STATUS_RANK.PROCESSING) return state
        return { status: CompressionStatus.PROCESSING, progress: input.progress, row: state?.row ?? null }
    }

    const { row } = input
    if (state && STATUS_RANK[row.status] < STATUS_RANK[state.status]) return state
    if (state && row.status === state.status) {
        // Same status: live progress wins over the snapshot's stored value.
        return { ...state, row, progress: state.progress ?? input.progress ?? null }
    }
    return {
        status: row.status,
        progress: row.status === CompressionStatus.PROCESSING ? (input.progress ?? null) : null,
        row,
    }
}

// Contract with the worker: job.updateProgress(n) with n in 0..100.
export function toPercent(data: JobProgress | undefined): number | null {
    if (typeof data !== "number" || !Number.isFinite(data)) return null
    return Math.min(100, Math.max(0, Math.round(data)))
}

export function toStreamEvent(state: StreamState): CompressionStreamEventDto {
    const terminal = isTerminal(state.status)
    return {
        status: state.status,
        progress: terminal ? null : state.progress,
        compression: terminal && state.row ? toCompressionResponse(state.row) : null,
    }
}
