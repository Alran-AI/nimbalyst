package com.alran.app.crypto

import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class CryptoManagerTest {
    @Test
    fun `deriveKey matches existing javascript test vector`() {
        val keyBytes = CryptoManager.deriveKey(
            passphrase = "dGVzdC1lbmNyeXB0aW9uLWtleS1zZWVkLWZvci10ZXN0cw==",
            salt = "alran:user-test-12345"
        )

        assertEquals(
            "2TlzRapAfTBj3ydAqdJqPgBMl8S5Ux+Lt1wFPZQTu+0=",
            Base64.getEncoder().encodeToString(keyBytes)
        )
    }

    @Test
    fun `decrypt matches ios compatibility vector`() {
        val crypto = CryptoManager.fromSeed(
            seed = "dGVzdC1lbmNyeXB0aW9uLWtleS1zZWVkLWZvci10ZXN0cw==",
            userId = "user-test-12345"
        )

        val plaintext = crypto.decrypt(
            encryptedBase64 = "B4fGOlo/96lPSEJx4l/jqHz2TC9BzT0ABXsaW2I=",
            ivBase64 = "AQIDBAUGBwgJCgsM"
        )

        assertEquals("Hello, Alran!", plaintext)
    }

    @Test
    fun `encryptProjectId matches deterministic ios output`() {
        val crypto = CryptoManager.fromSeed(
            seed = "dGVzdC1lbmNyeXB0aW9uLWtleS1zZWVkLWZvci10ZXN0cw==",
            userId = "user-test-12345"
        )

        assertEquals(
            "NOTYIvtSM5q1KHzuyEelXEgLNzLqeUUN0XY0LMZgnhYrVVKHMq0wOMgQatZ2I9x4zkqsJw==",
            crypto.encryptProjectId("/Users/ghinkle/sources/stravu-editor")
        )
    }

    @Test
    fun `decryptOrNull returns null for invalid payload`() {
        val crypto = CryptoManager.fromSeed(
            seed = "dGVzdC1lbmNyeXB0aW9uLWtleS1zZWVkLWZvci10ZXN0cw==",
            userId = "user-test-12345"
        )

        assertNull(crypto.decryptOrNull("nope", "still-nope"))
        assertThrows(CryptoException::class.java) {
            crypto.decrypt("nope", "still-nope")
        }
    }
}
