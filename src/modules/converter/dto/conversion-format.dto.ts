import { ApiProperty } from "@nestjs/swagger"
import { MediaFormat } from "../../../db/generated/prisma/enums"

export class ConversionFormatDto {
    @ApiProperty({ enum: MediaFormat, example: MediaFormat.MOV })
    format: MediaFormat

    @ApiProperty({ enum: ["VIDEO", "IMAGE"], example: "VIDEO" })
    kind: "VIDEO" | "IMAGE"

    @ApiProperty({
        type: [String],
        description: "Source file extensions mapped to this format (lowercase, no dot).",
        example: ["mov"],
    })
    extensions: string[]

    @ApiProperty({
        enum: MediaFormat,
        isArray: true,
        description: "Formats this one can be converted to.",
        example: ["MP4", "WEBM", "MKV", "GIF", "MP3", "M4A", "WAV"],
    })
    targets: MediaFormat[]
}
