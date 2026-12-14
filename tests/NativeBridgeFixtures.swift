import Foundation

@main
struct NativeBridgeFixtures {
    static func main() {
        print(jsonString([
            "app": appBridgeScript(origin:"http://127.0.0.1:12345"),
            "state": playerReadScript,
            "remote": remotePlayerScript,
            "shortcuts": remoteShortcutScript,
            "command": playerCommandScript,
            "captions": captionTracksScript("newVideo123"),
            "tencentCaptions": captionTracksScript("tencent:abc123def45"),
            "biliCaptions": captionTracksScript("bilibili:BV59cc94a53c:p2"),
            "learn": modeScript("learn"),
            "browse": modeScript("browse")
        ]))
    }
}
