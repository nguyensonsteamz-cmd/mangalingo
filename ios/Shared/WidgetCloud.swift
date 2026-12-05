import CryptoKit
import Foundation

/// Encrypted sync of the saved words through the LingoLens sync relay (a Cloudflare Worker, worker/index.js), for when the widget cannot
/// share files with the app (a free Apple ID has no App Group). Shared by the app (writes) and the widget (reads).
///
/// - The list is encrypted on the phone with AES-256-GCM before it leaves it; the relay only ever holds ciphertext.
/// - There is no account and no login: one random key (the "sync code", made on the first device and joined on the others by a QR code)
///   gives the address of the file, the write token (both derived from it) and the encryption key.

/// The sync code, "LL2~<relay host>~<key>". Pasted into the widget once; the app joins it through the pairing QR code.
struct WidgetSyncCode: Equatable {
    /// the relay's host name, for example "lingolens-sync.xxx.workers.dev"
    var host: String
    var key: Data // 32 bytes

    var string: String { "LL2~\(host)~\(WidgetSyncCode.b64url(key))" }

    static func parse(_ text: String) -> WidgetSyncCode? {
        let parts = text.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "~", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3, parts[0] == "LL2", validHost(parts[1]), let key = fromB64url(parts[2]), key.count == 32 else { return nil }
        return WidgetSyncCode(host: parts[1].lowercased(), key: key)
    }

    static func validHost(_ s: String) -> Bool {
        let ok = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-.")
        return s.count <= 100 && s.contains(".") && !s.hasPrefix(".") && !s.hasSuffix(".") && !s.contains("..") && s.unicodeScalars.allSatisfy { ok.contains($0) }
    }

    static func b64url(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    static func fromB64url(_ s: String) -> Data? {
        var b = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while b.count % 4 != 0 { b += "=" }
        return Data(base64Encoded: b)
    }
}

enum WidgetCloudError: Error, CustomStringConvertible {
    case badHost
    case relay(Int)
    case format
    case crypto

    var description: String {
        switch self {
        case .badHost: return "Địa chỉ máy chủ đồng bộ không hợp lệ."
        case .relay(let c) where c == 404: return "Chưa có dữ liệu trên máy chủ đồng bộ. Mở app LingoLens để đồng bộ lần đầu."
        case .relay(let c): return "Máy chủ đồng bộ trả lỗi \(c)."
        case .format: return "Dữ liệu đồng bộ không đọc được."
        case .crypto: return "Không giải mã được (sai mã đồng bộ?)."
        }
    }
}

enum WidgetCrypto {
    /// The file written to the relay: {"v":"1","d":"<base64 nonce+ciphertext+tag>"}
    static func seal(_ snapshot: WidgetSnapshot, key: Data) throws -> Data {
        let plain = try JSONEncoder().encode(snapshot)
        let box = try AES.GCM.seal(plain, using: SymmetricKey(data: key))
        guard let combined = box.combined else { throw WidgetCloudError.crypto }
        return try JSONEncoder().encode(["v": "1", "d": combined.base64EncodedString()])
    }

    static func open(_ file: Data, key: Data) throws -> WidgetSnapshot {
        guard let obj = try? JSONSerialization.jsonObject(with: file) as? [String: String], let d = obj["d"], let combined = Data(base64Encoded: d) else {
            throw WidgetCloudError.format
        }
        do {
            let box = try AES.GCM.SealedBox(combined: combined)
            let plain = try AES.GCM.open(box, using: SymmetricKey(data: key))
            return try JSONDecoder().decode(WidgetSnapshot.self, from: plain)
        } catch {
            throw WidgetCloudError.crypto
        }
    }
}

/// The relay: the address of the widget's file and the write token are derived from the key, exactly as in src/modules/sync/code.ts
/// (keep both in step). The relay holds only ciphertext.
enum SyncRelay {
    private static func hex(_ s: String) -> String { SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined() }
    static func widgetId(_ key: Data) -> String { String(hex("lingolens/w/" + WidgetSyncCode.b64url(key)).prefix(32)) }
    static func token(_ key: Data) -> String { hex("lingolens/t/" + WidgetSyncCode.b64url(key)) }
    static func url(_ code: WidgetSyncCode, _ id: String) throws -> URL {
        guard let u = URL(string: "https://\(code.host)/v1/\(id)") else { throw WidgetCloudError.badHost }
        return u
    }
}

enum WidgetCloud {
    /// Widget side: reads the encrypted file (no login) and decrypts it.
    static func fetch(_ code: WidgetSyncCode, timeout: TimeInterval = 15) async throws -> WidgetSnapshot {
        var req = URLRequest(url: try SyncRelay.url(code, SyncRelay.widgetId(code.key)), cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: timeout)
        req.setValue("LingoLens-widget", forHTTPHeaderField: "User-Agent")
        let (data, resp) = try await URLSession.shared.data(for: req)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw WidgetCloudError.relay(status) }
        return try WidgetCrypto.open(data, key: code.key)
    }

    /// App side: encrypts and writes the file (the relay creates it on the first write).
    static func push(_ snapshot: WidgetSnapshot, code: WidgetSyncCode) async throws {
        var put = URLRequest(url: try SyncRelay.url(code, SyncRelay.widgetId(code.key)), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        put.httpMethod = "PUT"
        put.setValue(SyncRelay.token(code.key), forHTTPHeaderField: "X-Token")
        put.setValue("text/plain", forHTTPHeaderField: "Content-Type")
        put.setValue("LingoLens-app", forHTTPHeaderField: "User-Agent")
        put.httpBody = try WidgetCrypto.seal(snapshot, key: code.key)
        let (_, resp) = try await URLSession.shared.data(for: put)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw WidgetCloudError.relay(status) }
    }
}
