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
    dataChannelLabel: "mcp-control",
    dataChannelState: "closed",
    meta: null,
    sceneState: null,
    videoReady: false,
    videoWidth: 0,
    videoHeight: 0,
    messagesIn: 0,
    messagesOut: 0,
    lastMessageAt: null,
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

    const restoreTrack = isTrackLive(record.originalTrack)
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

      // App explicitly muting/stopping its video sender
      if (newTrack === null && record) {
        record.pausedByApp = true;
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
          sessionId: state.sessionId,
          channelId: state.channelId,
          transport: "webrtc",
          meta: state.meta ?? undefined,
        },
        "*",
      );
      win.postMessage(
        {
          __mcpRealtime: true,
          type: "realtime/state",
          sessionId: state.sessionId,
          state: state.connectionState,
          stats: {
            messagesIn: state.messagesIn,
            messagesOut: state.messagesOut,
            videoFramesTransferred: iframeFrameSeq,
            lastMessageAt: state.lastMessageAt ?? undefined,
          },
          error: state.error ?? undefined,
        },
        "*",
      );
      if (state.sceneState) {
        win.postMessage(
          {
            __mcpRealtime: true,
            type: "realtime/data",
            sessionId: state.sessionId,
            payload: state.sceneState,
            sender: "server",
            timestamp: Date.now(),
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
                sessionId: state.sessionId,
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
      emitStateSoon();
    };

    dc.onerror = () => {
      state.dataChannelState = dc.readyState;
      emitStateSoon();
    };

    dc.onmessage = (ev) => {
      try {
        const parsed = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data;
        const now = Date.now();
        state.messagesIn += 1;
        state.lastMessageAt = now;
        if (parsed && typeof parsed === "object" && parsed.type === "scene:state") {
          state.sceneState = parsed;
        }
        emitStateSoon();

        if (state.sessionId && appIframes.size > 0) {
          postToAppIframes({
            __mcpRealtime: true,
            type: "realtime/data",
            sessionId: state.sessionId,
            payload: parsed,
            sender: "server",
            timestamp: now,
          });
        }
      } catch (err) {
        console.warn("[MCP Channels] Failed to parse DataChannel message:", err);
      }
    };
  }

  function sendMcpDataChannelPayload(payload) {
    const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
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
        sessionId: previousSessionId,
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

    cleanupDecoderVideo();
    emitStateNow();

    return { previousSessionId, previousServerUrl };
  }

  async function prepareWebRTCOffer({
    serverUrl,
    channelId,
    dataChannelLabel = "mcp-control",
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

    const transceiver = pc.addTransceiver("video", { direction: "recvonly" });
    if (transceiver?.sender) internalSenders.add(transceiver.sender);
    preferVp8OnTransceiver(transceiver);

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
          emitStateNow();
          if (state.sessionId) {
            postToAppIframes({
              __mcpRealtime: true,
              type: "realtime/state",
              sessionId: state.sessionId,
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
          emitStateNow();
          if (state.sessionId) {
            postToAppIframes({
              __mcpRealtime: true,
              type: "realtime/state",
              sessionId: state.sessionId,
              state: "error",
              error: state.error,
            });
          }
          break;
        case "disconnected":
        case "closed":
          if (state.connectionState !== "idle") {
            state.connectionState = "closed";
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

  async function applyWebRTCAnswer({ sessionId, channelId, answerSdp, meta }) {
    if (!mcpPc) {
      throw new Error("No pending WebRTC PeerConnection to apply answerSdp.");
    }

    state.sessionId = sessionId;
    if (channelId) state.channelId = channelId;
    state.meta = meta ?? null;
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
            channelId: data.channelId ?? "security-cam-feed",
            params: data.params ?? null,
          });
        } else if (data.type === "realtime/send") {
          if (data.payload) {
            sendMcpDataChannelPayload(data.payload);
          }
        } else if (data.type === "realtime/request-open") {
          attachIframe(event.source);
          postToBridge("IFRAME_SIGNAL", {
            signal: "realtime/request-open",
            channelId: data.channelId ?? "security-cam-feed",
            serverUrl: data.serverUrl ?? null,
            params: data.params ?? null,
          });
        }
        return;
      }

      // Detect connect_camera_feed structured tool results / widget postMessages
      const structured =
        data.structuredContent ??
        data.params?.structuredContent ??
        data.result?.structuredContent ??
        null;
      const toolName = data.toolName ?? data.name ?? data.params?.name ?? null;

      if (
        toolName === "connect_camera_feed" ||
        (structured && structured.channelId === "security-cam-feed")
      ) {
        attachIframe(event.source);
        postToBridge("IFRAME_SIGNAL", {
          signal: "connect_camera_feed",
          channelId: structured?.channelId ?? "security-cam-feed",
          params: structured?.params ?? (data.params?.arguments ?? null),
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
