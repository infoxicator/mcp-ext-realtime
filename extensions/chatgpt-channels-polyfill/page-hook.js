/**
 * MAIN-world WebRTC & MediaDevices hook + MCP WebRTC Channel engine.
 *
 * Injected on https://chatgpt.com/* at `document_start` in `world: "MAIN"`.
 * Runs in the exact same browsing context as ChatGPT Live Voice+Video so the
 * remote MCP WebRTC MediaStreamTrack can be hot-swapped directly into ChatGPT's
 * outgoing video RTCRtpSender via `sender.replaceTrack(remoteTrack)` with zero
 * frame copies, and cleanly restored to the user's real webcam on disconnect.
 */
(() => {
  if (window.__MCP_CHANNELS_PAGE_HOOK_INSTALLED__) return;
  window.__MCP_CHANNELS_PAGE_HOOK_INSTALLED__ = true;

  const BRIDGE_SOURCE_PAGE = "mcp-channels-page";
  const BRIDGE_SOURCE_CONTENT = "mcp-channels-content";
  const HUD_HOST_ID = "mcp-channels-hud-root";
  const HUD_VIDEO_ID = "mcp-channels-hud-video";

  // =========================================================================
  // 1. Capture Native WebRTC / MediaDevices APIs Before ChatGPT Boots
  // =========================================================================

  const NativeRTCPeerConnection = window.RTCPeerConnection;
  if (!NativeRTCPeerConnection) return;

  const nativeAddTrack = NativeRTCPeerConnection.prototype.addTrack;
  const nativeAddTransceiver = NativeRTCPeerConnection.prototype.addTransceiver;
  const nativeRemoveTrack = NativeRTCPeerConnection.prototype.removeTrack;
  const nativeClose = NativeRTCPeerConnection.prototype.close;
  const nativeReplaceTrack =
    window.RTCRtpSender && typeof window.RTCRtpSender.prototype.replaceTrack === "function"
      ? window.RTCRtpSender.prototype.replaceTrack
      : null;

  const mediaDevices = navigator.mediaDevices;
  const nativeGetUserMedia =
    mediaDevices && typeof mediaDevices.getUserMedia === "function"
      ? mediaDevices.getUserMedia.bind(mediaDevices)
      : null;

  // =========================================================================
  // 2. Internal State & Tracking Maps
  // =========================================================================

  /** PeerConnections created internally by this polyfill (never hooked). */
  const internalPcs = new WeakSet();
  /** RTCRtpSenders owned by internal PeerConnections. */
  const internalSenders = new WeakSet();
  /** Cloned/master remote MCP video tracks we injected into ChatGPT. */
  const injectedTracks = new WeakSet();
  /** Maps an injected MCP video track (from getUserMedia) back to the real webcam track. */
  const injectedToRealTrack = new WeakMap();

  /** ChatGPT's active RTCPeerConnections. */
  const trackedPcs = new Set();
  /**
   * Outgoing video RTCRtpSenders belonging to ChatGPT.
   * Map<RTCRtpSender, { pc: RTCPeerConnection, sender: RTCRtpSender, originalTrack: MediaStreamTrack | null, injectedTrack: MediaStreamTrack | null, active: boolean, pausedByApp: boolean }>
   */
  const trackedVideoSenders = new Map();

  let lastRealWebcamTrack = null;
  let insideHookReplace = false;

  // Active MCP WebRTC session state
  let mcpPc = null;
  let mcpDc = null;
  let mcpPendingQueue = [];
  let mcpRemoteStream = null;
  let mcpRemoteVideoTrack = null;
  let decoderVideoEl = null;
  /** For a source with data and no video. */
  let dataPicture = null;

  // Popup preview pump (only active while popup is open)
  let popupPreviewEnabled = false;
  let popupPreviewTimer = null;
  let popupPreviewCanvas = null;

  // MCP App iframe relay (for SEP-1865 iframes rendered inside ChatGPT)
  const appIframes = new Set();
  let iframeFrameTimer = null;
  let iframeFrameSeq = 0;
  let iframeCapturing = false;

  const state = {
    attached: false,
    connectionState: "idle", // idle | connecting | open | closed | error
    error: null,
    serverUrl: null,
    channelId: null,
    sessionId: null,
    dataChannelLabel: "mcp-realtime",
    dataChannelState: "closed",
    sceneState: null,
    videoReady: false,
    videoWidth: 0,
    videoHeight: 0,
    messagesIn: 0,
    messagesOut: 0,
    lastMessageAt: null,
    /** Whether ChatGPT's server takes video in the current Voice session: none | accepted | refused. */
    videoOffer: "none",
    videoFramesSent: 0,
    /** Whether ChatGPT's server reports that it receives the video. */
    videoReceived: false,
  };

  // =========================================================================
  // 3. Bridge Messaging (MAIN <-> ISOLATED content-bridge.js)
  // =========================================================================

  function postToBridge(type, payload = {}, requestId = undefined) {
    try {
      window.postMessage(
        {
          source: BRIDGE_SOURCE_PAGE,
          type,
          requestId,
          payload,
        },
        window.location.origin,
      );
    } catch {
      // Ignore postMessage failures during page teardown
    }
  }

  function getHookSummary() {
    pruneClosedPeers();
    let totalTrackedSenders = 0;
    let activeSwappedSenders = 0;
    let hasLiveOriginalWebcam = Boolean(lastRealWebcamTrack && lastRealWebcamTrack.readyState === "live");

    for (const record of trackedVideoSenders.values()) {
      totalTrackedSenders += 1;
      if (record.active && record.injectedTrack && record.injectedTrack.readyState === "live") {
        activeSwappedSenders += 1;
      }
      if (record.originalTrack && record.originalTrack.readyState === "live") {
        hasLiveOriginalWebcam = true;
      }
    }

    return {
      trackedPeerCount: trackedPcs.size,
      trackedVideoSenderCount: totalTrackedSenders,
      activeSwappedSenderCount: activeSwappedSenders,
      hasLiveOriginalWebcam,
      hookStatus:
        activeSwappedSenders > 0
          ? "active"
          : state.attached
            ? "waiting_for_chatgpt"
            : totalTrackedSenders > 0
              ? "chatgpt_ready"
              : "idle",
    };
  }

  function getSnapshot() {
    return {
      ...state,
      hook: getHookSummary(),
    };
  }

  let emitTimer = null;
  function emitStateSoon() {
    if (emitTimer) return;
    emitTimer = setTimeout(() => {
      emitTimer = null;
      postToBridge("STATE_UPDATE", getSnapshot());
    }, 30);
  }

  function emitStateNow() {
    if (emitTimer) {
      clearTimeout(emitTimer);
      emitTimer = null;
    }
    postToBridge("STATE_UPDATE", getSnapshot());
  }

  // =========================================================================
  // 4. Track & Sender Management (Hot-Swap + Clean Restore)
  // =========================================================================

  function isTrackLive(track) {
    return Boolean(track && track.readyState === "live");
  }

  function createInjectVideoTrack() {
    if (!isTrackLive(mcpRemoteVideoTrack)) return null;
    let track = mcpRemoteVideoTrack;
    try {
      if (typeof mcpRemoteVideoTrack.clone === "function") {
        track = mcpRemoteVideoTrack.clone();
      }
    } catch {
      track = mcpRemoteVideoTrack;
    }
    injectedTracks.add(track);
    return track;
  }

  function safeStopInjectedClone(track) {
    if (!track || track === mcpRemoteVideoTrack) return;
    try {
      track.stop();
    } catch {
      // Ignore
    }
  }

  function pruneClosedPeers() {
    for (const pc of Array.from(trackedPcs)) {
      if (pc.connectionState === "closed" || pc.signalingState === "closed") {
        trackedPcs.delete(pc);
      }
    }
    for (const [sender, record] of Array.from(trackedVideoSenders.entries())) {
      if (
        !record.pc ||
        record.pc.connectionState === "closed" ||
        record.pc.signalingState === "closed"
      ) {
        safeStopInjectedClone(record.injectedTrack);
        trackedVideoSenders.delete(sender);
      }
    }
  }

  function isOutgoingVideoSender(pc, sender) {
    if (!sender || internalSenders.has(sender)) return false;
    if (trackedVideoSenders.has(sender)) return true;
    if (sender.track && sender.track.kind === "video") return true;
    try {
      const transceivers = pc.getTransceivers();
      for (const t of transceivers) {
        if (t.sender !== sender) continue;
        const isVideo =
          t.sender?.track?.kind === "video" ||
          t.receiver?.track?.kind === "video";
        const canSend = t.direction === "sendonly" || t.direction === "sendrecv";
        return isVideo && canSend;
      }
    } catch {
      // Ignore
    }
    return false;
  }

  function registerVideoSender(pc, sender, candidateTrack = null) {
    if (!pc || !sender || internalPcs.has(pc) || internalSenders.has(sender)) return null;

    let record = trackedVideoSenders.get(sender);
    if (!record) {
      record = {
        pc,
        sender,
        originalTrack: null,
        injectedTrack: null,
        active: false,
        pausedByApp: false,
      };
      trackedVideoSenders.set(sender, record);
    }

    const track = candidateTrack ?? sender.track ?? null;
    if (track && track.kind === "video") {
      if (injectedTracks.has(track)) {
        record.injectedTrack = track;
        record.active = true;
        record.pausedByApp = false;
        const realTrack = injectedToRealTrack.get(track);
        if (realTrack && !record.originalTrack) {
          record.originalTrack = realTrack;
        }
      } else {
        record.originalTrack = track;
        record.pausedByApp = false;
        if (isTrackLive(track)) {
          lastRealWebcamTrack = track;
        }
      }
    }

    return record;
  }

  async function applySwapToSender(record) {
    if (!nativeReplaceTrack || !record || !record.sender) return false;
    if (!state.attached || !isTrackLive(mcpRemoteVideoTrack)) return false;
    if (record.pausedByApp) return false;
    if (
      record.pc.connectionState === "closed" ||
      record.pc.signalingState === "closed"
    ) {
      return false;
    }

    if (
      record.active &&
      isTrackLive(record.injectedTrack) &&
      record.sender.track === record.injectedTrack
    ) {
      return true;
    }

    const nextTrack = createInjectVideoTrack();
    if (!nextTrack) return false;

    const prevInjected = record.injectedTrack;
    insideHookReplace = true;
    try {
      await nativeReplaceTrack.call(record.sender, nextTrack);
      record.injectedTrack = nextTrack;
      record.active = true;
      safeStopInjectedClone(prevInjected);
      emitStateSoon();
      return true;
    } catch (err) {
      safeStopInjectedClone(nextTrack);
      console.warn("[MCP Channels] sender.replaceTrack(remoteTrack) failed:", err);
      return false;
    } finally {
      insideHookReplace = false;
    }
  }

  async function restoreSender(record) {
    if (!nativeReplaceTrack || !record || !record.sender) return;
    if (
      !record.active &&
      (!record.injectedTrack || record.sender.track !== record.injectedTrack)
    ) {
      return;
    }

    // A sender that ChatGPT never gave a track must not get the webcam.
    const restoreTrack = !record.originalTrack
      ? null
      : isTrackLive(record.originalTrack)
        ? record.originalTrack
        : isTrackLive(lastRealWebcamTrack)
          ? lastRealWebcamTrack
          : null;

    const prevInjected = record.injectedTrack;
    record.active = false;
    record.injectedTrack = null;

    if (
      record.pc.connectionState !== "closed" &&
      record.pc.signalingState !== "closed"
    ) {
      insideHookReplace = true;
      try {
        await nativeReplaceTrack.call(record.sender, restoreTrack);
      } catch (err) {
        console.warn("[MCP Channels] sender.replaceTrack(restoreTrack) failed:", err);
      } finally {
        insideHookReplace = false;
      }
    }

    safeStopInjectedClone(prevInjected);
  }

  async function scanAndSyncAllSenders() {
    pruneClosedPeers();
    for (const pc of trackedPcs) {
      try {
        for (const sender of pc.getSenders()) {
          if (isOutgoingVideoSender(pc, sender)) {
            registerVideoSender(pc, sender, sender.track);
          }
        }
      } catch {
        // Ignore
      }
    }

    if (state.attached && isTrackLive(mcpRemoteVideoTrack)) {
      const tasks = [];
      for (const record of trackedVideoSenders.values()) {
        tasks.push(applySwapToSender(record));
      }
      await Promise.allSettled(tasks);
    }

    emitStateNow();
  }

  async function restoreAllSenders() {
    pruneClosedPeers();
    const tasks = [];
    for (const record of trackedVideoSenders.values()) {
      tasks.push(restoreSender(record));
    }
    await Promise.allSettled(tasks);
    emitStateNow();
  }

  // =========================================================================
  // 5. Patch RTCPeerConnection, RTCRtpSender.replaceTrack, & getUserMedia
  // =========================================================================

  function PatchedRTCPeerConnection(...args) {
    const pc = new NativeRTCPeerConnection(...args);
    trackedPcs.add(pc);

    pc.addEventListener("connectionstatechange", () => {
      if (pc.connectionState === "closed") {
        pruneClosedPeers();
        emitStateSoon();
      } else if (pc.connectionState === "connected" && state.attached) {
        void scanAndSyncAllSenders();
      }
    });

    pc.addEventListener("signalingstatechange", () => {
      if (pc.signalingState === "closed") {
        pruneClosedPeers();
        emitStateSoon();
      }
    });

    emitStateSoon();
    return pc;
  }

  PatchedRTCPeerConnection.prototype = NativeRTCPeerConnection.prototype;
  Object.setPrototypeOf(PatchedRTCPeerConnection, NativeRTCPeerConnection);

  // Copy static helpers (e.g., generateCertificate)
  for (const key of Reflect.ownKeys(NativeRTCPeerConnection)) {
    if (key === "prototype" || key === "length" || key === "name") continue;
    try {
      const desc = Object.getOwnPropertyDescriptor(NativeRTCPeerConnection, key);
      if (desc) Object.defineProperty(PatchedRTCPeerConnection, key, desc);
    } catch {
      // Ignore non-configurable properties
    }
  }

  window.RTCPeerConnection = PatchedRTCPeerConnection;
  if ("webkitRTCPeerConnection" in window) {
    window.webkitRTCPeerConnection = PatchedRTCPeerConnection;
  }

  NativeRTCPeerConnection.prototype.addTrack = function patchedAddTrack(track, ...streams) {
    const sender = nativeAddTrack.call(this, track, ...streams);
    if (internalPcs.has(this)) {
      internalSenders.add(sender);
      return sender;
    }

    trackedPcs.add(this);
    if (track && track.kind === "video") {
      const record = registerVideoSender(this, sender, track);
      if (record && state.attached && isTrackLive(mcpRemoteVideoTrack) && !record.active) {
        void applySwapToSender(record);
      } else {
        emitStateSoon();
      }
    }
    return sender;
  };

  NativeRTCPeerConnection.prototype.addTransceiver = function patchedAddTransceiver(
    trackOrKind,
    init,
  ) {
    const transceiver = nativeAddTransceiver.call(this, trackOrKind, init);
    if (internalPcs.has(this)) {
      if (transceiver?.sender) internalSenders.add(transceiver.sender);
      return transceiver;
    }

    trackedPcs.add(this);
    const sender = transceiver?.sender;
    if (sender) {
      if (trackOrKind && typeof trackOrKind === "object" && trackOrKind.kind === "video") {
        const record = registerVideoSender(this, sender, trackOrKind);
        if (record && state.attached && isTrackLive(mcpRemoteVideoTrack) && !record.active) {
          void applySwapToSender(record);
        } else {
          emitStateSoon();
        }
      } else if (
        trackOrKind === "video" &&
        (!init?.direction || init.direction === "sendonly" || init.direction === "sendrecv")
      ) {
        registerVideoSender(this, sender, null);
        emitStateSoon();
      }
    }
    return transceiver;
  };

  // On the web, ChatGPT Voice negotiates video but never sends any: its sender has no track. The swap
  // fills it. This reports what became of it, from the connection and not from what the hook intended.
  async function followVideo() {
    let videoOffer = "none";
    let framesSent = 0;
    let received = false;
    for (const pc of state.attached ? trackedPcs : []) {
      const transceivers = pc.connectionState === "connected" ? pc.getTransceivers() : [];
      if (!transceivers.some(({ sender }) => sender.track?.kind === "audio")) continue;
      const video = transceivers.find(({ sender }) => trackedVideoSenders.has(sender));
      if (!video?.currentDirection?.startsWith("send")) {
        videoOffer = "refused";
        continue;
      }
      videoOffer = "accepted";
      for (const report of (await video.sender.getStats()).values()) {
        if (report.type === "outbound-rtp") framesSent = Math.max(framesSent, report.framesSent ?? 0);
        if (report.type === "remote-inbound-rtp") received = true;
      }
      break;
    }
    if (videoOffer === state.videoOffer && framesSent === state.videoFramesSent && received === state.videoReceived) return;
    Object.assign(state, { videoOffer, videoFramesSent: framesSent, videoReceived: received });
    emitStateSoon();
  }
  setInterval(() => void followVideo().catch(() => {}), 1000);

  NativeRTCPeerConnection.prototype.removeTrack = function patchedRemoveTrack(sender) {
    if (!internalPcs.has(this) && trackedVideoSenders.has(sender)) {
      const record = trackedVideoSenders.get(sender);
      safeStopInjectedClone(record?.injectedTrack);
      trackedVideoSenders.delete(sender);
      emitStateSoon();
    }
    return nativeRemoveTrack.call(this, sender);
  };

  NativeRTCPeerConnection.prototype.close = function patchedClose() {
    const result = nativeClose.call(this);
    if (!internalPcs.has(this)) {
      trackedPcs.delete(this);
      pruneClosedPeers();
      emitStateSoon();
    }
    return result;
  };

  if (nativeReplaceTrack) {
    window.RTCRtpSender.prototype.replaceTrack = function patchedReplaceTrack(newTrack) {
      if (insideHookReplace || internalSenders.has(this)) {
        return nativeReplaceTrack.call(this, newTrack);
      }

      const record = trackedVideoSenders.get(this);

      // ChatGPT has no camera on the web, so clearing its empty sender is not a request to stop the feed
      if (newTrack === null && record?.active && !record.originalTrack) return Promise.resolve();

      // App explicitly muting/stopping its video sender
      if (newTrack === null && record) {
        record.pausedByApp = Boolean(record.originalTrack);
        record.active = false;
        safeStopInjectedClone(record.injectedTrack);
        record.injectedTrack = null;
        emitStateSoon();
        return nativeReplaceTrack.call(this, null);
      }

      if (newTrack && newTrack.kind === "video") {
        // Ensure sender is tracked if we know its PC
        let targetRecord = record;
        if (!targetRecord) {
          for (const pc of trackedPcs) {
            try {
              if (pc.getSenders().includes(this)) {
                targetRecord = registerVideoSender(pc, this, newTrack);
                break;
              }
            } catch {
              // Ignore
            }
          }
        }

        if (injectedTracks.has(newTrack)) {
          if (targetRecord) {
            targetRecord.injectedTrack = newTrack;
            targetRecord.active = true;
            targetRecord.pausedByApp = false;
            const real = injectedToRealTrack.get(newTrack);
            if (real) targetRecord.originalTrack = real;
          }
          emitStateSoon();
          return nativeReplaceTrack.call(this, newTrack);
        }

        // ChatGPT wants to send a real webcam track
        if (isTrackLive(newTrack)) {
          lastRealWebcamTrack = newTrack;
        }
        if (targetRecord) {
          targetRecord.originalTrack = newTrack;
          targetRecord.pausedByApp = false;
        }

        if (state.attached && isTrackLive(mcpRemoteVideoTrack)) {
          const injected = createInjectVideoTrack();
          if (injected) {
            if (targetRecord) {
              safeStopInjectedClone(targetRecord.injectedTrack);
              targetRecord.injectedTrack = injected;
              targetRecord.active = true;
            }
            emitStateSoon();
            return nativeReplaceTrack.call(this, injected);
          }
        }
      }

      return nativeReplaceTrack.call(this, newTrack);
    };
  }

  if (mediaDevices && nativeGetUserMedia) {
    mediaDevices.getUserMedia = async function patchedGetUserMedia(constraints) {
      const wantsVideo = Boolean(constraints && constraints.video);
      if (!wantsVideo) {
        return nativeGetUserMedia(constraints);
      }

      const shouldSwap = state.attached && isTrackLive(mcpRemoteVideoTrack);

      try {
        const realStream = await nativeGetUserMedia(constraints);
        const realVideoTracks = realStream.getVideoTracks();
        const realVideoTrack = realVideoTracks[0] ?? null;

        if (realVideoTrack && isTrackLive(realVideoTrack)) {
          lastRealWebcamTrack = realVideoTrack;
        }

        if (!shouldSwap) {
          emitStateSoon();
          return realStream;
        }

        const injected = createInjectVideoTrack();
        if (!injected) {
          return realStream;
        }

        if (realVideoTrack) {
          injectedToRealTrack.set(injected, realVideoTrack);
        }

        const mixedTracks = [...realStream.getAudioTracks(), injected];
        emitStateSoon();
        return new MediaStream(mixedTracks);
      } catch (err) {
        // Fallback when user has no physical webcam but MCP remote video is already attached
        if (shouldSwap) {
          const injected = createInjectVideoTrack();
          if (injected) {
            const tracks = [injected];
            if (constraints && constraints.audio) {
              try {
                const audioStream = await nativeGetUserMedia({ audio: constraints.audio });
                tracks.unshift(...audioStream.getAudioTracks());
              } catch {
                // Continue video-only if audio also unavailable
              }
            }
            emitStateSoon();
            return new MediaStream(tracks);
          }
        }
        throw err;
      }
    };
  }

  // =========================================================================
  // 6. Decoder Video Element, HUD Preview Binding, & Popup Preview Pump
  // =========================================================================

  function bindHudVideoElement() {
    const hudHost = document.getElementById(HUD_HOST_ID);
    const hudVideo = hudHost?.shadowRoot?.getElementById(HUD_VIDEO_ID);
    if (!hudVideo) return;

    if (mcpRemoteStream && state.attached) {
      if (hudVideo.srcObject !== mcpRemoteStream) {
        hudVideo.srcObject = mcpRemoteStream;
      }
      hudVideo.muted = true;
      hudVideo.playsInline = true;
      hudVideo.play().catch(() => {});
    } else if (hudVideo.srcObject) {
      hudVideo.srcObject = null;
    }
  }

  function ensureDecoderVideo(stream) {
    if (!decoderVideoEl) {
      decoderVideoEl = document.createElement("video");
      decoderVideoEl.muted = true;
      decoderVideoEl.playsInline = true;
      decoderVideoEl.autoplay = true;
      decoderVideoEl.style.cssText =
        "position:fixed;width:1px;height:1px;opacity:0.001;pointer-events:none;left:-9999px;top:-9999px;";
      (document.body || document.documentElement).appendChild(decoderVideoEl);
    }

    decoderVideoEl.srcObject = stream;
    decoderVideoEl.onloadedmetadata = () => {
      state.videoReady = true;
      state.videoWidth = decoderVideoEl.videoWidth || 640;
      state.videoHeight = decoderVideoEl.videoHeight || 360;
      emitStateNow();
      bindHudVideoElement();
    };
    decoderVideoEl.play().catch(() => {});
  }

  function cleanupDecoderVideo() {
    if (decoderVideoEl) {
      decoderVideoEl.onloadedmetadata = null;
      decoderVideoEl.srcObject = null;
      if (decoderVideoEl.parentNode) {
        decoderVideoEl.parentNode.removeChild(decoderVideoEl);
      }
      decoderVideoEl = null;
    }
    bindHudVideoElement();
  }

  function startPopupPreviewPump() {
    if (popupPreviewTimer) return;
    popupPreviewTimer = setInterval(() => {
      if (!popupPreviewEnabled || !decoderVideoEl || !state.attached) return;
      if (decoderVideoEl.readyState < 2 || decoderVideoEl.videoWidth === 0) return;

      if (!popupPreviewCanvas) {
        popupPreviewCanvas = document.createElement("canvas");
      }
      const targetW = 320;
      const targetH = Math.max(
        180,
        Math.round((targetW * decoderVideoEl.videoHeight) / Math.max(1, decoderVideoEl.videoWidth)),
      );
      if (popupPreviewCanvas.width !== targetW || popupPreviewCanvas.height !== targetH) {
        popupPreviewCanvas.width = targetW;
        popupPreviewCanvas.height = targetH;
      }
      const ctx = popupPreviewCanvas.getContext("2d", { alpha: false });
      if (!ctx) return;
      try {
        ctx.drawImage(decoderVideoEl, 0, 0, targetW, targetH);
        const dataUrl = popupPreviewCanvas.toDataURL("image/jpeg", 0.72);
        postToBridge("PREVIEW_FRAME", {
          dataUrl,
          width: decoderVideoEl.videoWidth,
          height: decoderVideoEl.videoHeight,
          timestamp: Date.now(),
        });
      } catch {
        // Ignore transient draw failures
      }
    }, 250);
  }

  function stopPopupPreviewPump() {
    if (popupPreviewTimer) {
      clearInterval(popupPreviewTimer);
      popupPreviewTimer = null;
    }
  }

  // =========================================================================
  // 6b. Pictures for the chat, when ChatGPT does not accept video
  // =========================================================================

  const SHEET_SIDE = 3;
  const PICTURE = { width: 640, height: 360 };
  /** One picture a second, for the last nine seconds. */
  let recent = [];

  function drawCurrent() {
    if (!state.attached || !decoderVideoEl || decoderVideoEl.readyState < 2 || !decoderVideoEl.videoWidth) return null;
    const canvas = Object.assign(document.createElement("canvas"), PICTURE);
    canvas.getContext("2d", { alpha: false }).drawImage(decoderVideoEl, 0, 0, PICTURE.width, PICTURE.height);
    return { canvas, at: new Date() };
  }

  setInterval(() => {
    if (!state.attached) recent = [];
    const picture = drawCurrent();
    if (picture) recent = [...recent, picture].slice(-SHEET_SIDE * SHEET_SIDE);
  }, 1000);

  /** The current picture, or the last seconds as a grid, so that the model also sees movement. */
  async function pictureFile(sheet) {
    const pictures = sheet && recent.length > 1 ? recent : [drawCurrent()];
    if (!pictures[0]) throw new Error("There is no video yet.");
    const columns = pictures.length > 1 ? SHEET_SIDE : 1;
    const canvas = document.createElement("canvas");
    canvas.width = PICTURE.width * columns;
    canvas.height = PICTURE.height * Math.ceil(pictures.length / columns);
    const context = canvas.getContext("2d", { alpha: false });
    context.font = "600 20px system-ui, sans-serif";
    pictures.forEach((picture, index) => {
      const x = (index % columns) * PICTURE.width;
      const y = Math.floor(index / columns) * PICTURE.height;
      context.drawImage(picture.canvas, x, y);
      const label = `${pictures.length > 1 ? `${index + 1}/${pictures.length}  ` : ""}${picture.at.toISOString().slice(11, 19)} UTC`;
      context.fillStyle = "rgba(0, 0, 0, 0.65)";
      context.fillRect(x, y, context.measureText(label).width + 16, 30);
      context.fillStyle = "#fff";
      context.fillText(label, x + 8, y + 22);
    });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    return new File([blob], `live-${pictures.length > 1 ? "last-seconds" : "now"}.jpg`, { type: "image/jpeg" });
  }

  const findComposer = () => document.querySelector("#prompt-textarea, form [contenteditable='true'], form textarea");

  /** Adds a picture to the message the user is writing, as if they had pasted it. They still send it. */
  async function attachPicture(sheet) {
    const composer = findComposer();
    if (!composer) throw new Error("Could not find ChatGPT's message box.");
    const files = new DataTransfer();
    files.items.add(await pictureFile(sheet));
    const paste = new ClipboardEvent("paste", { clipboardData: files, bubbles: true, cancelable: true });
    if (!composer.dispatchEvent(paste)) return { via: "paste" };
    const input = [...document.querySelectorAll("input[type='file']")].find(({ accept }) => !accept || /image/.test(accept));
    if (!input) throw new Error("ChatGPT did not take the picture.");
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return { via: "file input" };
  }

  // With this on, each message carries what the feed showed when the user started to write it.
  let attachWhileTyping = false;
  let attachedToDraft = false;
  document.addEventListener("input", (event) => {
    const composer = findComposer();
    if (!composer || !(event.target instanceof Node) || !composer.contains(event.target)) return;
    const empty = !(composer.value ?? composer.textContent).trim();
    if (empty) attachedToDraft = false;
    else if (attachWhileTyping && state.attached && !attachedToDraft) {
      attachedToDraft = true;
      attachPicture(true).catch((error) => {
        attachedToDraft = false;
        console.warn("[MCP Channels]", error);
      });
    }
  }, true);
  // Sending empties the message box without an input event.
  setInterval(() => {
    const composer = attachedToDraft && findComposer();
    if (composer && !(composer.value ?? composer.textContent).trim()) attachedToDraft = false;
  }, 500);

  // =========================================================================
  // 6d. Messages from a source, which let ChatGPT speak before the user asks
  // =========================================================================

  // Voice only answers. What starts a turn is speech, or a message in the box while the call is on. A source
  // sends `voice:say`, and with the user's permission the extension sends that text as a message.
  const SAY_LIMIT = 2000;
  const QUIET_MS = 1200;
  const QUIET_LEVEL = 0.03;
  /** An introduction must arrive, so it does not wait for silence for ever. */
  const BRIEF_PATIENCE_MS = 10_000;
  const SAY_GAP_MS = 5000;
  /** The one server that the user allows to do this. It counts only while that server is connected. */
  let allowedServer = null;
  const mayType = () => state.attached && allowedServer !== null && allowedServer === state.serverUrl;
  /** The apps that asked for a connection. One of them may have the keyboard. */
  const askingApps = new Set();
  let brief = null;
  let update = null;
  let quietSince = 0;
  let lastSaidAt = 0;
  let typing = false;

  function hearSource({ text, brief: isBrief, ttlMs }) {
    if (typeof text !== "string" || !text.trim()) return;
    const now = Date.now();
    const message = { text: text.trim().slice(0, SAY_LIMIT), since: 0, expires: now + Math.min(Number(ttlMs) || 10_000, 60_000) };
    if (isBrief) brief = message;
    // Only the newest is worth saying.
    else update = message;
    state.wantsToSpeak = true;
  }

  function forgetSource() {
    brief = update = null;
    state.wantsToSpeak = false;
  }

  /** How loud the call is now, on either side, or null without a call. */
  async function callLevel() {
    let level = null;
    for (const pc of trackedPcs) {
      if (pc.connectionState !== "connected") continue;
      for (const report of (await pc.getStats()).values()) {
        const audio = report.kind === "audio" && (report.type === "media-source" || report.type === "inbound-rtp");
        if (audio) level = Math.max(level ?? 0, report.audioLevel ?? 0);
      }
    }
    return level;
  }

  const sendButton = () =>
    document.querySelector("button[data-testid='send-button'], #composer-submit-button[aria-label^='Send'], form button[aria-label^='Send']");
  const draft = (composer) => (composer.value ?? composer.textContent).trim();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function clearDraft(composer) {
    if ("value" in composer) writeDraft(composer, "");
    else composer.innerHTML = "<p><br></p>";
  }
  function writeDraft(composer, text) {
    if ("value" in composer) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(composer, text);
      composer.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    composer.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }

  /**
   * Sends a message without taking the keyboard from the app that the user is working in. It gives up when the
   * message is no longer wanted, or when the user changes the text: from then on, it is theirs.
   */
  async function sendMessage(text, stillWanted) {
    const composer = findComposer();
    // Never touch what the user is writing.
    if (!composer || draft(composer)) return false;
    const focused = document.activeElement;
    // ChatGPT puts the cursor in its message box after it sends. That would release the keys held in a game.
    const inApp = focused instanceof HTMLIFrameElement;
    let userMoved = false;
    const onUser = (event) => {
      if (event.isTrusted) userMoved = true;
    };
    document.addEventListener("pointerdown", onUser, true);
    document.addEventListener("keydown", onUser, true);
    if (inApp) composer.focus = () => {};
    let sent = false;
    try {
      writeDraft(composer, text);
      const ours = draft(composer);
      if (!ours) return false;
      for (let tries = 0; tries < 20 && !sent; tries += 1) {
        await wait(50);
        if (draft(composer) !== ours) return false;
        if (!stillWanted()) break;
        const button = sendButton();
        if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") continue;
        button.click();
        sent = true;
      }
      if (!sent) {
        clearDraft(composer);
        return false;
      }
      for (const pause of [0, 150, 400]) {
        await wait(pause);
        const active = document.activeElement;
        if (!inApp || userMoved || (active !== document.body && !composer.contains(active))) continue;
        focused.focus({ preventScroll: true });
        for (const app of askingApps) app.postMessage({ __mcpRealtime: true, type: "realtime/focus" }, "*");
      }
      return true;
    } finally {
      if (inApp) delete composer.focus;
      document.removeEventListener("pointerdown", onUser, true);
      document.removeEventListener("keydown", onUser, true);
    }
  }

  setInterval(async () => {
    if (typing) return;
    if (!mayType() || !(brief || update)) {
      // Nobody listens to the call meanwhile, so this is not silence.
      quietSince = 0;
      return;
    }
    typing = true;
    try {
      const now = Date.now();
      if (update && update.expires < now) update = null;
      const level = await callLevel();
      if (level === null) {
        // Voice is off. The introduction waits for it.
        quietSince = 0;
        return;
      }
      quietSince = level > QUIET_LEVEL ? 0 : quietSince || now;
      if (brief && !brief.since) brief.since = now;
      const quiet = quietSince && now - quietSince >= QUIET_MS;
      const next = brief ?? update;
      if (!next || now - lastSaidAt < SAY_GAP_MS || !(quiet || (brief && now - brief.since > BRIEF_PATIENCE_MS))) return;
      const stillWanted = () => mayType() && (next === brief || (next === update && Date.now() < next.expires));
      if (!(await sendMessage(next.text, stillWanted))) return;
      lastSaidAt = Date.now();
      quietSince = 0;
      state.messagesSaid = (state.messagesSaid ?? 0) + 1;
      if (next === brief) brief = null;
      else if (next === update) update = null;
      emitStateSoon();
    } catch (error) {
      console.warn("[MCP Channels]", error);
    } finally {
      typing = false;
    }
  }, 300);

  // =========================================================================
  // 6c. A picture of a source's data, because ChatGPT Voice takes video and no text
  // =========================================================================

  const DATA_PICTURE = { width: 1280, height: 720, margin: 32 };
  /**
   * Also when nothing changes. At 2 frames a second, Chrome's hardware H.264 encoder on a Mac sent one
   * frame and then none, so the model would read old numbers. From 8 a second, it sends all of them.
   */
  const DATA_PICTURE_FPS = 10;
  const VIDEO_PICTURE_FPS = 15;
  /** The widths for a video next to the text, 16:9. The first that leaves room for readable text wins. */
  const VIDEO_WIDTHS = [1088, 960, 832, 704];
  const READABLE = 24;
  const dataFont = (size, bold) => `${bold ? 700 : 500} ${size}px ui-sans-serif, system-ui, Arial, sans-serif`;

  /** Breaks the text into rows of words that fill the areas in turn, or gives nothing if it does not fit. */
  function layOutText(context, text, areas, size) {
    context.font = dataFont(size, true);
    const lineHeight = size * 1.24;
    const words = [];
    let area = 0;
    let y = 0;
    const nextRow = () => {
      while (area < areas.length && y + lineHeight > areas[area].height) {
        area += 1;
        y = 0;
      }
      if (area >= areas.length) return null;
      const row = { x: areas[area].x, y: areas[area].y + y, width: areas[area].width };
      y += lineHeight;
      return row;
    };
    for (const [index, line] of text.split("\n").entries()) {
      // "Label: value". A label in capitals marks what matters most.
      const label = index > 0 ? line.match(/^[^:]{1,24}:/)?.[0] ?? "" : "";
      const strong = index === 0 || Boolean(label) && label === label.toUpperCase();
      const labelWords = label.split(/\s+/).filter(Boolean).length;
      let row = nextRow();
      if (!row) return null;
      let x = 0;
      for (const [at, word] of line.split(/\s+/).filter(Boolean).entries()) {
        const wordWidth = context.measureText(word).width;
        if (x > 0 && x + wordWidth > row.width) {
          row = nextRow();
          if (!row) return null;
          x = size;
        }
        words.push({ word, x: row.x + x, y: row.y, color: strong ? "#ffd84a" : at < labelWords ? "#8fb8ff" : "#ffffff" });
        x += wordWidth + size * 0.28;
      }
    }
    return { words, size };
  }

  /** Fits the text in the largest type, beside and below the video if there is one. */
  function layOutPicture(context, text, withVideo) {
    const { width, height, margin } = DATA_PICTURE;
    if (!withVideo) {
      const areas = [{ x: margin, y: margin, width: width - 2 * margin, height: height - 2 * margin }];
      for (let size = 48; size > 8; size -= 2) {
        const layout = layOutText(context, text, areas, size);
        if (layout) return layout;
      }
      return { words: [], size: 8 };
    }
    const gap = 16;
    const pictures = VIDEO_WIDTHS.map((videoWidth) => {
      const video = { x: 0, y: 0, width: videoWidth, height: videoWidth * 9 / 16 };
      const beside = { x: videoWidth + gap, y: gap, width: width - videoWidth - 2 * gap, height: height - 2 * gap };
      // A narrow column would break every line, so that text goes below the video only.
      const besideFits = beside.width >= 280;
      const below = {
        x: gap,
        y: video.height + gap / 2,
        width: (besideFits ? videoWidth : width) - 2 * gap,
        height: height - video.height - gap,
      };
      return { video, areas: besideFits ? [beside, below] : [below] };
    });
    for (const { video, areas } of pictures) {
      for (let size = 32; size >= READABLE; size -= 2) {
        const layout = layOutText(context, text, areas, size);
        if (layout) return { ...layout, video };
      }
    }
    const { video, areas } = pictures.at(-1);
    for (let size = READABLE - 2; size > 8; size -= 2) {
      const layout = layOutText(context, text, areas, size);
      if (layout) return { ...layout, video };
    }
    return { words: [], size: 8, video };
  }

  function createDataPicture(title, withVideo) {
    const canvas = new OffscreenCanvas(DATA_PICTURE.width, DATA_PICTURE.height);
    const context = canvas.getContext("2d", { alpha: false });
    const fps = withVideo ? VIDEO_PICTURE_FPS : DATA_PICTURE_FPS;
    // Unlike a canvas's own stream, it keeps going while the tab is behind another window.
    const track = new MediaStreamTrackGenerator({ kind: "video" });
    track.contentHint = withVideo ? "detail" : "text";
    const writer = track.writable.getWriter();
    let text = `${title}\nStatus: Waiting for data`;
    let lost = false;
    let layout;
    let videoReader = null;
    let videoFrame = null;

    function drawText() {
      context.fillStyle = lost ? "#5b0f14" : "#0b0f17";
      context.fillRect(0, 0, DATA_PICTURE.width, DATA_PICTURE.height);
      const shown = lost ? `CONNECTION LOST\nStatus: The data below is old. Do not use it.\n${text}` : text;
      layout = layOutPicture(context, shown, withVideo && !lost);
      context.textBaseline = "top";
      context.font = dataFont(layout.size, true);
      for (const { word, x, y, color } of layout.words) {
        context.fillStyle = color;
        context.fillText(word, x, y);
      }
      drawVideo();
    }

    function drawVideo() {
      if (!layout.video) return;
      const { x, y, width, height } = layout.video;
      if (!videoFrame) {
        context.fillStyle = "#000000";
        context.fillRect(x, y, width, height);
        return;
      }
      const scale = Math.min(width / videoFrame.displayWidth, height / videoFrame.displayHeight);
      const w = videoFrame.displayWidth * scale;
      const h = videoFrame.displayHeight * scale;
      context.drawImage(videoFrame, x + (width - w) / 2, y + (height - h) / 2, w, h);
    }

    let sentAt = performance.now();
    function send() {
      const now = performance.now();
      drawVideo();
      // A hidden tab's timers run once a second, so make up for the frames in between.
      const count = Math.min(fps, Math.max(1, Math.round((now - sentAt) / 1000 * fps)));
      for (let index = 1; index <= count; index++) {
        const frame = new VideoFrame(canvas, { timestamp: Math.round((sentAt + (now - sentAt) * index / count) * 1000) });
        writer.write(frame).catch(() => frame.close());
      }
      sentAt = now;
    }
    const timer = setInterval(send, 1000 / fps);
    drawText();
    return {
      track,
      /** An observation is the source's complete state, so it replaces the last one. */
      show(content) {
        const next = (Array.isArray(content) ? content : []).flatMap((item) => item?.type === "text" ? [item.text] : []).join("\n");
        if (!next || next === text) return;
        text = next;
        drawText();
      },
      async showVideo(sourceTrack) {
        void videoReader?.cancel().catch(() => {});
        const reader = new MediaStreamTrackProcessor({ track: sourceTrack, maxBufferSize: 1 }).readable.getReader();
        videoReader = reader;
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) return;
            if (videoReader !== reader) return value.close();
            videoFrame?.close();
            videoFrame = value;
          }
        } catch (err) {
          console.warn("[MCP Channels] Could not read the source's video:", err);
        }
      },
      setLost(value) {
        if (lost === value) return;
        lost = value;
        drawText();
      },
      stop() {
        clearInterval(timer);
        void videoReader?.cancel().catch(() => {});
        videoReader = null;
        videoFrame?.close();
        videoFrame = null;
      },
    };
  }

  // =========================================================================
  // 7. MCP App Iframe Relay (SEP-1865 Iframes Rendered in ChatGPT)
  // =========================================================================

  function postToAppIframes(message, transfer) {
    for (const win of Array.from(appIframes)) {
      if (!win || win.closed) {
        appIframes.delete(win);
        continue;
      }
      try {
        if (transfer && transfer.length > 0) {
          win.postMessage(message, "*", transfer);
        } else {
          win.postMessage(message, "*");
        }
      } catch {
        appIframes.delete(win);
      }
    }
  }

  function attachIframe(win) {
    if (!win || win === window) return;
    appIframes.add(win);
    if (!state.sessionId) return;
    try {
      win.postMessage(
        {
          __mcpRealtime: true,
          type: "realtime/attached",
          connectionId: state.sessionId,
          sourceId: state.channelId,
          profile: "webrtc",
        },
        "*",
      );
      win.postMessage(
        {
          __mcpRealtime: true,
          type: "realtime/state",
          connectionId: state.sessionId,
          state: state.connectionState === "open" ? "open" : "closed",
        },
        "*",
      );
      if (state.sceneState) {
        win.postMessage(
          {
            __mcpRealtime: true,
            type: "realtime/app",
            connectionId: state.sessionId,
            payload: state.sceneState,
          },
          "*",
        );
      }
    } catch {
      appIframes.delete(win);
    }
  }

  function startIframeVideoPump() {
    if (iframeFrameTimer) return;
    iframeFrameTimer = setInterval(async () => {
      if (appIframes.size === 0 || iframeCapturing || !decoderVideoEl || !state.attached) return;
      if (decoderVideoEl.readyState < 2 || decoderVideoEl.videoWidth === 0) return;

      const liveTargets = Array.from(appIframes).filter((w) => w && !w.closed);
      if (liveTargets.length === 0) {
        appIframes.clear();
        return;
      }

      iframeCapturing = true;
      try {
        iframeFrameSeq += 1;
        for (const win of liveTargets) {
          const bitmap = await createImageBitmap(decoderVideoEl);
          try {
            win.postMessage(
              {
                __mcpRealtime: true,
                type: "realtime/video-frame",
                connectionId: state.sessionId,
                frame: bitmap,
                width: bitmap.width,
                height: bitmap.height,
                seq: iframeFrameSeq,
                timestamp: Date.now(),
              },
              "*",
              [bitmap],
            );
          } catch {
            bitmap.close();
            appIframes.delete(win);
          }
        }
      } catch {
        // Ignore transient decode errors
      } finally {
        iframeCapturing = false;
      }
    }, 66); // ~15 fps to sandboxed MCP App iframe
  }

  function stopIframeVideoPump() {
    if (iframeFrameTimer) {
      clearInterval(iframeFrameTimer);
      iframeFrameTimer = null;
    }
    iframeFrameSeq = 0;
    iframeCapturing = false;
  }

  // =========================================================================
  // 8. MCP WebRTC Channel Negotiation (Inside MAIN World)
  // =========================================================================

  function waitForIceGathering(pc, timeoutMs = 1500) {
    if (pc.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve) => {
      const cleanup = () => {
        clearTimeout(timer);
        pc.removeEventListener("icegatheringstatechange", onChange);
      };
      const onChange = () => {
        if (pc.iceGatheringState === "complete") {
          cleanup();
          resolve();
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, timeoutMs);
      pc.addEventListener("icegatheringstatechange", onChange);
    });
  }

  function preferVp8OnTransceiver(transceiver) {
    try {
      if (
        typeof RTCRtpReceiver === "undefined" ||
        typeof RTCRtpReceiver.getCapabilities !== "function" ||
        typeof transceiver.setCodecPreferences !== "function"
      ) {
        return;
      }
      const caps = RTCRtpReceiver.getCapabilities("video");
      if (!caps || !Array.isArray(caps.codecs) || caps.codecs.length === 0) return;
      const vp8 = caps.codecs.filter((c) => c.mimeType.toLowerCase() === "video/vp8");
      if (vp8.length === 0) return;
      const rest = caps.codecs.filter((c) => c.mimeType.toLowerCase() !== "video/vp8");
      transceiver.setCodecPreferences([...vp8, ...rest]);
    } catch {
      // Fall back to default browser codec order
    }
  }

  function bindMcpDataChannel(dc) {
    mcpDc = dc;
    state.dataChannelState = dc.readyState;

    dc.onopen = () => {
      state.dataChannelState = "open";
      while (mcpPendingQueue.length > 0 && dc.readyState === "open") {
        const next = mcpPendingQueue.shift();
        if (next) {
          dc.send(next);
          state.messagesOut += 1;
        }
      }
      emitStateNow();
    };

    dc.onclose = () => {
      state.dataChannelState = "closed";
      // A connection ends with its data channel. The peer itself may notice only seconds later.
      if (dc === mcpDc && state.connectionState === "open") state.connectionState = "closed";
      dataPicture?.setLost(true);
      emitStateSoon();
    };

    dc.onerror = () => {
      state.dataChannelState = dc.readyState;
      emitStateSoon();
    };

    dc.onmessage = (ev) => {
      try {
        state.messagesIn += 1;
        state.lastMessageAt = Date.now();
        const message = typeof ev.data === "string" ? JSON.parse(ev.data) : null;
        if (message?.kind === "observation") dataPicture?.show(message.content);
        if (message?.kind === "ended") {
          state.connectionState = "closed";
          dataPicture?.setLost(true);
        }
        if (message?.kind !== "app") return emitStateSoon();
        const { payload } = message;
        if (payload?.type === "voice:say") {
          hearSource(payload);
          return emitStateSoon();
        }
        if (payload && typeof payload === "object" && /:state$/.test(payload.type)) {
          state.sceneState = payload;
        }
        emitStateSoon();

        if (state.sessionId && appIframes.size > 0) {
          postToAppIframes({
            __mcpRealtime: true,
            type: "realtime/app",
            connectionId: state.sessionId,
            payload,
          });
        }
      } catch (err) {
        console.warn("[MCP Channels] Failed to parse DataChannel message:", err);
      }
    };
  }

  function sendMcpDataChannelPayload(payload) {
    const serialized = JSON.stringify({ kind: "app", payload });
    if (mcpDc && mcpDc.readyState === "open") {
      mcpDc.send(serialized);
      state.messagesOut += 1;
      emitStateSoon();
      return true;
    }
    if (mcpDc && mcpDc.readyState === "connecting") {
      mcpPendingQueue.push(serialized);
      return true;
    }
    return false;
  }

  async function teardownMcpPeer(restoreSenders = true) {
    const previousSessionId = state.sessionId;
    const previousServerUrl = state.serverUrl;

    state.attached = false;
    forgetSource();
    state.connectionState = "idle";
    state.error = null;
    state.sessionId = null;
    state.dataChannelState = "closed";
    state.sceneState = null;
    state.videoReady = false;
    state.videoWidth = 0;
    state.videoHeight = 0;
    mcpPendingQueue = [];

    stopIframeVideoPump();
    stopPopupPreviewPump();

    if (restoreSenders) {
      await restoreAllSenders();
    }

    if (previousSessionId && appIframes.size > 0) {
      postToAppIframes({
        __mcpRealtime: true,
        type: "realtime/state",
        connectionId: previousSessionId,
        state: "closed",
      });
    }

    if (mcpDc) {
      try {
        mcpDc.onopen = null;
        mcpDc.onmessage = null;
        mcpDc.onclose = null;
        mcpDc.onerror = null;
        mcpDc.close();
      } catch {
        // Ignore
      }
      mcpDc = null;
    }

    if (mcpPc) {
      try {
        mcpPc.ontrack = null;
        mcpPc.ondatachannel = null;
        mcpPc.onconnectionstatechange = null;
        mcpPc.close();
      } catch {
        // Ignore
      }
      mcpPc = null;
    }

    if (mcpRemoteVideoTrack) {
      try {
        mcpRemoteVideoTrack.stop();
      } catch {
        // Ignore
      }
      mcpRemoteVideoTrack = null;
    }
    mcpRemoteStream = null;
    dataPicture?.stop();
    dataPicture = null;

    cleanupDecoderVideo();
    emitStateNow();

    return { previousSessionId, previousServerUrl };
  }

  async function prepareWebRTCOffer({
    serverUrl,
    channelId,
    title = "Live data",
    video = true,
    data = !video,
    dataChannelLabel = "mcp-realtime",
    iceServers,
    iceGatherTimeoutMs = 1500,
  }) {
    await teardownMcpPeer(true);

    state.serverUrl = serverUrl ?? null;
    state.channelId = channelId ?? null;
    state.dataChannelLabel = dataChannelLabel;
    state.connectionState = "connecting";
    state.error = null;
    state.messagesIn = 0;
    state.messagesOut = 0;
    emitStateNow();

    const pc = new NativeRTCPeerConnection({
      iceServers:
        Array.isArray(iceServers) && iceServers.length > 0
          ? iceServers
          : [{ urls: "stun:stun.l.google.com:19302" }],
    });
    internalPcs.add(pc);
    mcpPc = pc;

    if (video) {
      const transceiver = pc.addTransceiver("video", { direction: "recvonly" });
      if (transceiver?.sender) internalSenders.add(transceiver.sender);
      preferVp8OnTransceiver(transceiver);
    }
    if (data) {
      dataPicture = createDataPicture(title, video);
      mcpRemoteVideoTrack = dataPicture.track;
      mcpRemoteStream = new MediaStream([dataPicture.track]);
      ensureDecoderVideo(mcpRemoteStream);
    }

    const dc = pc.createDataChannel(dataChannelLabel, { ordered: true });
    bindMcpDataChannel(dc);

    pc.ondatachannel = (ev) => {
      if (ev.channel && ev.channel !== mcpDc) {
        bindMcpDataChannel(ev.channel);
      }
    };

    pc.ontrack = (ev) => {
      const stream = (ev.streams && ev.streams[0]) || new MediaStream([ev.track]);
      const videoTrack =
        ev.track.kind === "video" ? ev.track : stream.getVideoTracks()[0] ?? null;

      if (!videoTrack) return;
      if (dataPicture) {
        // The picture with the data in it is what ChatGPT gets.
        void dataPicture.showVideo(videoTrack);
        return;
      }

      mcpRemoteStream = stream;
      mcpRemoteVideoTrack = videoTrack;
      ensureDecoderVideo(stream);
      bindHudVideoElement();
      startIframeVideoPump();
      if (popupPreviewEnabled) {
        startPopupPreviewPump();
      }

      if (state.attached) {
        void scanAndSyncAllSenders();
      } else {
        emitStateNow();
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc !== mcpPc) return;
      switch (pc.connectionState) {
        case "connected":
          state.connectionState = "open";
          state.error = null;
          dataPicture?.setLost(false);
          emitStateNow();
          if (state.sessionId) {
            postToAppIframes({
              __mcpRealtime: true,
              type: "realtime/state",
              connectionId: state.sessionId,
              state: "open",
            });
          }
          if (state.attached && isTrackLive(mcpRemoteVideoTrack)) {
            void scanAndSyncAllSenders();
          }
          break;
        case "failed":
          state.connectionState = "error";
          state.error = "WebRTC ICE/DTLS connection failed";
          dataPicture?.setLost(true);
          emitStateNow();
          if (state.sessionId) {
            postToAppIframes({
              __mcpRealtime: true,
              type: "realtime/state",
              connectionId: state.sessionId,
              state: "closed",
            });
          }
          break;
        case "disconnected":
        case "closed":
          if (state.connectionState !== "idle") {
            state.connectionState = "closed";
            dataPicture?.setLost(true);
            emitStateNow();
          }
          break;
        default:
          break;
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc, iceGatherTimeoutMs);

    const offerSdp = pc.localDescription?.sdp;
    if (!offerSdp) {
      await teardownMcpPeer(false);
      throw new Error("Failed to gather local WebRTC SDP offer.");
    }

    return {
      offerSdp,
      dataChannelLabel,
    };
  }

  async function applyWebRTCAnswer({ sessionId, channelId, answerSdp }) {
    if (!mcpPc) {
      throw new Error("No pending WebRTC PeerConnection to apply answerSdp.");
    }

    state.sessionId = sessionId;
    if (channelId) state.channelId = channelId;
    state.attached = true;

    await mcpPc.setRemoteDescription({
      type: "answer",
      sdp: answerSdp,
    });

    for (const win of appIframes) {
      attachIframe(win);
    }

    await scanAndSyncAllSenders();
    bindHudVideoElement();
    return getSnapshot();
  }

  // =========================================================================
  // 9. Message Listener (Bridge Requests + MCP App Iframe Signals)
  // =========================================================================

  window.addEventListener("message", async (event) => {
    const data = event.data;
    if (!data || typeof data !== "object") return;

    // A) Bridge requests from our ISOLATED-world content-bridge.js
    if (event.source === window && data.source === BRIDGE_SOURCE_CONTENT) {
      const { type, requestId, payload = {} } = data;

      const replyOk = (result) => postToBridge("RESPONSE", { ok: true, result }, requestId);
      const replyErr = (err) =>
        postToBridge(
          "RESPONSE",
          { ok: false, error: err instanceof Error ? err.message : String(err) },
          requestId,
        );

      try {
        switch (type) {
          case "GET_STATE":
            replyOk(getSnapshot());
            break;

          case "PREPARE_WEBRTC_OFFER": {
            const result = await prepareWebRTCOffer(payload);
            replyOk(result);
            break;
          }

          case "APPLY_WEBRTC_ANSWER": {
            const snapshot = await applyWebRTCAnswer(payload);
            replyOk(snapshot);
            break;
          }

          case "ABORT_WEBRTC":
          case "DISCONNECT_MCP": {
            const prev = await teardownMcpPeer(true);
            replyOk({ ...prev, state: getSnapshot() });
            break;
          }

          case "SEND_CHANNEL_COMMAND": {
            const sent = sendMcpDataChannelPayload(payload.command);
            replyOk({ sent });
            break;
          }

          case "RESYNC_SENDERS": {
            await scanAndSyncAllSenders();
            replyOk(getSnapshot());
            break;
          }

          case "ATTACH_PICTURE":
            replyOk(await attachPicture(Boolean(payload.sheet)));
            break;

          case "SET_ATTACH_WHILE_TYPING":
            attachWhileTyping = Boolean(payload.enabled);
            replyOk({ enabled: attachWhileTyping });
            break;

          case "SET_MAY_TYPE":
            allowedServer = payload.serverUrl || null;
            replyOk({ enabled: mayType() });
            break;

          case "ATTACH_HUD_VIDEO": {
            bindHudVideoElement();
            replyOk({ attached: Boolean(mcpRemoteStream && state.attached) });
            break;
          }

          case "SET_POPUP_PREVIEW": {
            popupPreviewEnabled = Boolean(payload.enabled);
            if (popupPreviewEnabled && state.attached && decoderVideoEl) {
              startPopupPreviewPump();
            } else {
              stopPopupPreviewPump();
            }
            replyOk({ enabled: popupPreviewEnabled });
            break;
          }

          default:
            replyErr(`Unknown page-hook command: ${String(type)}`);
        }
      } catch (err) {
        replyErr(err);
      }
      return;
    }

    // B) Optional MCP App iframe channel signals rendered inside ChatGPT
    if (event.source && event.source !== window) {
      if (data.__mcpRealtime === true && typeof data.type === "string") {
        if (data.type === "realtime/ready") {
          attachIframe(event.source);
          postToBridge("IFRAME_SIGNAL", {
            signal: "realtime/ready",
            channelId: data.channelId ?? null,
            params: data.params ?? null,
          });
        } else if (data.type === "realtime/app") {
          if (data.payload) {
            sendMcpDataChannelPayload(data.payload);
          }
        } else if (data.type === "realtime/request-open") {
          askingApps.add(event.source);
          // An app that shows the source itself needs no copy of it.
          if (data.relay !== false) attachIframe(event.source);
          postToBridge("IFRAME_SIGNAL", {
            signal: "realtime/request-open",
            channelId: data.channelId ?? null,
            serverUrl: data.serverUrl ?? null,
            params: data.params ?? null,
          });
        }
        return;
      }

      // A tool result that refers to a realtime source
      const meta = data._meta ?? data.params?._meta ?? data.result?._meta;
      const reference = meta?.["io.modelcontextprotocol/realtime"];
      if (typeof reference?.sourceId === "string") {
        attachIframe(event.source);
        postToBridge("IFRAME_SIGNAL", {
          signal: "tool-result",
          channelId: reference.sourceId,
          params: reference.params ?? null,
        });
      }
    }
  });

  // Periodic lightweight resync while attached (catches late-attached LiveKit senders)
  setInterval(() => {
    if (state.attached && isTrackLive(mcpRemoteVideoTrack)) {
      const summary = getHookSummary();
      if (summary.trackedPeerCount > 0 && summary.activeSwappedSenderCount === 0) {
        void scanAndSyncAllSenders();
      }
    }
  }, 2000);

  postToBridge("HOOK_READY", getSnapshot());
})();
