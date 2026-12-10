import { ApiProperty } from "@nestjs/swagger"
import { type Compression, type Conversion, JobStatus, MediaFormat, Preset } from "../../db/generated/prisma/client"
import { outputFilename } from "../converter/conversion.formats"

export type HistoryKind = "COMPRESSION" | "CONVERSION"

// One row of the unified history. Fields shared by both jobs are always set;
// the type-specific ones are null for the other kind.
export class HistoryItemDto {
    @ApiProperty({ enum: ["COMPRESSION", "CONVERSION"], example: "CONVERSION" })
    kind: HistoryKind

    @ApiProperty({ format: "uuid", description: "uuidv7 identifier.", example: "018f8a1e-7b2c-7000-8000-1c2d3e4f5a6b" })
    id: string

    @ApiProperty({ example: "IMG_4821.HEIC" })
    filename: string

    @ApiProperty({
        description: "Name the output is downloaded as (same as filename for a compression).",
        example: "IMG_4821.jpg",
    })
    outputFilename: string

    @ApiProperty({ enum: JobStatus, example: JobStatus.COMPLETED })
    status: JobStatus

    @ApiProperty({ example: "image/heic" })
    contentType: string

    @ApiProperty({ type: String, nullable: true, description: "Bytes, BigInt serialized as a string." })
    sourceSize: string | null

    @ApiProperty({ type: String, nullable: true, description: "Bytes, BigInt serialized as a string." })
    outputSize: string | null

    @ApiProperty({ type: String, nullable: true, description: "Failure reason, present only when status is FAILED." })
    error: string | null

    @ApiProperty({ format: "date-time" })
    createdAt: Date

    @ApiProperty({ format: "date-time" })
    updatedAt: Date

    @ApiProperty({ format: "date-time", nullable: true })
    completedAt: Date | null

    @ApiProperty({ enum: Preset, nullable: true, description: "COMPRESSION only." })
    preset: Preset | null

    @ApiProperty({
        type: Number,
        nullable: true,
        description: "COMPRESSION only. Derived outputSize / sourceSize.",
        example: 0.33,
    })
    ratio: number | null

    @ApiProperty({ enum: MediaFormat, nullable: true, description: "CONVERSION only." })
    sourceFormat: MediaFormat | null

    @ApiProperty({ enum: MediaFormat, nullable: true, description: "CONVERSION only." })
    targetFormat: MediaFormat | null
}

export class HistoryPageDto {
    @ApiProperty({ type: [HistoryItemDto], description: "Newest first." })
    items: HistoryItemDto[]

    @ApiProperty({
        type: String,
        nullable: true,
        format: "uuid",
        description: "Pass as ?cursor= to get the next page. Null on the last page.",
    })
    nextCursor: string | null
}

type CommonRow = Compression | Conversion

function common(row: CommonRow) {
    return {
        id: row.id,
        filename: row.filename,
        status: row.status,
        contentType: row.contentType,
        sourceSize: row.sourceSize?.toString() ?? null,
        outputSize: row.outputSize?.toString() ?? null,
        error: row.error,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        completedAt: row.completedAt,
    }
}

export function fromCompression(row: Compression): HistoryItemDto {
    return {
        kind: "COMPRESSION",
        ...common(row),
        outputFilename: row.filename,
        preset: row.preset,
        ratio:
            row.sourceSize != null && row.outputSize != null && row.sourceSize > 0n
                ? Number(row.outputSize) / Number(row.sourceSize)
                : null,
        sourceFormat: null,
        targetFormat: null,
    }
}

export function fromConversion(row: Conversion): HistoryItemDto {
    return {
        kind: "CONVERSION",
        ...common(row),
        outputFilename: outputFilename(row.filename, row.targetFormat),
        preset: null,
        ratio: null,
        sourceFormat: row.sourceFormat,
        targetFormat: row.targetFormat,
    }
}
