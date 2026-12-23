/** Takes pictures and sound out of a live stream as they come, with the RTP time of each. */

const MAX_WIDTH = 640;
/** More than about ten pictures a second would fill the memory without helping a model. */
const PICTURE_EVERY_MS = 90;
const SOUND_BLOCK = 1024;
export const SOUND_RATE = 16_000;
/** The browser does not say exactly which packet a block of sound came from. */
export const SOUND_OFF_BY_MS = 60;

export interface Captured {
  /** Base64 JPEG. `rtp` is missing in browsers that do not give it. */
  picture: (jpeg: string, rtp: number | undefined) => void;
  /** `rtpAtEnd` is the time of the last packet the browser had played when this block ended. */
  sound: (pcm: Int16Array, rtpAtEnd: number | undefined) => void;
}

/** Returns a function that stops it. */
export function capture(stream: MediaStream, receivers: () => RTCRtpReceiver[], { picture, sound }: Captured): () => void {
  const stops: Array<() => void> = [];
  const [video] = stream.getVideoTracks();
  const [audio] = stream.getAudioTracks();
  if (video) stops.push(capturePictures(video, picture));
  if (audio) stops.push(captureSound(audio, () => receivers().find(({ track }) => track.id === audio.id), sound));
  return () => { for (const stop of stops) stop(); };
}

function capturePictures(track: MediaStreamTrack, onPicture: Captured["picture"]): () => void {
  const video = document.createElement("video");
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  let stopped = false;
  let last = -Infinity;
  const next = () => video.requestVideoFrameCallback((now, { width, height, rtpTimestamp }) => {
    if (stopped) return;
    next();
    if (now - last < PICTURE_EVERY_MS - 20 || !width) return;
    last = now;
    const scale = Math.min(1, MAX_WIDTH / width);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    onPicture(canvas.toDataURL("image/jpeg", 0.8).split(",")[1], rtpTimestamp);
  });
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([track]);
  next();
  void video.play().catch(() => {});
  return () => { stopped = true; video.srcObject = null; };
}

function captureSound(track: MediaStreamTrack, receiver: () => RTCRtpReceiver | undefined, onSound: Captured["sound"]): () => void {
  const stream = new MediaStream([track]);
  // Chrome gives a remote track's sound to Web Audio only while an element plays it too.
  const player = new Audio();
  player.muted = true;
  player.srcObject = stream;
  void player.play().catch(() => {});
  const context = new AudioContext({ sampleRate: SOUND_RATE });
  const processor = context.createScriptProcessor(SOUND_BLOCK, 1, 1);
  processor.onaudioprocess = ({ inputBuffer }) => {
    const source = receiver()?.getSynchronizationSources()[0];
    if (!source) return;
    onSound(Int16Array.from(inputBuffer.getChannelData(0), (value) => Math.max(-1, Math.min(1, value)) * 0x7fff), source.rtpTimestamp);
  };
  context.createMediaStreamSource(stream).connect(processor);
  // It only runs when connected. Its output stays silent.
  processor.connect(context.destination);
  return () => { player.srcObject = null; void context.close(); };
}
