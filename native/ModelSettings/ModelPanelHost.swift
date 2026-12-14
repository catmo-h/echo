import SwiftUI

/// The trusted settings page owns the form. This sheet only edits text settings.
/// Probes use the same private Node pipe as the rest of Echo.
@MainActor
final class ModelPanelHost {
    private var requests: [String: CheckedContinuation<Any, Error>] = [:]
    private var sender: (([String: Any]) -> Void)?

    func present(on parent: NSWindow, input: Any, frontend: URL, send: @escaping ([String: Any]) -> Void,
                 completion: @escaping (Any?, String?) -> Void) throws {
        guard parent.attachedSheet == nil, sender == nil else { throw TingjuError(message: "请先关闭当前设置窗口。") }
        guard JSONSerialization.isValidJSONObject(input),
              let bytes = try? JSONSerialization.data(withJSONObject: input),
              let settings = try? JSONDecoder().decode(TextModelSettings.self, from: bytes) else {
            throw TingjuError(message: "无法读取当前模型设置。")
        }
        let store = ModelSettingsStore(input: settings) { [weak self] operation, connection in
            guard let self else { throw CancellationError() }
            return try await self.request(operation, connection)
        }
        sender = send
        let height = min(740, max(450, parent.contentLayoutRect.height - 54), (parent.screen?.visibleFrame.height ?? 820) - 85)
        let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 620, height: height),
                            styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
        panel.title = "模型设置"
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        panel.isReleasedWhenClosed = false
        var result: TextModelSettings?
        let content = ModelSettingsView(store: store) { [weak panel, weak parent] value in
            guard let parent, let panel else { return }
            result = value
            parent.endSheet(panel)
        }.environment(\.modelIconDirectory, frontend.appendingPathComponent("model-icons")).ignoresSafeArea()
        let host = NSHostingView(rootView: content)
        host.sizingOptions = []
        panel.contentView = host
        parent.beginSheet(panel) { [weak self] _ in
            self?.close()
            guard let result else { completion(nil, nil); return }
            do {
                let output = try JSONSerialization.jsonObject(with: JSONEncoder().encode(result))
                completion(output, nil)
            } catch { completion(nil, "无法应用模型设置。") }
        }
    }

    private func request(_ operation: ModelProbe, _ config: ProviderConnection) async throws -> Any {
        let input = try JSONSerialization.jsonObject(with: JSONEncoder().encode(config))
        guard let sender else { throw CancellationError() }
        let id = "model-panel-" + UUID().uuidString
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                requests[id] = continuation
                sender(["id": id, "method": operation.rawValue, "args": [input]])
                DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
                    self?.requests.removeValue(forKey: id)?.resume(throwing: TingjuError(message: "连接超时，请重试。"))
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.requests.removeValue(forKey: id)?.resume(throwing: CancellationError()) }
        }
    }

    func receive(_ value: [String: Any]) -> Bool {
        guard let id = value["id"] as? String, id.hasPrefix("model-panel-") else { return false }
        // Consume late replies as well, never forward them to the WebView.
        if let continuation = requests.removeValue(forKey: id) {
            if let error = value["error"] as? String { continuation.resume(throwing: TingjuError(message: error)) }
            else { continuation.resume(returning: value["result"] ?? NSNull()) }
        }
        return true
    }

    func close() {
        sender = nil
        for request in requests.values { request.resume(throwing: CancellationError()) }
        requests.removeAll()
    }
}
