import { OnQueueEvent, QueueEventsHost } from "@nestjs/bullmq"
import { Logger } from "@nestjs/common"
import type { JobProgress } from "bullmq"
import { filter, type Observable, Subject } from "rxjs"

export type JobQueueEvent =
    | { jobId: string; type: "progress"; data: JobProgress }
    | { jobId: string; type: "completed" }
    | { jobId: string; type: "failed" }

// One QueueEvents connection (XREAD BLOCK on the queue's events stream) per
// queue for the whole API. It receives events for every job; SSE streams pick
// theirs with forJob(). jobId === row id (set by the producers).
//
// Subclasses only add @QueueEventsListener(QUEUE_NAME): the explorer of
// @nestjs/bullmq scans the whole prototype chain, so the handlers below are
// registered for each subclass.
export abstract class JobEventsHost extends QueueEventsHost {
    private readonly logger = new Logger(this.constructor.name)
    private readonly events$ = new Subject<JobQueueEvent>()

    @OnQueueEvent("progress")
    onProgress({ jobId, data }: { jobId: string; data: JobProgress }) {
        this.events$.next({ jobId, type: "progress", data })
    }

    @OnQueueEvent("completed")
    onCompleted({ jobId }: { jobId: string }) {
        this.events$.next({ jobId, type: "completed" })
    }

    // On BullMQ 5.x (verified on 5.80) this fires only when the job fails for
    // good: an attempt that will be retried emits 'delayed' instead. Consumers
    // still read the row rather than trusting the event alone, which stays
    // correct if a future version emits it per attempt.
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

    forJob(jobId: string): Observable<JobQueueEvent> {
        return this.events$.pipe(filter((e) => e.jobId === jobId))
    }
}
