import { BadRequestException, Injectable } from "@nestjs/common"
import { HistoryContract } from "./history.contract"
import { fromCompression, fromConversion, type HistoryItemDto, type HistoryPageDto } from "./history.mapper"

export const DEFAULT_HISTORY_LIMIT = 20
export const MAX_HISTORY_LIMIT = 50

@Injectable()
export class HistoryService {
    constructor(private readonly repository: HistoryContract) {}

    async listHistory(
        userId: string,
        cursor: string | undefined,
        limit = DEFAULT_HISTORY_LIMIT,
    ): Promise<HistoryPageDto> {
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HISTORY_LIMIT) {
            throw new BadRequestException(`limit must be an integer between 1 and ${MAX_HISTORY_LIMIT}`)
        }

        // limit + 1 from each table: the newest `limit` of the union are
        // always among them, and the extra row tells whether a page follows.
        const { compressions, conversions } = await this.repository.listActionsByUserId(userId, cursor, limit + 1)
        const merged: HistoryItemDto[] = [...compressions.map(fromCompression), ...conversions.map(fromConversion)]
        // uuidv7 (lowercase hex) sorts as text in time order.
        merged.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))

        const items = merged.slice(0, limit)
        const hasMore = merged.length > limit
        return { items, nextCursor: hasMore ? items[items.length - 1].id : null }
    }
}
