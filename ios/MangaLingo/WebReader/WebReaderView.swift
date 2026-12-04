import SwiftUI
import WebKit

/// Dark palette shared with the LingoLens app (the web UI uses the same colours).
/// The Reader's colours: the app's own theme (sent by the app page) when known, else the built-in light / dark set.
enum ReaderPalette {
    private static var light: Bool { WebReaderSettings.shared.isLight }
    /// a colour of the app's theme ("r g b")
    /// The Reader follows the phone's light / dark mode (not the app's own theme), so no app colour is used here.
    private static func app(_ key: String) -> Color? { nil }
    static var background: Color { app("bg") ?? (light ? Color(red: 245 / 255, green: 246 / 255, blue: 250 / 255) : Color(red: 16 / 255, green: 18 / 255, blue: 24 / 255)) }
    static var surface: Color { app("elevated") ?? (light ? Color(red: 230 / 255, green: 233 / 255, blue: 240 / 255) : Color(red: 30 / 255, green: 34 / 255, blue: 44 / 255)) }
    static var accent: Color { app("accent") ?? (light ? Color(red: 52 / 255, green: 81 / 255, blue: 209 / 255) : Color(red: 124 / 255, green: 156 / 255, blue: 255 / 255)) }
    static var accentFill: Color { app("accent") ?? Color(red: 52 / 255, green: 81 / 255, blue: 209 / 255) }
    static var muted: Color { app("muted") ?? (light ? Color(red: 96 / 255, green: 104 / 255, blue: 124 / 255) : Color(red: 154 / 255, green: 164 / 255, blue: 184 / 255)) }
    /// Main text / icon colour.
    static var text: Color { app("text") ?? (light ? Color(red: 22 / 255, green: 25 / 255, blue: 35 / 255) : Color.white) }
    /// Hairlines and outlines.
    static func line(_ opacity: Double) -> Color { light ? Color.black.opacity(opacity) : Color.white.opacity(opacity) }
}

/// Shows the current tab's web view (the tabs own their web views, so switching tabs swaps the view inside this container).
/// Holds the web view and tells the page whenever its size changes (rotation, bars appearing, tab switch).
final class ReaderContainerView: UIView {
    var onResize: (() -> Void)?
    private var lastSize: CGSize = .zero

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.size != lastSize else { return }
        lastSize = bounds.size
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in self?.onResize?() }
    }
}

struct ReaderWebHost: UIViewRepresentable {
    let web: WKWebView

    func makeUIView(context: Context) -> UIView {
        let v = ReaderContainerView()
        v.onResize = { [weak web] in web?.evaluateJavaScript("window.dispatchEvent(new Event('resize'));", completionHandler: nil) }
        v.backgroundColor = .clear
        return v
    }

    func updateUIView(_ container: UIView, context: Context) {
        guard web.superview !== container else { return }
        container.subviews.forEach { $0.removeFromSuperview() }
        web.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(web)
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            web.topAnchor.constraint(equalTo: container.topAnchor),
            web.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])
    }
}

/// The in-app browser: address bar, tab strip, page, bottom toolbar. Looking words up happens inside the page itself
/// (popup drawn by the injected script), so the Reader never has to leave this screen. The tabs live in the session
/// (ReaderPresenter): closing the Reader and opening it again shows the same pages.
struct WebReaderView: View {
    @ObservedObject var model: WebReaderViewModel
    @ObservedObject private var library = WebLibrary.shared
    @ObservedObject private var settings = WebReaderSettings.shared
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @FocusState private var addressFocused: Bool
    @FocusState private var quickFocused: Bool
    @State private var quickText = ""

