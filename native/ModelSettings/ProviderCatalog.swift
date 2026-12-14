import Foundation

enum TextAPI: String, Codable, CaseIterable {
    case openai, exact, anthropic

    var label: String {
        switch self {
        case .openai: return "OpenAI 兼容 · 自动补全 /v1"
        case .exact: return "OpenAI 兼容 · 使用原路径"
        case .anthropic: return "Anthropic Messages"
        }
    }
}

struct ProviderConnection: Codable, Equatable {
    var baseUrl: String
    var apiKey: String
    var model: String
    var apiStyle: TextAPI

    var trimmed: Self {
        let spaces = CharacterSet.whitespacesAndNewlines
        return Self(baseUrl: baseUrl.trimmingCharacters(in: spaces), apiKey: apiKey.trimmingCharacters(in: spaces),
                    model: model.trimmingCharacters(in: spaces), apiStyle: apiStyle)
    }

    var origin: String? {
        guard let url = URLComponents(string: baseUrl), let scheme = url.scheme?.lowercased(),
              let host = url.host?.lowercased(), !host.isEmpty, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, !baseUrl.contains("\\"),
              (1...65535).contains(url.port ?? 443),
              scheme == "https" || (scheme == "http" && ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host)) else { return nil }
        return "\(scheme)://\(host):\(url.port ?? (scheme == "https" ? 443 : 80))"
    }

    func validationError(needsModel: Bool) -> String? {
        if baseUrl.utf16.count > 4096 || origin == nil {
            return "请填写不含账号、密码或查询参数的 HTTPS 地址。本机服务也可使用 HTTP。"
        }
        if apiKey.utf16.count > 16384 || !apiKey.utf8.allSatisfy({ (33...126).contains($0) }) {
            return "API Key 格式无效，请检查空格和换行。"
        }
        if needsModel && (model.isEmpty || model.utf16.count > 4096 || model.rangeOfCharacter(from: .controlCharacters) != nil) {
            return "请在高级设置中填写或选择模型。"
        }
        return nil
    }
}

struct ModelVendor: Identifiable, Hashable {
    let id: String
    let name: String
    let base: String
    let website: URL?
    let models: [String]
    let style: TextAPI

    init(_ id: String, _ name: String, _ base: String, _ website: String?, _ models: [String] = [], style: TextAPI = .openai) {
        self.id = id
        self.name = name
        self.base = base
        self.website = website.flatMap(URL.init(string:))
        self.models = models
        self.style = style
    }

    var preset: ProviderConnection {
        ProviderConnection(baseUrl: base, apiKey: "", model: models.first ?? "", apiStyle: style)
    }

