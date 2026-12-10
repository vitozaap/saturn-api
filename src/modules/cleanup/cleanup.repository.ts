import { Injectable } from "@nestjs/common"
import { CleanupContract, ExpirableDateField, type JobTable } from "./cleanup.contract"
import { PrismaService } from "../../db/prisma.service"
import { JobStatus } from "../../db/generated/prisma/enums"
import { Stale } from "../cloud/types"

@Injectable()
export class CleanupRepository implements CleanupContract {
    constructor(private readonly prisma: PrismaService) {}

    async findExpirableBefore(
        table: JobTable,
        cutoff: Date,
        statuses: JobStatus[],
        dateField: ExpirableDateField,
    ): Promise<Stale[]> {
        const args = {
            where: {
                status: { in: statuses },
                // COMPLETED expires by completedAt (age since finish); the others by createdAt (age since upload attempt)
                [dateField]: { lt: cutoff },
            },
            select: { id: true, sourceKey: true, outputKey: true },
        }
        return table === "compression"
            ? await this.prisma.compression.findMany(args)
            : await this.prisma.conversion.findMany(args)
    }

    async setExpiredRows(table: JobTable, rowIds: string[]): Promise<void> {
        if (rowIds.length === 0) return
        const args = { data: { status: JobStatus.EXPIRED }, where: { id: { in: rowIds } } }
        if (table === "compression") await this.prisma.compression.updateMany(args)
        else await this.prisma.conversion.updateMany(args)
    }
}
