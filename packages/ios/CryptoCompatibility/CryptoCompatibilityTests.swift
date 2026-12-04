import XCTest
import CryptoKit
import Foundation
import CommonCrypto

/// Tests that Swift CryptoKit can correctly derive keys and decrypt data
/// produced by the JavaScript Web Crypto API / node-forge implementations
/// used in the Alran desktop and mobile apps.
///
/// Wire format:
///   - Key derivation: PBKDF2-SHA256, 100k iterations, 256-bit output
///   - Encryption: AES-256-GCM
///   - IV: 12 bytes, base64-encoded
///   - Ciphertext: base64-encoded (ciphertext || 16-byte auth tag)
///
/// Run: swift test (from CryptoCompatibility package directory)
///       or via Xcode test target
final class CryptoCompatibilityTests: XCTestCase {

    // MARK: - Test Vector Data (from generate-test-vectors.mjs)

    // Key derivation inputs
    static let passphrase = "dGVzdC1lbmNyeXB0aW9uLWtleS1zZWVkLWZvci10ZXN0cw=="
    static let salt = "alran:user-test-12345"
    static let expectedKeyBase64 = "2TlzRapAfTBj3ydAqdJqPgBMl8S5Ux+Lt1wFPZQTu+0="

    // MARK: - PBKDF2 Key Derivation

