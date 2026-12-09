import { Conversion, MediaFormat } from "../../db/generated/prisma/client"

export type NewConversion = {
    filename: string
    contentType: string
    sourceFormat: MediaFormat
    targetFormat: MediaFormat
}

export abstract class ConverterContract {
    abstract saveConversion(userId: string, sourceKey: string, data: NewConversion): Promise<{ id: string }>
    abstract deleteConversion(userId: string, id: string): Promise<void>
    abstract findKeysById(
        userId: string,
        id: string,
    ): Promise<Pick<Conversion, "sourceKey" | "outputKey" | "status"> | null>
    abstract findOwnedById(userId: string, id: string): Promise<Conversion | null>
    abstract findSourceKeyById(userId: string, id: string): Promise<{ sourceKey: string } | null>
    abstract findOutputById(
        userId: string,
        id: string,
    ): Promise<{ outputKey: string; filename: string; targetFormat: MediaFormat } | null>
    abstract updateStatusById(userId: string, id: string, sourceSize: bigint): Promise<void>
}
