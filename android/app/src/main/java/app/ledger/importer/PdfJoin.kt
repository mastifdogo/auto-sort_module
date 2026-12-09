package app.ledger.importer

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream

/**
 * Joins scanned PDFs into one: every page of each, in order, becomes a JPEG
 * page of the new PDF (scans are pictures anyway). No libraries: Android's
 * own PdfRenderer reads the pages and the PDF is written here, as the module
 * does for the network scanner (lib/pdf.mjs).
 */
object PdfJoin {
    /** The longest side of a page's picture, in pixels, and at most this many dots per inch. */
    private const val MAX_SIDE = 2200
    private const val MAX_DPI = 200f

    /** Writes the pages of [sources] to [out] (which may be one of the sources). Returns the number of pages. */
    fun join(sources: List<File>, out: File): Int {
        val tmp = File(out.parentFile, "${out.name}.joining")
        var count = 0
        tmp.outputStream().buffered().use { stream ->
            val writer = Writer(stream)
            for (source in sources) {
                ParcelFileDescriptor.open(source, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
                    PdfRenderer(fd).use { renderer ->
                        for (i in 0 until renderer.pageCount) {
                            renderer.openPage(i).use { page ->
                                // page.width and height are in points (1/72 inch).
                                val scale = minOf(MAX_SIDE.toFloat() / maxOf(page.width, page.height), MAX_DPI / 72f)
                                val w = (page.width * scale).toInt().coerceAtLeast(1)
                                val h = (page.height * scale).toInt().coerceAtLeast(1)
                                val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                                bitmap.eraseColor(Color.WHITE)
                                page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                                val jpeg = ByteArrayOutputStream()
                                bitmap.compress(Bitmap.CompressFormat.JPEG, 82, jpeg)
                                bitmap.recycle()
                                writer.page(jpeg.toByteArray(), w, h, page.width.toFloat(), page.height.toFloat())
                                count++
                            }
                        }
                    }
                }
            }
            writer.finish()
        }
        if (count == 0) {
            tmp.delete()
            throw IllegalStateException("the scans have no pages")
        }
        if (!tmp.renameTo(out)) {
            tmp.copyTo(out, overwrite = true)
            tmp.delete()
        }
        return count
    }

    /** A PDF written page by page: catalog 1, pages 2, then page, contents and image per page. */
    private class Writer(private val out: OutputStream) {
        private var length = 0L
        private val offsets = ArrayList<Long>()
        private val pages = ArrayList<Int>()
        private var next = 3

        init {
            write("%PDF-1.4\n")
            bytes(byteArrayOf(0x25, 0xe2.toByte(), 0xe3.toByte(), 0xcf.toByte(), 0xd3.toByte(), 0x0a))
        }

        private fun bytes(b: ByteArray) {
            out.write(b)
            length += b.size
        }

        private fun write(s: String) = bytes(s.toByteArray(Charsets.ISO_8859_1))

        private fun startObject(n: Int) {
            while (offsets.size < n) offsets.add(0)
            offsets[n - 1] = length
            write("$n 0 obj\n")
        }

        fun page(jpeg: ByteArray, w: Int, h: Int, widthPt: Float, heightPt: Float) {
            val n = next
            next += 3
            pages.add(n)
            val pw = "%.2f".format(java.util.Locale.US, widthPt)
            val ph = "%.2f".format(java.util.Locale.US, heightPt)
            val draw = "q $pw 0 0 $ph 0 0 cm /Im0 Do Q"
            startObject(n)
            write("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 $pw $ph] /Resources << /XObject << /Im0 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>\nendobj\n")
            startObject(n + 1)
            write("<< /Length ${draw.length} >>\nstream\n$draw\nendstream\nendobj\n")
            startObject(n + 2)
            write("<< /Type /XObject /Subtype /Image /Width $w /Height $h /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.size} >>\nstream\n")
            bytes(jpeg)
            write("\nendstream\nendobj\n")
        }

        fun finish() {
            startObject(1)
            write("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
            startObject(2)
            write("<< /Type /Pages /Kids [${pages.joinToString(" ") { "$it 0 R" }}] /Count ${pages.size} >>\nendobj\n")
            val xref = length
            val count = next
            val sb = StringBuilder("xref\n0 $count\n0000000000 65535 f \n")
            for (i in 1 until count) sb.append(String.format(java.util.Locale.US, "%010d 00000 n \n", offsets.getOrElse(i - 1) { 0L }))
            sb.append("trailer\n<< /Size $count /Root 1 0 R >>\nstartxref\n$xref\n%%EOF\n")
            write(sb.toString())
            out.flush()
        }
    }
}
