import AppKit
import ImageIO
import Vision

// The driver supplies the authorized window and any verified panel. This worker
// has no screen capture API and accepts no paths or network URLs.
enum WindowVision {
  private static func decode(_ input: [String: Any]) -> (CGImage, CGRect)? {
    guard let encoded = input["image"] as? String, encoded.utf8.count <= 4_194_304,
      let comma = encoded.firstIndex(of: ","),
      ["data:image/png;base64", "data:image/jpeg;base64"].contains(String(encoded[..<comma])),
      let data = Data(base64Encoded: String(encoded[encoded.index(after: comma)...])),
      let source = CGImageSourceCreateWithData(data as CFData, nil),
      let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any],
      let w = props[kCGImagePropertyPixelWidth as String] as? Int,
      let h = props[kCGImagePropertyPixelHeight as String] as? Int,
      (1...2048).contains(w), (1...2048).contains(h),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { return nil }
    let full = CGRect(x: 0, y: 0, width: w, height: h)
    if input["region"] == nil { return (image, full) }
    guard let r = input["region"] as? [String: Double],
      let x = r["x"], let y = r["y"], let width = r["width"], let height = r["height"],
      x >= 0, y >= 0, width > 0, height > 0, x + width <= 1, y + height <= 1
    else { return nil }
    let rect = CGRect(
      x: x * full.width, y: y * full.height, width: width * full.width,
      height: height * full.height
    ).integral.intersection(full)
    guard let crop = image.cropping(to: rect) else { return nil }
    return (crop, full)
  }

  // Preserve the parent's full image coordinate space for OCR and crops.
  // Both input images are independent window captures without desktop pixels.
  static func overlay(_ input: [String: Any]) -> [String: Any] {
    guard let (base, full) = decode(input), input["region"] == nil,
      let panel = input["panel"] as? [String: Any], let (image, _) = decode(panel),
      let x = panel["x"] as? Double, let y = panel["y"] as? Double,
      let w = panel["width"] as? Double, let h = panel["height"] as? Double,
      x >= 0, y >= 0, w > 0, h > 0, x + w <= 1.000001, y + h <= 1.000001,
      let context = CGContext(data: nil, width: base.width, height: base.height,
        bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { return ["error": "image"] }
    context.draw(base, in: full)
    context.draw(image, in: CGRect(x: x * full.width, y: (1 - y - h) * full.height,
      width: w * full.width, height: h * full.height))
    guard let combined = context.makeImage(),
      let bytes = NSBitmapImageRep(cgImage: combined).representation(
        using: .jpeg, properties: [.compressionFactor: 0.92]), bytes.count <= 3_145_680
    else { return ["error": "image"] }
    return ["image": "data:image/jpeg;base64," + bytes.base64EncodedString()]
  }

  // Include the window header in every comparison. Lists additionally
  // depend on the full column, including enclosing section headings.
  // Compare decoded pixels, not PNG metadata or a downsampled change score.
  static func sameRegion(_ args: [String: Any]) -> Bool {
    guard let before = args["before"] as? String, let after = args["after"] as? String,
      let left = args["left"] as? Int, let right = args["right"] as? Int,
      let top = args["top"] as? Int, let bottom = args["bottom"] as? Int,
      before.hasPrefix("data:image/png;base64,"), after.hasPrefix("data:image/png;base64,"),
      let (a, rect) = decode(["image": before]), let (b, other) = decode(["image": after]),
      rect == other, max(a.width, a.height) <= 384, left >= 0, right <= a.width, right > left,
      top >= 0, bottom <= a.height, bottom > top
    else { return false }
    let stride = a.width * 4
    func render(_ image: CGImage) -> CGContext? {
      guard let ctx = CGContext(data: nil, width: a.width, height: a.height, bitsPerComponent: 8,
        bytesPerRow: stride, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
      ctx.draw(image, in: rect)
      return ctx
    }
    guard let first = render(a), let second = render(b) else { return false }
    return withExtendedLifetime((first, second)) {
      guard let x = first.data, let y = second.data else { return false }
      for row in 0..<a.height {
        let header = row < max(32, a.height / 6)
        if !header && (row < top || row >= bottom) { continue }
        let offset = row * stride + (header ? 0 : left * 4)
        let count = header ? stride : (right - left) * 4
        if memcmp(x + offset, y + offset, count) != 0 { return false }
      }
      return true
    }
  }

  static func analyze(_ input: [String: Any], grid: Bool) -> [String: Any] {
    guard let (image, full) = decode(input) else { return ["error": "image"] }
    var result: [String: Any] = [
      "width": Int(full.width), "height": Int(full.height),
      "cropWidth": image.width, "cropHeight": image.height,
    ]
    if grid {
      guard
        let ctx = CGContext(
          data: nil, width: 64, height: 36, bitsPerComponent: 8,
          bytesPerRow: 64, space: CGColorSpaceCreateDeviceGray(),
          bitmapInfo: CGImageAlphaInfo.none.rawValue), let bytes = ctx.data
      else { return ["error": "image"] }
      ctx.interpolationQuality = .high
      ctx.draw(image, in: CGRect(x: 0, y: 0, width: 64, height: 36))
      result["grid"] = Data(bytes: bytes, count: 64 * 36).base64EncodedString()
      return result
    }
    if input["includeCrop"] as? Bool == true {
      guard input["region"] != nil,
        let bytes = NSBitmapImageRep(cgImage: image).representation(
          using: .jpeg, properties: [.compressionFactor: 0.88]),
        bytes.count <= 3_145_680
      else { return ["error": "image"] }
      result["crop"] = "data:image/jpeg;base64," + bytes.base64EncodedString()
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.minimumTextHeight = 0.001
    do {
      try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    } catch { return ["error": "ocr_failed"] }
    let lines = request.results ?? []
    // The Chinese model can confuse small Latin glyphs. Only substitute a
    // stronger English reading at the same location, never a CJK line.
    let latin = lines.prefix(200).filter {
      guard let value = $0.topCandidates(1).first else { return false }
      return value.confidence < 0.6 && value.string.utf8.allSatisfy { $0 < 128 }
    }
    var alternatives = [VNRecognizedTextObservation]()
    if !latin.isEmpty {
      request.recognitionLanguages = ["en-US"]
      do {
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        alternatives = Array((request.results ?? []).prefix(200))
      } catch { return ["error": "ocr_failed"] }
    }
    var rows = [[String: Any]]()
    var budget = 12000
    for observation in lines.prefix(200) {
      guard var candidate = observation.topCandidates(1).first else { continue }
      if latin.contains(observation),
        let other = alternatives.first(where: {
          let overlap = observation.boundingBox.intersection($0.boundingBox)
          return !overlap.isNull
            && overlap.width * overlap.height > 0.75
              * max(
                observation.boundingBox.width * observation.boundingBox.height,
                $0.boundingBox.width * $0.boundingBox.height)
        })?.topCandidates(1).first, other.confidence > candidate.confidence
      {
        candidate = other
      }
      let value = candidate.string
      budget -= value.utf16.count
      if budget < 0 { break }
      let box = observation.boundingBox.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
      guard !box.isNull, !box.isEmpty else { continue }
      rows.append([
        "text": value, "confidence": candidate.confidence,
        "x": box.minX, "y": 1 - box.maxY, "width": box.width, "height": box.height,
      ])
    }
    result["lines"] = rows
    result["truncated"] = rows.count < lines.count
    return result
  }
}
