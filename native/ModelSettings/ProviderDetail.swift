import SwiftUI

struct ProviderDetail: View {
    @Bindable var editor: ProviderEditor
    let isDefault: Bool
    let save: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(spacing: 15) {
                VendorIcon(vendor: editor.vendor, size: 56)
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text(editor.vendor.name).font(.system(size: 21, weight: .semibold))
                        if isDefault { ModelBadge(text: "默认") }
                    }
                    Label("API Key 在本机加密保存，加密密钥由系统钥匙串保护。", systemImage: "lock")
                        .font(.system(size: 12)).foregroundStyle(Color.modelMuted)
                }
            }.padding(.vertical, 5)

            PanelCard {
                VStack(alignment: .leading, spacing: 13) {
                    HStack {
                        Text("API Key").font(.system(size: 14, weight: .semibold))
                        Spacer()
                        if let website = editor.vendor.website {
                            Link(destination: website) {
                                HStack(spacing: 4) {
                                    Text("去官网申请")
                                    Image(systemName: "arrow.up.right").font(.caption.bold())
                                }
                            }.foregroundStyle(Color.modelAccent).help(website.absoluteString)
                        }
                    }
                    HStack(spacing: 9) {
                        SecureField(editor.vendor.website == nil ? "无需密钥可留空" : "输入 API Key", text: $editor.connection.apiKey)
                            .textFieldStyle(.plain).modifier(PanelInput()).accessibilityLabel("API Key")
                        Button("粘贴") { editor.paste(NSPasteboard.general.string(forType: .string)) }
                            .buttonStyle(PanelButton())
                        Button("保存") { save(false) }.buttonStyle(PanelButton())
                            .help("保存到当前配置，返回模型设置后点「保存并完成」")
                            .accessibilityIdentifier("model.saveVendor")
                    }
                    HStack(spacing: 6) {
                        Image(systemName: "cpu")
                        Text(editor.connection.model.isEmpty ? "尚未选择模型" : editor.connection.model)
                            .lineLimit(1).truncationMode(.middle)
                        Spacer()
                        Text(URLComponents(string: editor.connection.baseUrl)?.host ?? "请填写接口地址")
                            .lineLimit(1).truncationMode(.middle)
                    }.font(.system(size: 12)).foregroundStyle(Color.modelMuted)
                }.padding(18)
            }

            VStack(spacing: 13) {
                Button(isDefault && !editor.dirty ? "已设为默认模型" : "设为默认模型") { save(true) }
                    .buttonStyle(PanelButton(primary: true, large: true))
                    .disabled(isDefault && !editor.dirty)
                    .accessibilityIdentifier("model.setDefault")
                HStack {
                    Button { editor.run(.test) } label: {
                        HStack(spacing: 7) {
                            if editor.busy == .test { ProgressView().controlSize(.small) }
                            else { Image(systemName: "bolt.horizontal.circle") }
                            Text(editor.busy == .test ? "正在测试…" : "测试连接")
                        }
                    }.buttonStyle(PanelButton()).disabled(editor.busy != nil).accessibilityIdentifier("model.test")
                    Spacer()
                    Button {
                        withAnimation(.easeInOut(duration: 0.18)) { editor.advanced.toggle() }
                    } label: {
                        HStack(spacing: 6) {
                            Text("高级设置")
                            Image(systemName: "chevron.down").font(.caption.bold())
                                .rotationEffect(.degrees(editor.advanced ? 180 : 0))
                        }.foregroundStyle(Color.modelMuted).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityValue(editor.advanced ? "已展开" : "已收起")
                        .accessibilityIdentifier("model.advanced")
                }
                if let feedback = editor.error ?? editor.status {
                    Label(feedback, systemImage: editor.error != nil ? "exclamationmark.circle" : "info.circle")
                        .foregroundStyle(editor.error != nil ? Color.red : Color.modelSuccess)
                        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                }
            }

            if editor.advanced {
                AdvancedModelSettings(editor: editor)
            }
        }
    }
}

private struct PanelInput: ViewModifier {
    @FocusState private var active: Bool
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 7, style: .continuous)
        content.focused($active).padding(.horizontal, 10).frame(height: 33)
            .background(Color.modelPaper.opacity(0.6), in: shape)
            .overlay(shape.strokeBorder(active ? Color.modelAccent : Color.modelLine).allowsHitTesting(false))
    }
}

struct AdvancedModelSettings: View {
    @Bindable var editor: ProviderEditor
    @State private var showingModels = false

    var body: some View {
        PanelCard {
            Grid(alignment: .leading, horizontalSpacing: 17, verticalSpacing: 13) {
                GridRow {
                    Text("接口类型")
                    Picker("接口类型", selection: $editor.connection.apiStyle) {
                        ForEach(TextAPI.allCases, id: \.self) { type in Text(type.label).tag(type) }
                    }.labelsHidden()
                }
                GridRow {
                    Text("接口地址")
                    TextField("https://api.example.com/v1", text: $editor.connection.baseUrl)
                        .textFieldStyle(.plain).modifier(PanelInput()).accessibilityLabel("接口地址")
                }
                GridRow {
                    Text("模型")
                    TextField("输入模型 ID 或从下方选择", text: $editor.connection.model)
                        .textFieldStyle(.plain).modifier(PanelInput()).accessibilityLabel("模型")
                }
                GridRow {
                    Text("可选模型")
                    HStack(spacing: 10) {
                        if editor.models.isEmpty {
                            Text(editor.fetched == nil ? "可手动填写" : "暂无可用模型").foregroundStyle(Color.modelMuted)
                        } else {
                            Button {
                                showingModels = true
                            } label: {
                                HStack(spacing: 6) {
                                    Text(editor.fetched == nil ? "预设 · \(editor.models.count) 个" : "已获取 · \(editor.models.count) 个")
                                    Image(systemName: "chevron.down").font(.caption.bold())
                                }.foregroundStyle(Color.modelAccent).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                                .accessibilityLabel("选择可选模型")
                                .popover(isPresented: $showingModels, arrowEdge: .bottom) {
                                    let id = editor.vendor.id
                                    ModelChooser(choices: editor.models.map { ModelChoice(providerID: id, model: $0) },
                                                 selection: ModelChoice(providerID: id, model: editor.connection.model), canFollow: false) {
                                        if let item = $0 { editor.connection.model = item.model }
                                        showingModels = false
                                    }
                                }
                        }
                        Spacer()
                        Button { editor.run(.list) } label: {
                            HStack(spacing: 6) {
                                if editor.busy == .list { ProgressView().controlSize(.small) }
                                else { Image(systemName: "arrow.clockwise") }
                                Text(editor.busy == .list ? "正在获取…" : "获取模型列表")
                            }
                        }.buttonStyle(PanelButton()).disabled(editor.busy != nil).accessibilityIdentifier("model.list")
                    }
                }
            }.padding(18)
        }
    }
}
