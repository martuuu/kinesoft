// MKT-3 · Codificador de MP4 (H.264) para cuando no hay ffmpeg: usa AVFoundation y VideoToolbox, que vienen con macOS.
// No instala nada: `render.mjs` lo compila una vez con `swiftc` (de las herramientas de línea de comandos de Xcode) en
// `brand-kit/out/video/.bin/` y le pasa los cuadros por la entrada estándar.
//
// Por qué por la entrada estándar y no desde una secuencia de PNG en disco: un reel son 1 a 1,5 GB de PNG (el grano de
// la Bruma no comprime) y el 20-nov la máquina tenía 1,6 GB libres. Así el único archivo que queda es el MP4.
//
// Uso:  png-a-mp4 <salida.mp4> <ancho> <alto> <cuadros por segundo> <bits por segundo>
// Entrada: por cada cuadro, 4 bytes con el largo (big endian) y el PNG. Se cierra la entrada para terminar.
// Colores: se declaran BT.709 (primarios, transferencia y matriz), lo mismo que pide el comando de ffmpeg de render.mjs.
import AVFoundation
import CoreGraphics
import Foundation
import ImageIO

let a = CommandLine.arguments
guard a.count == 6, let W = Int(a[2]), let H = Int(a[3]), let fps = Int32(a[4]), let bitrate = Int(a[5]) else {
  FileHandle.standardError.write("Uso: png-a-mp4 <salida.mp4> <ancho> <alto> <fps> <bits por segundo>\n".data(using: .utf8)!)
  exit(2)
}
let out = URL(fileURLWithPath: a[1])
try? FileManager.default.removeItem(at: out)

func fail(_ m: String) -> Never { FileHandle.standardError.write(("png-a-mp4: " + m + "\n").data(using: .utf8)!); exit(1) }

let writer: AVAssetWriter
do { writer = try AVAssetWriter(outputURL: out, fileType: .mp4) } catch { fail("no pude crear \(out.path): \(error)") }
writer.shouldOptimizeForNetworkUse = true  // el índice al principio (lo mismo que -movflags +faststart)
let settings: [String: Any] = [
  AVVideoCodecKey: AVVideoCodecType.h264,
  AVVideoWidthKey: W,
  AVVideoHeightKey: H,
  AVVideoColorPropertiesKey: [
    AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
    AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
    AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
  ],
  AVVideoCompressionPropertiesKey: [
    AVVideoAverageBitRateKey: bitrate,
    AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
    AVVideoH264EntropyModeKey: AVVideoH264EntropyModeCABAC,
    AVVideoExpectedSourceFrameRateKey: fps,
    AVVideoMaxKeyFrameIntervalKey: Int(fps) * 2,
    AVVideoAllowFrameReorderingKey: true,
  ],
]
let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
input.expectsMediaDataInRealTime = false
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
  kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
  kCVPixelBufferWidthKey as String: W,
  kCVPixelBufferHeightKey as String: H,
])
guard writer.canAdd(input) else { fail("el escritor no acepta H.264 con estos ajustes") }
writer.add(input)
guard writer.startWriting() else { fail("no arrancó: \(String(describing: writer.error))") }
writer.startSession(atSourceTime: .zero)

let stdin = FileHandle.standardInput
func readExact(_ k: Int) -> Data? {
  var d = Data(capacity: k)
  while d.count < k {
    let c = stdin.readData(ofLength: k - d.count)
    if c.isEmpty {
      if d.isEmpty { return nil }
      fail("la entrada se cortó en medio de un cuadro")
    }
    d.append(c)
  }
  return d
}
let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!
var n: Int64 = 0
while let hdr = readExact(4) {
  let len = hdr.reduce(0) { ($0 << 8) | Int($1) }
  guard let png = readExact(len), let src = CGImageSourceCreateWithData(png as CFData, nil),
        let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("el cuadro \(n + 1) no es un PNG") }
  guard img.width == W, img.height == H else { fail("el cuadro \(n + 1) mide \(img.width)×\(img.height), no \(W)×\(H)") }
  while !input.isReadyForMoreMediaData { usleep(2000) }
  var pb: CVPixelBuffer?
  guard let pool = adaptor.pixelBufferPool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pb) == kCVReturnSuccess, let buf = pb else { fail("sin memoria para el cuadro \(n + 1)") }
  CVPixelBufferLockBaseAddress(buf, [])
  let ctx = CGContext(data: CVPixelBufferGetBaseAddress(buf), width: W, height: H, bitsPerComponent: 8,
                      bytesPerRow: CVPixelBufferGetBytesPerRow(buf), space: sRGB,
                      bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
  ctx.draw(img, in: CGRect(x: 0, y: 0, width: W, height: H))
  CVPixelBufferUnlockBaseAddress(buf, [])
  if !adaptor.append(buf, withPresentationTime: CMTime(value: n, timescale: fps)) { fail("no pude agregar el cuadro \(n + 1): \(String(describing: writer.error))") }
  n += 1
}
input.markAsFinished()
let done = DispatchSemaphore(value: 0)
writer.finishWriting { done.signal() }
done.wait()
if writer.status != .completed { fail("no terminó: \(String(describing: writer.error))") }
print("\(n) cuadros → \(out.path)")
