import { ConflictException, Injectable, NotFoundException } from "@nestjs/common"
import { PrismaService } from "../../db/prisma.service"
import { PrismaClientKnownRequestError } from "../../db/generated/prisma/internal/prismaNamespace"
import type { MediaFormat } from "../../db/generated/prisma/enums"
import { ConverterContract, type NewConversion } from "./converter.contract"

@Injectable()
export class ConverterRepository implements ConverterContract {
    constructor(private readonly prisma: PrismaService) {}

    async saveConversion(userId: string, sourceKey: string, data: NewConversion) {
        return await this.prisma.conversion.create({
            data: { ...data, userId, sourceKey },
            select: { id: true },
        })
    }

    async findKeysById(userId: string, id: string) {
        return await this.prisma.conversion.findFirst({
            where: { id, userId },
            select: { sourceKey: true, outputKey: true, status: true },
        })
    }

    async deleteConversion(userId: string, id: string): Promise<void> {
        try {
            await this.prisma.conversion.delete({
                // Only deletes while the worker doesn't own the row.
                where: { id, userId, status: { in: ["PENDING_UPLOAD", "COMPLETED", "FAILED", "EXPIRED"] } },
            })
        } catch (err) {
            // P2025: no row matched the filters. Already deleted, foreign, etc.
            if (err instanceof PrismaClientKnownRequestError && err.code === "P2025") {
                throw new NotFoundException()
            }
            throw err
        }
    }

    async findOwnedById(userId: string, id: string) {
        return await this.prisma.conversion.findFirst({ where: { id, userId } })
    }

    async findSourceKeyById(userId: string, id: string): Promise<{ sourceKey: string } | null> {
        return await this.prisma.conversion.findFirst({
            where: { id, userId },
            select: { sourceKey: true },
        })
    }

    async findOutputById(
        userId: string,
        id: string,
    ): Promise<{ outputKey: string; filename: string; targetFormat: MediaFormat } | null> {
        const row = await this.prisma.conversion.findFirst({
            where: { id, userId, status: "COMPLETED" },
            select: { outputKey: true, filename: true, targetFormat: true },
        })
        return row?.outputKey
            ? { outputKey: row.outputKey, filename: row.filename, targetFormat: row.targetFormat }
            : null
    }

    async updateStatusById(userId: string, id: string, sourceSize: bigint): Promise<void> {
        const { count } = await this.prisma.conversion.updateMany({
            where: { id, userId, status: "PENDING_UPLOAD" },
            data: { sourceSize, status: "QUEUED" },
        })
        if (count === 0) throw new ConflictException()
    }
}
