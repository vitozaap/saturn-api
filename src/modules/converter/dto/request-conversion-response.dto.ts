import { ApiProperty } from "@nestjs/swagger"

export class RequestConversionResponseDto {
    @ApiProperty({
        format: "uuid",
        description: "uuidv7 of the created conversion row.",
        example: "018f8a1e-7b2c-7000-8000-1c2d3e4f5a6b",
    })
    conversionId: string

    @ApiProperty({
        description: "Presigned S3 PUT URL to upload the source file to.",
        example: "https://<account-id>.r2.cloudflarestorage.com/<bucket>/uploads/...",
    })
    uploadUrl: string

    @ApiProperty({
        description: "S3 object key the source file will be stored under.",
        example: "uploads/user-id/uuid/IMG_4821.HEIC",
    })
    sourceKey: string
}
