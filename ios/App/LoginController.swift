import UIKit
import WebKit

/// YouTube に自分のアカウントでログインする画面。ログインできたら自分で閉じる。
/// パスワードは Google の画面に直接入れてもらう(アプリは読まない・残さない)
final class LoginController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private var done: ((Bool) -> Void)?
    private var web: WKWebView!

    static let start = URL(string: "https://accounts.google.com/ServiceLogin?service=youtube&uilel=3&passive=true&hl=ja&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26app%3Dm%26hl%3Dja%26next%3Dhttps%253A%252F%252Fm.youtube.com%252F")!

    init(done: @escaping (Bool) -> Void) {
        self.done = done
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "YouTube にログイン"
        view.backgroundColor = .systemBackground
        navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .done, primaryAction: UIAction { [weak self] _ in self?.close() })
        web = WKWebView(frame: .zero, configuration: Web.config(bound: false))
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        // もうログインしているときは、アカウントを確かめたり切り替えたりできるように YouTube を出す
        Web.loggedIn { [weak self] on in
            self?.wasIn = on
            self?.web.load(URLRequest(url: on ? URL(string: "https://m.youtube.com/")! : Self.start))
        }
    }

    private var wasIn = false

    private func close() {
        Web.loggedIn { [weak self] on in
            self?.dismiss(animated: true) {
                self?.done?(on)
                self?.done = nil
            }
        }
    }

    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let s = a.request.url?.scheme?.lowercased() ?? ""
        decisionHandler(["http", "https", "about", "blob", "data"].contains(s) ? .allow : .cancel) // YouTube アプリへは飛ばさない
    }

    func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
        guard !wasIn, Web.isYouTube(w.url?.host) else { return }
        Web.loggedIn { [weak self] on in if on { self?.close() } }
    }

    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        w.load(a.request)
        return nil
    }
}
