import { Module } from "@nestjs/common"
import { HistoryController } from "./history.controller"
import { HistoryService } from "./history.service"
import { HistoryContract } from "./history.contract"
import { HistoryRepository } from "./history.repository"

// Reads the compression and conversion tables directly through Prisma: no
// dependency on the compressor or converter modules.
@Module({
    controllers: [HistoryController],
    providers: [
        HistoryService,
        {
            provide: HistoryContract,
            useClass: HistoryRepository,
        },
    ],
})
export class HistoryModule {}
