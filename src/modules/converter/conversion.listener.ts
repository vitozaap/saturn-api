import { QueueEventsListener } from "@nestjs/bullmq"
import { JobEventsHost } from "../jobs/job-events.host"
import { CONVERSIONS_QUEUE } from "./converter.queue"

// Queue events of the conversions queue. jobId === conversionId (set by
// ConversionProducer). Handlers and forJob() live in JobEventsHost.
@QueueEventsListener(CONVERSIONS_QUEUE)
export class ConversionEventsListener extends JobEventsHost {}
