import { ApiProperty } from "@nestjs/swagger"
import { IsEnum, IsNotEmpty, IsString, Matches, MaxLength } from "class-validator"
import { MediaFormat } from "../../../db/generated/prisma/enums"

export class RequestConversionDto {
    @ApiProperty({
        maxLength: 255,
        description: "Original file name; its extension decides the source format and it is embedded in the S3 key.",
        example: "IMG_4821.HEIC",
    })
    @IsString()
    @IsNotEmpty()
    @MaxLength(255)
    filename: string

    @ApiProperty({
        pattern: "^(video|image)/",
        description: "MIME type the upload is signed with; must be video/* or image/* and match the extension.",
        example: "image/heic",
    })
    @IsString()
    @Matches(/^(video|image)\//)
    contentType: string

    @ApiProperty({
        enum: MediaFormat,
        description: "Format to convert to. Must be allowed for the source format (see GET /converter/formats).",
        example: MediaFormat.JPG,
    })
    @IsEnum(MediaFormat)
    targetFormat: MediaFormat
}
