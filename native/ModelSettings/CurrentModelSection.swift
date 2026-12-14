import SwiftUI

struct CurrentModelSection: View {
    @Bindable var store: ModelSettingsStore

    var body: some View {
        PanelSection(title: "当前模型") {
            ModelRowButton {
                withAnimation(.easeInOut(duration: 0.18)) { store.currentExpanded.toggle() }
            } content: {
                if let current = store.current {
                    VendorIcon(vendor: current, size: 35)
                    Text(current.name).font(.system(size: 15, weight: .semibold)).layoutPriority(1)
                    ModelBadge(text: "默认")
                    Spacer()
                    Text(store.currentModel).foregroundStyle(Color.modelMuted).lineLimit(1).truncationMode(.middle)
                } else {
                    Image(systemName: "cpu").font(.title2).foregroundStyle(Color.modelMuted)
                    Text("未设置默认模型").fontWeight(.medium)
                    Spacer()
                    Text("在下方选择厂商").foregroundStyle(Color.modelMuted)
                }
                Image(systemName: "chevron.down").font(.caption.bold())
                    .rotationEffect(.degrees(store.currentExpanded ? 0 : -90))
                    .foregroundStyle(Color.modelMuted)
            }
            .padding(.vertical, 5)
            .accessibilityValue(store.currentExpanded ? "已展开" : "已收起")
            .accessibilityIdentifier("model.current")
            if store.currentExpanded {
                SettingRow(label: "深度思考", symbol: "brain") {
                    Picker("深度思考", selection: $store.panel.thinking) {
                        Text("关闭思考（推荐）").tag(false)
                        Text("开启思考").tag(true)
                    }.labelsHidden().fixedSize().help("仅对支持此选项的 DeepSeek 官方接口生效")
                }
                SettingRow(label: "问答和导读", symbol: "text.bubble") {
                    TaskModelPicker(label: "问答和导读", choices: store.choices, choice: $store.panel.questions)
                }
                SettingRow(label: "字幕翻译", symbol: "captions.bubble") {
                    TaskModelPicker(label: "字幕翻译", choices: store.choices, choice: $store.panel.subtitles)
                }
                SettingRow(label: "翻译方式", symbol: "character.bubble") {
                    Picker("翻译方式", selection: $store.panel.translationMode) {
                        Text("快速").tag(TranslationMode.fast)
                        Text("精翻").tag(TranslationMode.polished)
                    }.labelsHidden().fixedSize()
                }
                SettingRow(label: "后台情景精修", symbol: "wand.and.stars") {
                    Toggle("后台情景精修", isOn: $store.panel.refinement).labelsHidden().toggleStyle(.switch)
                        .controlSize(.small).tint(Color.modelSuccess)
                        .accessibilityIdentifier("model.refinement")
                        .help("翻译每批字幕时结合上下文再次校对，会增加模型用量")
                }
                if store.panel.refinement {
                    Text("后台翻译每批字幕时会再校对一次，增加模型用量。")
                        .font(.caption).foregroundStyle(Color.modelMuted)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 46).padding(.bottom, 12)
                }
            }
        }
    }
}

private struct SettingRow<Control: View>: View {
    let label: String
    let symbol: String
    @ViewBuilder var control: Control
    var body: some View {
        PanelDivider()
        HStack(spacing: 10) {
            Image(systemName: symbol).frame(width: 18).foregroundStyle(Color.modelMuted).accessibilityHidden(true)
            Text(label).layoutPriority(1)
            Spacer(minLength: 12)
            control
        }
        .frame(minHeight: 42).padding(.horizontal, 18)
    }
}

private struct TaskModelPicker: View {
    let label: String
    let choices: [ModelChoice]
    @Binding var choice: ModelChoice?
    @State private var showing = false

