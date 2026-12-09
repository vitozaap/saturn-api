import { BadRequestException, ConflictException, Injectable, MessageEvent, NotFoundException } from "@nestjs/common"
import { InjectQueue } from "@nestjs/bullmq"
import type { Queue } from "bullmq"
import type { Observable } from "rxjs"
import * as Sentry from "@sentry/nestjs"
import { S3Service } from "../cloud/s3.service"
import { buildJobStream } from "../jobs/job.stream"
import { ConverterContract } from "./converter.contract"
import { CONVERSIONS_QUEUE } from "./converter.queue"
import { ConversionProducer } from "./conversion.producer"
import { ConversionEventsListener } from "./conversion.listener"
import { toConversionStreamEvent } from "./conversion.stream"
import {
    formatFromFilename,
    isAllowedConversion,
    listSourceFormats,
    mimeMatchesFormat,
    outputFilename,
} from "./conversion.formats"
import { RequestConversionDto } from "./dto/request-conversion.dto"
import { ConversionIdDto } from "./dto/conversion-id.dto"

@Injectable()
export class ConverterService {
    constructor(
        private readonly s3: S3Service,
        private readonly repository: ConverterContract,
        private readonly events: ConversionEventsListener,
        private readonly producer: ConversionProducer,
        @InjectQueue(CONVERSIONS_QUEUE) private readonly queue: Queue,
    ) {}

    listFormats() {
        return listSourceFormats()
    }

    async requestConversion(userId: string, dto: RequestConversionDto) {
        const sourceFormat = formatFromFilename(dto.filename)
        if (!sourceFormat) throw new BadRequestException("Unsupported source file extension")
        if (!mimeMatchesFormat(dto.contentType, sourceFormat)) {
            throw new BadRequestException(`contentType ${dto.contentType} does not match a ${sourceFormat} file`)
        }
        if (!isAllowedConversion(sourceFormat, dto.targetFormat)) {
            throw new BadRequestException(`Cannot convert ${sourceFormat} to ${dto.targetFormat}`)
        }

        const sourceKey = this.s3.generateSourceKey(userId, dto.filename)
        const conversion = await this.repository.saveConversion(userId, sourceKey, {
            filename: dto.filename,
            contentType: dto.contentType,
            sourceFormat,
            targetFormat: dto.targetFormat,
        })
        const uploadUrl = await this.s3.getUploadUrl({ key: sourceKey, contentType: dto.contentType })
        return { conversionId: conversion.id, uploadUrl, sourceKey }
    }

    async confirmUpload(userId: string, dto: ConversionIdDto) {
        const key = await this.repository.findSourceKeyById(userId, dto.conversionId)
        if (!key?.sourceKey) {
            Sentry.captureMessage("User confirmed an unknown conversion")
            throw new NotFoundException()
        }
        const contentLength = await this.s3.getObjectSourceSize(key.sourceKey)
        if (!contentLength) {
            Sentry.captureMessage("User confirmed a conversion whose upload is missing or empty")
            throw new NotFoundException()
        }
        // PENDING_UPLOAD → QUEUED, Conflict if it already left PENDING_UPLOAD.
        await this.repository.updateStatusById(userId, dto.conversionId, contentLength)
        await this.producer.enqueue(dto.conversionId)
    }

    async streamConversion(userId: string, id: string): Promise<Observable<MessageEvent>> {
        // Ownership check before the SSE headers are committed: clean 404.
        const initial = await this.repository.findOwnedById(userId, id)
        if (!initial) throw new NotFoundException()

        return buildJobStream({
            events$: this.events.forJob(id),
            readRow: () => this.repository.findOwnedById(userId, id),
            readProgress: async () => (await this.queue.getJob(id))?.progress,
            toEvent: toConversionStreamEvent,
        })
    }

    async requestDownload(userId: string, dto: ConversionIdDto) {
        const output = await this.repository.findOutputById(userId, dto.conversionId)
        if (!output) throw new NotFoundException()
        return await this.s3.getDownloadUrl(output.outputKey, outputFilename(output.filename, output.targetFormat))
    }

    async deleteConversion(userId: string, id: string): Promise<void> {
        // Bucket first; the row only goes once its objects are gone.
        const row = await this.repository.findKeysById(userId, id)
        if (!row) throw new NotFoundException()
        if (row.status === "QUEUED" || row.status === "PROCESSING") {
            throw new ConflictException("Conversion is being processed")
        }
        await this.s3.deleteKeys([row.sourceKey, row.outputKey].filter((key) => key !== null))
        await this.repository.deleteConversion(userId, id)
    }
}
