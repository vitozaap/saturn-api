import { ApiProperty } from "@nestjs/swagger"
import { Compression, JobStatus } from "../../db/generated/prisma/client"
import { isTerminal, type StreamState } from "../jobs/job.stream"
import { CompressionResponseDto, toCompressionResponse } from "./compression.mapper"

export class CompressionStreamEventDto {
    @ApiProperty({ enum: JobStatus, example: JobStatus.PROCESSING })
    status: JobStatus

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

export function toCompressionStreamEvent(state: StreamState<Compression>): CompressionStreamEventDto {
    const terminal = isTerminal(state.status)
    return {
        status: state.status,
        progress: terminal ? null : state.progress,
        compression: terminal && state.row ? toCompressionResponse(state.row) : null,
    }
}
