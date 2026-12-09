import { ConflictException, Injectable, MessageEvent, NotFoundException } from "@nestjs/common"
import { InjectQueue } from "@nestjs/bullmq"
import type { Queue } from "bullmq"
import type { Observable } from "rxjs"
import { S3Service } from "../cloud/s3.service"
import { CompressorContract } from "./compressor.contract"
import { RequestCompressionDto } from "./dto/request-compression.dto"
import { toCompressionResponse } from "./compression.mapper"
import { ConfirmUploadDto } from "./dto/confirm-upload.dto"
import * as Sentry from "@sentry/nestjs"
import { CompressionProducer } from "./compression.producer"
import { RequestDownloadDto } from "./dto/request-download.dto"
import { CompressionEventsListener } from "./compression.listener"
import { COMPRESSIONS_QUEUE } from "./compressor.queue"
import { toCompressionStreamEvent } from "./compression.stream"
import { buildJobStream } from "../jobs/job.stream"

@Injectable()
export class CompressorService {
    constructor(
        private readonly s3: S3Service,
        private readonly repository: CompressorContract,
        private readonly events: CompressionEventsListener,
        private readonly producer: CompressionProducer,
        @InjectQueue(COMPRESSIONS_QUEUE) private readonly queue: Queue,
    ) {}

    async requestCompression(userId: string, dto: RequestCompressionDto) {
        const sourceKey = this.s3.generateSourceKey(userId, dto.filename)
        const compression = await this.repository.saveCompression(userId, sourceKey, dto)
        const uploadUrl = await this.s3.getUploadUrl({ key: sourceKey, contentType: dto.contentType })
        return {
            compressionId: compression.id,
            uploadUrl,
            sourceKey,
        }
    }

    async deleteCompression(userId: string, id: string): Promise<void> {
        // Will delete first from bucket and if success, will proceed to delete it from database
        const row = await this.repository.findKeysById(userId, id)
        if (!row) throw new NotFoundException()
        if (row.status === "QUEUED" || row.status === "PROCESSING") {
            throw new ConflictException("Compression is being processed")
        }
        // Filters all null keys from row
        await this.s3.deleteKeys([row.sourceKey, row.outputKey].filter((key) => key !== null))
        await this.repository.deleteCompression(userId, id)
    }

    async requestDownload(userId: string, dto: RequestDownloadDto) {
        const key = await this.repository.findOutputKeyById(userId, dto.compressionId)
        if (!key) throw new NotFoundException()
        return await this.s3.getDownloadUrl(key.outputKey, key.filename)
    }

    async listCompressions(userId: string) {
        const rows = await this.repository.findManyByUser(userId)
        return rows.map(toCompressionResponse)
    }

    async streamCompression(userId: string, id: string): Promise<Observable<MessageEvent>> {
        // Ownership check up front, before the SSE headers are committed, so a
        // missing/foreign compression yields a clean 404 instead of an open stream.
        const initial = await this.repository.findOwnedById(userId, id)
        if (!initial) throw new NotFoundException()

        return buildJobStream({
            events$: this.events.forJob(id),
            readRow: () => this.repository.findOwnedById(userId, id),
            readProgress: async () => (await this.queue.getJob(id))?.progress,
            toEvent: toCompressionStreamEvent,
        })
    }

    async confirmUpload(userId: string, dto: ConfirmUploadDto) {
        const key = await this.repository.findSourceKeyById(userId, dto.compressionId)
        if (!key?.sourceKey) {
            Sentry.captureMessage("User sent invalid source key")
            throw new NotFoundException()
        }
        const ContentLength = await this.s3.getObjectSourceSize(key.sourceKey)

        if (ContentLength === null) {
            Sentry.captureMessage("User sent content length with null or 0 value")
            throw new NotFoundException()
        }

        // Will try to update compression status
        await this.repository.updateStatusById(userId, dto.compressionId, ContentLength)

        // Calls producer to enqueue the compression by ID
        await this.producer.enqueue(dto.compressionId)
    }
}
