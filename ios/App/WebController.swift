import UIKit
import WebKit

/// ひきがたりの画面。いまの web 版をそのまま、バーの無い画面いっぱいに出す。
/// 中身(譜面・動画・設定)は web 版と同じなので、直しはアプリを入れ直さなくても届く
final class WebController: UIViewController {
    private var web: WKWebView!
    private var watch: [NSKeyValueObservation] = []
    private var saves: [ObjectIdentifier: URL] = [:]
    private var light = false
    private let failed = UIStackView()
    private var hold = UIBackgroundTaskIdentifier.invalid

    override var preferredStatusBarStyle: UIStatusBarStyle { light ? .lightContent : .darkContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "LaunchBG")

        let c = Web.config(bound: true)
        // web 版が「専用アプリの中で動いている」と分かるための印
        let mark = "if(location.host==='\(Web.host)')window.hkNative={v:1,pass:\(Web.passage),build:'\(Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "")'};"
        c.userContentController.addUserScript(WKUserScript(source: mark, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        c.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "hk")

        web = WKWebView(frame: view.bounds, configuration: c)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.scrollView.contentInsetAdjustmentBehavior = .never // 余白は web 版の側で取っている
        web.allowsBackForwardNavigationGestures = true
        web.allowsLinkPreview = false
        web.isOpaque = false
        web.backgroundColor = .clear
        web.navigationDelegate = self
        web.uiDelegate = self
        #if SELFTEST
        if #available(iOS 16.4, *) { web.isInspectable = true }
        #endif
        view.addSubview(web)
        makeFailed()

        // 時計や電池の色を、画面の明るさに合わせる
        watch.append(web.observe(\.underPageBackgroundColor, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async { self?.tint() }
        })
        NotificationCenter.default.addObserver(self, selector: #selector(back), name: UIApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(away), name: UIApplication.didEnterBackgroundNotification, object: nil)
        load()
    }

    // 画面を消した・ほかのアプリにしたとき、ひきがたりが曲を流し直すまでの少しのあいだ、アプリを眠らせない(流れ出せば、そのまま続く)
    @objc private func away() {
        rest()
        hold = UIApplication.shared.beginBackgroundTask { [weak self] in self?.rest() }
    }

    private func rest() {
        if hold == .invalid { return }
        UIApplication.shared.endBackgroundTask(hold)
        hold = .invalid
    }

    private func load() {
        failed.isHidden = true
        web.load(URLRequest(url: Web.home))
    }

    private func tint() {
        guard web.url != nil, let bg = web.underPageBackgroundColor else { return }
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard bg.getRed(&r, green: &g, blue: &b, alpha: &a), a > 0.5 else { return }
        light = 0.299 * r + 0.587 * g + 0.114 * b < 0.5
        view.backgroundColor = bg
        setNeedsStatusBarAppearanceUpdate()
    }

    // 電波が無くて開けなかったとき
    private func makeFailed() {
        let l = UILabel()
        l.text = "ひきがたりを開けませんでした。\n電波のあるところで、もう一度お試しください。"
        l.numberOfLines = 0
        l.textAlignment = .center
        l.font = .preferredFont(forTextStyle: .body)
        let b = UIButton(configuration: .filled(), primaryAction: UIAction(title: "もう一度") { [weak self] _ in self?.load() })
        failed.axis = .vertical
        failed.spacing = 18
        failed.alignment = .center
        failed.addArrangedSubview(l)
        failed.addArrangedSubview(b)
        failed.isHidden = true
        failed.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(failed)
        NSLayoutConstraint.activate([
            failed.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            failed.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            failed.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
        ])
    }

    @objc private func back() {
        rest()
        if !failed.isHidden { load() }
    }

    private func openOutside(_ url: URL) {
        var s = url.absoluteString
        if s.hasPrefix("x-safari-") { s.removeFirst("x-safari-".count) }
        if let u = URL(string: s) { UIApplication.shared.open(u) }
    }

    private func login(_ done: @escaping (Bool) -> Void) {
        guard presentedViewController == nil else { return done(false) }
        let nav = UINavigationController(rootViewController: LoginController(done: done))
        nav.modalPresentationStyle = .fullScreen
        present(nav, animated: true)
    }

    #if SELFTEST
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if CommandLine.arguments.contains("-login") { login { _ in } }
    }
    #endif

    private func isMine(_ f: WKFrameInfo) -> Bool { f.isMainFrame && f.securityOrigin.host == Web.host }

