package expo.modules.readium

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import com.bumptech.glide.Glide
import com.bumptech.glide.load.model.GlideUrl
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserFactory
import java.io.File
import java.net.URI
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

/**
 * Finds a cover image file for a book, for the media session (Android Auto,
 * lock screen, notification).
 *
 * Tried in order:
 *  1. the local audiobook cover (books detached from their server),
 *  2. the audiobook cover in the expo-image disk cache, under the exact URL the
 *     app loads it from (store/serverApi.ts getCoverUrl),
 *  3. the local ebook cover,
 *  4. the ebook cover in the expo-image cache,
 *  5. the cover image inside the downloaded EPUB.
 *
 * Readaloud books usually have no separate audiobook cover (the server answers
 * 404 for it), so without the ebook and EPUB fallbacks they never had artwork.
 */
internal class CoverArtResolver(private val context: Context) {

    fun resolve(bookUuid: String): File? {
        val info = StorytellerDatabaseHelper(context).getCoverInfo(bookUuid)

        info?.audiobookCoverPath?.let(::localFile)?.let { return it }
        info?.let { cachedServerCover(it, audio = true) }?.let { return it }
        info?.ebookCoverPath?.let(::localFile)?.let { return it }
        info?.let { cachedServerCover(it, audio = false) }?.let { return it }
        return epubCover(bookUuid)
    }

    private fun localFile(relativePath: String): File? =
        File(context.filesDir, relativePath).takeIf { it.isFile }

    private fun cachedServerCover(info: CoverInfo, audio: Boolean): File? {
        val baseUrl = info.baseUrl ?: return null
        for (url in serverCoverUrls(baseUrl, info, audio)) {
            glideCachedFile(url)?.let { return it }
        }
        return null
    }

    // Same disk-cache lookup as expo-image's Image.getCachePathAsync: remote
    // images are cached under their URL with no signature.
    private fun glideCachedFile(url: String): File? = try {
        Glide.with(context.applicationContext)
            .asFile()
            .load(GlideUrl(url))
            .onlyRetrieveFromCache(true)
            .submit()
            .get(5, TimeUnit.SECONDS)
            ?.takeIf { it.isFile }
    } catch (_: Exception) {
        null
    }

    private fun epubCover(bookUuid: String): File? {
        for (format in listOf("readaloud", "ebook")) {
            val root = File(context.filesDir, "books/extracted/$bookUuid/$format")
            val image = try {
                findEpubCoverImage(root)
            } catch (e: Exception) {
                Log.w(TAG, "Could not read the EPUB cover of $bookUuid ($format)", e)
                null
            } ?: continue
            downscaled(bookUuid, image)?.let { return it }
        }
        return null
    }

