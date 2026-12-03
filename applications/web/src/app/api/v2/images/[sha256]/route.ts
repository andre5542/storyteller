import { withHasPermission } from "@/auth/auth"
import { getImageBySha256 } from "@/database/images"
import { getImageVariant, resolveVariant } from "@/images"
import { etagMatches, outputFormat } from "@/images/negotiate"
import { variantMimeType } from "@/images/variants"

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

  const explicitFormat = request.nextUrl.searchParams.get("format")
  const output = outputFormat(
    request.headers.get("accept"),
    explicitFormat,
    variantMimeType(image),
  )

  // Without format=jpeg the encoding depends on the Accept header, so caches
  // must key on it (Vary) and the response can't be marked immutable: a cache
  // that ignores Vary would otherwise keep serving one client's encoding to
  // another forever. format=jpeg URLs always get the same bytes.
  const negotiated = explicitFormat !== "jpeg"
  const cacheHeaders: Record<string, string> = negotiated
    ? { "Cache-Control": "public, max-age=86400", Vary: "Accept" }
    : { "Cache-Control": "public, max-age=31536000, immutable" }

  const etag = `"${image.sha256}-${variant}${output ? `-${output}` : ""}"`
  if (etagMatches(request.headers.get("if-none-match"), etag)) {
    return new Response(null, {
      status: 304,
      headers: { ...cacheHeaders, Etag: etag },
    })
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
      ...cacheHeaders,
      Etag: etag,
    },
  })
})
