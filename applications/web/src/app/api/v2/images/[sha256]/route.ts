import { withHasPermission } from "@/auth/auth"
import { getImageBySha256 } from "@/database/images"
import { getImageVariant, resolveVariant } from "@/images"
import { type OutputFormat } from "@/images/derive"

/**
 * WebP (or AVIF) by default. JPEG when asked with `format=jpeg`, or when the
 * Accept header lists image types but neither WebP nor a wildcard, so clients
 * without a WebP decoder (e-readers, OPDS apps) still get a cover.
 */
function outputFormat(
  request: Request,
  format: string | null,
): OutputFormat | undefined {
  if (format === "jpeg") return "jpeg"
  const accept = request.headers.get("accept")
  if (!accept) return undefined
  const types = accept
    .split(",")
    .map((part) => part.split(";")[0]?.trim().toLowerCase() ?? "")
  if (
    types.some(
      (type) => type === "image/webp" || type === "image/*" || type === "*/*",
    )
  ) {
    return undefined
  }
  return types.includes("image/jpeg") ? "jpeg" : undefined
}

export const dynamic = "force-dynamic"

type Params = Promise<{
  sha256: string
}>

export const GET = withHasPermission<Params>("bookRead", {
  allowBasicAuth: true,
})(async (request, context) => {
  const { sha256 } = await context.params

  const image = await getImageBySha256(sha256)
  if (!image) {
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    })
  }

  const requestedSize = Number.parseInt(
    request.nextUrl.searchParams.get("s") ?? "",
    10,
  )
  const variant = resolveVariant(
    Number.isNaN(requestedSize) ? null : requestedSize,
    image,
  )

  const output = outputFormat(
    request,
    request.nextUrl.searchParams.get("format"),
  )

  const etag = `"${image.sha256}-${variant}${output ? `-${output}` : ""}"`
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304 })
  }

  const encoded = await getImageVariant(image, variant, output)
  if (!encoded) {
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    })
  }

  return new Response(new Uint8Array(encoded.data), {
    headers: {
      "Content-Type": encoded.mimeType,
      "Cache-Control": "public, max-age=31536000, immutable",
      Etag: etag,
      // The format can depend on Accept (see outputFormat).
      Vary: "Accept",
    },
  })
})
