import XCTest
@testable import AlranNative
import CryptoKit

/// Tests for the production CryptoManager, using the same test vectors
/// as the CryptoCompatibility package to verify wire format compatibility
/// with the JavaScript Web Crypto API / node-forge implementations.
final class CryptoManagerTests: XCTestCase {

    // Test vector inputs (same as CryptoCompatibility)
    static let passphrase = "dGVzdC1lbmNyeXB0aW9uLWtleS1zZWVkLWZvci10ZXN0cw=="
    static let salt = "alran:user-test-12345"
    static let expectedKeyBase64 = "2TlzRapAfTBj3ydAqdJqPgBMl8S5Ux+Lt1wFPZQTu+0="

    private var crypto: CryptoManager!

    override func setUp() {
        super.setUp()
        let key = CryptoManager.deriveKey(passphrase: Self.passphrase, salt: Self.salt)
        crypto = CryptoManager(key: key)
    }

    // MARK: - Key Derivation

    func testKeyDerivationMatchesJS() throws {
        let key = CryptoManager.deriveKey(passphrase: Self.passphrase, salt: Self.salt)
        let keyData = key.withUnsafeBytes { Data($0) }
        let keyBase64 = keyData.base64EncodedString()
        XCTAssertEqual(keyBase64, Self.expectedKeyBase64,
                       "PBKDF2 derived key does not match JS Web Crypto output")
    }

    func testConvenienceInitWithSeedAndUserId() throws {
        // The convenience init constructs salt as "alran:{userId}"
        let crypto = CryptoManager(seed: Self.passphrase, userId: "user-test-12345")
        // Verify it can decrypt the same test vectors
        let plaintext = try crypto.decrypt(
            encryptedBase64: "B4fGOlo/96lPSEJx4l/jqHz2TC9BzT0ABXsaW2I=",
            ivBase64: "AQIDBAUGBwgJCgsM"
        )
        XCTAssertEqual(plaintext, "Hello, Alran!")
    }

    // MARK: - Decryption (JS-produced ciphertexts)

    func testDecryptSimpleShortText() throws {
        let plaintext = try crypto.decrypt(
            encryptedBase64: "B4fGOlo/96lPSEJx4l/jqHz2TC9BzT0ABXsaW2I=",
            ivBase64: "AQIDBAUGBwgJCgsM"
        )
        XCTAssertEqual(plaintext, "Hello, Alran!")
    }

    func testDecryptUnicodeText() throws {
        let plaintext = try crypto.decrypt(
            encryptedBase64: "yWKK2OZUT9qwflcwVQ3amNmSRev7VKUk6LLItIWsTHvhXXcIN9S6s112UTdop514GpNLj0DTk6O3yySVqlJeUFe8//tv4tGwzRAA/abE",
            ivBase64: "FBUWFxgZGhscHR4f"
        )
        XCTAssertEqual(plaintext, "Session: Debug login flow \u{2014} fixed null check in handleAuth()")
    }

    func testDecryptJSONMessage() throws {
        let plaintext = try crypto.decrypt(
            encryptedBase64: "Qk8OkYu4IYpY7Jgi9vVBOMbAkccjUmEV2tAQBbmX/McvVbyq6ZEtgB6d2+ZtamABlwy6BO6V4cmaEMRHEpxslEi9W4zWq9qV1Wwcrw0UFrDSkRCibbvH614zkENBQNSsp0weCAjZxiQlq1Duc+2E0RzlPtFembahHnKo30CIm8n35klA8u3we51uBrdaD0L7W5c29UMyhAjAMK1YB2LJHNW549qTSTSYWhUMGy1kHEI=",
            ivBase64: "ZGVmZ2hpamtsbW5v"
        )

        let expectedJSON = """
        {"role":"assistant","content":"I'll help you fix that bug. Let me read the file first.","tool_calls":[{"name":"Read","arguments":{"file_path":"/src/auth.ts"}}]}
        """
        XCTAssertEqual(plaintext, expectedJSON)
    }

    func testDecryptEmptyString() throws {
        let plaintext = try crypto.decrypt(
            encryptedBase64: "EzcFUjWloRWqbYYQiANYkw==",
            ivBase64: "yMnKy8zNzs/Q0dLT"
        )
        XCTAssertEqual(plaintext, "")
    }

    func testDecryptProjectIdFixedIV() throws {
        let plaintext = try crypto.decrypt(
            encryptedBase64: "NOTYIvtSM5q1KHzuyEelXEgLNzLqeUUN0XY0LMZgnhYrVVKHMq0wOMgQatZ2I9x4zkqsJw==",
            ivBase64: "cHJvamVjdF9pZF9p"
        )
        XCTAssertEqual(plaintext, "/Users/ghinkle/sources/stravu-editor")
    }

    // MARK: - Encryption

    func testRoundtrip() throws {
        let original = "Swift CryptoManager roundtrip test"
        let (encrypted, iv) = try crypto.encrypt(plaintext: original)
        let decrypted = try crypto.decrypt(encryptedBase64: encrypted, ivBase64: iv)
        XCTAssertEqual(decrypted, original)
    }

    func testDeterministicEncryptionMatchesJS() throws {
        let projectId = "/Users/ghinkle/sources/stravu-editor"
        let encrypted = try crypto.encryptProjectId(projectId)
        XCTAssertEqual(encrypted, "NOTYIvtSM5q1KHzuyEelXEgLNzLqeUUN0XY0LMZgnhYrVVKHMq0wOMgQatZ2I9x4zkqsJw==",
                       "Deterministic encryption output should match JS exactly")
    }

    // MARK: - Error Cases

    func testWrongKeyFailsDecryption() throws {
        let wrongKey = SymmetricKey(size: .bits256)
        let wrongCrypto = CryptoManager(key: wrongKey)
        XCTAssertThrowsError(try wrongCrypto.decrypt(
            encryptedBase64: "B4fGOlo/96lPSEJx4l/jqHz2TC9BzT0ABXsaW2I=",
            ivBase64: "AQIDBAUGBwgJCgsM"
        ))
    }

    func testTamperedCiphertextFailsDecryption() throws {
        var tamperedData = Data(base64Encoded: "B4fGOlo/96lPSEJx4l/jqHz2TC9BzT0ABXsaW2I=")!
        tamperedData[0] ^= 0xFF
        let tampered = tamperedData.base64EncodedString()

        XCTAssertThrowsError(try crypto.decrypt(
            encryptedBase64: tampered,
            ivBase64: "AQIDBAUGBwgJCgsM"
        ))
    }

    // MARK: - Convenience Methods

    func testDecryptOrNilReturnsNilOnFailure() {
        let result = crypto.decryptOrNil(encryptedBase64: "invalid", ivBase64: "also-invalid")
        XCTAssertNil(result)
    }

    func testDecryptOrNilReturnsNilForNilInputs() {
        let result = crypto.decryptOrNil(encryptedBase64: nil, ivBase64: nil)
        XCTAssertNil(result)
    }

    func testDecryptOrNilReturnsValueOnSuccess() {
        let result = crypto.decryptOrNil(
            encryptedBase64: "B4fGOlo/96lPSEJx4l/jqHz2TC9BzT0ABXsaW2I=",
            ivBase64: "AQIDBAUGBwgJCgsM"
        )
        XCTAssertEqual(result, "Hello, Alran!")
    }
}
