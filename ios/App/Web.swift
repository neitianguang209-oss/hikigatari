import UIKit
import WebKit

/// 画面の作り方の共通部分
enum Web {
    static let home = URL(string: "https://neitianguang209-oss.github.io/hikigatari/")!
    static let host = "neitianguang209-oss.github.io"

    /// YouTube と Google に、いつもの Safari と同じ画面を出してもらうための名乗り(中身は同じ WebKit)
    static var agent: String {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        let ver = "Version/\(v.majorVersion).\(v.minorVersion)"
        return UIDevice.current.userInterfaceIdiom == .pad ? "\(ver) Safari/605.1.15" : "\(ver) Mobile/15E148 Safari/604.1"
    }

    static func config(bound: Bool) -> WKWebViewConfiguration {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .default() // 曲・設定・ログインは、この端末のこのアプリの中に残る
        c.applicationNameForUserAgent = agent
        c.allowsInlineMediaPlayback = true
        c.mediaTypesRequiringUserActionForPlayback = [] // 歌詞を押したら、動画の ▶ を押し直さなくても流れるように
        c.limitsNavigationsToAppBoundDomains = bound
        return c
    }

    static func isYouTube(_ host: String?) -> Bool {
        guard let h = host?.lowercased() else { return false }
        return h == "youtube.com" || h.hasSuffix(".youtube.com") || h == "youtu.be"
    }

    /// YouTube にログインしているか。印の有無だけを見て、中身は読まない・どこにも送らない
    static func loggedIn(_ done: @escaping (Bool) -> Void) {
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { all in
            done(all.contains { $0.name == "LOGIN_INFO" && $0.domain.hasSuffix("youtube.com") })
        }
    }
}
