import type { Compression, Conversion } from "../../db/generated/prisma/client"

// One page of each table, newest first. Both are keyset-paginated on the id:
// uuidv7 is time-ordered, so `id < cursor` means "older than the cursor" in
// either table and the service can merge them.
export type UserActions = {
    compressions: Compression[]
    conversions: Conversion[]
}

export abstract class HistoryContract {
    abstract listActionsByUserId(userId: string, cursor: string | undefined, take: number): Promise<UserActions>
}