    // Suggestions are editable, never evidence of an account's model permissions.
    static let deepSeek = Self("deepseek", "DeepSeek", "https://api.deepseek.com", "https://platform.deepseek.com/api_keys",
                               ["deepseek-flash", "deepseek-v4-pro"])
    static let custom = Self("custom", "其他（OpenAI 兼容）", "", nil)
    static let local = Self("local", "本机模型服务", "http://127.0.0.1:3425/v1", nil)
    static let shortcuts = [
        deepSeek,
        Self("siliconcloud", "硅基流动", "https://api.siliconflow.cn/v1", "https://cloud.siliconflow.cn/account/ak",
             ["Qwen/Qwen3-8B", "deepseek-ai/DeepSeek-V3.2"]),
        Self("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "https://openrouter.ai/settings/keys",
             ["openrouter/auto", "openai/gpt-4o-mini"]),
        custom
    ]
    static let more = [
        Self("claude", "Claude (Anthropic)", "https://api.anthropic.com/v1", "https://platform.claude.com/settings/keys",
             ["claude-sonnet-4-6", "claude-haiku-4-5"], style: .anthropic),
        Self("openai", "OpenAI", "https://api.openai.com/v1", "https://platform.openai.com/api-keys", ["gpt-5.4-mini", "gpt-4o-mini"]),
        Self("gemini", "Google Gemini", "https://generativelanguage.googleapis.com/v1beta/openai", "https://aistudio.google.com/apikey",
             ["gemini-2.5-flash", "gemini-2.5-pro"], style: .exact),
        Self("kimi", "Kimi (月之暗面)", "https://api.moonshot.cn/v1", "https://platform.moonshot.cn/console/api-keys", ["kimi-k2.5"]),
        Self("zhipu", "智谱 GLM", "https://open.bigmodel.cn/api/paas/v4", "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
             ["glm-4.7", "glm-4-flash"], style: .exact),
        Self("qwen", "通义千问 (百炼)", "https://dashscope.aliyuncs.com/compatible-mode/v1", "https://bailian.console.aliyun.com/?tab=model#/api-key",
             ["qwen-plus", "qwen-flash", "qwen-max"]),
        Self("doubao", "豆包 (火山方舟)", "https://ark.cn-beijing.volces.com/api/v3", "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey",
             style: .exact),
        Self("minimax", "MiniMax", "https://api.minimaxi.com/v1", "https://platform.minimaxi.com/user-center/basic-information/interface-key", ["MiniMax-M2.5"]),
        Self("stepfun", "阶跃星辰", "https://api.stepfun.com/v1", "https://platform.stepfun.com/interface-key", ["step-3.5-flash"]),
        Self("baiducloud", "百度千帆", "https://qianfan.baidubce.com/v2", "https://console.bce.baidu.com/qianfan/ais/console/apiKey", style: .exact),
        Self("hunyuan", "腾讯混元", "https://api.hunyuan.cloud.tencent.com/v1", "https://console.cloud.tencent.com/hunyuan/api-key", ["hunyuan-turbos-latest"]),
        Self("xiaomimimo", "小米 MiMo", "https://api.xiaomimimo.com/v1", "https://platform.xiaomimimo.com/", ["mimo-v2-flash"]),
        Self("mimoplan", "MiMo Token Plan", "https://token-plan-cn.xiaomimimo.com/v1", "https://mimo.mi.com/docs/tokenplan/integration", ["mimo-v2.5-pro"]),
        Self("xai", "xAI", "https://api.x.ai/v1", "https://console.x.ai/", ["grok-4-1-fast-non-reasoning"]),
        Self("mistral", "Mistral", "https://api.mistral.ai/v1", "https://console.mistral.ai/api-keys", ["mistral-small-latest", "mistral-large-latest"]),
        Self("groq", "Groq", "https://api.groq.com/openai/v1", "https://console.groq.com/keys", ["llama-3.3-70b-versatile"]),
        Self("perplexity", "Perplexity", "https://api.perplexity.ai", "https://www.perplexity.ai/account/api/keys", ["sonar", "sonar-pro"], style: .exact),
        Self("nvidia", "NVIDIA", "https://integrate.api.nvidia.com/v1", "https://build.nvidia.com/", ["meta/llama-3.3-70b-instruct"]),
        Self("together", "Together AI", "https://api.together.ai/v1", "https://api.together.ai/settings/api-keys", ["meta-llama/Llama-3.3-70B-Instruct-Turbo"]),
        Self("fireworks", "Fireworks AI", "https://api.fireworks.ai/inference/v1", "https://app.fireworks.ai/settings/users/api-keys"),
        Self("cerebras", "Cerebras", "https://api.cerebras.ai/v1", "https://cloud.cerebras.ai/", ["gpt-oss-120b"])
    ]
    static let all = shortcuts + more + [local]

    static func find(_ id: String?) -> Self? { all.first { $0.id == id } }

    static func identify(base: String) -> Self {
        let address = base.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if let match = all.first(where: { $0.base == address }) { return match }
        if address == deepSeek.base + "/v1" { return deepSeek }
        if let host = URLComponents(string: address)?.host?.lowercased(),
           ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host) { return local }
        return custom
    }
}
