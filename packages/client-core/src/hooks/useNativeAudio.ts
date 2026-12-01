/**
 * useNativeAudio — bridges the Tauri native audio engine to the existing
 * WebSocket signaling flow.
 *
 * When running inside Tauri:
 *   - `list_audio_devices` replaces `navigator.mediaDevices.enumerateDevices`
 *   - On `webrtc_offer` from the Go SFU, we call `start_audio_engine` (Rust)
 *     instead of creating a browser `RTCPeerConnection`.
 *   - The Rust layer returns an answer SDP + ICE candidates, which we relay
 *     back over the existing WebSocket.
 *   - PTT state changes call `set_ptt` via IPC.
 *   - Level meter events from Rust are forwarded to the callback.
 *
 * When NOT running in Tauri the hook is a no-op: all audio continues to flow
 * through the browser RTCPeerConnection path in useIntercomSession.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import { isTauri, tauriInvoke, tauriListen } from "../lib/tauri";

// ── Public types ──────────────────────────────────────────────────────────────

export type NativeAudioDevice = {
  id: string;
  name: string;
  kind: "audioinput" | "audiooutput";
};

export type NativeAudioLevelEvent = {
  input_peak: number;
  output_peak: number;
};

export type NativeAudioEndpoint = {
  host: string;
  port: number;
  token: string;
  tokenHash: number;
  frameDurationMs: number;
  sampleRate: number;
  channels: number;
  /** KSHR wire protocol version the relay speaks (absent = 1). */
  protocolVersion?: number;
};

/** localStorage switch to force the WebRTC fallback in the desktop app. */
export const performanceModeStorageKey = "kesher_performance_mode";

/** localStorage key for the preferred device access mode (Windows). */
export const nativeAudioBackendStorageKey = "kesher_native_audio_backend";

/**
 * Device access for the performance engine. Windows: "auto" tries WASAPI
 * exclusive, then low-latency shared, then the system default path.
 * Other platforms always use the system path.
 */
export type NativeAudioBackend = "auto" | "exclusive" | "shared" | "system";

export type NativeStreamReport = {
  backend: string;
  device: string;
  periodMs: number | null;
};

/** What the performance engine actually opened. */
export type NativeEngineStartInfo = {
  input: NativeStreamReport;
  output: NativeStreamReport;
  frameMs: number;
  protocolVersion: number;
};

/** Emitted ~20x per second by the performance engine. Peaks are 0..1. */
export type NativePerformanceLevelEvent = {
  inputPeak: number;
  outputPeak: number;
  sources: Array<{ sourceId: number; peak: number }>;
};

export type NativeAudioHook = {
  /** True if running inside Tauri with the native audio engine available. */
  isNative: boolean;
  /**
   * List audio devices via CPAL (replaces `enumerateDevices` in native mode).
   * Returns an empty array when not in Tauri.
   */
  listDevices: () => Promise<NativeAudioDevice[]>;
  /**
   * Handle a `webrtc_offer` from the Go SFU.  In native mode, forwards to the
   * Rust engine and returns the answer SDP; in browser mode returns null so the
   * caller can fall back to RTCPeerConnection.
   */
  handleOffer: (params: {
    offerSdp: string;
    inputDeviceId?: string;
    outputDeviceId?: string;
    inputGain?: number;
    audioGateEnabled?: boolean;
    audioGateThresholdDb?: number;
  }) => Promise<{ answerSdp: string; iceCandidates: string[] } | null>;
  /** Open or close the send gate in the Rust engine. */
  setPtt: (active: boolean) => void;
  setInputGain: (gain: number) => void;
  setAudioGate: (enabled: boolean, thresholdDb: number) => void;
  setOutputGains: (gainsByUserId: Record<string, number>) => void;
  setOutputDevice: (outputDeviceId: string) => void;
  /** Tear down the native engine (call on disconnect). */
  stopEngine: () => Promise<void>;
  // ── Performance Mode (UDP) ────────────────────────────────────────────
  /**
   * Start the native UDP performance pipeline. Called after the server WS
   * sends a `native_audio_endpoint` message announcing it expects native
   * transport. No-op in browser mode.
   */
  startPerformanceEngine: (
    endpoint: NativeAudioEndpoint,
    devices?: { inputDeviceId?: string; outputDeviceId?: string },
    backend?: NativeAudioBackend,
  ) => Promise<NativeEngineStartInfo | null>;
  /** Silence suppression in the performance engine (always-on mode). */
  setPerformanceVad: (enabled: boolean) => void;
  /** Per-user volume in the performance engine, keyed by audioSourceId. */
  setPerformanceOutputGains: (gainsBySourceId: Record<string, number>) => void;
  /** Subscribes to level events; returns an unsubscribe function. */
  subscribePerformanceLevels: (
    onLevels: (event: NativePerformanceLevelEvent) => void,
  ) => () => void;
  /** Tear down the performance engine. */
  stopPerformanceEngine: () => Promise<void>;
  /** Mic gate for the performance pipeline (mirrors `setPtt` semantics). */
  setPerformanceMic: (active: boolean) => void;
  /**
   * Resolves to true when the desktop build ships the UDP performance engine
   * and it is not disabled via localStorage. The WebSocket must then connect
   * with `transport=native`.
   */
  probePerformanceMode: () => Promise<boolean>;
  /**
   * Measures mouth-to-ear latency through the server with a loopback click.
   * Needs an acoustic or cable path from output to input. Resolves to
   * milliseconds, or null when the click was not detected.
   */
  measurePerformanceLatency: () => Promise<number | null>;
};

