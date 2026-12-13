import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  encodeLayerWithDebug,
  layerSizes,
} from '../../shared/binaryFormat.js';
import {
  DEVICE_ID_RANGES,
  EVENT_CODEBOOK,
  lookupAck,
} from '../../shared/codebook.js';
import { DISASTER_SENSORS } from '../../shared/disasters.js';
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
  applyLocalDisasterReading,
  type LocalSensorState,
} from '../protocol/disasterEngine.js';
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

export interface SenderExternalControls {
  injectDisasterReading: (deviceId: number, value: number) => void;
  openWindowNow: () => void;
  resetFloodToTen: () => void;
}

interface SenderViewProps {
  connected: boolean;
  paired: boolean;
  room: string;
  highestCounters?: Record<number, number>;
  networkOnline: boolean;
  onChangeNetworkOnline: (online: boolean) => void;
  localSensors: Record<number, LocalSensorState>;
  onUpdateLocalSensor: (deviceId: number, nextState: LocalSensorState) => void;
  onToggleSourceKind: (deviceId: number) => void;
  onQueueStatsChange?: (
    pendingEmergency: number,
    deliveredCount: number,
    queueItems: QueuedMessage[],
    ackedPacketByDevice: Record<number, string>
  ) => void;
  registerExternalControls?: (controls: SenderExternalControls) => void;
  sendBinary: (bytes: Uint8Array) => boolean;
  sendControl: (payload: Record<string, unknown>) => boolean;
  ackFeed: { seq: number; ack: AckFrame }[];
  ackHistory: AckFrame[];
  onWindowStateChange?: (open: boolean, remainingMs: number) => void;
}

const MONSOON_SCRIPT_RAIN = [15, 25, 45, 65, 85, 95, 95, 80, 50, 20, 10, 5, 5, 5];

function getFloodIntensityDescription(level: number): string {
  if (level <= 10) return 'Baseline Calm Water';
  if (level === 11) return 'Slightly Elevated (Normal)';
  if (level === 12) return 'Upper Normal Limit (Watch)';
  if (level === 13) return 'Critical Surge — Danger Threshold Crossed';
  if (level === 14) return 'Severe Flash Overflow';
  if (level === 15) return 'Extreme Flood Surge';
  if (level === 16) return 'Major Flood Inundation';
  return 'Catastrophic Peak Severity';
}

