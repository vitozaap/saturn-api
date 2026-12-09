-- CreateEnum
CREATE TYPE "MediaFormat" AS ENUM ('MP4', 'MOV', 'WEBM', 'MKV', 'AVI', 'GIF', 'JPG', 'PNG', 'WEBP', 'HEIC', 'AVIF', 'MP3', 'M4A', 'WAV');

-- CreateTable
CREATE TABLE "conversion" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "userId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "status" "CompressionStatus" NOT NULL DEFAULT 'PENDING_UPLOAD',
    "contentType" TEXT NOT NULL,
    "sourceFormat" "MediaFormat" NOT NULL,
    "targetFormat" "MediaFormat" NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "sourceSize" BIGINT,
    "outputKey" TEXT,
    "outputSize" BIGINT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "conversion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "conversion_sourceKey_key" ON "conversion"("sourceKey");

-- CreateIndex
CREATE INDEX "conversion_userId_status_idx" ON "conversion"("userId", "status");

-- CreateIndex
CREATE INDEX "conversion_status_idx" ON "conversion"("status");

-- AddForeignKey
ALTER TABLE "conversion" ADD CONSTRAINT "conversion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