    // Full-size EPUB covers can be several megapixels; the media session only
    // needs a thumbnail, so keep a small JPEG copy next to the app's caches.
    private fun downscaled(bookUuid: String, source: File): File? {
        val dir = File(context.cacheDir, "autocover").apply { mkdirs() }
        val out = File(dir, "$bookUuid.jpg")
        if (out.isFile && out.lastModified() >= source.lastModified()) return out

        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(source.path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MAX_COVER_PX) {
            sample *= 2
        }
        val decoded = BitmapFactory.decodeFile(
            source.path,
            BitmapFactory.Options().apply { inSampleSize = sample },
        ) ?: return null

        val scale = MAX_COVER_PX.toFloat() / maxOf(decoded.width, decoded.height)
        val bitmap = if (scale < 1f) {
            Bitmap.createScaledBitmap(
                decoded,
                (decoded.width * scale).toInt().coerceAtLeast(1),
                (decoded.height * scale).toInt().coerceAtLeast(1),
                true,
            ).also { if (it !== decoded) decoded.recycle() }
        } else {
            decoded
        }

        val tmp = File(dir, "$bookUuid.jpg.tmp")
        return try {
            tmp.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) }
            if (tmp.renameTo(out)) out else null
        } catch (e: Exception) {
            Log.w(TAG, "Could not write the cover thumbnail of $bookUuid", e)
            null
        } finally {
            bitmap.recycle()
            tmp.delete()
        }
    }

    internal companion object {
        private const val TAG = "StorytellerCover"
        private const val MAX_COVER_PX = 512

        // Mirrors COVER_SIZES in store/serverApi.ts
        private const val AUDIO_W = 232
        private const val AUDIO_H = 232
        private const val TEXT_W = 232
        private const val TEXT_H = 352

        /**
         * The URLs the app caches this cover under (store/serverApi.ts
         * getCoverUrl): the content-addressed image URL when the server sent a
         * cover hash, or the legacy cover URL for older servers.
         */
        fun serverCoverUrls(baseUrl: String, info: CoverInfo, audio: Boolean): List<String> {
            val sha = if (audio) info.audioCoverSha256 else info.textCoverSha256
            val urls = mutableListOf<String>()
            if (sha != null) {
                val size = if (audio) maxOf(AUDIO_W, AUDIO_H) else maxOf(TEXT_W, TEXT_H)
                resolveUrl(baseUrl, "/api/v2/images/$sha?s=$size")?.let(urls::add)
                return urls
            }
            val query = buildString {
                if (audio) append("audio=true&")
                append(if (audio) "h=$AUDIO_H&w=$AUDIO_W" else "h=$TEXT_H&w=$TEXT_W")
            }
            val path = "/api/v2/books/${info.bookUuid}/cover?$query"
            // JS's Date parsing of serverUpdatedAt decides the v= parameter, so
            // try each reading of it, then the URL without it.
            for (version in versionCandidates(info.serverUpdatedAt)) {
                resolveUrl(baseUrl, "$path&v=$version")?.let(urls::add)
            }
            resolveUrl(baseUrl, path)?.let(urls::add)
            return urls.distinct()
        }

        // new URL("/api/...", baseUrl): an absolute path replaces the base's path.
        private fun resolveUrl(baseUrl: String, pathAndQuery: String): String? = try {
            URI(baseUrl).resolve(pathAndQuery).toString()
        } catch (_: Exception) {
            null
        }

        fun versionCandidates(serverUpdatedAt: String?): List<Long> {
            val value = serverUpdatedAt?.trim()?.takeIf { it.isNotEmpty() } ?: return emptyList()
            val results = linkedSetOf<Long>()
            val patterns = listOf(
                "yyyy-MM-dd'T'HH:mm:ss.SSSXXX" to null,
                "yyyy-MM-dd'T'HH:mm:ssXXX" to null,
                "yyyy-MM-dd HH:mm:ss.SSS" to "UTC",
                "yyyy-MM-dd HH:mm:ss" to "UTC",
                "yyyy-MM-dd HH:mm:ss.SSS" to "",
                "yyyy-MM-dd HH:mm:ss" to "",
            )
            for ((pattern, zone) in patterns) {
                val format = SimpleDateFormat(pattern, Locale.US).apply {
                    isLenient = false
                    when (zone) {
                        null -> Unit
                        "" -> timeZone = TimeZone.getDefault()
                        else -> timeZone = TimeZone.getTimeZone(zone)
                    }
                }
                val position = java.text.ParsePosition(0)
                val date = format.parse(value, position) ?: continue
                if (position.index == value.length) results.add(date.time)
            }
            return results.toList()
        }

        // Percent-decodes an EPUB href (RFC 3986: "+" stays a plus sign).
        fun decodePath(href: String): String {
            val bytes = java.io.ByteArrayOutputStream()
            var i = 0
            while (i < href.length) {
                val c = href[i]
                if (c == '%' && i + 2 < href.length) {
                    val hex = href.substring(i + 1, i + 3).toIntOrNull(16)
                    if (hex != null) {
                        bytes.write(hex)
                        i += 3
                        continue
                    }
                }
                bytes.write(c.toString().toByteArray(Charsets.UTF_8))
                i++
            }
            return bytes.toString("UTF-8")
        }

        /** The cover image of an extracted EPUB, from its package document. */
        fun findEpubCoverImage(root: File): File? {
            val container = File(root, "META-INF/container.xml")
            if (!container.isFile) return null
            val opfPath = container.inputStream().use { input ->
                val parser = XmlPullParserFactory.newInstance().newPullParser()
                parser.setInput(input, null)
                var path: String? = null
                while (path == null && parser.next() != XmlPullParser.END_DOCUMENT) {
                    if (parser.eventType == XmlPullParser.START_TAG &&
                        parser.name.substringAfter(':') == "rootfile"
                    ) {
                        path = parser.getAttributeValue(null, "full-path")
                    }
                }
                path
            } ?: return null

            val opf = File(root, decodePath(opfPath))
            if (!opf.isFile) return null

            data class Item(val id: String?, val href: String, val mediaType: String?, val properties: String?)
            val items = mutableListOf<Item>()
            var coverId: String? = null
            opf.inputStream().use { input ->
                val parser = XmlPullParserFactory.newInstance().newPullParser()
                parser.setInput(input, null)
                while (parser.next() != XmlPullParser.END_DOCUMENT) {
                    if (parser.eventType != XmlPullParser.START_TAG) continue
                    when (parser.name.substringAfter(':')) {
                        "item" -> parser.getAttributeValue(null, "href")?.let { href ->
                            items.add(
                                Item(
                                    parser.getAttributeValue(null, "id"),
                                    href,
                                    parser.getAttributeValue(null, "media-type"),
                                    parser.getAttributeValue(null, "properties"),
                                )
                            )
                        }
                        "meta" -> if (parser.getAttributeValue(null, "name") == "cover") {
                            coverId = parser.getAttributeValue(null, "content")
                        }
                    }
                }
            }

            fun Item.isImage() = mediaType?.startsWith("image/") == true
            val cover =
                // EPUB 3
                items.firstOrNull { item ->
                    item.properties?.split(Regex("\\s+"))?.contains("cover-image") == true
                }
                    // EPUB 2
                    ?: coverId?.let { id -> items.firstOrNull { it.id == id && it.isImage() } }
                    ?: items.firstOrNull { item ->
                        item.isImage() &&
                            (item.id?.contains("cover", ignoreCase = true) == true ||
                                item.href.contains("cover", ignoreCase = true))
                    }
                    ?: return null

            val canonicalRoot = root.canonicalPath + File.separator
            val image = File(opf.parentFile, decodePath(cover.href.substringBefore('#'))).canonicalFile
            // Hrefs like "../../x" must not leave the book's folder.
            if (!image.path.startsWith(canonicalRoot) || !image.isFile) return null
            return image
        }
    }
}
