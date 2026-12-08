// Renders the ModelProbe app icon with CoreGraphics.
//
//   swift scripts/render-icon.swift <out.png> <size> [--full-bleed]
//
// Without --full-bleed the squircle sits on the macOS icon grid (824/1024 of
// the canvas, with a soft drop shadow) for the Dock / Finder icon. With it the
// squircle fills the canvas, for the in-app sidebar logo.
//
// Regenerate everything with `bash scripts/render-icons.sh`.

import AppKit
import CoreGraphics
import Foundation

let args = CommandLine.arguments
guard args.count >= 3, let size = Double(args[2]) else {
    FileHandle.standardError.write("usage: render-icon.swift <out.png> <size> [--full-bleed]\n".data(using: .utf8)!)
    exit(64)
}
let outPath = args[1]
let fullBleed = args.contains("--full-bleed")

let S = CGFloat(size)
let space = CGColorSpace(name: CGColorSpace.sRGB)!
guard let ctx = CGContext(
    data: nil, width: Int(S), height: Int(S), bitsPerComponent: 8, bytesPerRow: 0,
    space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else { exit(1) }

func rgb(_ hex: UInt32, _ a: CGFloat = 1) -> CGColor {
    CGColor(
        srgbRed: CGFloat((hex >> 16) & 0xff) / 255,
        green: CGFloat((hex >> 8) & 0xff) / 255,
        blue: CGFloat(hex & 0xff) / 255,
        alpha: a)
}

// Work in a 1024-unit design space; flip so y grows downward like a canvas.
ctx.translateBy(x: 0, y: S)
ctx.scaleBy(x: S / 1024, y: -S / 1024)

let inset: CGFloat = fullBleed ? 0 : 100
let body = CGRect(x: inset, y: inset, width: 1024 - inset * 2, height: 1024 - inset * 2)
let radius = body.width * 0.225
let squircle = CGPath(roundedRect: body, cornerWidth: radius, cornerHeight: radius, transform: nil)

// Drop shadow under the tile (Dock icon only).
if !fullBleed {
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: 18), blur: 36, color: rgb(0x000000, 0.35))
    ctx.addPath(squircle)
    ctx.setFillColor(rgb(0x0B1020))
    ctx.fillPath()
    ctx.restoreGState()
}

ctx.saveGState()
ctx.addPath(squircle)
ctx.clip()

// Base: deep navy vertical gradient.
let base = CGGradient(colorsSpace: space, colors: [rgb(0x1C2547), rgb(0x0A0E1E)] as CFArray, locations: [0, 1])!
ctx.drawLinearGradient(base, start: CGPoint(x: 512, y: body.minY), end: CGPoint(x: 512, y: body.maxY), options: [])

// Glow behind the signal: indigo bloom with a cyan core.
let center = CGPoint(x: 512, y: 520)
let bloom = CGGradient(
    colorsSpace: space,
    colors: [rgb(0x38BDF8, 0.30), rgb(0x6366F1, 0.18), rgb(0x6366F1, 0)] as CFArray,
    locations: [0, 0.45, 1])!
ctx.drawRadialGradient(bloom, startCenter: center, startRadius: 0, endCenter: center, endRadius: 430, options: [])

// Scan rings.
for (r, a) in [(330.0, 0.10), (250.0, 0.16), (170.0, 0.24)] {
    ctx.setStrokeColor(rgb(0x7DD3FC, CGFloat(a)))
    ctx.setLineWidth(5)
    ctx.strokeEllipse(in: CGRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2))
}
// Crosshair ticks on the outer ring.
ctx.setStrokeColor(rgb(0x7DD3FC, 0.28))
ctx.setLineWidth(6)
ctx.setLineCap(.round)
for (dx, dy) in [(0.0, -1.0), (0.0, 1.0), (-1.0, 0.0), (1.0, 0.0)] {
    let a = CGPoint(x: center.x + CGFloat(dx) * 300, y: center.y + CGFloat(dy) * 300)
    let b = CGPoint(x: center.x + CGFloat(dx) * 360, y: center.y + CGFloat(dy) * 360)
    ctx.move(to: a)
    ctx.addLine(to: b)
}
ctx.strokePath()

// The pulse: flat, a small dip, one tall spike, settle.
let pulse = CGMutablePath()
let pts: [CGPoint] = [
    CGPoint(x: 210, y: 560), CGPoint(x: 360, y: 560), CGPoint(x: 400, y: 610),
    CGPoint(x: 470, y: 330), CGPoint(x: 540, y: 690), CGPoint(x: 590, y: 500),
    CGPoint(x: 625, y: 560), CGPoint(x: 716, y: 560),
]
pulse.addLines(between: pts)

ctx.setLineJoin(.round)
ctx.setLineCap(.round)

// Halo: a solid stroke whose shadow is the soft glow.
ctx.saveGState()
ctx.setShadow(offset: .zero, blur: 60, color: rgb(0x38BDF8, 0.95))
ctx.addPath(pulse)
ctx.setLineWidth(30)
ctx.setStrokeColor(rgb(0x60A5FA, 0.55))
ctx.strokePath()
ctx.restoreGState()

// Line: stroke into a layer, then paint the gradient only where it landed,
// which keeps the round caps and joins.
ctx.beginTransparencyLayer(auxiliaryInfo: nil)
ctx.addPath(pulse)
ctx.setLineWidth(34)
ctx.setStrokeColor(rgb(0xFFFFFF))
ctx.strokePath()
ctx.setBlendMode(.sourceIn)
let lineGradient = CGGradient(
    colorsSpace: space,
    colors: [rgb(0x22D3EE), rgb(0x818CF8), rgb(0xC084FC)] as CFArray,
    locations: [0, 0.55, 1])!
ctx.drawLinearGradient(
    lineGradient, start: CGPoint(x: 210, y: 0), end: CGPoint(x: 720, y: 0),
    options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
ctx.endTransparencyLayer()
ctx.setBlendMode(.normal)

// Probe point at the end of the trace.
let tip = CGPoint(x: 760, y: 560)
ctx.saveGState()
ctx.setShadow(offset: .zero, blur: 50, color: rgb(0xC084FC, 1))
ctx.setFillColor(rgb(0xE9D5FF))
ctx.fillEllipse(in: CGRect(x: tip.x - 40, y: tip.y - 40, width: 80, height: 80))
ctx.restoreGState()
ctx.setFillColor(rgb(0xFFFFFF))
ctx.fillEllipse(in: CGRect(x: tip.x - 20, y: tip.y - 20, width: 40, height: 40))

// Glass: top sheen and a hairline rim.
let sheen = CGGradient(
    colorsSpace: space, colors: [rgb(0xFFFFFF, 0.14), rgb(0xFFFFFF, 0)] as CFArray, locations: [0, 1])!
ctx.drawLinearGradient(
    sheen, start: CGPoint(x: 512, y: body.minY), end: CGPoint(x: 512, y: body.minY + body.height * 0.42),
    options: [])
ctx.restoreGState()

ctx.addPath(squircle)
ctx.setStrokeColor(rgb(0xFFFFFF, 0.16))
ctx.setLineWidth(4)
ctx.strokePath()

guard let image = ctx.makeImage() else { exit(1) }
let rep = NSBitmapImageRep(cgImage: image)
guard let png = rep.representation(using: .png, properties: [:]) else { exit(1) }
try png.write(to: URL(fileURLWithPath: outPath))