    var body: some View {
        ZStack {
            ReaderPalette.background.ignoresSafeArea()
            VStack(spacing: 0) {
                if !model.hudHidden {
                    topBar
                    progressBar
                }
                ZStack {
                    ReaderWebHost(web: model.controller.web)
                        .id(model.current.id)
                    if let error = model.error { errorView(error) }
                    if model.error == nil && (settings.showTools || model.hudHidden) { ReaderToolsDrawer(model: model) } // with the HUD hidden the tools handle is the way back
                }
                .overlay(alignment: .bottom) { toast }
                if !model.hudHidden { bottomBar }
                if model.hudHidden && model.quickFloating {
                    floatingQuick.transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
        }
        .overlay {
            if model.sidebarOpen { ReaderSidebarPanel(model: model) }
        }
        .animation(.easeOut(duration: 0.22), value: model.sidebarOpen)
        .animation(.easeOut(duration: 0.2), value: model.hudHidden)
        .animation(.easeOut(duration: 0.22), value: model.quickFloating)
        .statusBarHidden(model.hudHidden)
        .preferredColorScheme(WebReaderSettings.shared.scheme)
        .sheet(isPresented: $model.showLibrary) {
            WebReaderLibraryView(model: model, library: library)
        }
        .sheet(isPresented: $model.showSettings) {
            WebReaderSettingsView(model: model, settings: settings)
        }
        .sheet(isPresented: $model.showTabs) {
            WebReaderTabsView(model: model)
        }
        .onAppear { settings.systemLight = (colorScheme == .light) }
        .onChange(of: colorScheme) { scheme in
            settings.systemLight = (scheme == .light)
            model.controller.pushSettings() // the page (popup, tools) follows the phone's light / dark mode at once
        }
        .onChange(of: settings.theme) { _ in model.controller.pushSettings() }
        .onChange(of: settings.appPalette) { _ in model.controller.pushSettings() }
        .onChange(of: model.quickFocusRequest) { _ in
            // the field appears with the bar: focus it once it is on screen
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { quickFocused = true }
        }
        .onChange(of: scenePhase) { phase in
            // the app went to the background: stop video / audio of the pages and remember the tabs
            if phase != .active {
                model.pauseAll()
                model.saveNow()
            }
        }
    }

    // MARK: top bar

    private var topBar: some View {
        HStack(spacing: 10) {
            Button { model.close() } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 17, weight: .bold))
                    .frame(width: 42, height: 42)
                    .background(Circle().fill(ReaderPalette.surface))
            }
            .accessibilityLabel("Đóng trình đọc (các tab được giữ lại)")

            HStack(spacing: 6) {
                Image(systemName: isSecure ? "lock.fill" : "globe")
                    .font(.system(size: 14))
                    .foregroundColor(isSecure ? Color.green.opacity(0.85) : ReaderPalette.muted)
                TextField("Nhập địa chỉ hoặc từ khoá", text: $model.addressText)
                    .focused($addressFocused)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .font(.system(size: 17))
                    .onSubmit {
                        addressFocused = false
                        model.controller.load(model.addressText)
                    }
                    .onChange(of: addressFocused) { focused in
                        model.isEditingAddress = focused
                        if !focused { model.addressText = model.currentURL?.absoluteString ?? model.addressText }
                    }
                if addressFocused && !model.addressText.isEmpty {
                    Button { model.addressText = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundColor(ReaderPalette.muted)
                    }
                }
            }
            .padding(.horizontal, 12)
            .frame(height: 46)
            .background(Capsule().fill(ReaderPalette.surface))
            .overlay(Capsule().stroke(ReaderPalette.line(0.08), lineWidth: 1))

            Button {
                if model.isLoading { model.controller.stop() } else { model.controller.reload() }
            } label: {
                Image(systemName: model.isLoading ? "xmark" : "arrow.clockwise")
                    .font(.system(size: 17, weight: .semibold))
                    .frame(width: 42, height: 42)
            }
            .accessibilityLabel(model.isLoading ? "Dừng tải" : "Tải lại")
        }
        .foregroundColor(ReaderPalette.text)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    private var isSecure: Bool { model.currentURL?.scheme?.lowercased() == "https" }

    // MARK: tab strip

