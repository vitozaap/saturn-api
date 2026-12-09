import { ApiProperty } from "@nestjs/swagger"
import { Conversion, JobStatus } from "../../db/generated/prisma/client"
import { isTerminal, type StreamState } from "../jobs/job.stream"
import { ConversionResponseDto, toConversionResponse } from "./conversion.mapper"

export class ConversionStreamEventDto {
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
        type: ConversionResponseDto,
        nullable: true,
        description: "Full conversion, present only on the final event (COMPLETED/FAILED). Null otherwise.",
    })
    conversion: ConversionResponseDto | null
}

export function toConversionStreamEvent(state: StreamState<Conversion>): ConversionStreamEventDto {
    const terminal = isTerminal(state.status)
    return {
        status: state.status,
        progress: terminal ? null : state.progress,
        conversion: terminal && state.row ? toConversionResponse(state.row) : null,
    }
}
