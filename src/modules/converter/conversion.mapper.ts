import { ApiProperty } from "@nestjs/swagger"
import { Conversion, JobStatus, MediaFormat } from "../../db/generated/prisma/client"
import { outputFilename } from "./conversion.formats"

export class ConversionResponseDto {
    @ApiProperty({ format: "uuid", description: "uuidv7 identifier.", example: "018f8a1e-7b2c-7000-8000-1c2d3e4f5a6b" })
    id: string

    @ApiProperty({ example: "IMG_4821.HEIC" })
    filename: string

    @ApiProperty({ description: "Name the converted file is downloaded as.", example: "IMG_4821.jpg" })
    outputFilename: string

    @ApiProperty({ enum: JobStatus, example: JobStatus.PROCESSING })
    status: JobStatus

    @ApiProperty({ example: "image/heic" })
    contentType: string

    @ApiProperty({ enum: MediaFormat, example: MediaFormat.HEIC })
    sourceFormat: MediaFormat

    @ApiProperty({ enum: MediaFormat, example: MediaFormat.JPG })
    targetFormat: MediaFormat

    @ApiProperty({
        type: String,
        nullable: true,
        description: "Source size in bytes. BigInt serialized as a string.",
        example: "3800000",
    })
    sourceSize: string | null

    @ApiProperty({
        type: String,
        nullable: true,
        description: "Output size in bytes. BigInt serialized as a string.",
        example: "1100000",
    })
    outputSize: string | null

    @ApiProperty({ type: String, nullable: true, description: "Failure reason, present only when status is FAILED." })
    error: string | null

    @ApiProperty({ format: "date-time" })
    createdAt: Date

    @ApiProperty({ format: "date-time" })
    updatedAt: Date

    @ApiProperty({ format: "date-time", nullable: true })
    completedAt: Date | null
}

export function toConversionResponse(row: Conversion): ConversionResponseDto {
    return {
        id: row.id,
        filename: row.filename,
        outputFilename: outputFilename(row.filename, row.targetFormat),
        status: row.status,
        contentType: row.contentType,
        sourceFormat: row.sourceFormat,
        targetFormat: row.targetFormat,
        sourceSize: row.sourceSize?.toString() ?? null,
        outputSize: row.outputSize?.toString() ?? null,
        error: row.error,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        completedAt: row.completedAt,
    }
}
