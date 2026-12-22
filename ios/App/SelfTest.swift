#if SELFTEST
import UIKit
import WebKit

/// クラウドの iPhone シミュレーターで動かす確かめ(本番のアプリには入らない)。
/// 「アプリの中で YouTube を開いたときの印(Cookie)が、ひきがたりにはめ込んだ YouTube の枠まで届くか」を見る。
/// ログインの印も同じ通り道を通るので、これが届けば Premium も届く
final class SelfTestController: UIViewController, WKNavigationDelegate, WKScriptMessageHandler {
    private var web: WKWebView!
    private var step = 0
    private var out: [String: Any] = [:]
    private let how = ProcessInfo.processInfo.environment["HK_HOW"] ?? "bound"

    override func viewDidLoad() {
        super.viewDidLoad()
        let c = Web.config(bound: how == "bound")
        if how == "itpoff" {
            let s = NSSelectorFromString("_setResourceLoadStatisticsEnabled:")
            out["canItpOff"] = c.websiteDataStore.responds(to: s)
            if let m = class_getInstanceMethod(WKWebsiteDataStore.self, s) {
                typealias F = @convention(c) (AnyObject, Selector, Bool) -> Void
                unsafeBitCast(method_getImplementation(m), to: F.self)(c.websiteDataStore, s, false)
            }
        }
        // YouTube の枠の中から見える印の名前と、サーバーが返した「この人の番号」
        let js = """
        if (/youtube\\.com$/.test(location.host)) setTimeout(() => {
          const h = document.documentElement.innerHTML;
          const v = (h.match(/"visitorData":"([^"]+)"/) || [])[1] || '';
          webkit.messageHandlers.t.postMessage({ top: window === window.top, host: location.host, names: document.cookie.split('; ').map((x) => x.split('=')[0]), v: decodeURIComponent(v).slice(0, 18), ua: navigator.userAgent });
        }, 5000);
        """
        c.userContentController.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentEnd, forMainFrameOnly: false))
        c.userContentController.add(self, name: "t")
        web = WKWebView(frame: view.bounds, configuration: c)
        web.navigationDelegate = self
        view.addSubview(web)
        out["how"] = how
        web.load(URLRequest(url: URL(string: "https://m.youtube.com/")!))
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) { self.finish("時間切れ") }
    }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let b = m.body as? [String: Any] else { return }
        if b["top"] as? Bool == true, step == 0 {
            step = 1
            out["first"] = b
            web.evaluateJavaScript("document.cookie='HKTEST=1; domain=.youtube.com; path=/; secure; samesite=none; max-age=86400'; document.cookie.includes('HKTEST')") { r, _ in
                self.out["set"] = r as? Bool ?? false
                self.web.load(URLRequest(url: Web.home))
            }
        } else if b["top"] as? Bool == false, step == 2 {
            step = 3
            out["frame"] = b
            out["passed"] = (b["names"] as? [String])?.contains("HKTEST") ?? false
            web.evaluateJavaScript("'serviceWorker' in navigator") { r, _ in
                self.out["sw"] = r as? Bool ?? false
                self.finish("おわり")
            }
        }
    }

    func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
        guard step == 1, w.url?.host == Web.host else { return }
        step = 2
        w.evaluateJavaScript("const f=document.createElement('iframe');f.src='https://www.youtube.com/embed/M7lc1UVf-VE?playsinline=1&origin='+encodeURIComponent(location.origin);f.style='position:fixed;inset:80px 0 auto 0;width:100%;height:240px;z-index:9999';document.body.appendChild(f);1")
    }

    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { out["err"] = "\(step): \(e.localizedDescription)" }

    private var ended = false
    private func finish(_ s: String) {
        if ended { return }
        ended = true
        out["end"] = s
        out["step"] = step
        let d = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("selftest.json")
        try? JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys]).write(to: d)
    }
}
#endif
