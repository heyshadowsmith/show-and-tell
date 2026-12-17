// Show & Tell screen bridge: share a screen or a window without Chrome's picker (and without
// relaunching the recorder to change it). Uses ScreenCaptureKit (macOS 14+) and serves the picture
// as Motion JPEG on 127.0.0.1, like camera.swift does for the iPhone:
//
// It runs as a small app bundle (named Show & Tell, built by record.py) so macOS asks for, and
// remembers, Screen Recording permission for it by name. It's launched with `open`, so instead of
// stdin/stdout it takes --out FILE for its answers and --parent PID, and quits when that process ends.
//
//   screen --check --out F                 writes "granted" or "denied" (and asks macOS the first time)
//   screen --list --out F                  JSON: {"displays": [{id, name, w, h, thumb}], "windows": [{id, title, app, w, h, thumb}]}
//                                          (thumb: a small JPEG as base64)
//   screen --serve PORT --display ID       capture that display and serve http://127.0.0.1:PORT/stream.mjpg
//   screen --serve PORT --window ID        capture that window
//                                          prints "ready W H" once it's serving
//                                          (exit codes: 3 not found, 5 screen recording not allowed)
//
// record.py starts it when you pick a source and records clips from its stream (no browser in the
// way, so recording keeps going while the recorder window is hidden). It exits when its stdin closes.
import AppKit
import CoreImage
import Foundation
import Network
import ScreenCaptureKit

func fail(_ msg: String, _ code: Int32) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    if let i = CommandLine.arguments.firstIndex(of: "--out"), i + 1 < CommandLine.arguments.count { try? "error \(code) \(msg)".write(toFile: CommandLine.arguments[i + 1], atomically: true, encoding: .utf8) }
    exit(code)
}
let args = CommandLine.arguments
let outPath = args.firstIndex(of: "--out").flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil }
func answer(_ s: String) {
    if let p = outPath { try? s.write(toFile: p + ".tmp", atomically: true, encoding: .utf8); rename(p + ".tmp", p) } else { print(s); fflush(stdout) }
}
// Quit when record.py (the parent) is gone, so the helper never lingers.
if let pp = args.firstIndex(of: "--parent").flatMap({ $0 + 1 < args.count ? Int32(args[$0 + 1]) : nil }) {
    Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in if kill(pp, 0) != 0 { exit(0) } }
}
if args.contains("--check") {
    answer(CGPreflightScreenCaptureAccess() ? "granted" : (CGRequestScreenCaptureAccess() ? "granted" : "denied"))
    exit(0)
}
let ci = CIContext(options: [.useSoftwareRenderer: false])
let space = CGColorSpace(name: CGColorSpace.sRGB)!

func jpeg(_ img: CIImage, maxWidth: CGFloat, quality: CGFloat) -> Data? {
    var i = img
    if i.extent.width > maxWidth { let s = maxWidth / i.extent.width; i = i.transformed(by: CGAffineTransform(scaleX: s, y: s)) }
    let opts = [CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): quality]
    return ci.jpegRepresentation(of: i, colorSpace: space, options: opts)
}

// All windows, not only those on this desktop: full-screen apps live on desktops of their own.
func shareable() async -> SCShareableContent {
    do { return try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false) }
    catch { fail("Screen recording isn't allowed for this app (System Settings > Privacy & Security > Screen Recording): \(error.localizedDescription)", 5) }
}

func thumb(_ filter: SCContentFilter, _ w: Int, _ h: Int) async -> String {
    let cfg = SCStreamConfiguration()
    let scale = min(1, 360.0 / Double(max(w, 1)))
    cfg.width = max(2, Int(Double(w) * scale)); cfg.height = max(2, Int(Double(h) * scale)); cfg.showsCursor = false
    guard let cg = try? await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg),
          let data = jpeg(CIImage(cgImage: cg), maxWidth: 360, quality: 0.6) else { return "" }
    return data.base64EncodedString()
}

// ---- --list
if args.contains("--list") {
    let sem = DispatchSemaphore(value: 0)
    Task {
        let c = await shareable()
        var displays: [[String: Any]] = [], windows: [[String: Any]] = []
        for (i, d) in c.displays.enumerated() {
            displays.append(["id": Int(d.displayID), "name": c.displays.count > 1 ? "Screen \(i + 1)" : "Entire screen", "w": d.width, "h": d.height,
                             "thumb": await thumb(SCContentFilter(display: d, excludingWindows: []), d.width, d.height)])
        }
        let me = ProcessInfo.processInfo.processIdentifier
        for w in c.windows where w.windowLayer == 0 && w.frame.width >= 240 && w.frame.height >= 160 {
            let app = w.owningApplication?.applicationName ?? ""
            let title = w.title ?? ""
            if app.isEmpty || w.owningApplication?.processID == me || (title.isEmpty && app != "Finder") { continue }
            if title == "Show & Tell" && (app == "Google Chrome" || app == "Show & Tell") { continue }   // the recorder itself
            // "here": on this desktop. A window on another desktop shares fine, but its picture only comes
            // once it's on screen (macOS doesn't draw windows on other desktops).
            windows.append(["id": Int(w.windowID), "title": title.isEmpty ? app : title, "app": app, "w": Int(w.frame.width), "h": Int(w.frame.height), "here": w.isOnScreen,
                            "thumb": await thumb(SCContentFilter(desktopIndependentWindow: w), Int(w.frame.width), Int(w.frame.height))])
        }
        let data = try! JSONSerialization.data(withJSONObject: ["displays": displays, "windows": windows])
        answer(String(data: data, encoding: .utf8)!)
        sem.signal()
    }
    sem.wait()
    exit(0)
}

