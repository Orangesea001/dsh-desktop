import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!

    func applicationDidFinishLaunching(_ notification: Notification) {
        startServiceIfNeeded()
        setupWindow()
        loadWhenReady()
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        stopService()
        return .terminateNow
    }

    private func setupWindow() {
        let rect = NSRect(x: 0, y: 0, width: 1280, height: 820)
        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "DeepSeek Harness"
        window.center()

        let config = WKWebViewConfiguration()
        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
    }

    private func startServiceIfNeeded() {
        if serviceRunning() { return }
        let script = """
        export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
        mkdir -p "$HOME/.dsh"
        nohup npx -y @deepseek-ai/dsh web >> "$HOME/.dsh/dsh-web.log" 2>&1 &
        """
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/bash")
        task.arguments = ["-c", script]
        try? task.run()
    }

    private func stopService() {
        let script = """
        export PATH="/usr/sbin:/usr/bin:/bin:/sbin:$PATH"
        lsof -nP -iTCP:3080 -sTCP:LISTEN -t 2>/dev/null | xargs kill 2>/dev/null
        """
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/bash")
        task.arguments = ["-c", script]
        task.launch()
        task.waitUntilExit()
    }

    private func serviceRunning() -> Bool {
        guard let url = URL(string: "http://127.0.0.1:3080/") else { return false }
        let sem = DispatchSemaphore(value: 0)
        var ok = false
        var req = URLRequest(url: url)
        req.timeoutInterval = 2
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            if let r = resp as? HTTPURLResponse, r.statusCode == 200 { ok = true }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 3)
        return ok
    }

    private func loadWhenReady() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            var ready = false
            for _ in 0..<90 {
                if self.serviceRunning() { ready = true; break }
                Thread.sleep(forTimeInterval: 2)
            }
            DispatchQueue.main.async {
                if let url = URL(string: "http://127.0.0.1:3080") {
                    self.webView.load(URLRequest(url: url))
                }
            }
        }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
