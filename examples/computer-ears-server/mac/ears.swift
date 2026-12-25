// Hears what apps on this Mac play, with Core Audio process taps (macOS 14.2). No virtual cable, no driver, and no
// input device: it never hears a microphone.
//   ears list                            one line of JSON: the apps that have sound open
//   ears hear PID...                     the sound of these processes, mixed
//   ears hear --all-but PID...           the sound of every process except these
// `hear` writes 48 kHz 16-bit mono PCM to stdout until stdin closes, so it ends with the server that started it.
import AVFoundation
import CoreAudio
import Foundation

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}
func check(_ status: OSStatus, _ what: String) { if status != noErr { fail("\(what) failed (\(status)).") } }

func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}
func value<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ start: T) -> T? {
  var at = address(selector), size = UInt32(MemoryLayout<T>.size), result = start
  let status = withUnsafeMutablePointer(to: &result) { AudioObjectGetPropertyData(object, &at, 0, nil, &size, $0) }
  return status == noErr ? result : nil
}
let system = AudioObjectID(kAudioObjectSystemObject)

struct Process { let object: AudioObjectID; let pid: pid_t; let app: String; let playing: Bool }

/// "/Applications/Google Chrome.app/…/Google Chrome Helper.app/…" is Google Chrome: the outermost app is what people know.
func appName(_ pid: pid_t) -> String {
  var buffer = [CChar](repeating: 0, count: 4096)
  guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return "" }
  let parts = String(cString: buffer).split(separator: "/")
  return parts.first { $0.hasSuffix(".app") }.map { String($0.dropLast(4)) } ?? parts.last.map(String.init) ?? ""
}
func processes() -> [Process] {
  var at = address(kAudioHardwarePropertyProcessObjectList), size: UInt32 = 0
  check(AudioObjectGetPropertyDataSize(system, &at, 0, nil, &size), "Listing apps")
  var objects = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  check(AudioObjectGetPropertyData(system, &at, 0, nil, &size, &objects), "Listing apps")
  return objects.compactMap { object in
    guard let pid = value(object, kAudioProcessPropertyPID, pid_t(0)), pid != getpid() else { return nil }
    let playing = value(object, kAudioProcessPropertyIsRunningOutput, UInt32(0)) ?? 0
    return Process(object: object, pid: pid, app: appName(pid), playing: playing != 0)
  }
}

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments.first == "list" {
  let apps = processes().filter { !$0.app.isEmpty }.map { ["app": $0.app, "pid": Int($0.pid), "playing": $0.playing] as [String: Any] }
  FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: apps) + Data("\n".utf8))
  exit(0)
}
guard arguments.first == "hear", #available(macOS 14.2, *) else { fail("This needs macOS 14.2: ears list | ears hear [--all-but] PID...") }

let allBut = arguments.contains("--all-but")
let pids = Set(arguments.compactMap { pid_t($0) })
let chosen = processes().filter { pids.contains($0.pid) }.map(\.object)
if !allBut && chosen.isEmpty { fail("Those apps have no sound open.") }

let description = allBut ? CATapDescription(monoGlobalTapButExcludeProcesses: chosen) : CATapDescription(monoMixdownOfProcesses: chosen)
description.name = "Computer ears"
description.isPrivate = true
description.muteBehavior = .unmuted
var tap = AudioObjectID(kAudioObjectUnknown)
check(AudioHardwareCreateProcessTap(description, &tap), "Listening")

guard var format = value(tap, kAudioTapPropertyFormat, AudioStreamBasicDescription()),
      let source = AVAudioFormat(streamDescription: &format),
      let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 48_000, channels: 1, interleaved: true),
      let converter = AVAudioConverter(from: source, to: target) else { fail("Reading the sound's format failed.") }

var device = AudioObjectID(kAudioObjectUnknown)
check(AudioHardwareCreateAggregateDevice([
  kAudioAggregateDeviceNameKey: "Computer ears",
  kAudioAggregateDeviceUIDKey: "computer-ears-\(UUID().uuidString)",
  kAudioAggregateDeviceIsPrivateKey: true,
  kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: description.uuid.uuidString, kAudioSubTapDriftCompensationKey: true]],
] as CFDictionary, &device), "Opening the sound")

signal(SIGPIPE, SIG_IGN)
let out = DispatchQueue(label: "out")
var procedure: AudioDeviceIOProcID?
check(AudioDeviceCreateIOProcIDWithBlock(&procedure, device, DispatchQueue(label: "sound", qos: .userInteractive)) { _, input, _, _, _ in
  guard let given = AVAudioPCMBuffer(pcmFormat: source, bufferListNoCopy: input, deallocator: nil), given.frameLength > 0,
        let made = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: AVAudioFrameCount(Double(given.frameLength) * 48_000 / source.sampleRate) + 64)
  else { return }
  var used = false
  converter.convert(to: made, error: nil) { _, status in
    status.pointee = used ? .noDataNow : .haveData
    used = true
    return given
  }
  guard made.frameLength > 0 else { return }
  let data = Data(bytes: made.int16ChannelData![0], count: Int(made.frameLength) * 2)
  // Writing can block, which the sound's own queue must not.
  out.async { data.withUnsafeBytes { if write(STDOUT_FILENO, $0.baseAddress, $0.count) < 0 { exit(0) } } }
}, "Opening the sound")
check(AudioDeviceStart(device, procedure), "Starting")

while !FileHandle.standardInput.availableData.isEmpty {}
AudioDeviceStop(device, procedure)
AudioDeviceDestroyIOProcID(device, procedure!)
AudioHardwareDestroyAggregateDevice(device)
AudioHardwareDestroyProcessTap(tap)
