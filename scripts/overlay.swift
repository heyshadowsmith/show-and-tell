// Show and tell overlay: runs only while a clip is recording.
//
// A transparent, click-through window over every screen that
//   - draws a ripple where you click, and a ring where you hold the pointer still,
//   - lets you draw on the screen: Option-D to start, drag to draw, Option-D to finish,
//   - turns Option-R into "send the clip" from any app,
//   - frames every screen in red while recording,
//   - floats Send / Discard buttons in the bottom-right corner (events send, discard).
// Everything it draws is part of the screen, so it ends up in the recording.
// It prints one JSON line per event (click, dwell, draw, send) to stdout, and
// exits when stdin closes. No Accessibility permission is needed: clicks come
// from a global mouse monitor and the hotkeys from RegisterEventHotKey.
//
// Build: swiftc -O overlay.swift -o overlay
import Cocoa
import Carbon.HIToolbox

let lime = NSColor(srgbRed: 0xc4 / 255.0, green: 0xf1 / 255.0, blue: 0x41 / 255.0, alpha: 1)
let recRed = NSColor(srgbRed: 0xe5 / 255.0, green: 0x48 / 255.0, blue: 0x4d / 255.0, alpha: 1)

func emit(_ fields: [String: Any]) {
    var d = fields
    d["t"] = Date().timeIntervalSince1970
    if let data = try? JSONSerialization.data(withJSONObject: d), let s = String(data: data, encoding: .utf8) {
        print(s)
        fflush(stdout)
    }
}

/// Where a global point (bottom-left origin) is, as fractions of its screen (top-left origin).
func locate(_ p: NSPoint) -> [String: Any] {
    let screens = NSScreen.screens
    let i = screens.firstIndex { NSMouseInRect(p, $0.frame, false) } ?? 0
    let f = screens[i].frame
    let r = { (v: CGFloat) in Double((v * 10000).rounded() / 10000) }
    let top = screens.first?.frame.maxY ?? f.maxY  // gx/gy: points from the main display's top-left, like CSS screenX/Y
    return ["screen": i, "x": r((p.x - f.minX) / f.width), "y": r(1 - (p.y - f.minY) / f.height),
            "gx": Double(p.x), "gy": Double(top - p.y)]
}

struct Ripple { let at: NSPoint; let start: TimeInterval }
struct Stroke { var points: [NSPoint] }

final class Ctl {
    static let shared = Ctl()
    var views: [OverlayView] = []
    var panels: [NSPanel] = []
    var ripples: [Ripple] = []
    var strokes: [Stroke] = []
    var drawing = false
    var fadeStart: TimeInterval? = nil   // strokes fade out after drawing ends
    var dwellAt: NSPoint? = nil
    var dwellShownAt: TimeInterval = 0
    var lastPos = NSEvent.mouseLocation
    var stillSince = Date().timeIntervalSince1970
    var moved = false
    var dwellDone = false

    static let rippleLife = 0.6, dwellAfter = 0.9, dwellLife = 2.6, strokeHold = 2.5, strokeFade = 1.0

    var now: TimeInterval { Date().timeIntervalSince1970 }

