import React, { useEffect, useRef, useState } from 'react';
import {
  encodeLayerWithDebug,
  layerSizes,
} from '../../shared/binaryFormat.js';
import {
  DEVICE_ID_RANGES,
  EVENT_CODEBOOK,
  lookupAck,
} from '../../shared/codebook.js';
import type {
  AckFrame,
  AccuracyBand,
  BatteryLevel,
  EncodedLayerArtifact,
  EventCode,
  LayerNumber,
  TelemetryMessageInput,
} from '../../shared/types.js';
import {
  DEFAULT_FLOOD_CONFIG,
  createFloodMonitorState,
  evaluateFloodReading,
  stepWaterLevel,
  type FloodMonitorState,
  type FloodReadingDecision,
} from '../protocol/floodTrigger.js';
import { ValueFirstPriorityQueue, type QueuedMessage } from '../protocol/priorityQueue.js';
import { WindowStreamStepper } from '../protocol/windowGate.js';
import { BitInspector } from './BitInspector.js';
import { DemoScriptBar } from './DemoScriptBar.js';

interface SenderViewProps {
  connected: boolean;
  paired: boolean;
  room: string;
  highestCounters?: Record<number, number>;
  sendBinary: (bytes: Uint8Array) => boolean;
  sendControl: (payload: Record<string, unknown>) => boolean;
  ackFeed: { seq: number; ack: AckFrame }[];
  ackHistory: AckFrame[];
  onWindowStateChange?: (open: boolean, remainingMs: number) => void;
}

const MONSOON_SCRIPT_RAIN = [15, 25, 45, 65, 85, 95, 95, 80, 50, 20, 10, 5, 5, 5];

