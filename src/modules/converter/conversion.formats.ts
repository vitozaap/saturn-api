import { MediaFormat } from "../../db/generated/prisma/enums"

// Single source of truth for what the converter accepts and produces. Exposed
// as GET /converter/formats so the web app does not keep its own copy.

export type MediaKind = "VIDEO" | "IMAGE" | "AUDIO"

export const FORMAT_KIND: Record<MediaFormat, MediaKind> = {
    MP4: "VIDEO",
    MOV: "VIDEO",
    WEBM: "VIDEO",
    MKV: "VIDEO",
    AVI: "VIDEO",
    // Animated GIFs go through the video pipeline (GIF ↔ MP4/WEBM).
    GIF: "VIDEO",
    JPG: "IMAGE",
    PNG: "IMAGE",
    WEBP: "IMAGE",
    HEIC: "IMAGE",
    AVIF: "IMAGE",
    MP3: "AUDIO",
    M4A: "AUDIO",
    WAV: "AUDIO",
}

// Extension written on the output file (and used for the download name).
export const FORMAT_EXTENSION: Record<MediaFormat, string> = {
    MP4: "mp4",
    MOV: "mov",
    WEBM: "webm",
    MKV: "mkv",
    AVI: "avi",
    GIF: "gif",
    JPG: "jpg",
    PNG: "png",
    WEBP: "webp",
    HEIC: "heic",
    AVIF: "avif",
    MP3: "mp3",
    M4A: "m4a",
    WAV: "wav",
}

// Source extensions the converter reads, aliases included.
const EXTENSION_FORMAT: Record<string, MediaFormat> = {
    mp4: MediaFormat.MP4,
    mov: MediaFormat.MOV,
    webm: MediaFormat.WEBM,
    mkv: MediaFormat.MKV,
    avi: MediaFormat.AVI,
    gif: MediaFormat.GIF,
    jpg: MediaFormat.JPG,
    jpeg: MediaFormat.JPG,
    png: MediaFormat.PNG,
    webp: MediaFormat.WEBP,
    heic: MediaFormat.HEIC,
    heif: MediaFormat.HEIC,
    avif: MediaFormat.AVIF,
}

const VIDEO_TARGETS: MediaFormat[] = ["MP4", "WEBM", "MOV", "MKV", "GIF", "MP3", "M4A", "WAV"]
const IMAGE_TARGETS: MediaFormat[] = ["JPG", "PNG", "WEBP", "AVIF"]

const except = (targets: MediaFormat[], source: MediaFormat) => targets.filter((t) => t !== source)

// Source → allowed targets. Audio is output only (extracted from a video);
// a GIF has no audio track to extract.
export const CONVERSION_TARGETS: Partial<Record<MediaFormat, MediaFormat[]>> = {
    MP4: except(VIDEO_TARGETS, "MP4"),
    MOV: except(VIDEO_TARGETS, "MOV"),
    WEBM: except(VIDEO_TARGETS, "WEBM"),
    MKV: except(VIDEO_TARGETS, "MKV"),
    AVI: VIDEO_TARGETS,
    GIF: ["MP4", "WEBM"],
    JPG: except(IMAGE_TARGETS, "JPG"),
    PNG: except(IMAGE_TARGETS, "PNG"),
    WEBP: except(IMAGE_TARGETS, "WEBP"),
    HEIC: IMAGE_TARGETS,
    AVIF: except(IMAGE_TARGETS, "AVIF"),
}

function extensionOf(filename: string): string | null {
    const dot = filename.lastIndexOf(".")
    if (dot <= 0 || dot === filename.length - 1) return null
    return filename.slice(dot + 1).toLowerCase()
}

// The extension decides the source format: browsers often send an empty or
// generic MIME for HEIC/MKV. The worker still probes the real content.
export function formatFromFilename(filename: string): MediaFormat | null {
    const ext = extensionOf(filename)
    return ext ? (EXTENSION_FORMAT[ext] ?? null) : null
}

// Consistency check between the declared MIME and the extension's format: a
// video format needs video/*, an image (GIF included) needs image/*.
export function mimeMatchesFormat(contentType: string, format: MediaFormat): boolean {
    const expected = format === "GIF" || FORMAT_KIND[format] === "IMAGE" ? "image/" : "video/"
    return contentType.toLowerCase().startsWith(expected)
}

export function isAllowedConversion(source: MediaFormat, target: MediaFormat): boolean {
    return CONVERSION_TARGETS[source]?.includes(target) ?? false
}

export type SourceFormatInfo = {
    format: MediaFormat
    kind: "VIDEO" | "IMAGE"
    extensions: string[]
    targets: MediaFormat[]
}

// Every accepted source format with its extensions and allowed targets.
export function listSourceFormats(): SourceFormatInfo[] {
    return Object.entries(CONVERSION_TARGETS).map(([source, targets]) => {
        const format = source as MediaFormat
        return {
            format,
            kind: FORMAT_KIND[format] as "VIDEO" | "IMAGE",
            extensions: Object.keys(EXTENSION_FORMAT).filter((ext) => EXTENSION_FORMAT[ext] === format),
            targets: targets ?? [],
        }
    })
}

// "IMG_4821.HEIC" + JPG → "IMG_4821.jpg"
export function outputFilename(filename: string, target: MediaFormat): string {
    const dot = filename.lastIndexOf(".")
    const base = dot > 0 ? filename.slice(0, dot) : filename
    return `${base}.${FORMAT_EXTENSION[target]}`
}