    private var tabStrip: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(Array(model.tabs.enumerated()), id: \.element.id) { index, tab in
                        tabChip(tab, index: index)
                            .id(tab.id)
                    }
                    Button { model.openTab(nil, activate: true) } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 16, weight: .bold))
                            .frame(width: 40, height: 36)
                            .background(Capsule().fill(ReaderPalette.surface))
                    }
                    .accessibilityLabel("Mở tab mới")
                }
                .padding(.horizontal, 12)
            }
            .onChange(of: model.currentIndex) { _ in
                withAnimation { proxy.scrollTo(model.current.id, anchor: .center) }
            }
        }
        .frame(height: 44)
        .foregroundColor(ReaderPalette.text)
    }

    private func tabChip(_ tab: ReaderTab, index: Int) -> some View {
        let selected = index == model.currentIndex
        return HStack(spacing: 4) {
            Button { model.select(index) } label: {
                Text(tab.label)
                    .font(.system(size: 15, weight: selected ? .semibold : .regular))
                    .lineLimit(1)
                    .frame(maxWidth: 150, alignment: .leading)
            }
            Button { model.closeTab(at: index) } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 12, weight: .bold))
                    .frame(width: 24, height: 24)
                    .foregroundColor(selected ? ReaderPalette.text : ReaderPalette.muted)
            }
            .accessibilityLabel("Đóng tab")
        }
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .frame(height: 36)
        .background(Capsule().fill(selected ? ReaderPalette.accentFill.opacity(0.55) : ReaderPalette.surface))
        .overlay(Capsule().stroke(selected ? ReaderPalette.accent.opacity(0.7) : ReaderPalette.line(0.06), lineWidth: 1))
    }

    private var progressBar: some View {
        GeometryReader { geo in
            Rectangle()
                .fill(ReaderPalette.accent)
                .frame(width: geo.size.width * CGFloat(model.progress), height: 2)
                .opacity(model.isLoading ? 1 : 0)
                .animation(.easeOut(duration: 0.2), value: model.progress)
        }
        .frame(height: 2)
    }

    // MARK: bottom bar

    private var bottomBar: some View {
        VStack(spacing: 0) {
            if settings.showQuickBar { quickBar }
            HStack(spacing: 0) {
                barButton("chevron.left", label: "Quay lại", enabled: model.canGoBack) { model.controller.goBack() }
                barButton("chevron.right", label: "Tiến tới", enabled: model.canGoForward) { model.controller.goForward() }
                tabsButton
                barButton("photo", label: "Quét chữ trong ảnh", tint: model.ocrMode ? Color.orange : nil, filled: model.ocrMode) { model.toggleOCR() }
                moreMenu
            }
            .padding(.top, 4)
            .padding(.bottom, 2)
        }
        .padding(.horizontal, 6)
        .background(ReaderPalette.background)
        .overlay(alignment: .top) { Rectangle().fill(ReaderPalette.line(0.07)).frame(height: 1) }
    }

    /// Region scan and a quick look-up field: type a word or a sentence and the answer rises from the bottom edge of the page.
    private var quickBar: some View {
        HStack(spacing: 8) {
            Button { model.startRegion() } label: {
                HStack(spacing: 6) {
                    Image(systemName: "rectangle.dashed").font(.system(size: 18, weight: .semibold))
                    Text("Quét vùng").font(.system(size: 15, weight: .semibold))
                }
                .padding(.horizontal, 14)
                .frame(height: 46)
                .background(Capsule().fill(model.regionMode ? ReaderPalette.accentFill : ReaderPalette.surface))
                .overlay(Capsule().stroke(model.regionMode ? ReaderPalette.accent : ReaderPalette.line(0.1), lineWidth: 1))
            }
            .accessibilityLabel("Quét vùng")

            quickField
        }
        .foregroundColor(ReaderPalette.text)
        .padding(.horizontal, 4)
        .padding(.top, 8)
    }

    /// The field where a word or a sentence is typed to translate.
    private var quickField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").font(.system(size: 16)).foregroundColor(ReaderPalette.muted)
            TextField("Tra nhanh từ hoặc câu", text: $quickText)
                .focused($quickFocused)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .font(.system(size: 17))
                .onSubmit { runQuickLookup() }
            if !quickText.isEmpty {
                Button { quickText = "" } label: {
                    Image(systemName: "xmark.circle.fill").foregroundColor(ReaderPalette.muted)
                }
                .accessibilityLabel("Xoá chữ đã nhập")
            }
        }
        .padding(.horizontal, 14)
        .frame(height: 46)
        .background(Capsule().fill(ReaderPalette.surface))
        .overlay(Capsule().stroke(ReaderPalette.line(0.1), lineWidth: 1))
    }

    /// With the interface hidden: only the translate field, slid up from the bottom edge. "Dịch" in the tools or the chevron slides it down.
    private var floatingQuick: some View {
        HStack(spacing: 8) {
            quickField
            Button {
                quickFocused = false
                model.quickFloating = false
            } label: {
                Image(systemName: "chevron.down")
                    .font(.system(size: 17, weight: .semibold))
                    .frame(width: 42, height: 42)
                    .background(Circle().fill(ReaderPalette.surface))
            }
            .accessibilityLabel("Đóng ô dịch")
        }
        .foregroundColor(ReaderPalette.text)
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(ReaderPalette.background)
        .overlay(alignment: .top) { Rectangle().fill(ReaderPalette.line(0.07)).frame(height: 1) }
    }

    private func runQuickLookup() {
        let text = quickText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        quickFocused = false
        model.quickLookup(text)
    }

    private var tabsButton: some View {
        Button {
            model.current.captureThumbnail()
            model.showTabs = true
        } label: {
            ZStack {
                RoundedRectangle(cornerRadius: 6).stroke(ReaderPalette.text, lineWidth: 1.8).frame(width: 25, height: 25)
                Text("\(model.tabs.count)").font(.system(size: 13, weight: .bold))
            }
            .frame(maxWidth: .infinity, minHeight: 50)
        }
        .foregroundColor(ReaderPalette.text)
        .accessibilityLabel("Các tab (\(model.tabs.count))")
    }

    private var moreMenu: some View {
        Menu {
            Button { model.toggleBookmark() } label: {
                Label(model.isBookmarked ? "Bỏ dấu trang" : "Thêm dấu trang", systemImage: model.isBookmarked ? "star.fill" : "star")
            }
            Button { model.showLibrary = true } label: { Label("Dấu trang và lịch sử", systemImage: "books.vertical") }
            Button { model.controller.backToOrigin() } label: { Label("Về trang đang đọc", systemImage: "arrow.uturn.backward") }
            Button { model.controller.home() } label: { Label("Trang chủ", systemImage: "house") }
            Button { model.closeCurrentTab() } label: { Label("Đóng tab này", systemImage: "xmark.square") }
            Button { model.showSettings = true } label: { Label("Cài đặt trình đọc", systemImage: "gearshape") }
        } label: {
            Image(systemName: "ellipsis.circle")
                .font(.system(size: 24, weight: .medium))
                .frame(maxWidth: .infinity, minHeight: 50)
        }
        .foregroundColor(ReaderPalette.text)
        .accessibilityLabel("Thêm")
    }

    private func barButton(_ symbol: String, label: String, enabled: Bool = true, tint: Color? = nil, filled: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 24, weight: .medium))
                .frame(maxWidth: .infinity, minHeight: 50)
                .background(
                    RoundedRectangle(cornerRadius: 12).fill(filled ? (tint ?? ReaderPalette.accent).opacity(0.22) : Color.clear).padding(.horizontal, 4)
                )
        }
        .foregroundColor(tint ?? (enabled ? ReaderPalette.text : ReaderPalette.muted.opacity(0.45)))
        .disabled(!enabled)
        .accessibilityLabel(label)
    }

    // MARK: overlays

    private func errorView(_ error: WebReaderViewModel.ReaderError) -> some View {
        VStack(spacing: 14) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 34))
                .foregroundColor(.orange)
            Text("Không mở được trang")
                .font(.system(size: 18, weight: .bold))
            Text(error.message)
                .font(.system(size: 14))
                .foregroundColor(ReaderPalette.muted)
                .multilineTextAlignment(.center)
            if let url = error.url {
                Text(url)
                    .font(.system(size: 11))
                    .foregroundColor(ReaderPalette.muted.opacity(0.7))
                    .lineLimit(2)
            }
            HStack(spacing: 10) {
                Button("Thử lại") {
                    if let url = error.url { model.controller.load(url) } else { model.controller.home() }
                }
                .buttonStyle(ReaderButtonStyle(primary: true))
                Button("Trang chủ") { model.controller.home() }
                    .buttonStyle(ReaderButtonStyle(primary: false))
            }
        }
        .foregroundColor(ReaderPalette.text)
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(ReaderPalette.background)
    }

    @ViewBuilder private var toast: some View {
        if let text = model.toastText {
            HStack(spacing: 10) {
                Text(text)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundColor(ReaderPalette.text)
                if let action = model.toastAction {
                    Button(action.title) {
                        action.run()
                        model.toastText = nil
                        model.toastAction = nil
                    }
                    .font(.system(size: 13.5, weight: .bold))
                    .foregroundColor(ReaderPalette.accent)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .background(Capsule().fill(ReaderPalette.surface))
            .overlay(Capsule().stroke(ReaderPalette.line(0.12), lineWidth: 1))
            .padding(.bottom, 16)
            .transition(.opacity)
        }
    }
}

/// All open tabs as big cards (a picture of the page, its title, a close button), like the tab view of a phone browser.
struct WebReaderTabsView: View {
    @ObservedObject var model: WebReaderViewModel
    @Environment(\.dismiss) private var dismiss
    private let columns = [GridItem(.flexible(), spacing: 14), GridItem(.flexible(), spacing: 14)]

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: columns, spacing: 14) {
                    ForEach(Array(model.tabs.enumerated()), id: \.element.id) { index, tab in
                        ReaderTabCard(
                            tab: tab,
                            selected: index == model.currentIndex,
                            onOpen: {
                                model.select(index)
                                dismiss()
                            },
                            onClose: { model.closeTab(at: index) }
                        )
                    }
                }
                .padding(14)
            }
            .background(ReaderPalette.background)
            .navigationTitle("Các tab (\(model.tabs.count))")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button("Tab mới") {
                        model.openTab(nil, activate: true)
                        dismiss()
                    }
                }
                ToolbarItem(placement: .navigationBarTrailing) { Button("Xong") { dismiss() } }
            }
        }
        .preferredColorScheme(WebReaderSettings.shared.scheme)
    }
}

