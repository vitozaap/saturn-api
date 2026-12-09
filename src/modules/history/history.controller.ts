import { Controller, Get, ParseIntPipe, ParseUUIDPipe, Query, Session } from "@nestjs/common"
import { ApiBadRequestResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger"
import { UserSession } from "@thallesp/nestjs-better-auth"
import { ApiAuthErrors } from "../../common/swagger.decorators"
import { HistoryPageDto } from "./history.mapper"
import { DEFAULT_HISTORY_LIMIT, HistoryService, MAX_HISTORY_LIMIT } from "./history.service"

@ApiTags("history")
@ApiAuthErrors()
@Controller("/history")
export class HistoryController {
    constructor(private readonly service: HistoryService) {}

    @Get()
    @ApiOperation({
        summary: "List the user's history",
        description:
            "Compressions and conversions of the authenticated user in one list, newest first, paginated by cursor.",
    })
    @ApiQuery({
        name: "cursor",
        required: false,
        format: "uuid",
        description: "nextCursor of the previous page. Omit for the first page.",
    })
    @ApiQuery({
        name: "limit",
        required: false,
        type: Number,
        description: `Page size, 1–${MAX_HISTORY_LIMIT}. Defaults to ${DEFAULT_HISTORY_LIMIT}.`,
    })
    @ApiOkResponse({ type: HistoryPageDto })
    @ApiBadRequestResponse({ description: "cursor is not a UUID or limit is out of range." })
    async list(
        @Session() session: UserSession,
        @Query("cursor", new ParseUUIDPipe({ optional: true })) cursor?: string,
        @Query("limit", new ParseIntPipe({ optional: true })) limit?: number,
    ) {
        return await this.service.listHistory(session.user.id, cursor, limit)
    }
}
