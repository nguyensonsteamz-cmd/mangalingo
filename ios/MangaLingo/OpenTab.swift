// (build trigger)
import Foundation

extension Notification.Name {
    /// The app was asked to show one of its tabs (posted on the main thread), e.g. by tapping the home-screen widget.
    static let mlOpenTab = Notification.Name("MangaLingoOpenTab")
}

/// `lingolens://vocab` (the widget's tap target) opens the vocabulary notebook. The request is kept until the web page is ready, so
/// it also works when the tap launched the app from scratch.
enum OpenTab {
    static var pending: String?
    /// the pairing link of the notebook sync (a QR code opened with the Camera): the key and, rarely, a custom relay host
    static var pendingSync: (key: String, host: String)?

    static func handle(_ url: URL) {
        if url.scheme == "lingolens", url.host == "sync" {
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let key = items.first(where: { $0.name == "k" })?.value ?? ""
            let host = items.first(where: { $0.name == "h" })?.value ?? ""
            // only plain characters ever reach the page script
            guard key.range(of: "^[A-Za-z0-9_-]{40,50}$", options: .regularExpression) != nil,
                  host.isEmpty || (WidgetSyncCode.validHost(host) && host.range(of: "^[A-Za-z0-9.-]+$", options: .regularExpression) != nil) else { return }
            pendingSync = (key, host)
            pending = "vocab"
            NotificationCenter.default.post(name: .mlOpenTab, object: nil)
            return
        }
        guard url.scheme == "lingolens", let tab = url.host, ["home", "lookup", "vocab", "settings"].contains(tab) else { return }
        pending = tab
        NotificationCenter.default.post(name: .mlOpenTab, object: nil)
    }

    /// JavaScript that switches the web UI to the pending tab (and forgets it), or nil.
    static func takeScript() -> String? {
        guard let tab = pending else { return nil }
        pending = nil
        var js = "(function(){ if (location.hash === '#\(tab)') location.hash = '#home'; location.hash = '#\(tab)'; })();"
        if let s = pendingSync {
            pendingSync = nil
            js += "window.__mlPendingSync = {k: '\(s.key)', h: '\(s.host)'}; window.dispatchEvent(new Event('ml-sync-link'));"
        }
        return js
    }
}
