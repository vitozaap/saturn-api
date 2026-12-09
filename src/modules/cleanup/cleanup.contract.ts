import type { JobStatus } from "../../db/generated/prisma/enums"
import type { Stale } from "../cloud/types"

export type ExpirableDateField = "createdAt" | "completedAt"

export abstract class CleanupContract {
    abstract findExpirableBefore(cutoff: Date, statuses: JobStatus[], dateField: ExpirableDateField): Promise<Stale[]>
    abstract setExpiredRows(rowIds: string[]): Promise<void>
}
