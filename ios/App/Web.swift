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

    /// ひきがたりにはめ込んだ YouTube に自分のログイン(Premium)が届くように、サイトをまたぐ受け渡しを止める仕組みを、このアプリの中だけ切る。
    /// Safari の設定「サイト越えトラッキングを防ぐ」をオフにするのと同じ働きで、Safari やほかのアプリには影響しない。
    /// (このアプリで開くのは、ひきがたり・YouTube・Google のログインだけ。App Store には出せない呼び方なので、自分用のアプリでだけ使う)
    /// これが効かない iOS になったら、設定アプリ → アプリ → ひきがたり の「サイト越えトラッキングを許可」が控えになる(project.yml)
    static let passage: Bool = {
        let s = NSSelectorFromString("_setResourceLoadStatisticsEnabled:")
        guard let m = class_getInstanceMethod(WKWebsiteDataStore.self, s) else { return false }
        typealias F = @convention(c) (AnyObject, Selector, Bool) -> Void
        unsafeBitCast(method_getImplementation(m), to: F.self)(WKWebsiteDataStore.default(), s, false)
        return true
    }()

    static func config(bound: Bool) -> WKWebViewConfiguration {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .default() // 曲・設定・ログインは、この端末のこのアプリの中に残る
        _ = passage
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
