// Show & Tell camera bridge: your iPhone (Continuity Camera) in the recorder page.
//
// Chrome doesn't list Continuity Camera (it would need NSCameraUseContinuityCameraDeviceType in
// its Info.plist), but macOS still hands the iPhone to any app as an external camera. This helper
// captures it and serves it to the page as Motion JPEG, on 127.0.0.1 only:
//
//   camera --list         JSON list of cameras: [{"name", "uid", "model", "iphone"}]
//   camera --serve PORT   capture the iPhone and serve http://127.0.0.1:PORT/stream.mjpg
//                         (exit codes: 3 no iPhone, 4 iPhone went away, 5 camera not allowed)
//
// record.py starts it when you turn the camera on and stops it when you turn it off. It also
// exits on its own when its stdin closes (record.py went away), so it never lingers.
import AVFoundation
import CoreImage
import Foundation
import Network

func cameras() -> [AVCaptureDevice] {
    // .external is how macOS still offers the iPhone to apps that haven't opted into
    // .continuityCamera; it logs a deprecation warning, which is harmless.
    AVCaptureDevice.DiscoverySession(deviceTypes: [.builtInWideAngleCamera, .external],
                                     mediaType: .video, position: .unspecified).devices
}

func isPhone(_ d: AVCaptureDevice) -> Bool { d.modelID.hasPrefix("iPhone") || d.localizedName.contains("iPhone") }

if CommandLine.arguments.contains("--list") {
    let list = cameras().map { ["name": $0.localizedName, "uid": $0.uniqueID, "model": $0.modelID, "iphone": isPhone($0)] as [String: Any] }
    let data = try! JSONSerialization.data(withJSONObject: list)
    print(String(data: data, encoding: .utf8)!)
    exit(0)
}

guard let i = CommandLine.arguments.firstIndex(of: "--serve"), i + 1 < CommandLine.arguments.count,
      let port = NWEndpoint.Port(CommandLine.arguments[i + 1]) else {
    FileHandle.standardError.write("usage: camera --list | camera --serve PORT\n".data(using: .utf8)!)
    exit(2)
}
guard let phone = cameras().first(where: isPhone) else {
    FileHandle.standardError.write("No iPhone camera nearby.\n".data(using: .utf8)!)
    exit(3)
}

// ---- capture: the newest frame as JPEG (scaled to 1280 wide and encoded on the GPU), 20 times a second
final class Frames: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    let lock = NSLock()
    var jpeg = Data()
    var seq = 0
    var last = Date.distantPast
    let ci = CIContext(options: [.useSoftwareRenderer: false])
    let space = CGColorSpace(name: CGColorSpace.sRGB)!

    func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
        let now = Date()
        guard now.timeIntervalSince(last) >= 1.0 / 20, let px = CMSampleBufferGetImageBuffer(sample) else { return }
        last = now
        let opts = [CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): 0.72]
        var img = CIImage(cvPixelBuffer: px)
        if img.extent.width > 1280 { img = img.transformed(by: CGAffineTransform(scaleX: 1280 / img.extent.width, y: 1280 / img.extent.width)) }
        guard let data = ci.jpegRepresentation(of: img, colorSpace: space, options: opts) else { return }
        lock.lock(); jpeg = data; seq += 1; lock.unlock()
    }

    func newest(after s: Int) -> (Data, Int)? {
        lock.lock(); defer { lock.unlock() }
        return seq > s ? (jpeg, seq) : nil
    }
}

let frames = Frames()
let session = AVCaptureSession()

func startCapture() {
    session.beginConfiguration()
    if session.canSetSessionPreset(.hd1280x720) { session.sessionPreset = .hd1280x720 }
    guard let input = try? AVCaptureDeviceInput(device: phone), session.canAddInput(input) else {
        FileHandle.standardError.write("Couldn't open the iPhone camera.\n".data(using: .utf8)!)
        exit(4)
    }
    session.addInput(input)
    let out = AVCaptureVideoDataOutput()
    out.alwaysDiscardsLateVideoFrames = true
    out.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
    out.setSampleBufferDelegate(frames, queue: DispatchQueue(label: "frames"))
    if session.canAddOutput(out) { session.addOutput(out) }
    session.commitConfiguration()
    session.startRunning()
}

switch AVCaptureDevice.authorizationStatus(for: .video) {
case .authorized: startCapture()
case .notDetermined:
    AVCaptureDevice.requestAccess(for: .video) { ok in
        if ok { DispatchQueue.main.async { startCapture() } } else { exit(5) }
    }
default:
    FileHandle.standardError.write("Camera access is off for this app (System Settings > Privacy & Security > Camera).\n".data(using: .utf8)!)
    exit(5)
}

// The iPhone leaving (out of range, picked up and unlocked) ends the stream; the page falls back.
NotificationCenter.default.addObserver(forName: AVCaptureDevice.wasDisconnectedNotification, object: phone, queue: .main) { _ in exit(4) }

// ---- a tiny HTTP server on 127.0.0.1: /stream.mjpg (Motion JPEG) and /snapshot.jpg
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
            conn.send(content: "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".data(using: .utf8)!,
                      completion: .contentProcessed { _ in conn.cancel() })
            return
        }
        let head = "HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\n\(cors)Connection: close\r\n\r\n"
        var seq = 0
        func next() {
            guard let (jpeg, s) = frames.newest(after: seq) else {
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.01) { next() }
                return
            }
            seq = s
            let part = "--frame\r\nContent-Type: image/jpeg\r\nContent-Length: \(jpeg.count)\r\n\r\n".data(using: .utf8)! + jpeg + "\r\n".data(using: .utf8)!
            conn.send(content: part, completion: .contentProcessed { err in
                if err == nil { next() } else { conn.cancel() }  // the page closed it
            })
        }
        conn.send(content: head.data(using: .utf8)!, completion: .contentProcessed { err in if err == nil { next() } })
    }
}
listener.newConnectionHandler = serve
listener.stateUpdateHandler = { state in
    if case .ready = state { print("ready \(phone.localizedName)"); fflush(stdout) }
    if case .failed(let e) = state { FileHandle.standardError.write("listen failed: \(e)\n".data(using: .utf8)!); exit(6) }
}
listener.start(queue: .main)

// Exit when record.py goes away (our stdin closes).
DispatchQueue.global().async {
    while readLine() != nil {}
    exit(0)
}
RunLoop.main.run()