    /// Derive a 256-bit AES key using PBKDF2-SHA256, matching the JS implementation.
    static func deriveKey(passphrase: String, salt: String) -> SymmetricKey {
        let passphraseData = Data(passphrase.utf8)
        let saltData = Data(salt.utf8)

        // CryptoKit doesn't expose PBKDF2 directly, use CommonCrypto
        var derivedKeyBytes = [UInt8](repeating: 0, count: 32) // 256 bits
        let status = derivedKeyBytes.withUnsafeMutableBufferPointer { derivedKeyBuffer in
            passphraseData.withUnsafeBytes { passphraseBuffer in
                saltData.withUnsafeBytes { saltBuffer in
                    CCKeyDerivationPBKDF(
                        CCPBKDFAlgorithm(kCCPBKDF2),
                        passphraseBuffer.baseAddress!.assumingMemoryBound(to: Int8.self),
                        passphraseData.count,
                        saltBuffer.baseAddress!.assumingMemoryBound(to: UInt8.self),
                        saltData.count,
                        CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256),
                        100_000,
                        derivedKeyBuffer.baseAddress!,
                        32
                    )
                }
            }
        }
        precondition(status == kCCSuccess, "PBKDF2 derivation failed with status: \(status)")
        return SymmetricKey(data: derivedKeyBytes)
    }

    /// Decrypt an AES-GCM ciphertext produced by the JS implementation.
    ///
    /// The JS side returns `base64(ciphertext || tag)` where tag is 16 bytes.
    /// CryptoKit's `AES.GCM.SealedBox` expects (nonce, ciphertext, tag) separately,
    /// so we split the last 16 bytes off as the tag.
    static func decrypt(encryptedBase64: String, ivBase64: String, key: SymmetricKey) throws -> String {
        guard let combinedData = Data(base64Encoded: encryptedBase64),
              let ivData = Data(base64Encoded: ivBase64) else {
            throw CryptoError.invalidBase64
        }

        let tagLength = 16
        guard combinedData.count >= tagLength else {
            throw CryptoError.ciphertextTooShort
        }

        let ciphertext = combinedData[..<(combinedData.count - tagLength)]
        let tag = combinedData[(combinedData.count - tagLength)...]

        let nonce = try AES.GCM.Nonce(data: ivData)
        let sealedBox = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
        let decryptedData = try AES.GCM.open(sealedBox, using: key)

        guard let plaintext = String(data: decryptedData, encoding: .utf8) else {
            throw CryptoError.invalidUTF8
        }
        return plaintext
    }

    /// Encrypt a plaintext string using AES-GCM, producing output in the same
    /// wire format as the JS implementation: base64(ciphertext || tag).
    static func encrypt(plaintext: String, ivBase64: String, key: SymmetricKey) throws -> String {
        guard let ivData = Data(base64Encoded: ivBase64) else {
            throw CryptoError.invalidBase64
        }

        let nonce = try AES.GCM.Nonce(data: ivData)
        let plaintextData = Data(plaintext.utf8)
        let sealedBox = try AES.GCM.seal(plaintextData, using: key, nonce: nonce)

        // Combine ciphertext + tag (same format as JS Web Crypto)
        var combined = Data(sealedBox.ciphertext)
        combined.append(contentsOf: sealedBox.tag)

        return combined.base64EncodedString()
    }

    enum CryptoError: Error {
        case invalidBase64
        case ciphertextTooShort
        case invalidUTF8
    }

    // MARK: - Derived key (shared across tests)

    static var derivedKey: SymmetricKey!

    override class func setUp() {
        super.setUp()
        derivedKey = deriveKey(passphrase: passphrase, salt: salt)
    }

    // =========================================================================
    // Tests
    // =========================================================================

    /// Verify PBKDF2 key derivation produces the same 256-bit key as Web Crypto API.
    func testKeyDerivationMatchesJS() throws {
        let key = Self.derivedKey!
        // Export raw key bytes
        let keyData = key.withUnsafeBytes { Data($0) }
        let keyBase64 = keyData.base64EncodedString()
        XCTAssertEqual(keyBase64, Self.expectedKeyBase64,
                       "PBKDF2 derived key does not match JS Web Crypto output")
    }

    /// Test case 1: Simple short text
    func testDecryptSimpleShortText() throws {
        let plaintext = try Self.decrypt(
            encryptedBase64: "B4fGOlo/96lPSEJx4l/jqHz2TC9BzT0ABXsaW2I=",
            ivBase64: "AQIDBAUGBwgJCgsM",
            key: Self.derivedKey
        )
        XCTAssertEqual(plaintext, "Hello, Alran!")
    }

    /// Test case 2: Unicode text with em-dash
    func testDecryptUnicodeText() throws {
        let plaintext = try Self.decrypt(
            encryptedBase64: "yWKK2OZUT9qwflcwVQ3amNmSRev7VKUk6LLItIWsTHvhXXcIN9S6s112UTdop514GpNLj0DTk6O3yySVqlJeUFe8//tv4tGwzRAA/abE",
            ivBase64: "FBUWFxgZGhscHR4f",
            key: Self.derivedKey
        )
        XCTAssertEqual(plaintext, "Session: Debug login flow \u{2014} fixed null check in handleAuth()")
    }

    /// Test case 3: JSON message content (realistic agent message)
    func testDecryptJSONMessage() throws {
        let plaintext = try Self.decrypt(
            encryptedBase64: "Qk8OkYu4IYpY7Jgi9vVBOMbAkccjUmEV2tAQBbmX/McvVbyq6ZEtgB6d2+ZtamABlwy6BO6V4cmaEMRHEpxslEi9W4zWq9qV1Wwcrw0UFrDSkRCibbvH614zkENBQNSsp0weCAjZxiQlq1Duc+2E0RzlPtFembahHnKo30CIm8n35klA8u3we51uBrdaD0L7W5c29UMyhAjAMK1YB2LJHNW549qTSTSYWhUMGy1kHEI=",
            ivBase64: "ZGVmZ2hpamtsbW5v",
            key: Self.derivedKey
        )

        let expectedJSON = """
        {"role":"assistant","content":"I'll help you fix that bug. Let me read the file first.","tool_calls":[{"name":"Read","arguments":{"file_path":"/src/auth.ts"}}]}
        """
        XCTAssertEqual(plaintext, expectedJSON)

        // Also verify it parses as valid JSON
        let data = plaintext.data(using: .utf8)!
        let json = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        XCTAssertEqual(json["role"] as? String, "assistant")
    }

    /// Test case 4: Empty string
    func testDecryptEmptyString() throws {
        let plaintext = try Self.decrypt(
            encryptedBase64: "EzcFUjWloRWqbYYQiANYkw==",
            ivBase64: "yMnKy8zNzs/Q0dLT",
            key: Self.derivedKey
        )
        XCTAssertEqual(plaintext, "")
    }

    /// Test case 5: Project ID with fixed IV (deterministic encryption)
    func testDecryptProjectIdFixedIV() throws {
        let plaintext = try Self.decrypt(
            encryptedBase64: "NOTYIvtSM5q1KHzuyEelXEgLNzLqeUUN0XY0LMZgnhYrVVKHMq0wOMgQatZ2I9x4zkqsJw==",
            ivBase64: "cHJvamVjdF9pZF9p",
            key: Self.derivedKey
        )
        XCTAssertEqual(plaintext, "/Users/ghinkle/sources/stravu-editor")
    }

    /// Test case 6: Large content (4KB)
    func testDecryptLargeContent() throws {
        let plaintext = try Self.decrypt(
            encryptedBase64: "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",
            ivBase64: "MjM0NTY3ODk6Ozw9",
            key: Self.derivedKey
        )
        XCTAssertEqual(plaintext.count, 4096)
        XCTAssertEqual(plaintext, String(repeating: "A", count: 4096))
    }

    // MARK: - Roundtrip Tests (Swift encrypt -> Swift decrypt)

    /// Encrypt in Swift, decrypt in Swift - basic sanity check.
    func testSwiftRoundtrip() throws {
        let key = Self.derivedKey!
        let plaintext = "Swift CryptoKit roundtrip test"
        let ivBase64 = Data([41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52]).base64EncodedString()

        let encrypted = try Self.encrypt(plaintext: plaintext, ivBase64: ivBase64, key: key)
        let decrypted = try Self.decrypt(encryptedBase64: encrypted, ivBase64: ivBase64, key: key)
        XCTAssertEqual(decrypted, plaintext)
    }

    // MARK: - Encrypt in Swift, verify JS can decrypt (deterministic with fixed IV)

    /// Encrypt the project ID with the fixed IV in Swift and verify the ciphertext
    /// matches the JS output byte-for-byte (deterministic encryption).
    func testDeterministicEncryptionMatchesJS() throws {
        let key = Self.derivedKey!
        let projectId = "/Users/ghinkle/sources/stravu-editor"
        let fixedIvBase64 = "cHJvamVjdF9pZF9p" // base64("project_id_i")

        let encrypted = try Self.encrypt(plaintext: projectId, ivBase64: fixedIvBase64, key: key)
        XCTAssertEqual(encrypted, "NOTYIvtSM5q1KHzuyEelXEgLNzLqeUUN0XY0LMZgnhYrVVKHMq0wOMgQatZ2I9x4zkqsJw==",
                       "Deterministic encryption output should match JS exactly")
    }

    // MARK: - Error Cases

    /// Verify that a wrong key fails to decrypt (auth tag mismatch).
    func testWrongKeyFailsDecryption() throws {
        let wrongKey = SymmetricKey(size: .bits256)
        XCTAssertThrowsError(try Self.decrypt(
            encryptedBase64: "B4fGOlo/96lPSEJx4l/jqHz2TC9BzT0ABXsaW2I=",
            ivBase64: "AQIDBAUGBwgJCgsM",
            key: wrongKey
        ))
    }

    /// Verify that a tampered ciphertext fails to decrypt.
    func testTamperedCiphertextFailsDecryption() throws {
        // Flip a bit in the ciphertext
        var tamperedData = Data(base64Encoded: "B4fGOlo/96lPSEJx4l/jqHz2TC9BzT0ABXsaW2I=")!
        tamperedData[0] ^= 0xFF
        let tampered = tamperedData.base64EncodedString()

        XCTAssertThrowsError(try Self.decrypt(
            encryptedBase64: tampered,
            ivBase64: "AQIDBAUGBwgJCgsM",
            key: Self.derivedKey
        ))
    }
}