    func setup() {
        for screen in NSScreen.screens {
            let p = NSPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel],
                            backing: .buffered, defer: false)
            p.level = .screenSaver
            p.isOpaque = false
            p.backgroundColor = .clear
            p.hasShadow = false
            p.ignoresMouseEvents = true
            p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            p.setFrame(screen.frame, display: false)
            let v = OverlayView(frame: NSRect(origin: .zero, size: screen.frame.size))
            p.contentView = v
            p.orderFrontRegardless()
            panels.append(p)
            views.append(v)
        }
        NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { e in
            let p = NSEvent.mouseLocation
            self.ripples.append(Ripple(at: p, start: self.now))
            emit(["type": "click", "button": e.type == .rightMouseDown ? "right" : "left"].merging(locate(p)) { a, _ in a })
            self.resetDwell(p)
        }
        Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { _ in self.tick() }
    }

    func resetDwell(_ p: NSPoint) {
        lastPos = p
        stillSince = now
        dwellAt = nil
        dwellDone = false
    }

    func tick() {
        let t = now
        let p = NSEvent.mouseLocation
        if hypot(p.x - lastPos.x, p.y - lastPos.y) > 6 {
            moved = true
            resetDwell(p)
        } else if moved && !drawing && !dwellDone && t - stillSince > Ctl.dwellAfter {
            dwellDone = true
            dwellAt = p
            dwellShownAt = t
            emit(["type": "dwell"].merging(locate(p)) { a, _ in a })
        }
        ripples.removeAll { t - $0.start > Ctl.rippleLife }
        if dwellAt != nil && t - dwellShownAt > Ctl.dwellLife { dwellAt = nil }
        if let f = fadeStart, t - f > Ctl.strokeHold + Ctl.strokeFade {
            strokes.removeAll()
            fadeStart = nil
        }
        let busy = !ripples.isEmpty || dwellAt != nil || !strokes.isEmpty || drawing
        if busy || views.contains(where: { $0.dirty }) {
            for v in views { v.dirty = busy; v.needsDisplay = true }
        }
    }

    func toggleDrawing() {
        drawing.toggle()
        if drawing {
            strokes.removeAll()
            fadeStart = nil
            dwellAt = nil
            NSCursor.crosshair.push()
        } else {
            NSCursor.pop()
            let pts = strokes.flatMap { $0.points }
            if !pts.isEmpty {
                let minX = pts.map(\.x).min()!, maxX = pts.map(\.x).max()!
                let minY = pts.map(\.y).min()!, maxY = pts.map(\.y).max()!
                var ev: [String: Any] = ["type": "draw", "strokes": strokes.count]
                let a = locate(NSPoint(x: minX, y: maxY)), b = locate(NSPoint(x: maxX, y: minY))
                ev["screen"] = a["screen"]
                ev["x"] = a["x"]; ev["y"] = a["y"]; ev["x2"] = b["x"]; ev["y2"] = b["y"]
                emit(ev)
                fadeStart = now
            }
        }
        for p in panels { p.ignoresMouseEvents = !drawing }
    }

    func hotkey(_ id: UInt32) {
        if id == 1 { toggleDrawing() }
        if id == 2 {
            if drawing { toggleDrawing() }
            emit(["type": "send"])
        }
    }
}

final class OverlayView: NSView {
    var dirty = false
    override var isFlipped: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    func global(_ e: NSEvent) -> NSPoint {
        let o = window?.frame.origin ?? .zero
        return NSPoint(x: e.locationInWindow.x + o.x, y: e.locationInWindow.y + o.y)
    }
    func local(_ p: NSPoint) -> NSPoint {
        let o = window?.frame.origin ?? .zero
        return NSPoint(x: p.x - o.x, y: p.y - o.y)
    }

