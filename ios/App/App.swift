import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool { true }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let w = UIWindow(windowScene: scene)
        #if SELFTEST
        if CommandLine.arguments.contains("-selftest") {
            w.rootViewController = SelfTestController()
            w.makeKeyAndVisible()
            window = w
            return
        }
        #endif
        w.rootViewController = WebController()
        w.makeKeyAndVisible()
        window = w
    }
}
