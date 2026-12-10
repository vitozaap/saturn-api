import { InjectQueue } from "@nestjs/bullmq"
import { Injectable } from "@nestjs/common"
import { Queue } from "bullmq"
import { CONVERSIONS_QUEUE, CONVERT_JOB, type ConvertJobData } from "./converter.queue"

@Injectable()
export class ConversionProducer {
    constructor(@InjectQueue(CONVERSIONS_QUEUE) private readonly queue: Queue<ConvertJobData>) {}

    async enqueue(conversionId: string) {
        await this.queue.add(
            CONVERT_JOB,
            { conversionId },
            {
                // Dedup: a second confirm for the same row is a no-op.
                jobId: conversionId,
                attempts: 3,
                backoff: { type: "exponential", delay: 5000 },
                removeOnComplete: true,
                removeOnFail: 1000,
            },
        )
    }
}