    override func mouseDown(with e: NSEvent) {
        guard Ctl.shared.drawing else { return }
        Ctl.shared.strokes.append(Stroke(points: [global(e)]))
    }
    override func mouseDragged(with e: NSEvent) {
        guard Ctl.shared.drawing, !Ctl.shared.strokes.isEmpty else { return }
        Ctl.shared.strokes[Ctl.shared.strokes.count - 1].points.append(global(e))
    }
    override func rightMouseDown(with e: NSEvent) {
        if Ctl.shared.drawing { Ctl.shared.strokes.removeAll() }  // right-click clears while drawing
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.clear.set()
        dirtyRect.fill()
        let c = Ctl.shared, t = c.now

        // A red frame around every screen for as long as the clip records, whatever app is in front.
        recRed.setStroke()
        let frame = NSBezierPath(rect: bounds.insetBy(dx: 2, dy: 2))
        frame.lineWidth = 4
        frame.stroke()

        if c.drawing {
            // A faint tint and a label, so it's obvious you're in drawing mode.
            NSColor(white: 0, alpha: 0.08).setFill()
            bounds.fill()
            let label = "Drawing  ·  drag to draw  ·  right-click clears  ·  ⌥D when done" as NSString
            let attrs: [NSAttributedString.Key: Any] = [
                .font: NSFont.systemFont(ofSize: 15, weight: .semibold), .foregroundColor: NSColor.black]
            let size = label.size(withAttributes: attrs)
            let pill = NSRect(x: bounds.midX - size.width / 2 - 16, y: bounds.maxY - 64, width: size.width + 32, height: size.height + 14)
            lime.setFill()
            NSBezierPath(roundedRect: pill, xRadius: pill.height / 2, yRadius: pill.height / 2).fill()
            label.draw(at: NSPoint(x: pill.minX + 16, y: pill.minY + 7), withAttributes: attrs)
        }

        var alpha: CGFloat = 1
        if let f = c.fadeStart, t - f > Ctl.strokeHold {
            alpha = max(0, 1 - CGFloat((t - f - Ctl.strokeHold) / Ctl.strokeFade))
        }
        for s in c.strokes where !s.points.isEmpty {
            let path = NSBezierPath()
            path.lineWidth = 6
            path.lineCapStyle = .round
            path.lineJoinStyle = .round
            path.move(to: local(s.points[0]))
            if s.points.count == 1 { path.line(to: local(s.points[0]).applying(.init(translationX: 0.1, y: 0))) }
            for p in s.points.dropFirst() { path.line(to: local(p)) }
            NSColor(white: 0, alpha: 0.45 * alpha).setStroke()
            let shadow = path.copy() as! NSBezierPath
            shadow.lineWidth = 10
            shadow.stroke()
            lime.withAlphaComponent(alpha).setStroke()
            path.stroke()
        }

        for r in c.ripples {
            let k = CGFloat((t - r.start) / Ctl.rippleLife)
            let p = local(r.at), rad = 10 + 30 * k
            let ring = NSBezierPath(ovalIn: NSRect(x: p.x - rad, y: p.y - rad, width: rad * 2, height: rad * 2))
            ring.lineWidth = 4
            lime.withAlphaComponent(1 - k).setStroke()
            ring.stroke()
            lime.withAlphaComponent(0.9 * (1 - k)).setFill()
            NSBezierPath(ovalIn: NSRect(x: p.x - 6, y: p.y - 6, width: 12, height: 12)).fill()
        }

        if let d = c.dwellAt {
            let age = t - c.dwellShownAt
            let a = CGFloat(min(1, age / 0.2) * max(0, min(1, (Ctl.dwellLife - age) / 0.5)))
            let p = local(d), rad: CGFloat = 26 + 3 * CGFloat(sin(age * 6))
            let ring = NSBezierPath(ovalIn: NSRect(x: p.x - rad, y: p.y - rad, width: rad * 2, height: rad * 2))
            ring.lineWidth = 4
            NSColor(white: 0, alpha: 0.4 * a).setStroke()
            let outline = ring.copy() as! NSBezierPath
            outline.lineWidth = 8
            outline.stroke()
            lime.withAlphaComponent(a).setStroke()
            ring.stroke()
        }
    }
}

// ---- hotkeys (Option-D draw, Option-R send). No Accessibility permission needed.
var hotKeyRefs: [EventHotKeyRef?] = []
func registerHotKey(_ keyCode: Int, id: UInt32) {
    var ref: EventHotKeyRef?
    let hkID = EventHotKeyID(signature: OSType(0x5348_5754), id: id)  // 'SHWT'
    RegisterEventHotKey(UInt32(keyCode), UInt32(optionKey), hkID, GetApplicationEventTarget(), 0, &ref)
    hotKeyRefs.append(ref)
}
var specs = [EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
             EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased))]
