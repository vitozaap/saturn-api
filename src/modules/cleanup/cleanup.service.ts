import { Injectable } from "@nestjs/common"
import { Cron, CronExpression } from "@nestjs/schedule"
import { CleanupContract, type ExpirableDateField, JOB_TABLES, type JobTable } from "./cleanup.contract"
import { S3Service } from "../cloud/s3.service"
import type { JobStatus } from "../../db/generated/prisma/enums"

@Injectable()
export class CleanupService {
    constructor(
        private readonly repository: CleanupContract,
        private readonly s3: S3Service,
    ) {}

    // Expires every compression and conversion left FAILED or PENDING_UPLOAD for more than 15 minutes (weekly).
    @Cron(CronExpression.EVERY_WEEK)
    async sweepUnfinished() {
        const cutoff = new Date(Date.now() - 15 * 60 * 1000)
        for (const table of JOB_TABLES) {
            await this.expire(table, cutoff, ["PENDING_UPLOAD", "FAILED"], "createdAt")
        }
    }

    // Expires every compression and conversion COMPLETED more than 7 days ago (weekly).
    @Cron(CronExpression.EVERY_WEEK)
    async sweepCompleted() {
        const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
        for (const table of JOB_TABLES) {
            await this.expire(table, cutoff, ["COMPLETED"], "completedAt")
        }
    }

    private async expire(table: JobTable, cutoff: Date, statuses: JobStatus[], dateField: ExpirableDateField) {
        const stale = await this.repository.findExpirableBefore(table, cutoff, statuses, dateField)
        if (stale.length === 0) return
        // Only mark rows whose object was actually removed; if S3 throws, nothing is
        // marked and the same rows are retried on the next sweep.
        const deletedIds = await this.s3.deleteMany(stale)
        await this.repository.setExpiredRows(table, deletedIds)
    }
}
