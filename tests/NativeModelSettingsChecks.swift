import SwiftUI

// Only synthetic, in-memory settings. Never use the login keychain or a real provider.
@main @MainActor
struct NativeModelSettingsChecks {
    private static func settle(_ duration: Double = 0.12) {
        RunLoop.current.run(until: Date().addingTimeInterval(duration))
    }

    static func main() throws {
        let input = TextModelSettings(apiBaseUrl: "http://127.0.0.1:3425/v1", apiKey: "", chatModel: "local/fixture")
        let fixture: ModelProbeHandler = { operation, _ in
            try? await Task.sleep(for: .milliseconds(18))
            switch operation {
            case .list: return ["fixture/a", "fixture/b"]
            case .test: return ["latencyMs": 12]
            }
        }
        let store = ModelSettingsStore(input: input, probe: fixture)
        precondition(ModelVendor.shortcuts.count == 4 && ModelVendor.more.count == 21)
        precondition(Set(ModelVendor.all.map(\.id)).count == ModelVendor.all.count)
        precondition(!store.changed && store.current == .local && store.currentModel == input.chatModel)
        let assets = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("public/model-icons")
        for vendor in ModelVendor.all where vendor.website != nil {
            precondition(vendor.website?.scheme == "https" && vendor.preset.origin != nil)
            let icon = vendor.id == "mimoplan" ? "xiaomimimo" : vendor.id
            precondition(NSImage(contentsOf: assets.appendingPathComponent(icon + ".png")) != nil)
        }
        store.vendorsExpanded = true
        store.currentExpanded = false
        store.open(.deepSeek)
        let detail = store.editor!
        store.save(makeDefault: true)
        precondition(detail.error != nil && !store.changed && store.current == .local)
        detail.paste(nil)
        precondition(detail.error != nil)
        let synthetic = UUID().uuidString
        detail.paste("  " + synthetic + "\n")
        precondition(detail.connection.apiKey == synthetic && detail.error == nil)
        detail.run(.list)
        settle()
        precondition(detail.models == ["fixture/a", "fixture/b"])
        detail.run(.test)
        detail.connection.model = "fixture/b"
        settle()
        precondition(detail.busy == nil && detail.status == nil, "Old probe must not update a changed connection")
        detail.run(.test)
        settle()
        precondition(detail.status?.contains("12 ms") == true)
        detail.connection.baseUrl = "https://other.example.test/v1"
        precondition(detail.connection.apiKey.isEmpty && detail.fetched == nil)
        store.back()
        precondition(!store.changed && !store.currentExpanded && store.vendorsExpanded)
        store.open(.deepSeek)
        store.editor!.paste(synthetic)
        store.save(makeDefault: false)
        precondition(store.changed && store.current == .local && store.output.apiKey.isEmpty)
        store.open(.deepSeek)
        precondition(store.editor!.connection.apiKey == synthetic)
        store.save(makeDefault: true)
        precondition(store.current == .deepSeek && store.currentExpanded && store.output.apiKey == synthetic)
        store.panel.questions = ModelChoice(providerID: "local", model: "local/fixture")
        store.panel.subtitles = ModelChoice(providerID: "deepseek", model: "deepseek-v4-pro")
        store.panel.thinking = true
        store.panel.translationMode = .polished
        store.panel.refinement = true
        let result = try JSONDecoder().decode(TextModelSettings.self, from: JSONEncoder().encode(store.output))
        let reopened = ModelSettingsStore(input: result, probe: fixture)
        precondition(!reopened.changed && reopened.output == store.output)
        precondition(reopened.choices.contains(reopened.panel.subtitles!) && reopened.choices.contains(reopened.panel.questions!))
        reopened.open(.custom)
        for address in ["http://remote.example.test", "https://a:b@example.test", "https://example.test/?key=x", "https://example.test/#x"] {
            reopened.editor!.connection.baseUrl = address
            precondition(reopened.editor!.validated(needsModel: false) == nil)
        }
        reopened.editor!.connection.baseUrl = "http://localhost:12345/v1"
        precondition(reopened.editor!.validated(needsModel: false) != nil)
        reopened.editor!.run(.list)
        reopened.back()
        reopened.open(.deepSeek)
        settle()
        precondition(reopened.editor?.fetched == nil)
        print("SwiftUI state checks passed (synthetic fixtures).")
        if let path = ProcessInfo.processInfo.environment["TINGJU_PANEL_PREVIEWS"] {
            try previews(directory: URL(fileURLWithPath: path), icons: assets, fixture: fixture)
        }
    }

    private static func previews(directory: URL, icons: URL, fixture: @escaping ModelProbeHandler) throws {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.accessory)
        let input = TextModelSettings(apiBaseUrl: ModelVendor.deepSeek.base, apiKey: "", chatModel: "deepseek-flash")
        let store = ModelSettingsStore(input: input, probe: fixture)
        let view = NSHostingView(rootView: ModelSettingsView(store: store, finish: { _ in })
            .environment(\.modelIconDirectory, icons).environment(\.locale, Locale(identifier: "zh_CN")).transaction { $0.disablesAnimations = true })
        view.sizingOptions = []
        let window = NSWindow(contentRect: NSRect(x: -10000, y: -10000, width: 620, height: 740),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = view
        window.appearance = NSAppearance(named: .aqua)
        window.orderFront(nil)
        defer { window.orderOut(nil) }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        func capture(_ name: String) throws {
            settle(0.38)
            view.layoutSubtreeIfNeeded()
            let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)!
            view.cacheDisplay(in: view.bounds, to: bitmap)
            try bitmap.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent(name + ".png"))
        }
        try capture("overview")
        store.open(.deepSeek)
        store.editor!.advanced = true
        store.editor!.paste(UUID().uuidString)
        try capture("detail")
        store.back()
        store.currentExpanded = false
        store.vendorsExpanded = true
        try capture("expanded")
        window.setContentSize(NSSize(width: 620, height: 1670))
        try capture("vendors")
        window.appearance = NSAppearance(named: .darkAqua)
        window.setContentSize(NSSize(width: 620, height: 610))
        store.currentExpanded = true
        store.panel.providers["deepseek"]?.model = String(repeating: "long-id-", count: 30)
        store.panel.refinement = true
        try capture("compact-dark")
    }
}