struct ReaderTabCard: View {
    @ObservedObject var tab: ReaderTab
    let selected: Bool
    let onOpen: () -> Void
    let onClose: () -> Void

    private var host: String { (tab.url ?? tab.restoreURL)?.host ?? "Tab mới" }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                Text(tab.label)
                    .font(.system(size: 14, weight: .semibold))
                    .lineLimit(1)
                Spacer(minLength: 4)
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .bold))
                        .frame(width: 30, height: 30)
                }
                .accessibilityLabel("Đóng tab")
            }
            .padding(.leading, 12)
            .padding(.trailing, 4)
            .frame(height: 38)

            Button(action: onOpen) {
                ZStack {
                    ReaderPalette.background
                    if let image = tab.thumbnail {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFill()
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                    } else {
                        VStack(spacing: 8) {
                            Image(systemName: "globe").font(.system(size: 30))
                            Text(host).font(.system(size: 12)).lineLimit(1)
                        }
                        .foregroundColor(ReaderPalette.muted)
                    }
                }
                .frame(height: 190)
                .clipped()
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Mở tab \(tab.label)")
        }
        .foregroundColor(ReaderPalette.text)
        .background(ReaderPalette.surface)
        .clipShape(RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(selected ? ReaderPalette.accent : ReaderPalette.line(0.08), lineWidth: selected ? 2.5 : 1))
    }
}

struct ReaderButtonStyle: ButtonStyle {
    let primary: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 15, weight: .semibold))
            .padding(.horizontal, 18)
            .padding(.vertical, 9)
            .background(Capsule().fill(primary ? ReaderPalette.accentFill : ReaderPalette.surface))
            .opacity(configuration.isPressed ? 0.75 : 1)
    }
}
