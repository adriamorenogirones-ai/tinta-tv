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

/// Giro de pantalla: horizontal mientras se ve un canal o una película, aunque el bloqueo de giro del iPhone esté puesto.
class TintaViewController: CAPBridgeViewController {
    private var landscape = false
    private var before: UIInterfaceOrientationMask = .portrait

    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(TintaScreenPlugin())
        // Sin el velo que iOS 26 pone detrás de la hora: la cabecera ya es lisa.
        if #available(iOS 26.0, *) { webView?.scrollView.topEdgeEffect.isHidden = true }
    }

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        landscape ? .landscape : super.supportedInterfaceOrientations
    }

    // La cabecera es azul tinta: hora y batería en blanco.
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override var prefersHomeIndicatorAutoHidden: Bool { landscape }

    func setLandscape(_ on: Bool) {
        guard on != landscape, let scene = view.window?.windowScene else { return }
        if on { before = scene.effectiveGeometry.interfaceOrientation.isLandscape ? .landscape : .portrait }
        landscape = on
        setNeedsUpdateOfSupportedInterfaceOrientations()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        // Al cerrar se vuelve a como estaba antes de abrir.
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: on ? .landscape : before))
    }
}

/// Lo usa src/landscape.ts.
class TintaScreenPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "TintaScreenPlugin"
    let jsName = "TintaScreen"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "landscape", returnType: CAPPluginReturnPromise)]

    @objc func landscape(_ call: CAPPluginCall) {
        let on = call.getBool("on", false)
        DispatchQueue.main.async {
            (self.bridge?.viewController as? TintaViewController)?.setLandscape(on)
            call.resolve()
        }
    }
}
