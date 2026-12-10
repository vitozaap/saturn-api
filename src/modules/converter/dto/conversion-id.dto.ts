import { ApiProperty } from "@nestjs/swagger"
import { IsNotEmpty, IsUUID } from "class-validator"

// Body of confirm-upload and download.
export class ConversionIdDto {
    @ApiProperty({
        format: "uuid",
        description: "id of the conversion.",
        example: "018f8a1e-7b2c-7000-8000-1c2d3e4f5a6b",
    })
    @IsUUID()
    @IsNotEmpty()
    conversionId: string
}
