import { Injectable } from "@nestjs/common"
import { PrismaService } from "../../db/prisma.service"
import { HistoryContract, type UserActions } from "./history.contract"

@Injectable()
export class HistoryRepository implements HistoryContract {
    constructor(private readonly prisma: PrismaService) {}

    async listActionsByUserId(userId: string, cursor: string | undefined, take: number): Promise<UserActions> {
        // Same filter/order on both tables, served by the (userId, id) indexes.
        const where = { userId, ...(cursor ? { id: { lt: cursor } } : {}) }
        const orderBy = { id: "desc" } as const
        const [compressions, conversions] = await Promise.all([
            this.prisma.compression.findMany({ where, orderBy, take }),
            this.prisma.conversion.findMany({ where, orderBy, take }),
        ])
        return { compressions, conversions }
    }
}
