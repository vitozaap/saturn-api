import { QueueEventsListener } from "@nestjs/bullmq"
import { JobEventsHost } from "../jobs/job-events.host"
import { COMPRESSIONS_QUEUE } from "./compressor.queue"

// Queue events of the compressions queue. jobId === compressionId (set by
// CompressionProducer). Handlers and forJob() live in JobEventsHost.
@QueueEventsListener(COMPRESSIONS_QUEUE)
export class CompressionEventsListener extends JobEventsHost {}
