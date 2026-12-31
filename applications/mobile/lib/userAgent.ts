/**
 * Fork addition: the name the app gives with each request, or null to leave the
 * system's own. On Android that is only the HTTP library ("okhttp/4.12.0"), so
 * the server saved the app's places as coming from "Unknown", and other devices
 * asked about a place from "Unknown". iOS already says "Storyteller/...".
 */
export function appUserAgent(os: string, version: string | undefined) {
  if (os !== "android") return null
  // A header takes plain characters only
  const plain = (version ?? "").replace(/[^\w.-]/g, "")
  return `Storyteller/${plain || "0"} (Android)`
}