InstallEventHandler(GetApplicationEventTarget(), { _, ev, _ in
    var hk = EventHotKeyID()
    GetEventParameter(ev, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                      nil, MemoryLayout<EventHotKeyID>.size, nil, &hk)
    let down = GetEventKind(ev) == UInt32(kEventHotKeyPressed)
    // ⌥E (4), held: "point, say, done". Pressed starts a quick-edit clip, released sends it.
    if hk.id == 4 { emit(["type": "hotkey", "key": "option-e", "down": down]); return noErr }
    if !down { return noErr }
    // ⌥Space (3) belongs to the status overlay, which runs all session: record.py starts or sends a clip.
    if hk.id == 3 { emit(["type": "hotkey", "key": "option-space"]); return noErr }
    DispatchQueue.main.async { Ctl.shared.hotkey(hk.id) }
    return noErr
}, 2, &specs, nil, nil)


// MARK: - Floating Send / Discard buttons (recording mode)
//
// Copies of the recorder page's Discard and Send buttons, floating above every app,
// so the clip can be sent or thrown away from anywhere. The page reports where its
// buttons are on screen ("dock" on stdin) and these sit exactly on top of them, so
// they look like the same buttons. Until it does, they wait in the bottom-right corner.
let mutedText = NSColor(srgbRed: 0xcb / 255.0, green: 0xd5 / 255.0, blue: 0xe1 / 255.0, alpha: 1)

