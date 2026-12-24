import AVFoundation
import Capacitor
import UIKit

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Como cualquier reproductor: se oye aunque el iPhone esté en silencio.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        return true
    }
}

/// iOS 27 no abre las apps sin escenas. La ventana la crea Main.storyboard (ver Info.plist).
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
}