export const SenderView: React.FC<SenderViewProps> = ({
  connected,
  paired,
  highestCounters,
  networkOnline,
  onChangeNetworkOnline,
  localSensors,
  onUpdateLocalSensor,
  onToggleSourceKind,
  onQueueStatsChange,
  registerExternalControls,
  sendBinary,
  sendControl,
  ackFeed,
  ackHistory,
  onWindowStateChange,
}) => {
  const [mode, setMode] = useState<'flood' | 'sos'>('flood');
  const [floodModeVariant, setFloodModeVariant] = useState<'progressive' | 'rain_physics'>('progressive');
  const [floodDeviceId, setFloodDeviceId] = useState<number>(DEVICE_ID_RANGES.water.demoDefault);
  const [sosDeviceId, setSosDeviceId] = useState<number>(DEVICE_ID_RANGES.sos.demoDefault);

  // Continuous progressive flood simulation (10 -> 11 -> 12 -> 13 -> 14 -> 15 -> 16 -> 17)
  const [progRunning, setProgRunning] = useState<boolean>(true);
  const [progIntervalMs, setProgIntervalMs] = useState<number>(1500);
  const [manualFloodInput, setManualFloodInput] = useState<string>('13');
  const [scenarioStatus, setScenarioStatus] = useState<string | null>(null);
  const [lastAckedFloodPacketId, setLastAckedFloodPacketId] = useState<string | null>(null);
  const scenarioTimerRef = useRef<number | null>(null);

  // Rain & Monsoon physics simulator state (preserved existing feature)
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
  const ackedByDeviceRef = useRef<Record<number, string>>({});
  const previousSentFrameRef = useRef<Uint8Array | null>(null);
  const inspectorRef = useRef<HTMLDivElement | null>(null);

  const [queueSnapshot, setQueueSnapshot] = useState<QueuedMessage[]>(() => {
    queueRef.current.loadFromLocalStorage();
    return queueRef.current.getSnapshot();
  });
  const [windowDurationSec, setWindowDurationSec] = useState<number>(3.0);
  const [linkSpeedBps, setLinkSpeedBps] = useState<number>(40);
  const [autoRandomWindows, setAutoRandomWindows] = useState<boolean>(true);
  const [windowOpen, setWindowOpen] = useState<boolean>(false);
  const [windowRemainingMs, setWindowRemainingMs] = useState<number>(0);
  const [missedWindowsLeft, setMissedWindowsLeft] = useState<number>(0);
  const [corruptNextLayer, setCorruptNextLayer] = useState<boolean>(false);
  const [selectedDisasterId, setSelectedDisasterId] = useState<number>(102);

  const corruptFlagRef = useRef<boolean>(false);
  corruptFlagRef.current = corruptNextLayer;
  const missedWindowsRef = useRef<number>(0);
  missedWindowsRef.current = missedWindowsLeft;
  const networkOnlineRef = useRef<boolean>(networkOnline);
  networkOnlineRef.current = networkOnline;
  const localSensorsRef = useRef<Record<number, LocalSensorState>>(localSensors);
  localSensorsRef.current = localSensors;

  const windowOpenRef = useRef<boolean>(false);
  const activeWindowIdRef = useRef<string | null>(null);
  const windowEndAtRef = useRef<number>(0);

  const [latestMessage, setLatestMessage] = useState<TelemetryMessageInput | null>(null);
  const [latestArtifacts, setLatestArtifacts] = useState<
    Partial<Record<LayerNumber, EncodedLayerArtifact>>
  >({});
  const [txEvents, setTxEvents] = useState<string[]>([]);

  const pushTxEvent = useCallback((text: string) => {
    const time = new Date().toLocaleTimeString();
    setTxEvents((prev) => [`[${time}] ${text}`, ...prev].slice(0, 40));
  }, []);

  const refreshQueueSnapshot = useCallback(() => {
    queueRef.current.saveToLocalStorage();
    const snap = queueRef.current.getSnapshot();
    setQueueSnapshot(snap);
    onQueueStatsChange?.(
      queueRef.current.getPendingEmergencyCount(),
      queueRef.current.getDeliveredCount(),
      snap,
      { ...ackedByDeviceRef.current }
    );
  }, [onQueueStatsChange]);

  // Keep sender counter strictly above any prior session counter on the backend
  useEffect(() => {
    if (!highestCounters) return;
    const maxSeen = Math.max(0, ...Object.values(highestCounters));
    if (counterRef.current <= maxSeen) {
      counterRef.current = maxSeen + 1;
    }
  }, [highestCounters]);

  // Register all 10 disaster sensor IDs + SOS device on the server
  useEffect(() => {
    if (!connected) return;
    for (const s of DISASTER_SENSORS) {
      sendControl({ type: 'register_device', deviceId: s.deviceId });
    }
    sendControl({ type: 'register_device', deviceId: floodDeviceId });
    sendControl({ type: 'register_device', deviceId: sosDeviceId });
  }, [connected, floodDeviceId, sosDeviceId, sendControl]);

  // Apply every incoming binary ACK in sequence -> update priority queue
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
        const stillPending = queueRef.current
          .getSnapshot()
          .some((q) => q.deviceId === ack.deviceId && q.counter === ack.counter);
        if (!stillPending) {
          ackedByDeviceRef.current[ack.deviceId] = `${ack.deviceId}-${ack.counter}`;
          if (ack.deviceId === 101) {
            setLastAckedFloodPacketId(`${ack.deviceId}-${ack.counter}`);
          }
        }
        pushTxEvent(
          `ACK ${ack.ackCode} (${ackDef?.label ?? ''}) for pkt ${ack.deviceId}-${ack.counter}`
        );
      } else if (ack.ackCode === 6) {
        queueRef.current.acknowledgeLayer(
          ack.deviceId,
          ack.counter,
          ack.layerNumber as LayerNumber
        );
        pushTxEvent(
          `ACK 6 (Duplicate/replay ignored) for pkt ${ack.deviceId}-${ack.counter} L${ack.layerNumber}`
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
          `ACK ${ack.ackCode} (${ackDef?.label ?? ''}) — queued L${ack.layerNumber} pkt ${ack.deviceId}-${ack.counter} for retry`
        );
      }
    }
    if (changed) {
      refreshQueueSnapshot();
    }
  }, [ackFeed, pushTxEvent, refreshQueueSnapshot]);

  const enqueueMessage = useCallback(
    (msg: TelemetryMessageInput, overrideLowBattery?: boolean) => {
      const useLowBat = overrideLowBattery ?? lowBatteryMode;
      const res = queueRef.current.enqueue(msg, { lowBatteryMode: useLowBat });
      setLatestMessage(msg);
      const reqLayers = res.item?.requiredLayers ?? [1];
      const arts: Partial<Record<LayerNumber, EncodedLayerArtifact>> = {};
      for (const l of reqLayers) {
        arts[l] = encodeLayerWithDebug(msg, l);
      }
      setLatestArtifacts(arts);

      const evDef = EVENT_CODEBOOK[msg.eventCode];
      if (res.skippedHeartbeat) {
        pushTxEvent(
          `Routine reading held back so unsent ${res.item?.priorityTier ?? 'emergency'} pkt ${res.item?.packetId} goes first`
        );
      } else if (res.replacedPrevious) {
        pushTxEvent(
          `Queued [${evDef.priorityTier}] ${evDef.label} (pkt ${msg.deviceId}-${msg.counter}) — replaced superseded reading`
        );
      } else {
        pushTxEvent(
          `Queued [${evDef.priorityTier}] ${evDef.label} (pkt ${msg.deviceId}-${msg.counter})`
        );
      }
      refreshQueueSnapshot();
    },
    [lowBatteryMode, pushTxEvent, refreshQueueSnapshot]
  );

  // Inject/update reading on ANY of the 10 disaster sensors (works online AND offline!)
  const injectDisasterReading = useCallback(
    (deviceId: number, value: number, networkOverride?: boolean) => {
      const current = localSensorsRef.current[deviceId];
      if (!current) return;
      const netOk = networkOverride ?? networkOnlineRef.current;
      simMinuteRef.current += 1;
      const counter = counterRef.current++;
      const res = applyLocalDisasterReading(current, value, {
        networkOnline: netOk,
        counter,
        minutesSinceStart: simMinuteRef.current,
        batteryPercent,
      });
      onUpdateLocalSensor(deviceId, res.nextState);
      if (res.alertTriggered) {
        pushTxEvent(`LOCAL INTELLIGENCE: ${res.nextState.lastReason}`);
      }
      enqueueMessage(res.telemetry);
    },
    [batteryPercent, enqueueMessage, onUpdateLocalSensor, pushTxEvent]
  );

  // Continuous Progressive Flood Sensor Loop (10 -> 11 -> 12 -> 13 -> 14 -> 15 -> 16 -> 17)
  // Runs INDEPENDENTLY of network availability!
  useEffect(() => {
    if (mode !== 'flood' || floodModeVariant !== 'progressive' || !progRunning) return;

    const timer = window.setInterval(() => {
      const floodState = localSensorsRef.current[101];
      if (!floodState) return;
      if (floodState.currentValue >= 17) return;
      const nextVal = floodState.currentValue + 1;
      injectDisasterReading(101, nextVal);
    }, progIntervalMs);

    return () => window.clearInterval(timer);
  }, [mode, floodModeVariant, progRunning, progIntervalMs, injectDisasterReading]);

  // Rain & Monsoon Physics Flood Loop (existing feature preserved)
  useEffect(() => {
    if (mode !== 'flood' || floodModeVariant !== 'rain_physics' || !heartbeatEnabled) return;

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
  }, [
    mode,
    floodModeVariant,
    heartbeatEnabled,
    rainIntensity,
    monsoonRunning,
    floodDeviceId,
    batteryPercent,
    enqueueMessage,
  ]);

  // Open transmission window helper (blocked during network interruption!)
  const triggerOpenWindow = useCallback(
    (durationSecOverride?: number) => {
      if (windowOpenRef.current) return;

      if (!networkOnlineRef.current) {
        pushTxEvent(
          `Network interrupted — cannot open transmission window; ${queueRef.current.getSnapshot().length} packet(s) safely held locally`
        );
        return;
      }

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
    },
    [windowDurationSec, linkSpeedBps, onWindowStateChange, sendControl, pushTxEvent]
  );

  useEffect(() => {
    registerExternalControls?.({
      injectDisasterReading,
      openWindowNow: () => triggerOpenWindow(),
      resetFloodToTen: () => {
        stopScenarioRunner();
        setScenarioStatus(null);
        injectDisasterReading(101, 10);
      },
    });
  }, [registerExternalControls, injectDisasterReading, triggerOpenWindow]);

  // Immediately close open window if user drops the network mid-demo
  useEffect(() => {
    if (!networkOnline && windowOpenRef.current) {
      const closeInfo = stepperRef.current.closeWindow(queueRef.current);
      windowOpenRef.current = false;
      setWindowOpen(false);
      setWindowRemainingMs(0);
      onWindowStateChange?.(false, 0);
      if (activeWindowIdRef.current) {
        sendControl({ type: 'window_close', windowId: activeWindowIdRef.current });
        activeWindowIdRef.current = null;
      }
      pushTxEvent(
        `NETWORK DROPPED: window closed (${closeInfo.requeuedCount} unacked layers retained locally)`
      );
      refreshQueueSnapshot();
    }
  }, [networkOnline, onWindowStateChange, sendControl, pushTxEvent, refreshQueueSnapshot]);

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
            `Sent complete L${layer} pkt ${devId}-${counter} (${byteLen} B) — waiting for receiver ACK`
          );
          refreshQueueSnapshot();
        },
      });
    }, tickMs);

    return () => window.clearInterval(timer);
  }, [linkSpeedBps, sendBinary, sendControl, onWindowStateChange, pushTxEvent, refreshQueueSnapshot]);

  // Random unpredictable window openings when autoRandomWindows is enabled
  useEffect(() => {
    if (!autoRandomWindows) return;
    let cancelled = false;
    let timerId: number;

    const scheduleNext = () => {
      const delay = 1600 + Math.floor(Math.random() * 1800);
      timerId = window.setTimeout(() => {
        if (cancelled) return;
        if (!windowOpenRef.current && networkOnlineRef.current) {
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
  }, [autoRandomWindows, triggerOpenWindow]);

  // Ready-Made Scenario A & Scenario B runners (Section 6)
  const stopScenarioRunner = () => {
    if (scenarioTimerRef.current !== null) {
      window.clearInterval(scenarioTimerRef.current);
      scenarioTimerRef.current = null;
    }
  };

  useEffect(() => () => stopScenarioRunner(), []);

  const runScenarioA = () => {
    stopScenarioRunner();
    setMode('flood');
    setFloodModeVariant('progressive');
    setProgRunning(false);
    onChangeNetworkOnline(true);
    networkOnlineRef.current = true;
    setWindowDurationSec(3.0);
    setAutoRandomWindows(true);

    injectDisasterReading(101, 10, true);
    setScenarioStatus('Scenario A running: Network ONLINE — 10–12 NORMAL → 13+ triggers DANGER – EXTREME SEVERITY');
    let level = 10;
    scenarioTimerRef.current = window.setInterval(() => {
      level += 1;
      injectDisasterReading(101, level, true);
      if (level === 13) {
        setScenarioStatus('Scenario A: Reading 13 reached -> DANGER – EXTREME SEVERITY queued & transmitting in 3 s window!');
        window.setTimeout(() => triggerOpenWindow(3.0), 100);
      }
      if (level >= 17) {
        stopScenarioRunner();
      }
    }, 1500);
  };

  const runScenarioB = () => {
    stopScenarioRunner();
    setMode('flood');
    setFloodModeVariant('progressive');
    setProgRunning(false);
    onChangeNetworkOnline(true);
    networkOnlineRef.current = true;
    setWindowDurationSec(3.0);
    setAutoRandomWindows(false);

    // Queue a routine sensor reading so CRITICAL flood packet transmits BEFORE routine readings
    injectDisasterReading(107, 10, true);
    injectDisasterReading(101, 10, true);
    setScenarioStatus('Scenario B: Online readings 10 → 11 → 12 (NORMAL)...');

    let step = 0;
    scenarioTimerRef.current = window.setInterval(() => {
      step += 1;
      if (step === 1) {
        injectDisasterReading(101, 11, true);
      } else if (step === 2) {
        injectDisasterReading(101, 12, true);
      } else if (step === 3) {
        // Network suddenly disconnects after 12 -> Reading 13 triggers DANGER offline!
        onChangeNetworkOnline(false);
        networkOnlineRef.current = false;
        injectDisasterReading(101, 13, false);
        injectDisasterReading(107, 12, false);
        setScenarioStatus('Scenario B: NETWORK DISCONNECTED! Reading 13 -> DANGER – EXTREME SEVERITY stored in CRITICAL queue!');
      } else if (step >= 4 && step <= 7) {
        const nextLevel = 10 + step; // 14, 15, 16, 17
        injectDisasterReading(101, nextLevel, false);
        setScenarioStatus(`Scenario B: Offline local monitoring continuing at ${nextLevel} (DANGER retained in CRITICAL queue)`);
      } else if (step === 8) {
        // Next 3-second network window opens -> CRITICAL danger packet goes BEFORE routine readings!
        onChangeNetworkOnline(true);
        networkOnlineRef.current = true;
        setAutoRandomWindows(true);
        triggerOpenWindow(3.0);
        setScenarioStatus('Scenario B COMPLETE: 3s recovery window opened — CRITICAL Danger transmitted first & awaiting/receiving ACK!');
        stopScenarioRunner();
      }
    }, 1400);
  };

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
    setFloodModeVariant('rain_physics');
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
      eventCode: res.decision.eventCode,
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
    if (!windowOpenRef.current && networkOnlineRef.current) {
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

  const floodSensor = localSensors[101];
  const floodLevel = floodSensor?.currentValue ?? 10;
  const selectedDisasterSensor =
    localSensors[selectedDisasterId] ?? localSensors[102];

  const sizes = layerSizes(mode === 'sos' ? 2 : 0);

  return (
    <div>
      {/* Ready-Made Demonstration Scenarios (Section 6) */}
      <div className="scenario-bar">
        <div className="card-header" style={{ marginBottom: 6 }}>
          <strong style={{ fontSize: '0.94rem' }}>
            Live Demonstration Scenarios (Network Interruption &amp; Progressive Flood)
          </strong>
          {scenarioStatus && <span className="pill info">{scenarioStatus}</span>}
        </div>
        <div className="flex-wrap">
          <button className="btn btn-sm btn-success" onClick={runScenarioA}>
            ▶ Scenario A: Normal Network (10→17)
          </button>
          <button className="btn btn-sm btn-warning" onClick={runScenarioB}>
            ▶ Scenario B: Disconnect @ 12 → Danger @ 13–17 → 3s Recovery Window
          </button>
          <button
            className={`btn btn-sm ${networkOnline ? 'btn-primary' : 'btn-danger'}`}
            onClick={() => onChangeNetworkOnline(!networkOnline)}
          >
            {networkOnline
              ? 'Simulate Network Interruption (Drop Link)'
              : 'Restore Network Connection'}
          </button>
        </div>
      </div>

      <DemoScriptBar
        onStepHeartbeat={() => {
          setMode('flood');
          setFloodModeVariant('rain_physics');
          onChangeNetworkOnline(true);
          setRainIntensity(10);
          setMonsoonRunning(false);
          setHeartbeatEnabled(true);
          setWindowDurationSec(3.0);
          setAutoRandomWindows(true);
        }}
        onStepMonsoon={() => {
          setMode('flood');
          setFloodModeVariant('rain_physics');
          onChangeNetworkOnline(true);
          setHeartbeatEnabled(true);
          setWindowDurationSec(2.0);
          setAutoRandomWindows(true);
          monsoonIdxRef.current = 1;
          setMonsoonRunning(true);
        }}
        onStepShortWindow={() => {
          onChangeNetworkOnline(true);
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
          setFloodModeVariant('rain_physics');
          setProgRunning(false);
          setMonsoonRunning(false);
          setHeartbeatEnabled(false);
          pushTxEvent('Heartbeat stopped — watch Receiver mark gauge SILENT after timeout');
        }}
        onStepSosLost={() => {
          setMode('sos');
          onChangeNetworkOnline(true);
          networkOnlineRef.current = true;
          setWindowDurationSec(3.0);
          handleManualSos(30);
          if (!windowOpenRef.current) {
            window.setTimeout(() => triggerOpenWindow(3.0), 100);
          }
        }}
        onStepSosCancel={() => {
          setMode('sos');
          onChangeNetworkOnline(true);
          networkOnlineRef.current = true;
          handleManualSos(34);
          if (!windowOpenRef.current) {
            window.setTimeout(() => triggerOpenWindow(3.0), 100);
          }
        }}
      />

      {/* Window Gate Status & Controls */}
      <div className={`window-banner ${!networkOnline ? 'closed' : windowOpen ? 'open' : 'closed'}`}>
        <div>
          <strong style={{ fontSize: '1rem' }}>
            {!networkOnline
              ? 'NETWORK INTERRUPTED (Sensor monitoring locally — emergencies queued!)'
              : windowOpen
                ? `WINDOW OPEN (${(windowRemainingMs / 1000).toFixed(1)} s left)`
                : missedWindowsLeft > 0
                  ? `LINK BLACKOUT (${missedWindowsLeft} missed windows left)`
                  : 'WINDOW CLOSED (queuing by priority)'}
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
            disabled={windowOpen || !networkOnline}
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
          <h3 className="card-title">Sender Mode &amp; 3-Second Window Simulator</h3>
          <div className="flex-wrap">
            <button
              className={`btn btn-sm ${mode === 'flood' ? 'btn-primary' : ''}`}
              onClick={() => setMode('flood')}
            >
              Disaster &amp; Flood Sensors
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
                3.0 s (Standard window)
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
        <div>
          <div className="card">
            <div className="card-header">
              <div>
                <h3 className="card-title">
                  Continuous Flood Sensor &amp; Local Interruption Intelligence
                </h3>
                <div className="muted">
                  10–12 = NORMAL • 13–17 = DANGER – EXTREME SEVERITY (triggers regardless of network)
                </div>
              </div>
              <div className="flex-wrap">
                <button
                  className={`btn btn-sm ${floodModeVariant === 'progressive' ? 'btn-primary' : ''}`}
                  onClick={() => setFloodModeVariant('progressive')}
                >
                  Numerical Intensity (10–17)
                </button>
                <button
                  className={`btn btn-sm ${floodModeVariant === 'rain_physics' ? 'btn-primary' : ''}`}
                  onClick={() => setFloodModeVariant('rain_physics')}
                >
                  Rain &amp; Monsoon Physics
                </button>
              </div>
            </div>

            {floodModeVariant === 'progressive' ? (
              <div>
                {/* Prominent Red Danger Alert at >= 13 even during network interruption */}
                {floodLevel >= 13 && (
                  <div className="danger-callout" role="alert">
                    <div className="danger-callout-title">DANGER DETECTED</div>
                    <div style={{ fontWeight: 800, fontSize: '1.05rem', marginTop: 2 }}>
                      EXTREME SEVERITY
                    </div>
                    <div className="mono" style={{ fontSize: '1.05rem', fontWeight: 700, marginTop: 4 }}>
                      SENSOR READING: {floodLevel}
                    </div>
                    <div style={{ fontSize: '0.84rem', marginTop: 4, opacity: 0.92 }}>
                      {networkOnline
                        ? 'CRITICAL emergency packet queued for SWBP transmission.'
                        : 'Network disconnected — local intelligence generated CRITICAL emergency packet and retained it in pending queue.'}
                    </div>
                  </div>
                )}

                {/* Live Numerical Reading & Side-by-Side Metadata */}
                <div className="grid-2" style={{ marginBottom: 12 }}>
                  <div
                    className="stat-box"
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'center',
                      alignItems: 'center',
                      padding: 18,
                      borderColor: floodLevel >= 13 ? '#ef4444' : '#22c55e',
                    }}
                  >
                    <div className="stat-label">Live Numerical Reading</div>
                    <div
                      style={{
                        fontSize: '4rem',
                        fontWeight: 900,
                        lineHeight: 1.05,
                        fontFamily: 'var(--mono)',
                        color: floodLevel >= 13 ? '#f87171' : '#4ade80',
                        margin: '6px 0',
                      }}
                    >
                      {floodLevel}
                    </div>
                    <span
                      className={`badge ${
                        floodLevel >= 13 ? 'badge-critical' : 'badge-normal'
                      }`}
                    >
                      {floodLevel >= 13 ? 'DANGER – EXTREME SEVERITY' : 'NORMAL'}
                    </span>
                  </div>

                  <div className="stat-box" style={{ padding: 14 }}>
                    <div className="stat-label" style={{ marginBottom: 8 }}>
                      Sensor Telemetry Summary
                    </div>
                    <div style={{ fontSize: '0.88rem', display: 'grid', gap: 5 }}>
                      <div>
                        <strong>Sensor ID:</strong> <span className="mono">101</span> ({floodSensor?.definition.locationName})
                      </div>
                      <div>
                        <strong>Current Numerical Reading:</strong>{' '}
                        <span className="mono">{floodLevel}</span>
                      </div>
                      <div>
                        <strong>Intensity Description:</strong>{' '}
                        {getFloodIntensityDescription(floodLevel)}
                      </div>
                      <div>
                        <strong>Current Severity:</strong>{' '}
                        <span style={{ color: floodLevel >= 13 ? '#fca5a5' : '#86efac', fontWeight: 700 }}>
                          {floodLevel >= 13 ? 'DANGER – EXTREME SEVERITY' : 'NORMAL'}
                        </span>
                      </div>
                      <div>
                        <strong>Network Connection Status:</strong>{' '}
                        <span style={{ color: networkOnline ? '#86efac' : '#fde047', fontWeight: 700 }}>
                          {networkOnline
                            ? 'CONNECTED (Online)'
                            : 'DISCONNECTED (Monitoring Locally)'}
                        </span>
                      </div>
                      <div>
                        <strong>Last Updated Time:</strong>{' '}
                        <span className="mono">
                          {floodSensor ? new Date(floodSensor.lastUpdatedAt).toLocaleTimeString() : '—'}
                        </span>
                      </div>
                      <div>
                        <strong>Transmission / ACK Status:</strong>{' '}
                        {queueSnapshot.some((q) => q.deviceId === 101) ? (
                          <span style={{ color: '#fde047', fontWeight: 700 }}>
                            PENDING IN QUEUE (NOT YET ACKED)
                          </span>
                        ) : lastAckedFloodPacketId ? (
                          <span style={{ color: '#38bdf8', fontWeight: 700 }}>
                            DELIVERED &amp; ACKED ({lastAckedFloodPacketId})
                          </span>
                        ) : (
                          <span className="muted">Waiting for receiver ACK</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Horizontal Numerical Intensity Scale: 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 */}
                <div style={{ marginBottom: 12 }}>
                  <div className="muted" style={{ marginBottom: 4 }}>
                    Horizontal Numerical Intensity Scale (Green 10–12 NORMAL | Red 13–17 DANGER – EXTREME SEVERITY)
                  </div>
                  <div className="intensity-scale">
                    {[10, 11, 12, 13, 14, 15, 16, 17].map((val) => {
                      const isDanger = val >= 13;
                      const isActive =
                        floodLevel === val || (val === 17 && floodLevel > 17);
                      return (
                        <div
                          key={val}
                          className={`scale-cell ${isDanger ? 'danger' : 'normal'} ${
                            isActive ? 'active' : ''
                          }`}
                        >
                          <div>{val}</div>
                          <div style={{ fontSize: '0.62rem', marginTop: 2 }}>
                            {isDanger ? 'DANGER' : 'NORMAL'}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Simulation Controls & Manual Reading */}
                <div className="grid-2" style={{ marginBottom: 8 }}>
                  <div className="stat-box">
                    <div className="stat-label">Simulation Controls</div>
                    <div className="flex-wrap" style={{ marginTop: 6 }}>
                      <button
                        className={`btn btn-sm ${progRunning ? 'btn-warning' : 'btn-success'}`}
                        onClick={() => setProgRunning((r) => !r)}
                      >
                        {progRunning ? 'Pause Simulation' : 'Start Sensor Simulation'}
                      </button>
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          stopScenarioRunner();
                          setScenarioStatus(null);
                          injectDisasterReading(101, 10);
                        }}
                      >
                        Reset to 10
                      </button>
                    </div>
                    <div className="muted" style={{ marginTop: 8 }}>
                      Interval: <strong>{(progIntervalMs / 1000).toFixed(1)} s</strong>
                      <input
                        type="range"
                        min={500}
                        max={4000}
                        step={250}
                        value={progIntervalMs}
                        onChange={(e) => setProgIntervalMs(Number(e.target.value))}
                        style={{ width: '100%' }}
                      />
                    </div>
                  </div>

                  <div className="stat-box">
                    <div className="stat-label">Manual Reading &amp; Source</div>
                    <div className="flex-wrap" style={{ marginTop: 6 }}>
                      <input
                        type="number"
                        className="input-inline mono"
                        style={{ width: 78 }}
                        value={manualFloodInput}
                        onChange={(e) => setManualFloodInput(e.target.value)}
                      />
                      <button
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          const val = Number(manualFloodInput);
                          if (!Number.isNaN(val)) injectDisasterReading(101, val);
                        }}
                      >
                        Apply Reading
                      </button>
                    </div>
                    <div className="muted" style={{ marginTop: 8 }}>
                      Source:{' '}
                      <strong
                        style={{ cursor: 'pointer', textDecoration: 'underline' }}
                        onClick={() => onToggleSourceKind(101)}
                      >
                        {floodSensor?.sourceKind === 'hardware' ? 'REAL HARDWARE' : 'SIMULATED SENSOR'}
                      </strong>
                    </div>
                  </div>
                </div>

                <div className="muted">
                  Local Intelligence: <strong>{floodSensor?.lastReason}</strong>
                </div>
              </div>
            ) : (
              <div>
                <div className="card-header" style={{ paddingLeft: 0, paddingRight: 0 }}>
                  <span className="muted">
                    Rain-driven gauge physics with learned site baseline + 200 cm hard danger + 3-reading hysteresis
                  </span>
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
            )}
          </div>

          {/* Multi-Calamity Quick Controls for Other 9 Natural Disasters */}
          <div className="card">
            <div className="card-header">
              <h3 className="card-title">Multi-Calamity Sensor Trigger (All 10 Natural Disasters)</h3>
              <button
                className="btn btn-sm"
                onClick={() => {
                  for (const def of DISASTER_SENSORS) {
                    if (def.deviceId === 101) continue;
                    const cur = localSensorsRef.current[def.deviceId]?.currentValue ?? def.baselineValue;
                    injectDisasterReading(def.deviceId, cur);
                  }
                }}
              >
                Pulse Routine Readings (9 Sensors)
              </button>
            </div>
            <div className="flex-wrap">
              <select
                className="input-inline"
                value={selectedDisasterId}
                onChange={(e) => setSelectedDisasterId(Number(e.target.value))}
              >
                {DISASTER_SENSORS.map((s) => (
                  <option key={s.deviceId} value={s.deviceId}>
                    #{s.deviceId} — {s.title} ({s.unit})
                  </option>
                ))}
              </select>

              {selectedDisasterSensor && (
                <>
                  <span className="pill">
                    Current: {selectedDisasterSensor.currentValue} {selectedDisasterSensor.definition.unit}
                  </span>
                  <button
                    className="btn btn-sm"
                    onClick={() =>
                      injectDisasterReading(
                        selectedDisasterSensor.definition.deviceId,
                        Number(
                          (
                            selectedDisasterSensor.currentValue +
                            selectedDisasterSensor.definition.stepIncrement
                          ).toFixed(1)
                        )
                      )
                    }
                  >
                    Step ({selectedDisasterSensor.definition.stepIncrement >= 0 ? '+' : ''}
                    {selectedDisasterSensor.definition.stepIncrement})
                  </button>
                  <button
                    className="btn btn-sm btn-warning"
                    onClick={() =>
                      injectDisasterReading(
                        selectedDisasterSensor.definition.deviceId,
                        selectedDisasterSensor.definition.earlyWarningThreshold
                      )
                    }
                  >
                    Trigger Warning ({selectedDisasterSensor.definition.earlyWarningThreshold})
                  </button>
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={() =>
                      injectDisasterReading(
                        selectedDisasterSensor.definition.deviceId,
                        selectedDisasterSensor.definition.dangerThreshold
                      )
                    }
                  >
                    Trigger Danger ({selectedDisasterSensor.definition.dangerThreshold})
                  </button>
                  <button
                    className="btn btn-sm btn-success"
                    onClick={() =>
                      injectDisasterReading(
                        selectedDisasterSensor.definition.deviceId,
                        selectedDisasterSensor.definition.baselineValue
                      )
                    }
                  >
                    Reset Normal
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Personal SOS Device (Manual Trigger — Highest CRITICAL Priority)</h3>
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
              {!networkOnline
                ? '(Network Interrupted!)'
                : !autoRandomWindows
                  ? '(Random Windows is OFF!)'
                  : ''}
              {networkOnline && (
                <button
                  className="btn btn-sm btn-success"
                  style={{ marginLeft: 8 }}
                  onClick={() => triggerOpenWindow()}
                >
                  Send Now (Open Window)
                </button>
              )}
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
              setFloodModeVariant('rain_physics');
              setProgRunning(false);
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
              onChangeNetworkOnline(true);
              networkOnlineRef.current = true;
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
            <h3 className="card-title">
              SWBP Layer 2 &amp; 3 Queue ({queueSnapshot.length} pending)
            </h3>
            <span className="pill ok">
              Delivered (ACKed): {queueRef.current.getDeliveredCount()}
            </span>
          </div>
          {queueSnapshot.length === 0 ? (
            <p className="muted">Queue clear — all required layers acknowledged by Receiver.</p>
          ) : (
            <div className="log-list" style={{ maxHeight: 220 }}>
              {queueSnapshot.map((q) => (
                <div key={q.id} className="log-item">
                  <div className="flex-wrap" style={{ justifyContent: 'space-between' }}>
                    <strong>
                      {EVENT_CODEBOOK[q.eventCode].label} (Pkt {q.packetId})
                    </strong>
                    <span
                      className={`pill ${
                        q.priorityTier === 'CRITICAL'
                          ? 'bad'
                          : q.priorityTier === 'HIGH'
                            ? 'warn'
                            : 'info'
                      }`}
                    >
                      {q.priorityTier} ({q.priority})
                    </span>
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
          <div className="log-list" style={{ maxHeight: 220 }}>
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