export const SenderView: React.FC<SenderViewProps> = ({
  connected,
  paired,
  highestCounters,
  sendBinary,
  sendControl,
  ackFeed,
  ackHistory,
  onWindowStateChange,
}) => {
  const [mode, setMode] = useState<'flood' | 'sos'>('flood');
  const [floodDeviceId, setFloodDeviceId] = useState<number>(DEVICE_ID_RANGES.water.demoDefault);
  const [sosDeviceId, setSosDeviceId] = useState<number>(DEVICE_ID_RANGES.sos.demoDefault);

  // Flood simulator state
  const [rainIntensity, setRainIntensity] = useState<number>(10);
  const [heartbeatEnabled, setHeartbeatEnabled] = useState<boolean>(true);
  const [monsoonRunning, setMonsoonRunning] = useState<boolean>(false);
  const [batteryPercent, setBatteryPercent] = useState<number>(86);
  const [lowBatteryMode, setLowBatteryMode] = useState<boolean>(false);

  const floodStateRef = useRef<FloodMonitorState>(createFloodMonitorState(42));
  const waterCmRef = useRef<number>(42);
  const simMinuteRef = useRef<number>(1);
  const monsoonIdxRef = useRef<number>(0);

  const [latestFloodDecision, setLatestFloodDecision] = useState<FloodReadingDecision>(() => {
    const initial = evaluateFloodReading(floodStateRef.current, 42, 1);
    floodStateRef.current = initial.nextState;
    return initial.decision;
  });

  // SOS simulator state
  const [sosLat, setSosLat] = useState<number>(12.9716);
  const [sosLon, setSosLon] = useState<number>(77.5946);
  const [sosAgeMin, setSosAgeMin] = useState<number>(8);
  const [sosAccuracy, setSosAccuracy] = useState<AccuracyBand>(1);
  const [sosMoving, setSosMoving] = useState<boolean>(false);
  const [sosPeople, setSosPeople] = useState<number>(1);
  const [sosBattery, setSosBattery] = useState<BatteryLevel>(1);

  // Queue, counter, window gate, and link speed
  const queueRef = useRef(new ValueFirstPriorityQueue());
  const stepperRef = useRef(new WindowStreamStepper());
  const counterRef = useRef<number>(1);
  const processedAckSeqRef = useRef<number>(0);
  const previousSentFrameRef = useRef<Uint8Array | null>(null);
  const inspectorRef = useRef<HTMLDivElement | null>(null);

  const [queueSnapshot, setQueueSnapshot] = useState<QueuedMessage[]>([]);
  const [windowDurationSec, setWindowDurationSec] = useState<number>(3.0);
  const [linkSpeedBps, setLinkSpeedBps] = useState<number>(40);
  const [autoRandomWindows, setAutoRandomWindows] = useState<boolean>(true);
  const [windowOpen, setWindowOpen] = useState<boolean>(false);
  const [windowRemainingMs, setWindowRemainingMs] = useState<number>(0);
  const [missedWindowsLeft, setMissedWindowsLeft] = useState<number>(0);
  const [corruptNextLayer, setCorruptNextLayer] = useState<boolean>(false);

  const corruptFlagRef = useRef<boolean>(false);
  corruptFlagRef.current = corruptNextLayer;
  const missedWindowsRef = useRef<number>(0);
  missedWindowsRef.current = missedWindowsLeft;
  const windowOpenRef = useRef<boolean>(false);
  const activeWindowIdRef = useRef<string | null>(null);
  const windowEndAtRef = useRef<number>(0);

  const [latestMessage, setLatestMessage] = useState<TelemetryMessageInput | null>(null);
  const [latestArtifacts, setLatestArtifacts] = useState<
    Partial<Record<LayerNumber, EncodedLayerArtifact>>
  >({});
  const [txEvents, setTxEvents] = useState<string[]>([]);

  const pushTxEvent = (text: string) => {
    const time = new Date().toLocaleTimeString();
    setTxEvents((prev) => [`[${time}] ${text}`, ...prev].slice(0, 30));
  };

  const refreshQueueSnapshot = () => {
    setQueueSnapshot(queueRef.current.getSnapshot());
  };

  // Keep sender counter strictly above any prior session counter on the backend
  // so refreshing the Sender browser never triggers false replay rejections.
  useEffect(() => {
    if (!highestCounters) return;
    const maxSeen = Math.max(0, ...Object.values(highestCounters));
    if (counterRef.current <= maxSeen) {
      counterRef.current = maxSeen + 1;
    }
  }, [highestCounters]);

  // Register device IDs on the server whenever connected or edited
  useEffect(() => {
    if (!connected) return;
    sendControl({ type: 'register_device', deviceId: floodDeviceId });
    sendControl({ type: 'register_device', deviceId: sosDeviceId });
  }, [connected, floodDeviceId, sosDeviceId, sendControl]);

  // Apply every incoming binary ACK in exact sequence -> update priority queue
  useEffect(() => {
    if (ackFeed.length === 0) return;
    let changed = false;
    for (const item of ackFeed) {
      if (item.seq <= processedAckSeqRef.current) continue;
      processedAckSeqRef.current = item.seq;
      changed = true;
      const ack = item.ack;
      const ackDef = lookupAck(ack.ackCode);
      if (ack.ackCode === 1 || ack.ackCode === 2 || ack.ackCode === 3) {
        queueRef.current.acknowledgeLayer(
          ack.deviceId,
          ack.counter,
          ack.layerNumber as LayerNumber
        );
        pushTxEvent(
          `ACK ${ack.ackCode} (${ackDef?.label ?? ''}) for device ${ack.deviceId} #${ack.counter}`
        );
      } else if (ack.ackCode === 6) {
        queueRef.current.acknowledgeLayer(
          ack.deviceId,
          ack.counter,
          ack.layerNumber as LayerNumber
        );
        pushTxEvent(
          `ACK 6 (Duplicate/replay ignored) for device ${ack.deviceId} #${ack.counter} L${ack.layerNumber}`
        );
      } else if (ack.ackCode === 4 || ack.ackCode === 5) {
        if (ack.layerNumber >= 1 && ack.layerNumber <= 3) {
          queueRef.current.requestResendLayer(
            ack.deviceId,
            ack.counter,
            ack.layerNumber as LayerNumber
          );
        }
        pushTxEvent(
          `ACK ${ack.ackCode} (${ackDef?.label ?? ''}) — queued L${ack.layerNumber} #${ack.counter} for retry`
        );
      }
    }
    if (changed) {
      refreshQueueSnapshot();
    }
  }, [ackFeed]);

  const enqueueMessage = (msg: TelemetryMessageInput, overrideLowBattery?: boolean) => {
    const useLowBat = overrideLowBattery ?? lowBatteryMode;
    const res = queueRef.current.enqueue(msg, { lowBatteryMode: useLowBat });
    setLatestMessage(msg);
    const reqLayers = res.item?.requiredLayers ?? [1];
    const arts: Partial<Record<LayerNumber, EncodedLayerArtifact>> = {};
    for (const l of reqLayers) {
      arts[l] = encodeLayerWithDebug(msg, l);
    }
    setLatestArtifacts(arts);

    if (res.skippedHeartbeat) {
      pushTxEvent(
        `Heartbeat (10) held off because unsent emergency for device ${msg.deviceId} is already queued`
      );
    } else if (res.replacedPrevious) {
      pushTxEvent(
        `Queued ${EVENT_CODEBOOK[msg.eventCode].label} (#${msg.counter}) — replaced older unsent message of same situation`
      );
    } else {
      pushTxEvent(
        `Queued ${EVENT_CODEBOOK[msg.eventCode].label} (#${msg.counter}, priority ${EVENT_CODEBOOK[msg.eventCode].priority})`
      );
    }
    refreshQueueSnapshot();
  };

  // Automatic Flood Gauge reading loop (every 2.2 seconds when heartbeat is active)
  useEffect(() => {
    if (mode !== 'flood' || !heartbeatEnabled) return;

    const timer = window.setInterval(() => {
      let currentRain = rainIntensity;
      if (monsoonRunning) {
        currentRain =
          MONSOON_SCRIPT_RAIN[
            Math.min(monsoonIdxRef.current, MONSOON_SCRIPT_RAIN.length - 1)
          ];
        setRainIntensity(currentRain);
        monsoonIdxRef.current += 1;
        if (monsoonIdxRef.current >= MONSOON_SCRIPT_RAIN.length) {
          setMonsoonRunning(false);
          monsoonIdxRef.current = 0;
        }
      }

      const nextCm = stepWaterLevel(
        waterCmRef.current,
        currentRain,
        floodStateRef.current.baselineSamples[0] ?? 42
      );
      waterCmRef.current = nextCm;
      simMinuteRef.current += 2;

      const evaluated = evaluateFloodReading(
        floodStateRef.current,
        nextCm,
        simMinuteRef.current,
        DEFAULT_FLOOD_CONFIG
      );
      floodStateRef.current = evaluated.nextState;
      setLatestFloodDecision(evaluated.decision);

      const counter = counterRef.current++;
      const msg: TelemetryMessageInput = {
        deviceId: floodDeviceId,
        scenario: 0,
        counter,
        replacesEarlier: false,
        eventCode: evaluated.decision.eventCode,
        band: evaluated.decision.band,
        value: evaluated.decision.waterLevelCm,
        ratePer10Min: evaluated.decision.ratePer10Min,
        batteryPercent,
        confirmed: evaluated.decision.confirmed,
        minutesSinceStart: simMinuteRef.current,
      };
      enqueueMessage(msg);
    }, 2200);

    return () => window.clearInterval(timer);
  }, [mode, heartbeatEnabled, rainIntensity, monsoonRunning, floodDeviceId, batteryPercent, lowBatteryMode]);

  // Open transmission window helper (enforces missed-window injection & 40 B/s streaming)
  const triggerOpenWindow = (durationSecOverride?: number) => {
    if (windowOpenRef.current) return;

    if (missedWindowsRef.current > 0) {
      setMissedWindowsLeft((n) => Math.max(0, n - 1));
      pushTxEvent(
        `Window opportunity missed (simulated link blackout, ${missedWindowsRef.current - 1} remaining) — queue keeps holding highest-priority state`
      );
      return;
    }

    const durMs = Math.round((durationSecOverride ?? windowDurationSec) * 1000);
    const winId = `w-${Date.now().toString(36)}`;
    activeWindowIdRef.current = winId;
    windowEndAtRef.current = Date.now() + durMs;
    windowOpenRef.current = true;
    setWindowOpen(true);
    setWindowRemainingMs(durMs);
    onWindowStateChange?.(true, durMs);

    stepperRef.current.resetForNewWindow();
    sendControl({ type: 'window_open', windowId: winId });
    pushTxEvent(`Window ${winId} OPEN for ${(durMs / 1000).toFixed(1)} s @ ${linkSpeedBps} B/s`);
  };

  // Byte streamer tick while window is open (every 50 ms)
  useEffect(() => {
    const tickMs = 50;
    const timer = window.setInterval(() => {
      if (!windowOpenRef.current) return;

      const now = Date.now();
      const remaining = windowEndAtRef.current - now;
      if (remaining <= 0) {
        const closeInfo = stepperRef.current.closeWindow(queueRef.current);
        windowOpenRef.current = false;
        setWindowOpen(false);
        setWindowRemainingMs(0);
        onWindowStateChange?.(false, 0);

        if (closeInfo.cutMidLayer) {
          pushTxEvent(
            `Window closed MID-LAYER! Layer ${closeInfo.cutMidLayer.layer} cut at ${closeInfo.cutMidLayer.bytesSent}/${closeInfo.cutMidLayer.totalBytes} B -> receiver discards fragment, sender retries next window`
          );
        } else {
          pushTxEvent(
            `Window ${activeWindowIdRef.current ?? ''} closed (${closeInfo.requeuedCount} unacked layers kept queued)`
          );
        }

        if (activeWindowIdRef.current) {
          sendControl({ type: 'window_close', windowId: activeWindowIdRef.current });
          activeWindowIdRef.current = null;
        }
        refreshQueueSnapshot();
        return;
      }

      setWindowRemainingMs(remaining);
      onWindowStateChange?.(true, remaining);

      stepperRef.current.step(tickMs, linkSpeedBps, queueRef.current, {
        corruptNextLayer: corruptFlagRef.current,
        onConsumeCorruptFlag: () => setCorruptNextLayer(false),
        onSendChunk: (chunk) => {
          sendBinary(chunk);
        },
        onLayerStarted: (artifact, devId, counter, _code, corrupted) => {
          if (!corrupted && artifact.layer === 1) {
            previousSentFrameRef.current = artifact.bytes.slice();
          }
          if (corrupted) {
            pushTxEvent(
              `INJECTED CORRUPTION: flipped 1 bit in L${artifact.layer} #${counter} (device ${devId})`
            );
          }
        },
        onLayerFinished: (devId, counter, layer, byteLen) => {
          pushTxEvent(
            `Sent complete L${layer} #${counter} (${byteLen} B) for device ${devId} — waiting for ACK`
          );
          refreshQueueSnapshot();
        },
      });
    }, tickMs);

    return () => window.clearInterval(timer);
  }, [linkSpeedBps, sendBinary, sendControl]);

  // Random unpredictable window openings when autoRandomWindows is enabled
  useEffect(() => {
    if (!autoRandomWindows) return;
    let cancelled = false;
    let timerId: number;

    const scheduleNext = () => {
      const delay = 1600 + Math.floor(Math.random() * 1800);
      timerId = window.setTimeout(() => {
        if (cancelled) return;
        if (!windowOpenRef.current) {
          triggerOpenWindow();
        }
        scheduleNext();
      }, delay);
    };
    scheduleNext();

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
    };
  }, [autoRandomWindows, windowDurationSec, linkSpeedBps]);

  const handleManualSos = (code: EventCode) => {
    setMode('sos');
    if (connected) {
      sendControl({ type: 'register_device', deviceId: sosDeviceId });
    }
    const counter = counterRef.current++;
    const msg: TelemetryMessageInput = {
      deviceId: sosDeviceId,
      scenario: 2,
      counter,
      replacesEarlier: code === 34,
      eventCode: code,
      latitude: sosLat,
      longitude: sosLon,
      locationAgeMinutes: sosAgeMin,
      accuracyBand: sosAccuracy,
      moving: sosMoving,
      batteryLevel: sosBattery,
      peopleCount: sosPeople,
    };
    enqueueMessage(msg);
  };

  // Failure injections
  const injectSensorSpike = () => {
    setMode('flood');
    const spikeLevel = waterCmRef.current + 115;
    simMinuteRef.current += 1;
    const res = evaluateFloodReading(
      floodStateRef.current,
      spikeLevel,
      simMinuteRef.current,
      DEFAULT_FLOOD_CONFIG
    );
    floodStateRef.current = res.nextState;
    setLatestFloodDecision(res.decision);

    const counter = counterRef.current++;
    enqueueMessage({
      deviceId: floodDeviceId,
      scenario: 0,
      counter,
      replacesEarlier: false,
      eventCode: res.decision.eventCode, // 90
      band: res.decision.band,
      value: res.decision.waterLevelCm,
      ratePer10Min: 0,
      batteryPercent,
      confirmed: false,
      minutesSinceStart: simMinuteRef.current,
    });
  };

  const injectReplayOldMessage = () => {
    if (!previousSentFrameRef.current) {
      pushTxEvent('No earlier frame captured yet to replay — wait for one layer to transmit first');
      return;
    }
    const replayBytes = previousSentFrameRef.current;
    stepperRef.current.enqueueRawReplay(replayBytes);
    if (!windowOpenRef.current) {
      triggerOpenWindow(1.0);
    }
    pushTxEvent(
      `INJECTED REPLAY: queued earlier ${replayBytes.byteLength}-byte Layer 1 frame at clean boundary (receiver should reply ACK 6)`
    );
  };

  const injectAccidentalSosThenCancel = () => {
    setMode('sos');
    const c1 = counterRef.current++;
    enqueueMessage({
      deviceId: sosDeviceId,
      scenario: 2,
      counter: c1,
      replacesEarlier: false,
      eventCode: 30,
      latitude: sosLat,
      longitude: sosLon,
      locationAgeMinutes: sosAgeMin,
      accuracyBand: sosAccuracy,
      moving: sosMoving,
      batteryLevel: sosBattery,
      peopleCount: sosPeople,
    });
    window.setTimeout(() => {
      const c2 = counterRef.current++;
      enqueueMessage({
        deviceId: sosDeviceId,
        scenario: 2,
        counter: c2,
        replacesEarlier: true,
        eventCode: 34,
        latitude: sosLat,
        longitude: sosLon,
        locationAgeMinutes: sosAgeMin,
        accuracyBand: sosAccuracy,
        moving: sosMoving,
        batteryLevel: sosBattery,
        peopleCount: sosPeople,
      });
    }, 250);
  };

  const injectLowBattery = () => {
    const nextLow = !lowBatteryMode;
    setLowBatteryMode(nextLow);
    setBatteryPercent(nextLow ? 14 : 86);
    if (nextLow) {
      const counter = counterRef.current++;
      enqueueMessage(
        {
          deviceId: mode === 'sos' ? sosDeviceId : floodDeviceId,
          scenario: mode === 'sos' ? 2 : 0,
          counter,
          replacesEarlier: false,
          eventCode: 91,
          band: 0,
          value: waterCmRef.current,
          ratePer10Min: 0,
          batteryPercent: 14,
          confirmed: true,
          minutesSinceStart: simMinuteRef.current,
          latitude: sosLat,
          longitude: sosLon,
          locationAgeMinutes: sosAgeMin,
          accuracyBand: sosAccuracy,
          moving: sosMoving,
          batteryLevel: 1,
          peopleCount: sosPeople,
        },
        true
      );
    }
  };

  const sizes = layerSizes(mode === 'sos' ? 2 : 0);

  return (
    <div>
      <DemoScriptBar
        onStepHeartbeat={() => {
          setMode('flood');
          setRainIntensity(10);
          setMonsoonRunning(false);
          setHeartbeatEnabled(true);
          setWindowDurationSec(3.0);
          setAutoRandomWindows(true);
        }}
        onStepMonsoon={() => {
          setMode('flood');
          setHeartbeatEnabled(true);
          setWindowDurationSec(2.0);
          setAutoRandomWindows(true);
          monsoonIdxRef.current = 1;
          setMonsoonRunning(true);
        }}
        onStepShortWindow={() => {
          setWindowDurationSec(0.4);
          setAutoRandomWindows(false);
          if (windowOpenRef.current) {
            windowEndAtRef.current = Math.min(windowEndAtRef.current, Date.now() + 200);
          } else {
            triggerOpenWindow(0.4);
          }
        }}
        onStepShowBits={() => {
          inspectorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }}
        onStepStopHeartbeat={() => {
          setMode('flood');
          setMonsoonRunning(false);
          setHeartbeatEnabled(false);
          pushTxEvent('Heartbeat stopped — watch Receiver mark gauge SILENT after timeout');
        }}
        onStepSosLost={() => {
          setMode('sos');
          setWindowDurationSec(3.0);
          handleManualSos(30);
          if (!windowOpenRef.current) {
            window.setTimeout(() => triggerOpenWindow(3.0), 100);
          }
        }}
        onStepSosCancel={() => {
          setMode('sos');
          handleManualSos(34);
          if (!windowOpenRef.current) {
            window.setTimeout(() => triggerOpenWindow(3.0), 100);
          }
        }}
      />

      {/* Window Gate Status & Controls */}
      <div className={`window-banner ${windowOpen ? 'open' : 'closed'}`}>
        <div>
          <strong style={{ fontSize: '1rem' }}>
            {windowOpen
              ? `WINDOW OPEN (${(windowRemainingMs / 1000).toFixed(1)} s left)`
              : missedWindowsLeft > 0
                ? `LINK BLACKOUT (${missedWindowsLeft} missed windows left)`
                : 'WINDOW CLOSED (queuing by value)'}
          </strong>
          <div className="muted">
            Simulated link: {linkSpeedBps} B/s • Window length: {windowDurationSec.toFixed(1)} s (
            {Math.floor(windowDurationSec * linkSpeedBps)} B capacity) •{' '}
            {connected ? (paired ? 'Paired with Receiver' : 'Connected (waiting for Receiver)') : 'Disconnected'}
          </div>
        </div>

        <div className="flex-wrap">
          <button
            className="btn btn-success btn-sm"
            onClick={() => triggerOpenWindow()}
            disabled={windowOpen}
          >
            Open Window Now ({windowDurationSec.toFixed(1)} s)
          </button>
          <button
            className={`btn btn-sm ${autoRandomWindows ? 'btn-primary' : ''}`}
            onClick={() => setAutoRandomWindows((v) => !v)}
          >
            Random Windows: {autoRandomWindows ? 'ON' : 'OFF'}
          </button>
        </div>
      </div>

      {/* Window & Link Controls */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Sender Window Gate &amp; Mode</h3>
          <div className="flex-wrap">
            <button
              className={`btn btn-sm ${mode === 'flood' ? 'btn-primary' : ''}`}
              onClick={() => setMode('flood')}
            >
              Flood Mode (Automatic)
            </button>
            <button
              className={`btn btn-sm ${mode === 'sos' ? 'btn-danger' : ''}`}
              onClick={() => setMode('sos')}
            >
              SOS Mode (Manual)
            </button>
          </div>
        </div>

        <div className="grid-2">
          <div>
            <label className="muted">
              Window Duration: <strong>{windowDurationSec.toFixed(1)} s</strong> (
              {Math.floor(windowDurationSec * linkSpeedBps)} B max)
            </label>
            <input
              type="range"
              min={0.3}
              max={5.0}
              step={0.1}
              value={windowDurationSec}
              onChange={(e) => setWindowDurationSec(Number(e.target.value))}
              style={{ width: '100%' }}
            />
            <div className="flex-wrap" style={{ marginTop: 4 }}>
              <button className="btn btn-sm" onClick={() => setWindowDurationSec(3.0)}>
                3.0 s (All 3 layers)
              </button>
              <button className="btn btn-sm" onClick={() => setWindowDurationSec(0.4)}>
                0.4 s (Layer 1 only!)
              </button>
              <button className="btn btn-sm" onClick={() => setWindowDurationSec(0.3)}>
                0.3 s (Tight L1)
              </button>
            </div>
          </div>

          <div>
            <label className="muted">
              Simulated Link Speed: <strong>{linkSpeedBps} bytes/sec</strong> (L1={sizes.layer1}B,
              Full={sizes.fullMessageTotal}B)
            </label>
            <input
              type="range"
              min={20}
              max={120}
              step={5}
              value={linkSpeedBps}
              onChange={(e) => setLinkSpeedBps(Number(e.target.value))}
              style={{ width: '100%' }}
            />
            <div className="muted" style={{ marginTop: 4 }}>
              At {linkSpeedBps} B/s, Layer 1 takes ~{Math.round((sizes.layer1 / linkSpeedBps) * 1000)} ms.
            </div>
          </div>
        </div>
      </div>

      {/* Mode Specific Simulator */}
      {mode === 'flood' ? (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Flood Gauge Simulator (Automatic — No Alert Buttons)</h3>
            <div className="flex-wrap">
              <span className="muted">Gauge ID:</span>
              <input
                type="number"
                className="input-inline mono"
                style={{ width: 80 }}
                min={1}
                max={999}
                value={floodDeviceId}
                onChange={(e) => setFloodDeviceId(Number(e.target.value) || 101)}
              />
            </div>
          </div>

          <p className="muted" style={{ marginTop: 0 }}>
            Presenter drives only the simulated rain environment; the gauge decides codes 10→11→12→13
            automatically from its learned site baseline + hard danger ceiling (200 cm).
          </p>

          <div className="grid-2" style={{ marginBottom: 12 }}>
            <div>
              <label className="muted">
                Rain Intensity: <strong>{rainIntensity}%</strong>
              </label>
              <input
                type="range"
                min={0}
                max={100}
                value={rainIntensity}
                onChange={(e) => {
                  setMonsoonRunning(false);
                  setRainIntensity(Number(e.target.value));
                }}
                style={{ width: '100%' }}
              />
            </div>

            <div className="flex-wrap" style={{ alignItems: 'flex-end' }}>
              <button
                className={`btn btn-sm ${monsoonRunning ? 'btn-warning' : 'btn-primary'}`}
                onClick={() => {
                  if (monsoonRunning) {
                    setMonsoonRunning(false);
                  } else {
                    setHeartbeatEnabled(true);
                    monsoonIdxRef.current = 0;
                    setMonsoonRunning(true);
                  }
                }}
              >
                {monsoonRunning ? 'Stop Monsoon Script' : 'Start Scripted Monsoon Run'}
              </button>

              <button
                className={`btn btn-sm ${heartbeatEnabled ? 'btn-success' : 'btn-danger'}`}
                onClick={() => setHeartbeatEnabled((v) => !v)}
              >
                Heartbeat: {heartbeatEnabled ? 'RUNNING' : 'STOPPED'}
              </button>
            </div>
          </div>

          <div className="grid-3">
            <div className="stat-box">
              <div className="stat-label">Water Level &amp; Rate</div>
              <div className="stat-value">
                {latestFloodDecision.waterLevelCm} cm{' '}
                <span className="muted">
                  ({latestFloodDecision.ratePer10Min >= 0 ? '+' : ''}
                  {latestFloodDecision.ratePer10Min} cm/10m)
                </span>
              </div>
              <div className="muted">
                Event {latestFloodDecision.eventCode}:{' '}
                {EVENT_CODEBOOK[latestFloodDecision.eventCode].label}
              </div>
            </div>

            <div className="stat-box">
              <div className="stat-label">Learned Baseline &amp; Thresholds</div>
              <div className="stat-value">{latestFloodDecision.learnedBaselineCm} cm base</div>
              <div className="muted">
                Watch {latestFloodDecision.watchThresholdCm} • Warn{' '}
                {latestFloodDecision.warningThresholdCm} • Crit{' '}
                {latestFloodDecision.criticalThresholdCm} (Hard 200)
              </div>
            </div>

            <div className="stat-box">
              <div className="stat-label">Hysteresis &amp; Confidence</div>
              <div className="stat-value">
                {latestFloodDecision.confirmed ? 'Confirmed (2nd+)' : '1st Reading'}
              </div>
              <div className="muted">
                Step-down hysteresis: {latestFloodDecision.consecutiveLowerCount}/
                {DEFAULT_FLOOD_CONFIG.hysteresisReadings} lower readings
              </div>
            </div>
          </div>
          <div className="muted" style={{ marginTop: 8 }}>
            Trigger note: {latestFloodDecision.reason}
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Personal SOS Device (Manual Trigger)</h3>
            <div className="flex-wrap">
              <span className="muted">User Device ID:</span>
              <input
                type="number"
                className="input-inline mono"
                style={{ width: 90 }}
                min={2000}
                max={65535}
                value={sosDeviceId}
                onChange={(e) => setSosDeviceId(Number(e.target.value) || 2041)}
              />
            </div>
          </div>

          <div className="flex-wrap" style={{ marginBottom: 12 }}>
            <button className="btn btn-danger" onClick={() => handleManualSos(30)}>
              Lost (30)
            </button>
            <button className="btn btn-danger" onClick={() => handleManualSos(31)}>
              Medical (31)
            </button>
            <button className="btn btn-danger" onClick={() => handleManualSos(32)}>
              Danger (32)
            </button>
            <button className="btn btn-danger" onClick={() => handleManualSos(33)}>
              Trapped (33)
            </button>
            <button className="btn btn-warning" onClick={() => handleManualSos(34)}>
              Cancel SOS (34)
            </button>
            <button className="btn btn-success" onClick={() => handleManualSos(35)}>
              I am safe (35)
            </button>
          </div>

          {queueSnapshot.some((q) => q.deviceId === sosDeviceId) && !windowOpen && (
            <div className="pill warn" style={{ marginBottom: 12 }}>
              SOS queued — waiting for next window{' '}
              {!autoRandomWindows && '(Random Windows is OFF!)'}
              <button
                className="btn btn-sm btn-success"
                style={{ marginLeft: 8 }}
                onClick={() => triggerOpenWindow()}
              >
                Send Now (Open Window)
              </button>
            </div>
          )}

          <div className="grid-3">
            <div>
              <label className="muted">Latitude / Longitude</label>
              <div className="flex-wrap" style={{ marginTop: 4 }}>
                <input
                  type="number"
                  step={0.0001}
                  className="input-inline mono"
                  style={{ width: 95 }}
                  value={sosLat}
                  onChange={(e) => setSosLat(Number(e.target.value))}
                />
                <input
                  type="number"
                  step={0.0001}
                  className="input-inline mono"
                  style={{ width: 95 }}
                  value={sosLon}
                  onChange={(e) => setSosLon(Number(e.target.value))}
                />
              </div>
            </div>

            <div>
              <label className="muted">Fix Age (min) &amp; Accuracy</label>
              <div className="flex-wrap" style={{ marginTop: 4 }}>
                <input
                  type="number"
                  min={0}
                  max={255}
                  className="input-inline mono"
                  style={{ width: 65 }}
                  value={sosAgeMin}
                  onChange={(e) => setSosAgeMin(Number(e.target.value))}
                />
                <select
                  className="input-inline"
                  value={sosAccuracy}
                  onChange={(e) => setSosAccuracy(Number(e.target.value) as AccuracyBand)}
                >
                  <option value={0}>~10 m</option>
                  <option value={1}>~30 m</option>
                  <option value={2}>~100 m</option>
                  <option value={3}>~300 m</option>
                </select>
              </div>
            </div>

            <div>
              <label className="muted">Moving / People / Battery</label>
              <div className="flex-wrap" style={{ marginTop: 4 }}>
                <button
                  className="btn btn-sm"
                  onClick={() => setSosMoving((m) => !m)}
                >
                  {sosMoving ? 'Moving' : 'Stationary'}
                </button>
                <input
                  type="number"
                  min={0}
                  max={7}
                  className="input-inline mono"
                  style={{ width: 52 }}
                  value={sosPeople}
                  onChange={(e) => setSosPeople(Number(e.target.value))}
                  title="People count (0-7)"
                />
                <select
                  className="input-inline"
                  value={sosBattery}
                  onChange={(e) => setSosBattery(Number(e.target.value) as BatteryLevel)}
                >
                  <option value={0}>Bat OK</option>
                  <option value={1}>Bat Low</option>
                  <option value={2}>Bat Critical</option>
                </select>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Failure Injections */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Failure Injections (Stress-Test Live Link)</h3>
          {lowBatteryMode && <span className="pill warn">Low Battery: L1+L2 Only Active</span>}
        </div>
        <div className="flex-wrap">
          <button
            className={`btn btn-sm ${corruptNextLayer ? 'btn-warning' : ''}`}
            onClick={() => setCorruptNextLayer(true)}
          >
            {corruptNextLayer ? 'Next Layer Armed to Corrupt' : 'Corrupt Next Layer'}
          </button>
          <button className="btn btn-sm" onClick={injectReplayOldMessage}>
            Replay Old Message
          </button>
          <button className="btn btn-sm" onClick={injectSensorSpike}>
            Sensor Spike (+115 cm → Code 90)
          </button>
          <button className="btn btn-sm" onClick={injectAccidentalSosThenCancel}>
            Accidental SOS → Cancel
          </button>
          <button
            className="btn btn-sm"
            onClick={() => {
              setMissedWindowsLeft(3);
              pushTxEvent('Armed 3 consecutive missed windows (link blackout)');
            }}
          >
            Miss 3 Windows in a Row
          </button>
          <button
            className="btn btn-sm"
            onClick={() => {
              setMode('flood');
              setHeartbeatEnabled(false);
            }}
          >
            Silent Gauge (Stop Heartbeat)
          </button>
          <button
            className={`btn btn-sm ${lowBatteryMode ? 'btn-warning' : ''}`}
            onClick={injectLowBattery}
          >
            Low Battery ({lowBatteryMode ? 'ON: L1+L2 Only' : 'OFF'})
          </button>
          <button
            className="btn btn-sm btn-warning"
            onClick={() => {
              setWindowDurationSec(0.4);
              setAutoRandomWindows(false);
              if (windowOpenRef.current) {
                windowEndAtRef.current = Math.min(windowEndAtRef.current, Date.now() + 200);
              } else {
                triggerOpenWindow(0.4);
              }
            }}
          >
            Close Window Mid-Layer (0.4 s)
          </button>
        </div>
      </div>

      {/* Outgoing Value-First Queue & Recent ACKs */}
      <div className="two-col">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Value-First Queue ({queueSnapshot.length})</h3>
            <span className="muted">Priority order, newer replaces same situation</span>
          </div>
          {queueSnapshot.length === 0 ? (
            <p className="muted">Queue clear — all required layers acknowledged.</p>
          ) : (
            <div className="log-list" style={{ maxHeight: 210 }}>
              {queueSnapshot.map((q) => (
                <div key={q.id} className="log-item">
                  <div className="flex-wrap" style={{ justifyContent: 'space-between' }}>
                    <strong>
                      {EVENT_CODEBOOK[q.eventCode].label} (Dev {q.deviceId}, #{q.counter})
                    </strong>
                    <span className="pill info">Priority {q.priority}</span>
                  </div>
                  <div className="muted" style={{ marginTop: 4 }}>
                    Layers:{' '}
                    {q.requiredLayers.map((l) => (
                      <span key={l} style={{ marginRight: 8 }}>
                        L{l}:{' '}
                        {q.ackedLayers.has(l)
                          ? 'ACKed'
                          : q.sentLayers.has(l)
                            ? 'Sent'
                            : 'Queued'}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Sender Log &amp; Binary ACKs ({ackHistory.length})</h3>
          </div>
          <div className="log-list" style={{ maxHeight: 210 }}>
            {txEvents.length === 0 ? (
              <p className="muted">Waiting for first transmission...</p>
            ) : (
              txEvents.map((line, i) => (
                <div key={i} className="log-item">
                  {line}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <div ref={inspectorRef}>
        <BitInspector latestMessage={latestMessage} artifacts={latestArtifacts} />
      </div>
    </div>
  );
};
