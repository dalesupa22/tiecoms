package com.tiecoms.app

import android.graphics.Bitmap
import android.graphics.Color
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.tiecoms.app.platform.ImageLoader
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream

/** CH125 · Las fotos de una vitrina se leen al tamaño en que se pintan: ni borrosas ni a la medida en que alguien las subió. */
@RunWith(AndroidJUnit4::class)
class FotoQueLlenaTest {
    private val images by lazy { ImageLoader(InstrumentationRegistry.getInstrumentation().targetContext, OkHttpClient()) }
    private fun photo(w: Int, h: Int) = ByteArrayOutputStream().also { out -> Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.CYAN) }.compress(Bitmap.CompressFormat.JPEG, 80, out) }.toByteArray()

    @Test fun seLeeAlTamanoDeSuLugar() {
        for ((from, box) in listOf((2400 to 800) to (1168 to 390), (2400 to 800) to (390 to 130), (1600 to 1200) to (200 to 200), (900 to 1600) to (400 to 225), (3000 to 500) to (300 to 100))) {
            val img = images.decodeFill(photo(from.first, from.second), box.first, box.second)!!
            assertTrue("$from en $box quedó en ${img.width}×${img.height}: no alcanza a llenarlo", img.width >= box.first - 1 && img.height >= box.second - 1)
            assertTrue("$from en $box quedó en ${img.width}×${img.height}: le sobra", img.width <= box.first * 1.05f + 1 || img.height <= box.second * 1.05f + 1)
        }
    }

    @Test fun unaChicaNoSeAgranda() { images.decodeFill(photo(120, 60), 600, 200)!!.let { assertEquals(120, it.width); assertEquals(60, it.height) } }

    @Test fun loQueNoEsUnaFotoNoRompe() {
        assertNull(images.decodeFill("esto no es una foto".toByteArray(), 100, 100)); assertNull(images.decodeFill(ByteArray(0), 100, 100)); assertNull(images.decodeFill(photo(100, 100), 0, 100))
    }
}
