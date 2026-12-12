export type MultipartPart =
  | { name: string; value: string }
  | { name: string; filename: string; type: string; data: Uint8Array }

function quote(value: string) {
  return value.replace(/[\r\n"]/g, (c) => encodeURIComponent(c))
}

/**
 * Encodes a multipart/form-data body by hand. The app's fetch can't send a
 * React Native file part ({ uri, name, type }), so file contents are read
 * first and sent as bytes, like the book upload's chunks.
 */
export function encodeMultipart(
  parts: MultipartPart[],
  boundary = `----StorytellerBoundary${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`,
): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const encoder = new TextEncoder()
  const chunks: Uint8Array[] = []

  for (const part of parts) {
    let head = `--${boundary}\r\nContent-Disposition: form-data; name="${quote(part.name)}"`
    if ("data" in part) {
      head += `; filename="${quote(part.filename)}"\r\nContent-Type: ${part.type}`
    }
    chunks.push(encoder.encode(`${head}\r\n\r\n`))
    chunks.push("data" in part ? part.data : encoder.encode(part.value))
    chunks.push(encoder.encode("\r\n"))
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`))

  const body = new Uint8Array(
    chunks.reduce((total, chunk) => total + chunk.length, 0),
  )
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.length
  }

  return { body, contentType: `multipart/form-data; boundary=${boundary}` }
}