final class DockView: NSView {
    let started = Date()
    var sendRect = NSRect.zero, discardRect = NSRect.zero
    var matched = false
    var hover: String? = nil
    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.clear.set()
        dirtyRect.fill()
        if !matched {
            let bg = NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 14, yRadius: 14)
            NSColor(white: 0.07, alpha: 0.94).setFill()
            bg.fill()
        }
        let secs = Int(Date().timeIntervalSince(started))
        let time = String(format: "%02d:%02d", secs / 60, secs % 60)
        let font = NSFont.systemFont(ofSize: 15, weight: .semibold)

        // Discard gets its own dark background, so it reads over any app behind it.
        NSColor(white: hover == "discard" ? 0.2 : 0.1, alpha: 0.94).setFill()
        let dbg = NSBezierPath(roundedRect: discardRect, xRadius: 6, yRadius: 6)
        dbg.fill()
        NSColor(white: 1, alpha: 0.14).setStroke()
        dbg.lineWidth = 1
        dbg.stroke()
        let dl = "Discard" as NSString
        let dAttrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: hover == "discard" ? NSColor.white : mutedText]
        let ds = dl.size(withAttributes: dAttrs)
        dl.draw(at: NSPoint(x: discardRect.midX - ds.width / 2, y: discardRect.midY - ds.height / 2), withAttributes: dAttrs)

        (hover == "send" ? recRed.blended(withFraction: 0.1, of: .white)! : recRed).setFill()
        NSBezierPath(roundedRect: sendRect, xRadius: 6, yRadius: 6).fill()
        let sl = "Send" as NSString
        let sAttrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.white]
        let tAttrs: [NSAttributedString.Key: Any] = [.font: NSFont.monospacedDigitSystemFont(ofSize: 15, weight: .semibold), .foregroundColor: NSColor.white]
        let ss = sl.size(withAttributes: sAttrs), ts = (time as NSString).size(withAttributes: tAttrs)
        let icon: CGFloat = 16, total = icon + 8 + ss.width + 10 + 1 + 11 + 14 + ts.width
        var x = sendRect.midX - total / 2
        // The page's Send icon: the logo's capture corners around a paper plane.
        let box = NSRect(x: x - 2, y: sendRect.midY - 10, width: 20, height: 20), arm: CGFloat = 5.5
        let corners = NSBezierPath()
        corners.move(to: NSPoint(x: box.minX, y: box.minY + arm)); corners.line(to: NSPoint(x: box.minX, y: box.minY)); corners.line(to: NSPoint(x: box.minX + arm, y: box.minY))
        corners.move(to: NSPoint(x: box.maxX - arm, y: box.minY)); corners.line(to: NSPoint(x: box.maxX, y: box.minY)); corners.line(to: NSPoint(x: box.maxX, y: box.minY + arm))
        corners.move(to: NSPoint(x: box.maxX, y: box.maxY - arm)); corners.line(to: NSPoint(x: box.maxX, y: box.maxY)); corners.line(to: NSPoint(x: box.maxX - arm, y: box.maxY))
        corners.move(to: NSPoint(x: box.minX + arm, y: box.maxY)); corners.line(to: NSPoint(x: box.minX, y: box.maxY)); corners.line(to: NSPoint(x: box.minX, y: box.maxY - arm))
        corners.lineWidth = 1.7; corners.lineCapStyle = .round; corners.lineJoinStyle = .round
        NSColor.white.setStroke(); corners.stroke()
        let k = (icon - 5) / 24, oy = sendRect.midY - (icon - 5) / 2
        x += 2.5
        let plane = NSBezierPath()
        plane.move(to: NSPoint(x: x + 22 * k, y: oy + 2 * k)); plane.line(to: NSPoint(x: x + 11 * k, y: oy + 13 * k))
        plane.move(to: NSPoint(x: x + 22 * k, y: oy + 2 * k)); plane.line(to: NSPoint(x: x + 15 * k, y: oy + 22 * k))
        plane.line(to: NSPoint(x: x + 11 * k, y: oy + 13 * k)); plane.line(to: NSPoint(x: x + 2 * k, y: oy + 9 * k)); plane.close()
        plane.lineWidth = 1.6; plane.lineJoinStyle = .round; plane.lineCapStyle = .round
        NSColor.white.setStroke(); plane.stroke()
        x += icon + 8
        sl.draw(at: NSPoint(x: x, y: sendRect.midY - ss.height / 2), withAttributes: sAttrs)
        x += ss.width + 10
        NSColor(white: 1, alpha: 0.35).setFill()
        NSRect(x: x, y: sendRect.midY - 9, width: 1, height: 18).fill()
        x += 11
        let on = Int(Date().timeIntervalSince1970 / 0.6) % 2 == 0
        NSColor(white: 1, alpha: on ? 1 : 0.35).setFill()
        NSBezierPath(ovalIn: NSRect(x: x, y: sendRect.midY - 4, width: 8, height: 8)).fill()
        (time as NSString).draw(at: NSPoint(x: x + 14, y: sendRect.midY - ts.height / 2), withAttributes: tAttrs)
    }

    override func mouseDown(with e: NSEvent) {
        let p = convert(e.locationInWindow, from: nil)
        if sendRect.contains(p) { Ctl.shared.hotkey(2) }
        else if discardRect.contains(p) { emit(["type": "discard"]) }
    }
    // The panel never becomes active, so cursor rects don't apply and exit events get missed.
    // Instead, poll where the mouse is: show the hand over a button, and hand the cursor
    // back (once) the moment it leaves, so it never stays a hand over other apps.
    var handShown = false
    func pollHover() {
        guard let w = window, w.isVisible else { return }
        let m = NSEvent.mouseLocation
        let local = convert(w.convertPoint(fromScreen: m), from: nil)
        let h: String? = !w.frame.contains(m) ? nil : sendRect.contains(local) ? "send" : discardRect.contains(local) ? "discard" : nil
        if h != nil { NSCursor.pointingHand.set(); handShown = true }
        else if handShown { NSCursor.arrow.set(); handShown = false }
        if h != hover { hover = h; needsDisplay = true }
    }
}

var dockPanel: NSPanel? = nil
var dockView: DockView? = nil

func makeDock() {
    let p = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 10, height: 10),
                    styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    p.level = NSWindow.Level(rawValue: NSWindow.Level.screenSaver.rawValue + 1)
    p.isOpaque = false
    p.backgroundColor = .clear
    p.hasShadow = false
    p.becomesKeyOnlyIfNeeded = true
    p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    let v = DockView(frame: NSRect(x: 0, y: 0, width: 10, height: 10))
    p.contentView = v
    dockPanel = p
    dockView = v
    Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in v.needsDisplay = true }
    Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { _ in v.pollHover() }
    // If the page doesn't say where its buttons are, sit in the bottom-right corner.
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
        guard !v.matched, let screen = NSScreen.main ?? NSScreen.screens.first else { return }
        let size = NSSize(width: 384, height: 62), vf = screen.visibleFrame
        p.setFrame(NSRect(x: vf.maxX - size.width - 14, y: vf.minY + 14, width: size.width, height: size.height), display: false)
        v.frame = NSRect(origin: .zero, size: size)
        v.discardRect = NSRect(x: 8, y: 8, width: 120, height: size.height - 16)
        v.sendRect = NSRect(x: 136, y: 8, width: size.width - 144, height: size.height - 16)
        p.orderFrontRegardless()
    }
}

