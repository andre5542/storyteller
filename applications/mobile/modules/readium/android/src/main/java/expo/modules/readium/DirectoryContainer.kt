/*
 * Copyright 2023 Readium Foundation. All rights reserved.
 * Use of this source code is governed by the BSD-style license
 * available in the top-level LICENSE file of the project.
 */

package expo.modules.readium

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.readium.r2.shared.util.RelativeUrl
import org.readium.r2.shared.util.Try
import org.readium.r2.shared.util.Url
import org.readium.r2.shared.util.data.Container
import org.readium.r2.shared.util.file.FileResource
import org.readium.r2.shared.util.file.FileSystemError
import org.readium.r2.shared.util.resource.Resource
import java.io.File

/**
 * A file system directory as a [Container].
 *
 * Files are looked up by their decoded relative path rather than by exact URL.
 * A book's links and the files on disk can percent-encode the same name
 * differently: Readium keeps a "," in an EPUB link as is, while a URL built
 * from the file encodes it as "%2C". Comparing the URLs exactly then misses
 * every file with a comma in its name (common in Calibre-split books such as
 * "Dahl,Roald-Title_split_000.html"), so those chapters failed to load.
 */
class DirectoryContainer(
    private val files: Map<String, File>,
) : Container<Resource> {

    // Encoded the same way as Readium's ZIP container, so the entries match
    // the links of a book read straight from its EPUB file.
    override val entries: Set<Url> =
        files.keys.mapNotNull { Url.fromDecodedPath(it) }.toSet()

    override fun get(url: Url): Resource? {
        val path = (url as? RelativeUrl)?.path?.removePrefix("/") ?: return null
        return files[path]?.let { FileResource(it) }
    }

    override fun close() {}

    companion object {

        suspend operator fun invoke(root: File): Try<DirectoryContainer, FileSystemError> {
            val files =
                try {
                    withContext(Dispatchers.IO) {
                        root.walk()
                            .filter { it.isFile }
                            .associateBy { it.relativeTo(root).invariantSeparatorsPath }
                    }
                } catch (e: SecurityException) {
                    return Try.failure(FileSystemError.Forbidden(e))
                }
            return Try.success(DirectoryContainer(files))
        }
    }
}
