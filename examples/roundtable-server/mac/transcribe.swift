// Turns speech into text on this Mac, with Apple's on-device recognizer (macOS 26). Nothing leaves the computer.
// In: a 32-bit little-endian length, then that many bytes of 24 kHz 16-bit mono PCM. A length of 0 ends an utterance.
// Out: one line of JSON for each utterance.
import AVFoundation
import Foundation
import Speech

func say(_ fields: [String: String]) {
  FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: fields) + Data("\n".utf8))
}
func read(_ count: Int) -> Data? {
  var data = Data()
  while data.count < count {
    let more = FileHandle.standardInput.readData(ofLength: count - data.count)
    if more.isEmpty { return nil }
    data.append(more)
  }
  return data
}

guard #available(macOS 26, *), SpeechTranscriber.isAvailable else { say(["error": "This needs macOS 26."]); exit(1) }
let wanted = Locale(identifier: CommandLine.arguments.dropFirst().first ?? "en-US")
guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: wanted),
      await SpeechTranscriber.installedLocales.contains(where: { $0.identifier(.bcp47) == locale.identifier(.bcp47) }) else {
  say(["error": "Speech recognition for \(wanted.identifier) is not installed."]); exit(1)
}
let source = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true)!
guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [SpeechTranscriber(locale: locale, preset: .transcription)]) else {
  say(["error": "The speech recognizer takes no sound here."]); exit(1)
}

/// One stretch of speech. It is recognized while it comes in, so little is left to do at the end.
@available(macOS 26, *)
final class Utterance: Sendable {
  let analyzer: SpeechAnalyzer
  let feed: AsyncStream<AnalyzerInput>.Continuation
  let text: Task<String, Error>
  nonisolated(unsafe) let converter: AVAudioConverter

  init(_ locale: Locale, _ source: AVAudioFormat, _ target: AVAudioFormat) async throws {
    let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
    analyzer = SpeechAnalyzer(modules: [transcriber])
    converter = AVAudioConverter(from: source, to: target)!
    let (input, feed) = AsyncStream.makeStream(of: AnalyzerInput.self)
    self.feed = feed
    text = Task.detached {
      var text = ""
      for try await result in transcriber.results where result.isFinal { text += String(result.text.characters) }
      return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    try await analyzer.start(inputSequence: input)
  }
  func hear(_ data: Data) {
    let frames = AVAudioFrameCount(data.count / 2)
    guard frames > 0, let pcm = AVAudioPCMBuffer(pcmFormat: converter.inputFormat, frameCapacity: frames),
          let out = AVAudioPCMBuffer(pcmFormat: converter.outputFormat,
            frameCapacity: AVAudioFrameCount(Double(frames) * converter.outputFormat.sampleRate / 24_000) + 64) else { return }
    pcm.frameLength = frames
    data.withUnsafeBytes { _ = memcpy(pcm.int16ChannelData![0], $0.baseAddress!, Int(frames) * 2) }
    nonisolated(unsafe) var given = false
    converter.convert(to: out, error: nil) { _, status in
      status.pointee = given ? .noDataNow : .haveData
      given = true
      return pcm
    }
    if out.frameLength > 0 { feed.yield(AnalyzerInput(buffer: out)) }
  }
  func end() async throws -> String {
    feed.finish()
    try await analyzer.finalizeAndFinishThroughEndOfInput()
    return try await text.value
  }
}

// Reading blocks, so it has a thread of its own.
let (parts, arrive) = AsyncStream.makeStream(of: Data.self)
Thread.detachNewThread {
  while let head = read(4) {
    let length = Int(head.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) })
    guard let data = length > 0 ? read(length) : Data() else { break }
    arrive.yield(data)
  }
  arrive.finish()
}
say(["ready": locale.identifier(.bcp47)])
var utterance: Utterance?
for await part in parts {
  do {
    if !part.isEmpty {
      if utterance == nil { utterance = try await Utterance(locale, source, target) }
      utterance!.hear(part)
    } else {
      let ended = utterance
      utterance = nil
      say(["text": try await ended?.end() ?? ""])
    }
  } catch {
    utterance = nil
    if part.isEmpty { say(["text": "", "error": "\(error)"]) }
  }
}