// "dock dx dy dw dh sx sy sw sh": the page's Discard and Send buttons, in screen points
// with the origin at the top-left of the main display (as CSS screenX/screenY).
func placeDock(_ n: [CGFloat]) {
    guard n.count == 8, let p = dockPanel, let v = dockView else { return }
    let d = NSRect(x: n[0], y: n[1], width: n[2], height: n[3]), s = NSRect(x: n[4], y: n[5], width: n[6], height: n[7])
    let u = d.union(s)
    let h = NSScreen.screens.first?.frame.height ?? 0
    p.setFrame(NSRect(x: u.minX, y: h - u.maxY, width: u.width, height: u.height), display: false)
    v.frame = NSRect(origin: .zero, size: u.size)
    v.discardRect = d.offsetBy(dx: -u.minX, dy: -u.minY)
    v.sendRect = s.offsetBy(dx: -u.minX, dy: -u.minY)
    v.matched = true
    v.needsDisplay = true
    p.orderFrontRegardless()
}

// MARK: - Status mode (overlay --status)
//
// Runs for the whole conversation, separate from the recording overlay. It reads
// commands on stdin, one per line, and draws on every screen, click-through:
//   countdown N   big 3-2-1 before a clip starts
//   busy TEXT     a lime light sweeping around the screen edge, and a pill with TEXT
//   idle          hide the busy indicator
//   toast TEXT    a notification in the bottom-left corner for a few seconds
final class StatusView: NSView {
    // The busy comet and the spinner are Core Animation layers: the window server animates them on
    // the GPU, so this process doesn't wake up 30 times a second to redraw the whole screen.
    // (Redrawing a full Retina screen per frame on the CPU cost ~10% of a core while Claude worked.)
    private var busyLayers: [CALayer] = []
    private let spinner = CAShapeLayer()

    func setBusy(_ on: Bool, pillAt pill: NSRect?) {
        wantsLayer = true
        guard let root = layer else { return }
        if on && busyLayers.isEmpty {
            let edge = bounds.insetBy(dx: 3, dy: 3)
            let path = CGPath(roundedRect: edge, cornerWidth: 10, cornerHeight: 10, transform: nil)
            let perimeter = 2 * (edge.width + edge.height), seg = perimeter * 0.16
            let track = CAShapeLayer()
            track.path = path; track.fillColor = nil; track.lineWidth = 5
            track.strokeColor = lime.withAlphaComponent(0.18).cgColor
            busyLayers.append(track)
            for (w, a) in [(CGFloat(14), CGFloat(0.18)), (CGFloat(5), CGFloat(1))] {
                let comet = CAShapeLayer()
                comet.path = path; comet.fillColor = nil; comet.lineWidth = w; comet.lineCap = .round
                comet.strokeColor = lime.withAlphaComponent(a).cgColor
                comet.lineDashPattern = [NSNumber(value: Double(seg)), NSNumber(value: Double(perimeter - seg))]
                let run = CABasicAnimation(keyPath: "lineDashPhase")
                run.fromValue = 0; run.toValue = -perimeter; run.duration = Double(perimeter) / 900
                run.repeatCount = .infinity; run.timingFunction = CAMediaTimingFunction(name: .linear)
                comet.add(run, forKey: "run")
                busyLayers.append(comet)
            }
            busyLayers.forEach { root.addSublayer($0) }
            spinner.fillColor = nil; spinner.lineWidth = 2.2; spinner.lineCap = .round; spinner.strokeColor = lime.cgColor
            spinner.path = CGPath(ellipseIn: CGRect(x: -6.5, y: -6.5, width: 13, height: 13), transform: nil)
            spinner.strokeEnd = 0.75
            let spin = CABasicAnimation(keyPath: "transform.rotation.z")
            spin.fromValue = 0; spin.toValue = -2 * Double.pi; spin.duration = 1; spin.repeatCount = .infinity
            spinner.add(spin, forKey: "spin")
            root.addSublayer(spinner)
        }
        if !on { busyLayers.forEach { $0.removeFromSuperlayer() }; busyLayers = []; spinner.removeFromSuperlayer() }
        spinner.isHidden = pill == nil
        if let pill = pill {
            CATransaction.begin(); CATransaction.setDisableActions(true)
            spinner.position = CGPoint(x: pill.minX + 20, y: pill.midY)
            CATransaction.commit()
        }
    }

