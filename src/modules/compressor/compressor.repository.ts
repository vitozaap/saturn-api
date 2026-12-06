import { ConflictException, Injectable, NotFoundException } from "@nestjs/common"
import { CompressorContract } from "./compressor.contract"
import { PrismaService } from "../../db/prisma.service"
import { RequestCompressionDto } from "./dto/request-compression.dto"
import { PrismaClientKnownRequestError } from "../../db/generated/prisma/internal/prismaNamespace"

@Injectable()
export class CompressorRepository implements CompressorContract {
    constructor(private readonly prisma: PrismaService) {}
    async saveCompression(userId: string, sourceKey: string, dto: RequestCompressionDto) {
        return await this.prisma.compression.create({
            data: {
                filename: dto.filename,
                userId: userId,
                contentType: dto.contentType,
                preset: dto.preset,
                sourceKey: sourceKey,
            },
        })
    }
    async findKeysById(userId: string, id: string) {
        return await this.prisma.compression.findFirst({
            where: { id: id, userId: userId },
            select: { sourceKey: true, outputKey: true, status: true },
        })
    }

    async deleteCompression(userId: string, id: string): Promise<void> {
        try {
            await this.prisma.compression.delete({
                // Only deletes if the workers isnt with the compression
                where: {
                    id: id,
                    userId: userId,
                    status: { in: ["PENDING_UPLOAD", "COMPLETED", "FAILED", "EXPIRED"] },
                },
            })
        } catch (err) {
            // P2025: no row matched the filters. Already deleted, foreign, etc
            if (err instanceof PrismaClientKnownRequestError && err.code === "P2025") {
                throw new NotFoundException()
            }
            throw err
        }
    }

    async findOutputKeyById(userId: string, id: string): Promise<{ outputKey: string; filename: string } | null> {
        const row = await this.prisma.compression.findFirst({
            where: {
                id: id,
                userId: userId,
                status: "COMPLETED",
            },
            select: {
                outputKey: true,
                filename: true,
            },
        })

        return !row?.outputKey ? null : { outputKey: row.outputKey, filename: row.filename }
    }

    async findManyByUser(userId: string) {
        return await this.prisma.compression.findMany({
            where: { userId },
            orderBy: { createdAt: "desc" },
        })
    }

    async findOwnedById(userId: string, id: string) {
        return await this.prisma.compression.findFirst({
            where: { id, userId },
        })
    }

    async findSourceKeyById(userId: string, id: string): Promise<{ sourceKey: string } | null> {
        return await this.prisma.compression.findFirst({
            where: { userId: userId, id: id },
            select: { sourceKey: true },
        })
    }

    async updateStatusById(userId: string, id: string, sourceSize: bigint): Promise<void> {
        const { count } = await this.prisma.compression.updateMany({
            where: { id: id, userId: userId, status: "PENDING_UPLOAD" },
            data: { sourceSize: sourceSize, status: "QUEUED" },
        })
        if (count === 0) throw new ConflictException()
    }
}