// ---- --serve PORT --display ID | --window ID
guard let pi = args.firstIndex(of: "--serve"), pi + 1 < args.count, let port = NWEndpoint.Port(args[pi + 1]) else {
    fail("usage: screen --list | screen --serve PORT (--display ID | --window ID)", 2)
}
let wantDisplay = args.firstIndex(of: "--display").flatMap { $0 + 1 < args.count ? UInt32(args[$0 + 1]) : nil }
let wantWindow = args.firstIndex(of: "--window").flatMap { $0 + 1 < args.count ? UInt32(args[$0 + 1]) : nil }

final class Frames: NSObject, SCStreamOutput, SCStreamDelegate {
    let lock = NSLock()
    var data = Data(), seq = 0
    func stream(_ s: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sb.isValid, let px = CMSampleBufferGetImageBuffer(sb) else { return }
        // only complete frames (ScreenCaptureKit also sends "idle" ones when nothing changed)
        if let att = (CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
           let raw = att[.status] as? Int, raw != SCFrameStatus.complete.rawValue { return }
        guard let j = jpeg(CIImage(cvPixelBuffer: px), maxWidth: 1920, quality: 0.78) else { return }
        lock.lock(); data = j; seq += 1; lock.unlock()
    }
    func stream(_ s: SCStream, didStopWithError error: Error) { fail("The capture stopped: \(error.localizedDescription)", 4) }
    func newest(after s: Int) -> (Data, Int)? { lock.lock(); defer { lock.unlock() }; return seq > s ? (data, seq) : nil }
}
let frames = Frames()
var stream: SCStream?
var size = (0, 0)
let ready = DispatchSemaphore(value: 0)
Task {
    let c = await shareable()
    let filter: SCContentFilter
    if let id = wantWindow, let w = c.windows.first(where: { $0.windowID == id }) {
        filter = SCContentFilter(desktopIndependentWindow: w); size = (Int(w.frame.width * 2), Int(w.frame.height * 2))
    } else if let d = c.displays.first(where: { wantDisplay == nil || $0.displayID == wantDisplay! }) {
        filter = SCContentFilter(display: d, excludingWindows: []); size = (d.width * 2, d.height * 2)
    } else { fail("That screen or window isn't there any more.", 3) }
    let cfg = SCStreamConfiguration()
    let scale = min(1, 1920.0 / Double(size.0))
    cfg.width = Int(Double(size.0) * scale) / 2 * 2; cfg.height = Int(Double(size.1) * scale) / 2 * 2
    cfg.minimumFrameInterval = CMTime(value: 1, timescale: 30)
    cfg.showsCursor = true; cfg.pixelFormat = kCVPixelFormatType_32BGRA; cfg.queueDepth = 4
    size = (cfg.width, cfg.height)
    let s = SCStream(filter: filter, configuration: cfg, delegate: frames)
    do {
        try s.addStreamOutput(frames, type: .screen, sampleHandlerQueue: DispatchQueue(label: "frames"))
        try await s.startCapture()
    } catch { fail("Screen recording isn't allowed (System Settings > Privacy & Security > Screen Recording): \(error.localizedDescription)", 5) }
    stream = s
    ready.signal()
}
ready.wait()

// ---- a tiny HTTP server on 127.0.0.1: /stream.mjpg and /snapshot.jpg (as in camera.swift)
let params = NWParameters.tcp
params.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: port)
let listener = try! NWListener(using: params)
func serve(_ conn: NWConnection) {
    conn.start(queue: DispatchQueue(label: "conn"))
    conn.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, _, _ in
        let req = String(data: data ?? Data(), encoding: .utf8) ?? ""
        let path = req.split(separator: " ").dropFirst().first.map(String.init) ?? "/"
        let cors = "Access-Control-Allow-Origin: *\r\nCache-Control: no-store\r\n"
        if path.hasPrefix("/snapshot.jpg") {
            var shot: (Data, Int)? = nil
            for _ in 0..<40 where shot == nil { shot = frames.newest(after: 0); if shot == nil { usleep(50_000) } }
            let body = shot?.0 ?? Data()
            let head = "HTTP/1.1 \(body.isEmpty ? "503" : "200") OK\r\nContent-Type: image/jpeg\r\nContent-Length: \(body.count)\r\n\(cors)Connection: close\r\n\r\n"
            conn.send(content: head.data(using: .utf8)! + body, completion: .contentProcessed { _ in conn.cancel() })
            return
        }
        guard path.hasPrefix("/stream.mjpg") else {
            conn.send(content: "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".data(using: .utf8)!, completion: .contentProcessed { _ in conn.cancel() })
            return
        }
        var seq = 0
        func next() {
            guard let (j, s) = frames.newest(after: seq) else { DispatchQueue.global().asyncAfter(deadline: .now() + 0.01) { next() }; return }
            seq = s
            let part = "--frame\r\nContent-Type: image/jpeg\r\nContent-Length: \(j.count)\r\n\r\n".data(using: .utf8)! + j + "\r\n".data(using: .utf8)!
            conn.send(content: part, completion: .contentProcessed { err in if err == nil { next() } else { conn.cancel() } })
        }
        let head = "HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\n\(cors)Connection: close\r\n\r\n"
        conn.send(content: head.data(using: .utf8)!, completion: .contentProcessed { err in if err == nil { next() } })
    }
}
listener.newConnectionHandler = serve
listener.stateUpdateHandler = { state in
    if case .ready = state { answer("ready \(size.0) \(size.1)") }
    if case .failed(let e) = state { fail("listen failed: \(e)", 6) }
}
listener.start(queue: .main)
if args.firstIndex(of: "--parent") == nil { DispatchQueue.global().async { while readLine() != nil {}; exit(0) } }   // run by hand: stdin
RunLoop.main.run()
