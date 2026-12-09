import type { MessageEvent } from "@nestjs/common"
import type { JobProgress } from "bullmq"
import {
    concatMap,
    defer,
    distinctUntilChanged,
    EMPTY,
    filter,
    map,
    merge,
    type Observable,
    of,
    scan,
    takeWhile,
} from "rxjs"
import { JobStatus } from "../../db/generated/prisma/enums"
import type { JobQueueEvent } from "./job-events.host"

// Anything the worker processes through a queue: a compression or a conversion.
export type JobRow = { status: JobStatus }

// What feeds the stream reducer: a row read from Postgres (snapshot, terminal
// confirmation) or a progress number from the queue events.
export type StreamInput<R extends JobRow> =
    | { kind: "row"; row: R; progress?: number | null }
    | { kind: "progress"; progress: number }

export type StreamState<R extends JobRow> = {
    status: JobStatus
    progress: number | null
    row: R | null
}

// States after which a job no longer changes — the SSE stream closes once one
// of these is reached.
export function isTerminal(status: JobStatus): boolean {
    return status === JobStatus.COMPLETED || status === JobStatus.FAILED
}

// Status only moves forward. Ranks let the reducer drop a stale DB read that
// resolves after a newer queue event (e.g. snapshot says QUEUED but a progress
// event already moved the stream to PROCESSING).
const STATUS_RANK: Record<JobStatus, number> = {
    PENDING_UPLOAD: 0,
    QUEUED: 1,
    PROCESSING: 2,
    COMPLETED: 3,
    FAILED: 3,
    EXPIRED: 3,
}

export function reduceStream<R extends JobRow>(state: StreamState<R> | null, input: StreamInput<R>): StreamState<R> {
    if (input.kind === "progress") {
        // The worker only reports progress after claiming the job, so a
        // progress event means PROCESSING. Ignore stragglers after the end.
        if (state && STATUS_RANK[state.status] > STATUS_RANK.PROCESSING) return state
        return { status: JobStatus.PROCESSING, progress: input.progress, row: state?.row ?? null }
    }

    const { row } = input
    if (state && STATUS_RANK[row.status] < STATUS_RANK[state.status]) return state
    if (state && row.status === state.status) {
        // Same status: live progress wins over the snapshot's stored value.
        return { ...state, row, progress: state.progress ?? input.progress ?? null }
    }
    return {
        status: row.status,
        progress: row.status === JobStatus.PROCESSING ? (input.progress ?? null) : null,
        row,
    }
}

// Contract with the worker: job.updateProgress(n) with n in 0..100.
export function toPercent(data: JobProgress | undefined): number | null {
    if (typeof data !== "number" || !Number.isFinite(data)) return null
    return Math.min(100, Math.max(0, Math.round(data)))
}

export type JobStreamSource<R extends JobRow, E> = {
    // Queue events for this job only (JobEventsHost.forJob).
    events$: Observable<JobQueueEvent>
    // The owned row, or null if it disappeared.
    readRow: () => Promise<R | null>
    // Last progress BullMQ stored on the job (queue.getJob(id).progress).
    readProgress: () => Promise<JobProgress | undefined>
    toEvent: (state: StreamState<R>) => E
}

// Status + progress stream for one job. Callers check ownership before calling
// this, so a missing/foreign row yields a clean 404 instead of an open stream.
export function buildJobStream<R extends JobRow, E>(source: JobStreamSource<R, E>): Observable<MessageEvent> {
    const readRow = (): Observable<StreamInput<R>> =>
        defer(() => source.readRow()).pipe(
            filter((row): row is Awaited<R> => row !== null),
            map((row): StreamInput<R> => ({ kind: "row", row })),
        )

    // progress → straight through, no DB read. completed/failed → one DB read:
    // the worker commits the row before BullMQ emits them, and the row — not
    // the event — is the outcome ('completed' also fires for a skipped
    // duplicate; reading on 'failed' stays correct even if a BullMQ version
    // emits it per attempt).
    const live$ = source.events$.pipe(
        concatMap((e): Observable<StreamInput<R>> => {
            if (e.type !== "progress") return readRow()
            const progress = toPercent(e.data)
            return progress === null ? EMPTY : of({ kind: "progress", progress })
        }),
    )

    // Current state for whoever opens the stream mid-job: status from the DB,
    // last progress from the job. Reading the job failing must not kill the
    // stream — progress just stays null until the next event.
    const snapshot$ = defer(async (): Promise<StreamInput<R> | null> => {
        const [row, progress] = await Promise.all([source.readRow(), source.readProgress().catch(() => undefined)])
        return row ? { kind: "row", row, progress: toPercent(progress) } : null
    }).pipe(filter((input) => input !== null))

    // merge() subscribes in order: the queue listener is attached before the
    // snapshot read starts, so an event landing between the two can't be lost.
    // reduceStream drops a snapshot that resolves late and stale.
    return merge(live$, snapshot$).pipe(
        scan<StreamInput<R>, StreamState<R>, null>(reduceStream, null),
        distinctUntilChanged((prev, curr) => prev.status === curr.status && prev.progress === curr.progress),
        takeWhile((state) => !isTerminal(state.status), true),
        map((state) => ({ data: source.toEvent(state) }) as MessageEvent),
    )
}
