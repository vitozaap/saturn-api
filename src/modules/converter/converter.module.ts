import { Module } from "@nestjs/common"
import { BullModule } from "@nestjs/bullmq"
import { S3Module } from "../cloud/s3.module"
import { ConverterController } from "./converter.controller"
import { ConverterService } from "./converter.service"
import { ConverterContract } from "./converter.contract"
import { ConverterRepository } from "./converter.repository"
import { CONVERSIONS_QUEUE } from "./converter.queue"
import { ConversionProducer } from "./conversion.producer"
import { ConversionEventsListener } from "./conversion.listener"

@Module({
    imports: [S3Module, BullModule.registerQueue({ name: CONVERSIONS_QUEUE })],
    controllers: [ConverterController],
    providers: [
        ConverterService,
        ConversionProducer,
        ConversionEventsListener,
        {
            provide: ConverterContract,
            useClass: ConverterRepository,
        },
    ],
})
export class ConverterModule {}
