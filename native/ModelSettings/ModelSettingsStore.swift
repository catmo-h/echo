import Foundation
import Observation

struct ModelChoice: Codable, Hashable {
    let providerID: String
    let model: String
}

enum TranslationMode: String, Codable { case fast, polished }

struct ModelPanelData: Codable, Equatable {
    var providers: [String: ProviderConnection] = [:]
    var defaultID: String?
    var questions: ModelChoice?
    var subtitles: ModelChoice?
    var thinking = false
    var translationMode: TranslationMode = .fast
    var refinement = false
}

struct TextModelSettings: Codable, Equatable {
    var apiBaseUrl: String
    var apiKey: String
    var chatModel: String
    var modelPanel: ModelPanelData?
}

enum ModelProbe: String {
    case list = "listModels"
    case test = "testTextModel"
}
typealias ModelProbeHandler = @MainActor (ModelProbe, ProviderConnection) async throws -> Any

@MainActor @Observable
final class ModelSettingsStore {
    private let input: TextModelSettings
    private let initial: ModelPanelData
    private let probe: ModelProbeHandler
    var panel: ModelPanelData
    var editor: ProviderEditor?
    var currentExpanded = true
    var vendorsExpanded = false
    var notice: String?
    private var fetched: [String: [String]] = [:]

    init(input: TextModelSettings, probe: @escaping ModelProbeHandler) {
        self.input = input
        self.probe = probe
        var data = input.modelPanel ?? ModelPanelData()
        // Older profiles, including Magpie, use the three original text fields.
        if !input.apiBaseUrl.isEmpty {
            let vendor = ModelVendor.find(data.defaultID) ?? .identify(base: input.apiBaseUrl)
            let style = data.providers[vendor.id]?.apiStyle ?? vendor.style
            data.providers[vendor.id] = ProviderConnection(baseUrl: input.apiBaseUrl, apiKey: input.apiKey,
                                                           model: input.chatModel, apiStyle: style)
            data.defaultID = vendor.id
        }
        initial = data
        panel = data
    }

    var changed: Bool { panel != initial }
    var current: ModelVendor? { ModelVendor.find(panel.defaultID) }
    var currentModel: String { panel.defaultID.flatMap { panel.providers[$0]?.model } ?? "" }
    var shortcuts: [ModelVendor] {
        ModelVendor.shortcuts + (panel.providers[ModelVendor.local.id] == nil ? [] : [.local])
    }
    var output: TextModelSettings {
        var result = input
        result.modelPanel = panel
        if let id = panel.defaultID, let config = panel.providers[id] {
            result.apiBaseUrl = config.baseUrl
            result.apiKey = config.apiKey
            result.chatModel = config.model
        }
        return result
    }

    var choices: [ModelChoice] {
        var choices = [ModelChoice]()
        for vendor in ModelVendor.all {
            guard let config = panel.providers[vendor.id], !config.model.isEmpty else { continue }
            let selected = [panel.questions, panel.subtitles].compactMap { $0?.providerID == vendor.id ? $0?.model : nil }
            let available = fetched[vendor.id] ?? (config.baseUrl == vendor.base ? vendor.models : [])
            var seen = Set<String>()
            for name in [config.model] + selected + available where seen.insert(name).inserted {
                choices.append(ModelChoice(providerID: vendor.id, model: name))
            }
        }
        return choices
    }

    func open(_ vendor: ModelVendor) {
        notice = nil
        editor = ProviderEditor(vendor: vendor, saved: panel.providers[vendor.id], models: fetched[vendor.id], probe: probe)
    }

    func back() {
        if let editor, editor.connection == panel.providers[editor.vendor.id] {
            fetched[editor.vendor.id] = editor.fetched
        }
        editor?.cancelProbe()
        editor = nil
    }

    func save(makeDefault: Bool) {
        guard let editor, let config = editor.validated(needsModel: makeDefault || current == editor.vendor) else { return }
        let vendor = editor.vendor
        panel.providers[vendor.id] = config
        fetched[vendor.id] = editor.fetched
        if makeDefault {
            panel.defaultID = vendor.id
            currentExpanded = true
        }
        notice = makeDefault ? "已选择 \(vendor.name) 作为默认模型。" : "已暂存 \(vendor.name) 的配置。"
        back()
    }
}

@MainActor @Observable
final class ProviderEditor {
    let vendor: ModelVendor
    private let initial: ProviderConnection
    private let probe: ModelProbeHandler
    private var pending: Task<Void, Never>?
    var advanced: Bool
    var fetched: [String]?
    var busy: ModelProbe?
    var error: String?
    var status: String?
    var connection: ProviderConnection {
        didSet {
            guard oldValue != connection else { return }
            cancelProbe()
            status = nil
            error = nil
            if oldValue.baseUrl != connection.baseUrl || oldValue.apiKey != connection.apiKey || oldValue.apiStyle != connection.apiStyle {
                fetched = nil
            }
            // Never carry credentials across hosts, ports or schemes.
            if !oldValue.apiKey.isEmpty, let previous = oldValue.trimmed.origin, previous != connection.trimmed.origin {
                connection.apiKey = ""
                status = "服务地址已更换，请重新填写 API Key。"
            }
        }
    }

    init(vendor: ModelVendor, saved: ProviderConnection?, models: [String]?, probe: @escaping ModelProbeHandler) {
        self.vendor = vendor
        self.probe = probe
        initial = saved ?? vendor.preset
        connection = initial
        fetched = models
        advanced = initial.model.isEmpty || initial.baseUrl.isEmpty || vendor.website == nil
    }

    var dirty: Bool { connection != initial }
    var models: [String] { fetched ?? (connection.baseUrl == vendor.base ? vendor.models : []) }

    func paste(_ value: String?) {
        let key = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !key.isEmpty else { error = "剪贴板里没有可粘贴的文本。"; return }
        connection.apiKey = key
    }

    func validated(needsModel: Bool) -> ProviderConnection? {
        let value = connection.trimmed
        error = value.validationError(needsModel: needsModel || !value.model.isEmpty)
        if error != nil { advanced = true; return nil }
        if value.apiKey.isEmpty && vendor.website != nil {
            error = "请先填写 API Key。"
            return nil
        }
        return value
    }

    func cancelProbe() {
        pending?.cancel()
        pending = nil
        busy = nil
    }

    func run(_ operation: ModelProbe) {
        cancelProbe()
        status = nil
        guard let config = validated(needsModel: operation == .test) else { return }
        busy = operation
        pending = Task { [weak self, probe] in
            do {
                let result = try await probe(operation, config)
                guard let self, !Task.isCancelled else { return }
                self.busy = nil
                switch operation {
                case .list:
                    guard let models = result as? [String] else { self.error = "无法读取模型列表。"; return }
                    self.fetched = models
                    self.status = models.isEmpty ? "服务未列出模型，请手动填写。" : "已获取 \(models.count) 个模型。"
                case .test:
                    guard let ms = (result as? [String: Any])?["latencyMs"] as? Int else { self.error = "无法读取连接结果。"; return }
                    self.status = "连接成功 · \(ms) ms"
                }
            } catch {
                guard let self, !Task.isCancelled else { return }
                self.busy = nil
                self.error = error.localizedDescription
            }
        }
    }
}