    // Where the status pill goes for a given text (bottom middle).
    func pillRect(_ text: String) -> NSRect {
        let size = (text as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 15, weight: .semibold)])
        return NSRect(x: bounds.midX - size.width / 2 - 34, y: 34, width: size.width + 52, height: size.height + 16)
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.clear.set()
        dirtyRect.fill()
        let st = StatusCtl.shared, t = Date().timeIntervalSince1970

        if st.busy {
            // The comet and spinner are layers (see setBusy); only the pill's text is drawn here.
            if !st.text.isEmpty {
                let label = st.text as NSString
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: NSFont.systemFont(ofSize: 15, weight: .semibold), .foregroundColor: NSColor.white]
                let size = label.size(withAttributes: attrs)
                let pill = NSRect(x: bounds.midX - size.width / 2 - 34, y: 34, width: size.width + 52, height: size.height + 16)
                NSColor(white: 0.08, alpha: 0.92).setFill()
                let bg = NSBezierPath(roundedRect: pill, xRadius: pill.height / 2, yRadius: pill.height / 2)
                bg.fill()
                lime.withAlphaComponent(0.6).setStroke()
                bg.lineWidth = 1.5
                bg.stroke()
                label.draw(at: NSPoint(x: pill.minX + 36, y: pill.minY + 8), withAttributes: attrs)
            }
        }

        // A notification in the bottom-left corner (Claude replied, the Canvas changed).
        if let toastAt = st.toastAt, !st.toast.isEmpty {
            let age = t - toastAt, life = 4.5
            if age < life {
                let a = CGFloat(min(1, min(age / 0.2, (life - age) / 0.5)))
                let label = st.toast as NSString
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: NSFont.systemFont(ofSize: 15, weight: .semibold), .foregroundColor: NSColor.white.withAlphaComponent(a)]
                let size = label.size(withAttributes: attrs)
                let pill = NSRect(x: 26, y: 26 + (1 - a) * -8, width: min(size.width, 520) + 48, height: size.height + 18)
                NSColor(white: 0.08, alpha: 0.94 * a).setFill()
                let bg = NSBezierPath(roundedRect: pill, xRadius: pill.height / 2, yRadius: pill.height / 2)
                bg.fill()
                lime.withAlphaComponent(0.7 * a).setStroke()
                bg.lineWidth = 1.5
                bg.stroke()
                lime.withAlphaComponent(a).setFill()
                NSBezierPath(ovalIn: NSRect(x: pill.minX + 16, y: pill.midY - 4.5, width: 9, height: 9)).fill()
                label.draw(in: NSRect(x: pill.minX + 34, y: pill.minY + 9, width: min(size.width, 520) + 4, height: size.height),
                           withAttributes: attrs)
            }
        }

        if let n = st.countdown {
            NSColor(white: 0, alpha: 0.35).setFill()
            bounds.fill()
            let label = "\(n)" as NSString
            let attrs: [NSAttributedString.Key: Any] = [
                .font: NSFont.systemFont(ofSize: 220, weight: .bold), .foregroundColor: lime]
            let size = label.size(withAttributes: attrs)
            label.draw(at: NSPoint(x: bounds.midX - size.width / 2, y: bounds.midY - size.height / 2), withAttributes: attrs)
        }
    }
}

