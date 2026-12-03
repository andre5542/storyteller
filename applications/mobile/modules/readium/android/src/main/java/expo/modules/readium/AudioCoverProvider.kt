package expo.modules.readium

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.util.Log

// Serves book covers to the media session (Android Auto, lock screen and the
// notification) at content://<applicationId>.autocover/<bookUuid>. See
// CoverArtResolver for where the image comes from. Missing covers return null
// and Android Auto renders a placeholder.
class AudioCoverProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor? {
        val ctx = context ?: return null
        val bookUuid = uri.lastPathSegment?.takeIf { it.isNotEmpty() } ?: return null
        val file = try {
            CoverArtResolver(ctx).resolve(bookUuid)
        } catch (e: Exception) {
            Log.w("StorytellerCover", "Could not resolve the cover of $bookUuid", e)
            null
        }
        if (file == null) {
            Log.d("StorytellerCover", "No cover found for $bookUuid")
            return null
        }
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    // Read-only provider. All other ContentProvider hooks are unused.
    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor? = null

    override fun getType(uri: Uri): String = "image/*"
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int = 0

    companion object {
        fun uriFor(context: Context, bookUuid: String): Uri =
            Uri.parse("content://${context.packageName}.autocover/$bookUuid")
    }
}
