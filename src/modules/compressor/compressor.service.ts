import { ConflictException, Injectable, MessageEvent, NotFoundException } from "@nestjs/common"
import { InjectQueue } from "@nestjs/bullmq"
import type { Queue } from "bullmq"
import {
    concatMap,
    defer,
    distinctUntilChanged,
    EMPTY,
    filter,
    map,
    merge,
    Observable,
    of,
    scan,
    takeWhile,
} from "rxjs"
import { S3Service } from "../cloud/s3.service"
import { CompressorContract } from "./compressor.contract"
import { RequestCompressionDto } from "./dto/request-compression.dto"
import { isTerminal, toCompressionResponse } from "./compression.mapper"
import { ConfirmUploadDto } from "./dto/confirm-upload.dto"
import * as Sentry from "@sentry/nestjs"
import { CompressionProducer } from "./compression.producer"
import { RequestDownloadDto } from "./dto/request-download.dto"
import { CompressionEventsListener } from "./compression.listener"
import { COMPRESSIONS_QUEUE } from "./compressor.queue"
import { reduceStream, StreamInput, StreamState, toPercent, toStreamEvent } from "./compression.stream"
import { Compression } from "../../db/generated/prisma/client"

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

        // Queue events for this job. progress → straight through, no DB read.
        // completed/failed → one DB read: the worker commits the row before
        // BullMQ emits them, and the row — not the event — is the outcome
        // ('completed' also fires for a skipped duplicate; reading on 'failed'
        // stays correct even if a BullMQ version emits it per attempt).
        const live$ = this.events.forJob(id).pipe(
            concatMap((e): Observable<StreamInput> => {
                if (e.type !== "progress") return this.readRow(userId, id)
                const progress = toPercent(e.data)
                return progress === null ? EMPTY : of({ kind: "progress", progress })
            }),
        )

        // Current state for whoever opens the stream mid-job: status from the
        // DB, last progress from the job (BullMQ stores it). getJob failing must
        // not kill the stream — progr  ess just stays null until the next event.
        const snapshot$ = defer(async (): Promise<StreamInput | null> => {
            const [row, job] = await Promise.all([
                this.repository.findOwnedById(userId, id),
                this.queue.getJob(id).catch(() => undefined),
            ])
            return row ? { kind: "row", row, progress: toPercent(job?.progress) } : null
        }).pipe(filter((input) => input !== null))

        // merge() subscribes in order: the queue listener is attached before
        // the snapshot read starts, so an event landing between the two can't
        // be lost. reduceStream drops a snapshot that resolves late and stale.
        return merge(live$, snapshot$).pipe(
            scan<StreamInput, StreamState, null>(reduceStream, null),
            distinctUntilChanged((prev, curr) => prev.status === curr.status && prev.progress === curr.progress),
            takeWhile((state) => !isTerminal(state.status), true),
            map((state) => ({ data: toStreamEvent(state) }) satisfies MessageEvent),
        )
    }

    private readRow(userId: string, id: string): Observable<StreamInput> {
        return defer(() => this.repository.findOwnedById(userId, id)).pipe(
            filter((row): row is Compression => row !== null),
            map((row) => ({ kind: "row", row })),
        )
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
