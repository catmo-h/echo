import SwiftUI

struct ModelSettingsView: View {
    @Bindable var store: ModelSettingsStore
    let finish: (TextModelSettings?) -> Void
    @State private var discard = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 0) {
            header
            PanelDivider(inset: 0)
            ZStack {
                // Keep the list mounted so a visit to a vendor preserves scroll and expansion.
                ModelOverview(store: store)
                    .opacity(store.editor == nil ? 1 : 0)
                    .disabled(store.editor != nil).accessibilityHidden(store.editor != nil)
                if let editor = store.editor {
                    ScrollView {
                        ProviderDetail(editor: editor, isDefault: store.current == editor.vendor, save: store.save)
                            .padding(26)
                    }
                    .background(Color.modelPaper)
                    .transition(.move(edge: .trailing).combined(with: .opacity))
                }
            }
            .clipped()
        }
        .background(Color.modelPaper).foregroundStyle(Color.modelInk)
        .font(.system(size: 13)).tint(Color.modelAccent)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: store.editor?.vendor.id)
        .alert(store.editor == nil ? "放弃模型设置的修改？" : "放弃这个厂商的修改？", isPresented: $discard) {
            Button("继续编辑", role: .cancel) {}
            Button("放弃修改", role: .destructive) { leave() }
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            Button {
                if store.editor?.dirty ?? store.changed { discard = true } else { leave() }
            } label: {
                HStack(spacing: 4) {
                    if store.editor != nil { Image(systemName: "chevron.left").font(.callout.weight(.medium)) }
                    Text(store.editor == nil ? "取消" : "返回")
                }.foregroundStyle(Color.modelMuted).frame(minWidth: 50, minHeight: 30).contentShape(Rectangle())
            }.buttonStyle(.plain).keyboardShortcut(.cancelAction).accessibilityIdentifier("model.back")
            Spacer()
            if store.editor == nil {
                Button(store.changed ? "保存并完成" : "完成") { finish(store.changed ? store.output : nil) }
                    .buttonStyle(PanelButton(primary: store.changed))
                    .keyboardShortcut(.defaultAction).accessibilityIdentifier("model.done")
            }
        }
        .overlay {
            Text(store.editor == nil ? "模型设置" : "厂商配置").font(.system(size: 16, weight: .semibold))
        }
        .frame(height: 58).padding(.horizontal, 20)
    }

    private func leave() {
        if store.editor == nil { finish(nil) }
        else { store.back() }
    }
}

struct ModelOverview: View {
    @Bindable var store: ModelSettingsStore
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        ScrollViewReader { reader in
            list.onChange(of: store.vendorsExpanded) { _, expanded in
                if expanded { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { reader.scrollTo("disclosure", anchor: .top) } }
            }.onChange(of: store.notice) { _, notice in
                if notice != nil { reader.scrollTo("overview", anchor: .top) }
            }
        }
    }

    private var list: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 21) {
                if let notice = store.notice {
                    Label(notice + (store.changed ? "点「保存并完成」生效。" : ""), systemImage: "checkmark.circle")
                        .foregroundStyle(Color.modelSuccess)
                }
                CurrentModelSection(store: store)
                PanelSection(title: "API 模型") {
                    vendorList(store.shortcuts)
                    PanelDivider()
                    HStack {
                        Text("填 Key 使用，按量付费").foregroundStyle(Color.modelMuted).font(.system(size: 12))
                        Spacer()
                        expandButton
                    }.padding(.horizontal, 18).frame(height: 43).id("disclosure")
                }
                if store.vendorsExpanded {
                    PanelSection(title: "模型厂商") {
                        vendorList(ModelVendor.more)
                        PanelDivider()
                        expandButton.frame(height: 43)
                    }
                }
            }
            .padding(.horizontal, 25).padding(.vertical, 20)
            .id("overview")
        }
    }

    private var expandButton: some View {
        Button {
            withAnimation(.easeInOut(duration: 0.18)) { store.vendorsExpanded.toggle() }
        } label: {
            HStack(spacing: 6) {
                Text(store.vendorsExpanded ? "收起" : "展开")
                Image(systemName: store.vendorsExpanded ? "chevron.up" : "chevron.down").font(.caption.bold())
            }.fontWeight(.medium).foregroundStyle(Color.modelAccent).frame(minHeight: 30).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityIdentifier("model.more")
    }

    @ViewBuilder private func vendorList(_ vendors: [ModelVendor]) -> some View {
        ForEach(vendors) { vendor in
            if vendor != vendors.first { PanelDivider(inset: 58) }
            ModelRowButton { store.open(vendor) } content: {
                VendorIcon(vendor: vendor)
                Text(vendor.name).font(.system(size: 14, weight: .medium))
                Spacer()
                if vendor == store.current { ModelBadge(text: "默认") }
                else if let saved = store.panel.providers[vendor.id] {
                    ModelBadge(text: saved.model.isEmpty ? "待选模型" : "已配置", color: .modelSuccess)
                }
                Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Color.modelMuted)
            }.accessibilityIdentifier("model.vendor.\(vendor.id)")
        }
    }
}
