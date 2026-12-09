import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    MessageEvent,
    Param,
    Post,
    Session,
    Sse,
} from "@nestjs/common"
import {
    ApiBadRequestResponse,
    ApiConflictResponse,
    ApiCreatedResponse,
    ApiNoContentResponse,
    ApiNotFoundResponse,
    ApiOkResponse,
    ApiOperation,
    ApiParam,
    ApiTags,
} from "@nestjs/swagger"
import { AllowAnonymous, UserSession } from "@thallesp/nestjs-better-auth"
import { Observable } from "rxjs"
import { ApiAuthErrors } from "../../common/swagger.decorators"
import { ConverterService } from "./converter.service"
import { ConversionStreamEventDto } from "./conversion.stream"
import { RequestConversionDto } from "./dto/request-conversion.dto"
import { RequestConversionResponseDto } from "./dto/request-conversion-response.dto"
import { ConversionIdDto } from "./dto/conversion-id.dto"
import { ConversionFormatDto } from "./dto/conversion-format.dto"

@ApiTags("converter")
@Controller("/converter")
export class ConverterController {
    constructor(private readonly service: ConverterService) {}

    @Get("formats")
    @AllowAnonymous()
    @ApiOperation({
        summary: "List conversion formats",
        description:
            "Every accepted source format, the file extensions that map to it and the formats it can be converted to. Public.",
    })
    @ApiOkResponse({ type: [ConversionFormatDto] })
    listFormats() {
        return this.service.listFormats()
    }

    @Post()
    @ApiAuthErrors()
    @ApiOperation({
        summary: "Request a conversion",
        description:
            "Creates a PENDING_UPLOAD conversion row and returns a presigned S3 URL to upload the source file to. The source format comes from the filename's extension.",
    })
    @ApiCreatedResponse({ type: RequestConversionResponseDto })
    @ApiBadRequestResponse({
        description:
            "Validation failed: unsupported extension, contentType not matching it, or a target not allowed for the source.",
    })
    async requestConversion(@Body() dto: RequestConversionDto, @Session() session: UserSession) {
        return await this.service.requestConversion(session.user.id, dto)
    }

    @Post("confirm-upload")
    @ApiAuthErrors()
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: "Confirm a conversion's upload",
        description: "Checks the uploaded object, stores its size, sets the conversion QUEUED and enqueues it.",
    })
    @ApiOkResponse({ description: "Conversion set to QUEUED." })
    @ApiNotFoundResponse({ description: "Conversion not found, or the file was not uploaded yet." })
    @ApiConflictResponse({ description: "Conversion is no longer PENDING_UPLOAD." })
    async confirmUpload(@Body() dto: ConversionIdDto, @Session() session: UserSession) {
        return await this.service.confirmUpload(session.user.id, dto)
    }

    @Post("download")
    @ApiAuthErrors()
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: "Request a download URL",
        description:
            "Returns a presigned S3 URL to download a COMPLETED conversion's output, named after the original file with the new extension.",
    })
    @ApiOkResponse({ type: String, description: "Presigned S3 download URL." })
    @ApiNotFoundResponse({ description: "Conversion not found, not owned by the user, or not COMPLETED yet." })
    async download(@Body() dto: ConversionIdDto, @Session() session: UserSession) {
        return await this.service.requestDownload(session.user.id, dto)
    }

    @Sse(":id/stream")
    @ApiAuthErrors()
    @ApiOperation({
        summary: "Stream a conversion's status and progress",
        description:
            "Server-Sent Events stream (text/event-stream), fed by the BullMQ queue events. The first event is the current state. Then emits on every status or progress change, and closes after the COMPLETED or FAILED event, which carries the full conversion. Responds 404 if the conversion does not exist or is not owned by the user.",
    })
    @ApiParam({ name: "id", format: "uuid", description: "Conversion id." })
    @ApiOkResponse({
        type: ConversionStreamEventDto,
        description: "Each SSE event's data is { status, progress, conversion }.",
    })
    @ApiNotFoundResponse({ description: "Conversion not found or not owned by the user." })
    async stream(@Param("id") id: string, @Session() session: UserSession): Promise<Observable<MessageEvent>> {
        return await this.service.streamConversion(session.user.id, id)
    }

    @Delete(":id")
    @ApiAuthErrors()
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiOperation({
        summary: "Delete a conversion",
        description: "Deletes the conversion's objects from S3, then its row.",
    })
    @ApiParam({ name: "id", format: "uuid", description: "Conversion id." })
    @ApiNoContentResponse({ description: "Conversion deleted." })
    @ApiNotFoundResponse({ description: "Conversion not found or not owned by the user." })
    @ApiConflictResponse({ description: "Conversion is QUEUED or PROCESSING." })
    async deleteConversion(@Param("id") id: string, @Session() session: UserSession) {
        return await this.service.deleteConversion(session.user.id, id)
    }
}