    private func share(_ file: URL) {
        let s = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        s.popoverPresentationController?.sourceView = view
        s.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        (presentedViewController ?? self).present(s, animated: true)
    }
}

// MARK: - web 版からの頼みごと(ひきがたりの画面からだけ受ける)

extension WebController: WKScriptMessageHandlerWithReply {
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard isMine(m.frameInfo), let b = m.body as? [String: Any], let t = b["t"] as? String else { return replyHandler(nil, "だめ") }
        switch t {
        case "status": Web.loggedIn { replyHandler(["login": $0], nil) }
        case "login": login { replyHandler(["login": $0], nil) }
        default: replyHandler(nil, "知らない頼みごと")
        }
    }
}

// MARK: - ページの移り変わり

extension WebController: WKNavigationDelegate {
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = a.request.url, let scheme = url.scheme?.lowercased() else { return decisionHandler(.cancel) }
        if a.shouldPerformDownload { return decisionHandler(.download) }
        let main = a.targetFrame?.isMainFrame ?? true
        if ["about", "blob", "data"].contains(scheme) { return decisionHandler(.allow) }
        if scheme == "http" || scheme == "https" {
            if !main || url.host == Web.host { return decisionHandler(.allow) }
            decisionHandler(.cancel)
            openOutside(url)
            return
        }
        // Apple Music など、ほかのアプリを開くもの。はめ込んだ YouTube が YouTube アプリへ飛ばそうとするのは通さない
        decisionHandler(.cancel)
        if main, isMine(a.sourceFrame) { openOutside(url) }
    }

    func webView(_ w: WKWebView, decidePolicyFor r: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(r.canShowMIMEType || !r.isForMainFrame ? .allow : .download)
    }

    func webView(_ w: WKWebView, navigationAction: WKNavigationAction, didBecome d: WKDownload) { d.delegate = self }
    func webView(_ w: WKWebView, navigationResponse: WKNavigationResponse, didBecome d: WKDownload) { d.delegate = self }

    func webView(_ w: WKWebView, didFinish n: WKNavigation!) { tint() }

    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
        let e = e as NSError
        if e.domain == NSURLErrorDomain, e.code == NSURLErrorCancelled { return }
        if e.domain == "WebKitErrorDomain", e.code == 102 { return } // こちらで止めたもの(外で開いた・保存にまわした)
        if w.url == nil || w.url == Web.home { failed.isHidden = false }
    }

    // 端末の都合で中身が止められたら、開き直す
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { w.reload() }
}

// MARK: - 保存(曲の書き出し・作った音)

extension WebController: WKDownloadDelegate {
    func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String, completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let to = dir.appendingPathComponent(name)
        saves[ObjectIdentifier(d)] = to
        completionHandler(to)
    }

    func downloadDidFinish(_ d: WKDownload) {
        if let f = saves.removeValue(forKey: ObjectIdentifier(d)) { share(f) }
    }

    func download(_ d: WKDownload, didFailWithError e: Error, resumeData: Data?) {
        saves.removeValue(forKey: ObjectIdentifier(d))
    }
}

// MARK: - 確認の窓・マイク・新しい窓

extension WebController: WKUIDelegate {
    private func ask(_ a: UIAlertController) { (presentedViewController ?? self).present(a, animated: true) }

    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = UIAlertController(title: nil, message: m, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        ask(a)
    }

    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = UIAlertController(title: nil, message: m, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "キャンセル", style: .cancel) { _ in completionHandler(false) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        ask(a)
    }

    func webView(_ w: WKWebView, runJavaScriptTextInputPanelWithPrompt m: String, defaultText t: String?, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = UIAlertController(title: nil, message: m, preferredStyle: .alert)
        a.addTextField { $0.text = t }
        a.addAction(UIAlertAction(title: "キャンセル", style: .cancel) { _ in completionHandler(nil) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { [weak a] _ in completionHandler(a?.textFields?.first?.text ?? "") })
        ask(a)
    }

    func webView(_ w: WKWebView, requestMediaCapturePermissionFor o: WKSecurityOrigin, initiatedByFrame f: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(isMine(f) ? .grant : .deny) // 端末の「マイクを許可しますか」は、このあと1回だけ出る
    }

    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // 動画の枠の中のロゴなどから、別の画面へ飛ばされないように、ひきがたりの画面からのものだけ開く
        if let url = a.request.url, isMine(a.sourceFrame) { openOutside(url) }
        return nil
    }
}