// ── Hook ──────────────────────────────────────────────────────────────────────

/**
 * @param onLevelMeter  Optional callback for input/output level updates.
 */
export function useNativeAudio(
  onLevelMeter?: (event: NativeAudioLevelEvent) => void,
): NativeAudioHook {
  const isNative = isTauri();
  const unlistenRef = useRef<(() => void) | null>(null);

  // Subscribe to level meter events from Rust
  useEffect(() => {
    if (!isNative || !onLevelMeter) return;

    let cancelled = false;

    tauriListen<NativeAudioLevelEvent>("audio_level_meter", onLevelMeter)
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
        } else {
          unlistenRef.current = unlisten;
        }
      })
      .catch((err) => console.error("[native-audio] level events:", err));

    return () => {
      cancelled = true;
      unlistenRef.current?.();
      unlistenRef.current = null;
    };
  }, [isNative, onLevelMeter]);

  const listDevices = useCallback(async (): Promise<NativeAudioDevice[]> => {
    if (!isNative) return [];
    try {
      return await tauriInvoke<NativeAudioDevice[]>("list_audio_devices");
    } catch (err) {
      console.error("[native-audio] list_audio_devices failed:", err);
      return [];
    }
  }, [isNative]);

  const handleOffer = useCallback(
    async (params: {
      offerSdp: string;
      inputDeviceId?: string;
      outputDeviceId?: string;
      inputGain?: number;
      audioGateEnabled?: boolean;
      audioGateThresholdDb?: number;
    }): Promise<{ answerSdp: string; iceCandidates: string[] } | null> => {
      if (!isNative) return null;

      try {
        const result = await tauriInvoke<{
          answer_sdp: string;
          ice_candidates: string[];
        }>("start_audio_engine", {
          params: {
            offer_sdp: params.offerSdp,
            input_device_id: params.inputDeviceId ?? null,
            output_device_id: params.outputDeviceId ?? null,
            input_gain: params.inputGain ?? null,
            audio_gate_enabled: params.audioGateEnabled ?? null,
            audio_gate_threshold_db: params.audioGateThresholdDb ?? null,
          },
        });

        return {
          answerSdp: result.answer_sdp,
          iceCandidates: result.ice_candidates,
        };
      } catch (err) {
        console.error("[native-audio] start_audio_engine failed:", err);
        // Returning null causes the caller to fall back to browser WebRTC
        return null;
      }
    },
    [isNative],
  );

  const setPtt = useCallback(
    (active: boolean) => {
      if (!isNative) return;
      tauriInvoke("set_ptt", { active }).catch((err) =>
        console.error("[native-audio] set_ptt failed:", err),
      );
    },
    [isNative],
  );

  const setInputGain = useCallback(
    (gain: number) => {
      if (!isNative) return;
      tauriInvoke("set_input_gain", { gain }).catch((err) =>
        console.error("[native-audio] set_input_gain failed:", err),
      );
      tauriInvoke("set_native_input_gain", { gain }).catch(() => {});
    },
    [isNative],
  );

  const setAudioGate = useCallback(
    (enabled: boolean, thresholdDb: number) => {
      if (!isNative) return;
      tauriInvoke("set_audio_gate", {
        enabled,
        thresholdDb,
      }).catch((err) =>
        console.error("[native-audio] set_audio_gate failed:", err),
      );
      tauriInvoke("set_native_audio_gate", {
        enabled,
        thresholdDb,
      }).catch(() => {});
    },
    [isNative],
  );

  const setOutputGains = useCallback(
    (gainsByUserId: Record<string, number>) => {
      if (!isNative) return;
      tauriInvoke("set_output_gains", {
        gainsByUserId,
      }).catch((err) =>
        console.error("[native-audio] set_output_gains failed:", err),
      );
    },
    [isNative],
  );

  const setOutputDevice = useCallback(
    (outputDeviceId: string) => {
      if (!isNative) return;
      tauriInvoke("set_output_device", {
        outputDeviceId: outputDeviceId || null,
      }).catch((err) =>
        console.error("[native-audio] set_output_device failed:", err),
      );
    },
    [isNative],
  );

  const stopEngine = useCallback(async () => {
    if (!isNative) return;
    try {
      await tauriInvoke("stop_audio_engine");
    } catch (err) {
      console.error("[native-audio] stop_audio_engine failed:", err);
    }
  }, [isNative]);

  // ── Performance-Mode (UDP) bindings ────────────────────────────────────

  const startPerformanceEngine = useCallback(
    async (
      endpoint: NativeAudioEndpoint,
      devices?: { inputDeviceId?: string; outputDeviceId?: string },
      backend?: NativeAudioBackend,
    ): Promise<NativeEngineStartInfo | null> => {
      if (!isNative) return null;
      try {
        return await tauriInvoke<NativeEngineStartInfo>("start_native_audio", {
          params: {
            server_host: endpoint.host,
            server_port: endpoint.port,
            session_token: endpoint.token,
            token_hash: endpoint.tokenHash,
            input_device_id: devices?.inputDeviceId ?? null,
            output_device_id: devices?.outputDeviceId ?? null,
            protocol_version: endpoint.protocolVersion ?? 1,
            frame_duration_ms: endpoint.frameDurationMs || null,
            audio_backend: backend ?? "auto",
          },
        });
      } catch (err) {
        console.error("[native-audio] start_native_audio failed:", err);
        throw err;
      }
    },
    [isNative],
  );

  const stopPerformanceEngine = useCallback(async () => {
    if (!isNative) return;
    try {
      await tauriInvoke("stop_native_audio");
    } catch (err) {
      console.error("[native-audio] stop_native_audio failed:", err);
    }
  }, [isNative]);

  const setPerformanceMic = useCallback(
    (active: boolean) => {
      if (!isNative) return;
      tauriInvoke("set_native_mic", { active }).catch((err) =>
        console.error("[native-audio] set_native_mic failed:", err),
      );
    },
    [isNative],
  );

  const setPerformanceVad = useCallback(
    (enabled: boolean) => {
      if (!isNative) return;
      tauriInvoke("set_native_vad", { enabled }).catch((err) =>
        console.error("[native-audio] set_native_vad failed:", err),
      );
    },
    [isNative],
  );

  const setPerformanceOutputGains = useCallback(
    (gainsBySourceId: Record<string, number>) => {
      if (!isNative) return;
      tauriInvoke("set_native_output_gains", {
        gainsBySourceId,
      }).catch((err) =>
        console.error("[native-audio] set_native_output_gains failed:", err),
      );
    },
    [isNative],
  );

  const subscribePerformanceLevels = useCallback(
    (onLevels: (event: NativePerformanceLevelEvent) => void) => {
      if (!isNative) return () => {};
      let unlisten: (() => void) | null = null;
      let cancelled = false;
      void tauriListen<NativePerformanceLevelEvent>(
        "native_audio_level",
        onLevels,
      )
        .then((fn) => {
          if (cancelled) fn();
          else unlisten = fn;
        })
        .catch((err) => console.error("[native-audio] level events:", err));
      return () => {
        cancelled = true;
        unlisten?.();
      };
    },
    [isNative],
  );

  const performanceProbeRef = useRef<Promise<boolean> | null>(null);
  const probePerformanceMode = useCallback((): Promise<boolean> => {
    if (!isNative) return Promise.resolve(false);
    try {
      if (localStorage.getItem(performanceModeStorageKey) === "off") {
        return Promise.resolve(false);
      }
    } catch {
      /* ignore */
    }
    if (!performanceProbeRef.current) {
      performanceProbeRef.current = tauriInvoke<{ protocolVersion: number }>(
        "native_audio_info",
      )
        .then((info) => (info?.protocolVersion ?? 0) >= 2)
        .catch(() => false);
    }
    return performanceProbeRef.current;
  }, [isNative]);

  const measurePerformanceLatency = useCallback(async (): Promise<
    number | null
  > => {
    if (!isNative) return null;
    try {
      return await tauriInvoke<number | null>("native_latency_test");
    } catch (err) {
      console.error("[native-audio] native_latency_test failed:", err);
      return null;
    }
  }, [isNative]);

  // One stable object: effects depend on it, and a new object per render
  // re-ran them on every level event (meter reset to -inf, "Too loud" stuck).
  return useMemo(
    () => ({
      isNative,
      probePerformanceMode,
      measurePerformanceLatency,
      listDevices,
      handleOffer,
      setPtt,
      setInputGain,
      setAudioGate,
      setOutputGains,
      setOutputDevice,
      stopEngine,
      startPerformanceEngine,
      stopPerformanceEngine,
      setPerformanceMic,
      setPerformanceOutputGains,
      setPerformanceVad,
      subscribePerformanceLevels,
    }),
    [
      isNative,
      probePerformanceMode,
      measurePerformanceLatency,
      listDevices,
      handleOffer,
      setPtt,
      setInputGain,
      setAudioGate,
      setOutputGains,
      setOutputDevice,
      stopEngine,
      startPerformanceEngine,
      stopPerformanceEngine,
      setPerformanceMic,
      setPerformanceOutputGains,
      setPerformanceVad,
      subscribePerformanceLevels,
    ],
  );
}
