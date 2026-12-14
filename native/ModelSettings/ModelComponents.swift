import SwiftUI

extension Color {
    private static func adaptive(_ day: Int, _ night: Int) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let rgb = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? night : day
            return NSColor(srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        })
    }
    static let modelPaper = adaptive(0xF4F3EF, 0x252420)
    static let modelCard = adaptive(0xFFFEFB, 0x302F2B)
    static let modelInk = adaptive(0x282823, 0xF3F1EC)
    static let modelMuted = adaptive(0x6C685F, 0xBFBAB2)
    static let modelLine = adaptive(0xE6E3DB, 0x44423B)
    static let modelAccent = adaptive(0xA24F34, 0xEEAA88)
    static let modelSuccess = adaptive(0x416C53, 0x96C8A5)
}

private struct ModelIconDirectory: EnvironmentKey { static let defaultValue: URL? = nil }
extension EnvironmentValues {
    var modelIconDirectory: URL? {
        get { self[ModelIconDirectory.self] }
        set { self[ModelIconDirectory.self] = newValue }
    }
}

struct VendorIcon: View {
    let vendor: ModelVendor
    var size: CGFloat = 30
    @Environment(\.modelIconDirectory) private var directory
    private static let icons = NSCache<NSURL, NSImage>()

    private func icon(_ url: URL) -> NSImage? {
        if let cached = Self.icons.object(forKey: url as NSURL) { return cached }
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 128] as CFDictionary
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return nil }
        let image = NSImage(cgImage: thumbnail, size: .zero)
        Self.icons.setObject(image, forKey: url as NSURL)
        return image
    }

    var body: some View {
        let name = vendor.id == "mimoplan" ? "xiaomimimo" : vendor.id
        let shape = RoundedRectangle(cornerRadius: size * 0.27, style: .continuous)
        Group {
            if vendor.website != nil, let url = directory?.appendingPathComponent(name + ".png"), let image = icon(url) {
                Image(nsImage: image).resizable().scaledToFit().padding(size * 0.15)
            } else {
                Image(systemName: vendor == .local ? "desktopcomputer" : "square.stack.3d.up")
                    .font(.system(size: size * 0.52, weight: .medium)).foregroundStyle(Color(white: 0.28))
            }
        }
        .frame(width: size, height: size)
        .background(.white, in: shape)
        .overlay(shape.strokeBorder(Color.black.opacity(0.09)))
        .overlay(alignment: .bottomTrailing) {
            if vendor.id == "mimoplan" {
                Image(systemName: "bolt.circle.fill").font(.system(size: size * 0.44))
                    .symbolRenderingMode(.palette).foregroundStyle(.white, .orange).offset(x: 2, y: 2)
            }
        }
        .accessibilityHidden(true)
    }
}

struct PanelCard<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        VStack(spacing: 0) { content }
            .frame(maxWidth: .infinity)
            .background(Color.modelCard, in: shape)
            .clipShape(shape)
            .overlay(shape.strokeBorder(Color.modelLine).allowsHitTesting(false))
    }
}

struct PanelSection<Content: View>: View {
    let title: String
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(title).font(.system(size: 14, weight: .semibold)).padding(.leading, 3)
            PanelCard { content }
        }
    }
}

struct PanelDivider: View {
    var inset: CGFloat = 18
    var body: some View {
        Color.modelLine.frame(height: 1).padding(.leading, inset).accessibilityHidden(true)
    }
}

struct PanelButton: ButtonStyle {
    var primary = false
    var large = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: large ? 10 : 8, style: .continuous)
        configuration.label
            .font(.system(size: large ? 15 : 13, weight: .medium))
            .padding(.horizontal, 14)
            .frame(maxWidth: large ? .infinity : nil, minHeight: large ? 42 : 31)
            .foregroundStyle(primary ? Color.white : Color.modelInk)
            .background(primary ? Color(white: 0.16) : Color.modelCard, in: shape)
            .overlay(shape.strokeBorder(primary ? Color.white.opacity(0.18) : Color.modelLine))
            .contentShape(shape)
            .opacity(enabled ? (configuration.isPressed ? 0.65 : 1) : 0.45)
    }
}

struct ModelBadge: View {
    let text: String
    var color: Color = .modelAccent
    var body: some View {
        Text(text).font(.system(size: 11, weight: .medium))
            .foregroundStyle(color).padding(.horizontal, 8).padding(.vertical, 3)
            .background(color.opacity(0.11), in: Capsule())
    }
}

struct ModelRowButton<Content: View>: View {
    let action: () -> Void
    @ViewBuilder var content: Content
    @State private var hovered = false
    var body: some View {
        Button(action: action) {
            HStack(spacing: 11) { content }
                .padding(.horizontal, 17).frame(maxWidth: .infinity, minHeight: 50)
                .contentShape(Rectangle())
                .background(Color.modelInk.opacity(hovered ? 0.045 : 0))
        }.buttonStyle(.plain).onHover { hovered = $0 }
    }
}
