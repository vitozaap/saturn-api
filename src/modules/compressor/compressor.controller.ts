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
import { Observable } from "rxjs"
import { RequestCompressionDto } from "./dto/request-compression.dto"
import { RequestCompressionResponseDto } from "./dto/request-compression-response.dto"
import { CompressionResponseDto } from "./compression.mapper"
import { CompressionStreamEventDto } from "./compression.stream"
import { CompressorService } from "./compressor.service"
import { UserSession } from "@thallesp/nestjs-better-auth"
import { ApiAuthErrors } from "../../common/swagger.decorators"
import { ConfirmUploadDto } from "./dto/confirm-upload.dto"
import { RequestDownloadDto } from "./dto/request-download.dto"

@ApiTags("compressor")
@ApiAuthErrors()
@Controller("/compressor")
export class CompressorController {
    constructor(private readonly service: CompressorService) {}

    @Post()
    @ApiOperation({
        summary: "Request a compression",
        description:
            "Creates a PENDING_UPLOAD compression row and returns a presigned S3 URL to upload the source video to.",
    })
    @ApiCreatedResponse({ type: RequestCompressionResponseDto })
    @ApiBadRequestResponse({ description: "Validation failed (e.g. contentType is not a video/* type)." })
    async requestCompression(@Body() requestCompressionDto: RequestCompressionDto, @Session() session: UserSession) {
        return await this.service.requestCompression(session.user.id, requestCompressionDto)
    }

    @Get()
    @ApiOperation({
        summary: "List compressions",
        description:
            "Returns every compression owned by the authenticated user. Deprecated: use GET /history, which also lists conversions and is paginated.",
        deprecated: true,
    })
    @ApiOkResponse({ type: [CompressionResponseDto] })
    async list(@Session() session: UserSession) {
        return await this.service.listCompressions(session.user.id)
    }

    @ApiOperation({
        summary: "Request a download URL",
        description: "Returns a presigned S3 URL to download a COMPLETED compression's output file.",
    })
    @ApiOkResponse({ type: String, description: "Presigned S3 download URL." })
    @ApiNotFoundResponse({ description: "Compression not found, not owned by the user, or not COMPLETED yet." })
    @HttpCode(HttpStatus.OK)
    @Post("download")
    async download(@Body() requestDownloadDto: RequestDownloadDto, @Session() session: UserSession) {
        return await this.service.requestDownload(session.user.id, requestDownloadDto)
    }

    @Sse(":id/stream")
    @ApiOperation({
        summary: "Stream a compression's status and progress",
        description:
            "Server-Sent Events stream (text/event-stream), fed by the BullMQ queue events. The first event is the current state (status from the DB, last reported progress from the job). Then emits on every status or progress change, and closes after the COMPLETED or FAILED event, which carries the full compression. Responds 404 if the compression does not exist or is not owned by the user.",
    })
    @ApiParam({ name: "id", format: "uuid", description: "Compression id." })
    @ApiOkResponse({
        type: CompressionStreamEventDto,
        description: "Each SSE event's data is { status, progress, compression }.",
    })
    @ApiNotFoundResponse({ description: "Compression not found or not owned by the user." })
    async stream(@Param("id") id: string, @Session() session: UserSession): Promise<Observable<MessageEvent>> {
        return await this.service.streamCompression(session.user.id, id)
    }

    @ApiOperation({
        summary: "Update compression status",
        description: "Updates a single compression status and its sourceSize.",
    })
    @ApiOkResponse({ description: "Compression status set to QUEUED." })
    @ApiNotFoundResponse({ description: "Uploaded file not found or not uploaded yet." })
    @ApiConflictResponse({ description: "Invalid ID, compression already queued or not existent." })
    @HttpCode(HttpStatus.OK)
    @Post("confirm-upload")
    async confirmUpload(@Body() confirmUploadDto: ConfirmUploadDto, @Session() session: UserSession) {
        return await this.service.confirmUpload(session.user.id, confirmUploadDto)
    }

    @ApiOperation({
        summary: "Delete a compression",
        description: "Deletes a single compression based on its ID and user ID",
    })
    @ApiNoContentResponse({ description: "Compression successfully deleted." })
    @ApiNotFoundResponse({ description: "Compression ID or UserId not found." })
    @ApiConflictResponse({ description: "Compression is QUEUED or PROCESSING." })
    @ApiParam({ name: "id", format: "uuid", description: "Compression id." })
    @HttpCode(HttpStatus.NO_CONTENT)
    @Delete(":id")
    async deleteCompression(@Param("id") id: string, @Session() session: UserSession) {
        return await this.service.deleteCompression(session.user.id, id)
    }
}