final class StatusCtl {
    static let shared = StatusCtl()
    var views: [StatusView] = []
    var busy = false
    var text = ""
    var countdown: Int? = nil
    var countdownTimer: Timer? = nil
    var toast = ""
    var toastAt: TimeInterval? = nil

    func setup() {
        for screen in NSScreen.screens {
            let p = NSPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            p.level = .screenSaver
            p.isOpaque = false
            p.backgroundColor = .clear
            p.hasShadow = false
            p.ignoresMouseEvents = true
            p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            p.setFrame(screen.frame, display: false)
            let v = StatusView(frame: NSRect(origin: .zero, size: screen.frame.size))
            p.contentView = v
            p.orderFrontRegardless()
            views.append(v)
        }
    }

    // Energy: the 30 fps redraw timer runs only while a countdown or toast is showing (it used to tick
    // all the time, waking the Mac ~30 times a second for nothing). Busy animates itself (layers).
    var frameTimer: Timer? = nil
    func animate() {
        guard frameTimer == nil else { return }
        frameTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { t in
            let toasting = self.toastAt.map { Date().timeIntervalSince1970 - $0 < 5.5 } ?? false
            self.redraw()
            if self.countdown == nil && !toasting { t.invalidate(); self.frameTimer = nil }
        }
    }

    func redraw() { for v in views { v.needsDisplay = true } }

    func command(_ line: String) {
        let parts = line.split(separator: " ", maxSplits: 1).map(String.init)
        guard let cmd = parts.first else { return }
        let arg = parts.count > 1 ? parts[1] : ""
        switch cmd {
        case "busy":
            busy = true; text = arg
            for v in views { v.setBusy(true, pillAt: arg.isEmpty ? nil : v.pillRect(arg)) }
        case "idle":
            busy = false; text = ""
            for v in views { v.setBusy(false, pillAt: nil) }
        case "toast":
            toast = arg; toastAt = Date().timeIntervalSince1970
            animate()
        case "countdown":
            var n = Int(arg) ?? 3
            countdown = n
            animate()
            countdownTimer?.invalidate()
            countdownTimer = Timer.scheduledTimer(withTimeInterval: 0.8, repeats: true) { t in
                n -= 1
                if n <= 0 { self.countdown = nil; t.invalidate() } else { self.countdown = n }
                self.redraw()
            }
        default:
            break
        }
        redraw()
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
// overlay --window-title ID: print a window's title (to remember which window the user shares).
if let i = CommandLine.arguments.firstIndex(of: "--window-title"), i + 1 < CommandLine.arguments.count,
   let wid = UInt32(CommandLine.arguments[i + 1]) {
    let info = CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(wid)) as? [[String: Any]]
    print((info?.first?[kCGWindowName as String] as? String) ?? "")
    exit(0)
}
if CommandLine.arguments.contains("--status") {
    StatusCtl.shared.setup()
    registerHotKey(49, id: 3)  // ⌥Space, from any app: start recording, or send the clip while recording
    registerHotKey(kVK_ANSI_E, id: 4)  // ⌥E, held: point at something and say the change (quick edit)
    DispatchQueue.global().async {
        while let line = readLine() {
            DispatchQueue.main.async { StatusCtl.shared.command(line.trimmingCharacters(in: .whitespaces)) }
        }
        DispatchQueue.main.async { exit(0) }
    }
    app.run()
}
registerHotKey(kVK_ANSI_D, id: 1)
registerHotKey(kVK_ANSI_R, id: 2)
Ctl.shared.setup()
makeDock()

// Quit when the recorder closes our stdin (clip sent, discarded, or the server died).
DispatchQueue.global().async {
    while let line = readLine() {
        let parts = line.split(separator: " ")
        if parts.first == "dock" {
            let nums = parts.dropFirst().compactMap { Double($0) }.map { CGFloat($0) }
            DispatchQueue.main.async { placeDock(nums) }
        }
    }
    DispatchQueue.main.async { exit(0) }
}
emit(["type": "ready", "screens": NSScreen.screens.map { ["w": $0.frame.width, "h": $0.frame.height] }])
app.run()
