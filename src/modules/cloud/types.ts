type GetUploadUrlParams = {
    key: string
    contentType: string
}

export type { GetUploadUrlParams }

// A job row (compression or conversion) whose objects the cleanup removes.
export type Stale = {
    id: string
    sourceKey: string
    outputKey: string | null
}
