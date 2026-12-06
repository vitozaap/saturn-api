import { OnQueueEvent, QueueEventsHost, QueueEventsListener } from "@nestjs/bullmq"
import { Logger } from "@nestjs/common"
import type { JobProgress } from "bullmq"
import { filter, Observable, Subject } from "rxjs"
import { COMPRESSIONS_QUEUE } from "./compressor.queue"

export type CompressionQueueEvent =
    | { jobId: string; type: "progress"; data: JobProgress }
    | { jobId: string; type: "completed" }
    | { jobId: string; type: "failed" }

// Single QueueEvents connection (XREAD BLOCK on the queue's events stream) for
// the whole API. It receives events for every job; SSE streams pick theirs
// with forJob(). jobId === compressionId (set by CompressionProducer).
@QueueEventsListener(COMPRESSIONS_QUEUE)
export class CompressionEventsListener extends QueueEventsHost {
    private readonly logger = new Logger(CompressionEventsListener.name)
    private readonly events$ = new Subject<CompressionQueueEvent>()

    @OnQueueEvent("progress")
    onProgress({ jobId, data }: { jobId: string; data: JobProgress }) {
        this.events$.next({ jobId, type: "progress", data })
    }

    @OnQueueEvent("completed")
    onCompleted({ jobId }: { jobId: string }) {
        this.events$.next({ jobId, type: "completed" })
    }

    // Fires on EVERY failed attempt, not only the last one. Consumers must not
    // treat it as terminal — the row only becomes FAILED on the last attempt.
    @OnQueueEvent("failed")
    onFailed({ jobId }: { jobId: string }) {
        this.events$.next({ jobId, type: "failed" })
    }

    // QueueEvents is an EventEmitter: an 'error' with no listener would crash
    // the process. The connection keeps retrying on its own.
    @OnQueueEvent("error")
    onError(err: Error) {
        this.logger.error(`queue events error: ${err.message}`)
    }

    forJob(jobId: string): Observable<CompressionQueueEvent> {
        return this.events$.pipe(filter((e) => e.jobId === jobId))
    }
}