    var body: some View {
        let name = choice.flatMap { ModelVendor.find($0.providerID)?.name } ?? ""
        Button {
            showing = true
        } label: {
            HStack(spacing: 8) {
                Text(choice.map { "\(name) · \($0.model)" } ?? "跟随默认模型").lineLimit(1).truncationMode(.middle)
                Image(systemName: "chevron.up.chevron.down").font(.caption.bold())
            }.foregroundStyle(Color.modelMuted).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityLabel(label).accessibilityValue(choice?.model ?? "跟随默认模型")
        .popover(isPresented: $showing, arrowEdge: .bottom) {
            ModelChooser(choices: choices, selection: choice, canFollow: true) { choice = $0; showing = false }
        }
    }
}

struct ModelChooser: View {
    let choices: [ModelChoice]
    let selection: ModelChoice?
    let canFollow: Bool
    let select: (ModelChoice?) -> Void
    @State private var query = ""

    var body: some View {
        let matches = choices.filter { query.isEmpty || $0.model.localizedCaseInsensitiveContains(query)
            || ModelVendor.find($0.providerID)?.name.localizedCaseInsensitiveContains(query) == true }
        VStack(spacing: 7) {
            if choices.count > 7 {
                TextField("搜索模型", text: $query).textFieldStyle(.roundedBorder)
            }
            if canFollow { option(nil) }
            if matches.isEmpty {
                Text(choices.isEmpty ? "先在下方的 API 模型中保存厂商配置。" : "没有匹配的模型")
                    .foregroundStyle(.secondary).padding(10)
            } else {
                ScrollView {
                    LazyVStack(spacing: 2) {
                        ForEach(matches, id: \.self) { item in option(item) }
                    }
                }.frame(height: CGFloat(min(7, matches.count)) * 36)
            }
            if canFollow && !choices.isEmpty {
                Divider()
                ManualModelChoice(choices: choices, selection: selection, select: select)
            }
        }.padding(10).frame(width: 350)
    }

    private func option(_ item: ModelChoice?) -> some View {
        Button {
            select(item)
        } label: {
            HStack(spacing: 9) {
                if let item, let vendor = ModelVendor.find(item.providerID) {
                    VendorIcon(vendor: vendor, size: 24)
                }
                Text(item?.model ?? "跟随默认模型").lineLimit(1).truncationMode(.middle)
                Spacer()
                if selection == item { Image(systemName: "checkmark").foregroundStyle(Color.modelAccent) }
            }
            .padding(.horizontal, 8).frame(height: 34).contentShape(Rectangle())
            .background(selection == item ? Color.modelAccent.opacity(0.10) : .clear, in: RoundedRectangle(cornerRadius: 7))
        }.buttonStyle(.plain)
            .help(item.map { "\(ModelVendor.find($0.providerID)?.name ?? "") · \($0.model)" } ?? "使用默认模型")
    }
}

/// A compatible service can support chat without exposing a model list.
private struct ManualModelChoice: View {
    let choices: [ModelChoice]
    let selection: ModelChoice?
    let select: (ModelChoice) -> Void
    @State private var providerID = ""
    @State private var model = ""

    var body: some View {
        let providers = Set(choices.map(\.providerID))
        let name = model.trimmingCharacters(in: .whitespacesAndNewlines)
        DisclosureGroup("手动指定模型") {
            VStack(spacing: 8) {
                Picker("厂商", selection: $providerID) {
                    ForEach(ModelVendor.all.filter { providers.contains($0.id) }) { vendor in
                        Text(vendor.name).tag(vendor.id)
                    }
                }
                HStack {
                    TextField("模型 ID", text: $model).textFieldStyle(.roundedBorder)
                    Button("使用") { select(ModelChoice(providerID: providerID, model: name)) }
                        .disabled(!providers.contains(providerID) || name.isEmpty || name.utf16.count > 4096 ||
                                  name.rangeOfCharacter(from: .controlCharacters) != nil)
                }
            }.padding(.top, 6)
        }.onAppear {
            providerID = selection?.providerID ?? choices.first?.providerID ?? ""
            model = selection?.model ?? ""
        }
    }
}
