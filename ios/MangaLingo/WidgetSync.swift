import CryptoKit
import Foundation
import Security
import WidgetKit

/// Keychain copies of the sync code (host + key): when the app's own data is wiped (re-install, "offload") the Keychain usually survives,
/// and the sync reconnects by itself with the same code. This device only; the web UI can write and delete them but never read them back.
private enum SyncKeychain {
    private static func base(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "app.mangalingo.widgetsync",
            kSecAttrAccount as String: account,
        ]
    }

    static func get(_ account: String) -> String? {
        var query = base(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    static func set(_ value: String, _ account: String) -> Bool {
        remove(account)
        var query = base(account)
        query[kSecValueData as String] = Data(value.utf8)
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(query as CFDictionary, nil) == errSecSuccess
    }

    static func remove(_ account: String) { SecItemDelete(base(account) as CFDictionary) }
}

/// App side of the home-screen widget: hands the saved words to the widget in two ways and asks WidgetKit to reload.
///  1. an App Group file (only when the signature has an App Group: not with a free Apple ID);
///  2. an encrypted file on the sync relay (see Shared/WidgetCloud.swift), which works with any signing and needs no login.
enum WidgetSync {
    private static let defaults = UserDefaults.standard
    private static let hostKey = "wsync.repo" // the key name of the first versions is kept (it now holds the relay's host)
    private static let keyKey = "wsync.key"
    private static let lastKey = "wsync.last"
    private static let hashKey = "wsync.hash"
    private static var chain: Task<Void, Never> = Task {}

    // MARK: configuration

    /// Removes what the old GitHub sync left behind (its token, and a repository name where the relay's host belongs). Once per launch.
    private static let purgedLegacy: Bool = {
        SyncKeychain.remove("github-token")
        if let h = defaults.string(forKey: hostKey), !WidgetSyncCode.validHost(h) {
            for k in [hostKey, keyKey, lastKey, hashKey] { defaults.removeObject(forKey: k) }
            SyncKeychain.remove("repo")
            SyncKeychain.remove("key")
        }
        return true
    }()

    static var code: WidgetSyncCode? {
        _ = purgedLegacy
        restoreFromKeychain()
        guard let host = defaults.string(forKey: hostKey), WidgetSyncCode.validHost(host), let keyText = defaults.string(forKey: keyKey), let key = Data(base64Encoded: keyText), key.count == 32 else { return nil }
        return WidgetSyncCode(host: host, key: key)
    }

    /// Host + key come back from the Keychain when the app's own data lost them.
    private static func restoreFromKeychain() {
        if defaults.string(forKey: hostKey) == nil, let h = SyncKeychain.get("repo"), WidgetSyncCode.validHost(h) { defaults.set(h, forKey: hostKey) }
        if defaults.string(forKey: keyKey) == nil, let k = SyncKeychain.get("key") { defaults.set(k, forKey: keyKey) }
        // connections made before the copy existed: keep it from now on
        if SyncKeychain.get("repo") == nil, let h = defaults.string(forKey: hostKey), WidgetSyncCode.validHost(h) { SyncKeychain.set(h, "repo") }
        if SyncKeychain.get("key") == nil, let k = defaults.string(forKey: keyKey) { SyncKeychain.set(k, "key") }
    }

    /// Joins the sync with the code made on the first device ("LL2~host~key"; the web page passes it after the pairing QR code was opened,
    /// or after it was typed). Returns an error text or nil.
    static func configureRelay(code text: String) -> String? {
        guard let c = WidgetSyncCode.parse(text) else { return "Mã đồng bộ không hợp lệ." }
        if code == c { return nil }
        defaults.set(c.host, forKey: hostKey)
        defaults.set(c.key.base64EncodedString(), forKey: keyKey)
        SyncKeychain.set(c.host, "repo")
        SyncKeychain.set(c.key.base64EncodedString(), "key")
        defaults.removeObject(forKey: hashKey) // force a first upload
        return nil
    }

    static func disconnect() {
        SyncKeychain.remove("repo")
        SyncKeychain.remove("key")
        for k in [hostKey, keyKey, lastKey, hashKey] { defaults.removeObject(forKey: k) }
    }

    // MARK: writing

    private static func parse(_ words: [[String: Any]]) -> [WidgetWord] {
        words.compactMap { d -> WidgetWord? in
            guard let w = d["w"] as? String, !w.isEmpty else { return nil }
            return WidgetWord(w: w, ipa: d["ipa"] as? String, vi: d["vi"] as? String ?? "", p: d["p"] as? String)
        }
    }

    private static func fingerprint(_ words: [WidgetWord]) -> String {
        let text = words.map { "\($0.w)\u{1}\($0.ipa ?? "")\u{1}\($0.vi)\u{1}\($0.p ?? "")" }.joined(separator: "\u{2}")
        return SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// Writes the words for the widget and reports what happened: ["ok": App Group file written, "cloud": "off" | "ok" | an error text].
    static func write(words: [[String: Any]], order: String? = nil, theme: String? = nil, interval: Int? = nil) async -> [String: Any] {
        let parsed = parse(words)
        let snapshot = WidgetSnapshot(words: parsed, updated: Date().timeIntervalSince1970, order: order, theme: theme, interval: interval)
        let groupOK = WidgetShared.write(snapshot)
        var cloud = "off"
        var uploaded = false
        if let code = code {
            let hash = fingerprint(parsed) + "|" + (order ?? "") + "|" + (theme ?? "") + "|" + String(interval ?? 0)
            if defaults.string(forKey: hashKey) == hash {
                cloud = "ok" // the same list as last time: nothing to upload
            } else {
                do {
                    try await WidgetCloud.push(snapshot, code: code)
                    defaults.set(hash, forKey: hashKey)
                    cloud = "ok"
                    uploaded = true
                } catch {
                    cloud = (error as? WidgetCloudError)?.description ?? "Không gửi được lên máy chủ đồng bộ: \(error.localizedDescription)"
                }
            }
            let f = DateFormatter()
            f.dateFormat = "HH:mm dd/MM"
            // the time is kept with an error too: an old error must not look like the current state
            defaults.set(cloud == "ok" ? "Đã đồng bộ lúc \(f.string(from: Date()))" : "\(cloud) (lúc \(f.string(from: Date())))", forKey: lastKey)
        }
        WidgetCenter.shared.reloadAllTimelines()
        if uploaded {
            // the file may need a few seconds before every reader sees the new version: ask the widget once more a little later
            Task {
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                WidgetCenter.shared.reloadAllTimelines()
            }
        }
        return ["ok": groupOK, "cloud": cloud]
    }

    /// Calls are serialised (two uploads at once would fight over the file version). `done` runs on the main queue.
    static func writeSerial(words: [[String: Any]], order: String? = nil, theme: String? = nil, interval: Int? = nil, done: @escaping ([String: Any]) -> Void) {
        let previous = chain
        chain = Task {
            _ = await previous.value
            let result = await write(words: words, order: order, theme: theme, interval: interval)
            DispatchQueue.main.async { done(result) }
        }
    }

    static func status() -> [String: Any] {
        let container = WidgetShared.container()
        var out: [String: Any] = [
            "ok": container != nil,
            "group": container?.id ?? "",
            "count": WidgetShared.read()?.words.count ?? 0,
            "text": WidgetShared.diagnostics(),
            "cloud": false,
        ]
        if let c = code {
            out["cloud"] = true
            out["host"] = c.host
            out["code"] = c.string
            out["last"] = defaults.string(forKey: lastKey) ?? "Chưa đồng bộ"
        }
        return out
    }

    /// status() plus what the system knows about the widgets on the Home Screen: how many there are and whether one of them holds OUR sync
    /// code (so the app can tell the user the paste worked). iOS 17+.
    static func statusAsync(done: @escaping ([String: Any]) -> Void) {
        var out = status()
        out["widgets"] = 0
        out["linked"] = false
        guard #available(iOS 17.0, *), let mine = code else {
            done(out)
            return
        }
        WidgetCenter.shared.getCurrentConfigurations { result in
            var count = 0
            var linked = false
            if case .success(let infos) = result {
                for info in infos where info.kind == "LingoLensWord" {
                    count += 1
                    if let intent = info.widgetConfigurationIntent(of: WordConfigIntent.self), WidgetSyncCode.parse(intent.code) == mine { linked = true }
                }
            }
            out["widgets"] = count
            out["linked"] = linked
            DispatchQueue.main.async { done(out) }
        }
    }
}
