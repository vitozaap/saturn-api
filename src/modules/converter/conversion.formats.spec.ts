import { describe, expect, it } from "vitest"
import { MediaFormat } from "../../db/generated/prisma/enums"
import {
    CONVERSION_TARGETS,
    formatFromFilename,
    isAllowedConversion,
    listSourceFormats,
    mimeMatchesFormat,
    outputFilename,
} from "./conversion.formats"

describe("formatFromFilename", () => {
    it("Should read the format from the extension, case-insensitively and with aliases", () => {
        expect(formatFromFilename("IMG_4821.HEIC")).toBe("HEIC")
        expect(formatFromFilename("photo.heif")).toBe("HEIC")
        expect(formatFromFilename("photo.jpeg")).toBe("JPG")
        expect(formatFromFilename("my.trip.video.Mov")).toBe("MOV")
    })

    it("Should return null for unknown, missing or output-only extensions", () => {
        expect(formatFromFilename("contrato.pdf")).toBeNull()
        expect(formatFromFilename("README")).toBeNull()
        expect(formatFromFilename(".mp4")).toBeNull()
        expect(formatFromFilename("video.")).toBeNull()
        expect(formatFromFilename("song.mp3")).toBeNull()
    })
})

describe("mimeMatchesFormat", () => {
    it("Should require video/* for videos and image/* for images and GIFs", () => {
        expect(mimeMatchesFormat("video/quicktime", "MOV")).toBe(true)
        expect(mimeMatchesFormat("video/x-matroska", "MKV")).toBe(true)
        expect(mimeMatchesFormat("image/heic", "HEIC")).toBe(true)
        expect(mimeMatchesFormat("image/gif", "GIF")).toBe(true)
        expect(mimeMatchesFormat("image/png", "MP4")).toBe(false)
        expect(mimeMatchesFormat("video/mp4", "JPG")).toBe(false)
    })
})

describe("isAllowedConversion", () => {
    it("Should allow the pairs in the matrix", () => {
        expect(isAllowedConversion("MOV", "MP4")).toBe(true)
        expect(isAllowedConversion("MP4", "MP3")).toBe(true)
        expect(isAllowedConversion("HEIC", "JPG")).toBe(true)
        expect(isAllowedConversion("GIF", "MP4")).toBe(true)
    })

    it("Should refuse same-format, cross-kind and audio-from-GIF conversions", () => {
        expect(isAllowedConversion("MP4", "MP4")).toBe(false)
        expect(isAllowedConversion("JPG", "MP3")).toBe(false)
        expect(isAllowedConversion("PNG", "MP4")).toBe(false)
        expect(isAllowedConversion("MP4", "JPG")).toBe(false)
        expect(isAllowedConversion("GIF", "MP3")).toBe(false)
        expect(isAllowedConversion("MP3", "WAV")).toBe(false)
    })

    it("Should never list a format as a target of itself", () => {
        for (const [source, targets] of Object.entries(CONVERSION_TARGETS)) {
            expect(targets).not.toContain(source)
        }
    })
})

describe("listSourceFormats", () => {
    it("Should list every source with its extensions and targets", () => {
        const heic = listSourceFormats().find((f) => f.format === MediaFormat.HEIC)
        expect(heic).toEqual({
            format: "HEIC",
            kind: "IMAGE",
            extensions: ["heic", "heif"],
            targets: ["JPG", "PNG", "WEBP", "AVIF"],
        })
        expect(listSourceFormats().map((f) => f.format)).not.toContain("MP3")
    })
})

describe("outputFilename", () => {
    it("Should swap the extension for the target's", () => {
        expect(outputFilename("IMG_4821.HEIC", "JPG")).toBe("IMG_4821.jpg")
        expect(outputFilename("entrevista.podcast.mov", "MP3")).toBe("entrevista.podcast.mp3")
        expect(outputFilename("noext", "PNG")).toBe("noext.png")
    })
})
