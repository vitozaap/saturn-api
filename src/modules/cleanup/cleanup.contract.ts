import type { JobStatus } from "../../db/generated/prisma/enums"
import type { Stale } from "../cloud/types"

export type ExpirableDateField = "createdAt" | "completedAt"

// Tables whose rows the cleanup expires: every job with objects in the bucket.
export type JobTable = "compression" | "conversion"
export const JOB_TABLES: readonly JobTable[] = ["compression", "conversion"]

export abstract class CleanupContract {
    abstract findExpirableBefore(
        table: JobTable,
        cutoff: Date,
        statuses: JobStatus[],
        dateField: ExpirableDateField,
    ): Promise<Stale[]>
    abstract setExpiredRows(table: JobTable, rowIds: string[]): Promise<void>
}
