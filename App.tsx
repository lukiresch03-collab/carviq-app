import React, { useEffect, useRef, useState } from 'react';
import {
  SafeAreaView,
  ScrollView,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Switch,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as Speech from 'expo-speech';
import { dualBleManager, BootSide, DiscoveredSensor } from './src/ble/dualBleManager';
import { CarveEngine, LiveTelemetry, TurnSummary } from './src/engine/carveEngine';
import { SkiEdgeVisualizer } from './src/components/SkiEdgeVisualizer';
import { gpsTracker, GpsSnapshot } from './src/location/gpsTracker';
import { runLogger, SavedRunMeta } from './src/storage/runLogger';

export default function App() {
  const [scanning, setScanning] = useState(false);
  const [foundSensors, setFoundSensors] = useState<DiscoveredSensor[]>([]);
  const [status, setStatus] = useState<Record<BootSide, string | null>>({ left: null, right: null });
  const [audioCoach, setAudioCoach] = useState(true);
  const [recording, setRecording] = useState(false);
  const [gps, setGps] = useState<GpsSnapshot>(gpsTracker.getLatest());
  const [savedRuns, setSavedRuns] = useState<SavedRunMeta[]>([]);
  const [telemetry, setTelemetry] = useState<LiveTelemetry>({
    edgeLeft: 0,
    edgeRight: 0,
    edgeMean: 0,
    gForce: 1,
    edgingRate: 0,
    skiIQ: 0,
    turnCount: 0,
    lastTurn: null,
  });
  const [turns, setTurns] = useState<TurnSummary[]>([]);

  const audioCoachRef = useRef(audioCoach);
  audioCoachRef.current = audioCoach;

  const gpsRef = useRef(gps);
  gpsRef.current = gps;

  const engineRef = useRef<CarveEngine | null>(null);
  const lastUiRenderRef = useRef(0);

  useEffect(() => {
    const engine = new CarveEngine((turn) => {
      setTurns([...engine.getTurns()]);
      if (audioCoachRef.current) {
        Speech.speak(`${turn.direction} ${Math.round(turn.peakEdgeAvg)} Grad. ${turn.coachingTip}`, {
          language: 'de-AT',
          rate: 1.08,
        });
      }
    });
    engineRef.current = engine;

    gpsTracker.setListener((snap) => setGps(snap));
    runLogger.listSavedRuns().then(setSavedRuns);

    dualBleManager.setCallbacks(
      (side, sample) => {
        const curGps = gpsRef.current;
        const snap = engine.ingest(side, sample, curGps.speedKmh, curGps.lat, curGps.lon);
        const edgeSide = side === 'left' ? snap.edgeLeft : snap.edgeRight;
        runLogger.logSample(side, sample, edgeSide, curGps);

        const now = Date.now();
        if (now - lastUiRenderRef.current >= 50) {
          lastUiRenderRef.current = now;
          setTelemetry(snap);
        }
      },
      (side, connected, name) => {
        setStatus((prev) => ({ ...prev, [side]: connected ? name ?? 'Verbunden' : null }));
      }
    );

    return () => {
      dualBleManager.stopScan();
      gpsTracker.setListener(null);
    };
  }, []);

  const toggleScan = () => {
    if (scanning) {
      dualBleManager.stopScan();
      setScanning(false);
    } else {
      setFoundSensors([]);
      setScanning(true);
      dualBleManager.startScan(
        (sensor) =>
          setFoundSensors((prev) => (prev.some((s) => s.id === sensor.id) ? prev : [...prev, sensor])),
        (err) => console.warn('BLE Scan Fehler:', err)
      );
      setTimeout(() => {
        dualBleManager.stopScan();
        setScanning(false);
      }, 10000);
    }
  };

  const assignSensor = async (side: BootSide, sensorId: string) => {
    dualBleManager.stopScan();
    setScanning(false);
    await dualBleManager.connectSensor(side, sensorId, true);
  };

  const toggleRecording = async () => {
    if (!recording) {
      await gpsTracker.start();
      gpsTracker.resetRunMetrics();
      engineRef.current?.resetSession();
      setTurns([]);
      await runLogger.startRun();
      setRecording(true);
    } else {
      const snap = engineRef.current?.getSnapshot();
      const meta = await runLogger.stopRun(
        engineRef.current?.getTurns() ?? [],
        snap?.skiIQ ?? 0,
        gpsRef.current
      );
      await gpsTracker.stop();
      setRecording(false);
      if (meta) {
        setSavedRuns((prev) => [meta, ...prev]);
      }
    }
  };

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.header}>
          <Text style={styles.logo}>CarveIQ</Text>
          <View style={styles.switchRow}>
            <Text style={styles.label}>Audio-Coach</Text>
            <Switch value={audioCoach} onValueChange={setAudioCoach} />
          </View>
        </View>

        {/* Live Ski-KPIs */}
        <View style={styles.kpiRow}>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>SKI:IQ</Text>
            <Text style={styles.kpiValueAccent}>{telemetry.skiIQ || '--'}</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>G-FORCE</Text>
            <Text style={styles.kpiValue}>{telemetry.gForce.toFixed(2)}g</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>SCHWÜNGE</Text>
            <Text style={styles.kpiValue}>{telemetry.turnCount}</Text>
          </View>
        </View>

        {/* Live GPS-KPIs */}
        <View style={styles.kpiRow}>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>SPEED</Text>
            <Text style={styles.kpiValue}>{gps.speedKmh.toFixed(0)} km/h</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>TOP SPEED</Text>
            <Text style={styles.kpiValue}>{gps.maxSpeedKmh.toFixed(0)} km/h</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>HÖHENMETER</Text>
            <Text style={styles.kpiValue}>-{gps.verticalDropM} m</Text>
          </View>
        </View>

        {/* 2D Live Visualizer */}
        <SkiEdgeVisualizer edgeLeft={telemetry.edgeLeft} edgeRight={telemetry.edgeRight} />

        {/* Aktions-Buttons */}
        <View style={styles.actionRow}>
          <TouchableOpacity style={styles.btnPrimary} onPress={() => engineRef.current?.calibrateZero()}>
            <Text style={styles.btnText}>Nullpunkt (Flat)</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.btnPrimary, { backgroundColor: recording ? '#dc2626' : '#16a34a' }]}
            onPress={toggleRecording}
          >
            <Text style={styles.btnText}>{recording ? '● Stopp & Speichern' : '▶ Run starten'}</Text>
          </TouchableOpacity>
        </View>

        {/* Sensor-Verbindung */}
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.sectionTitle}>WT901BLE68 SENSOREN</Text>
            <TouchableOpacity style={styles.scanBtn} onPress={toggleScan}>
              <Text style={styles.scanBtnText}>{scanning ? 'Stopp...' : 'Scannen'}</Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.statusText}>Links: {status.left ?? 'Nicht verbunden'}</Text>
          <Text style={styles.statusText}>Rechts: {status.right ?? 'Nicht verbunden'}</Text>

          {foundSensors.map((s) => (
            <View key={s.id} style={styles.sensorRow}>
              <Text style={styles.sensorName}>{s.name}</Text>
              <View style={styles.assignBtns}>
                <TouchableOpacity style={styles.chipL} onPress={() => assignSensor('left', s.id)}>
                  <Text style={styles.chipText}>Als Links</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.chipR} onPress={() => assignSensor('right', s.id)}>
                  <Text style={styles.chipText}>Als Rechts</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))}
        </View>

        {/* Letzte Schwünge */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>SCHWUNG-PROTOKOLL</Text>
          {turns.length === 0 ? (
            <Text style={styles.muted}>Noch keine Schwünge erkannt. Sensoren verbinden & kalibrieren.</Text>
          ) : (
            turns.slice(0, 12).map((t) => (
              <View key={t.id} style={styles.turnRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.turnTitle}>
                    #{t.id} {t.direction} · {t.peakEdgeAvg}° · Sim {t.edgeSimilarity}%
                    {t.estRadiusM ? ` · R ${t.estRadiusM}m` : ''}
                  </Text>
                  <Text style={styles.turnTip}>{t.coachingTip}</Text>
                </View>
                <Text style={styles.turnScore}>{t.turnScore}</Text>
              </View>
            ))
          )}
        </View>

        {/* Gespeicherte Runs & Export */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>GESPEICHERTE RUNS (CSV / JSON)</Text>
          {savedRuns.length === 0 ? (
            <Text style={styles.muted}>Noch keine gespeicherten Abfahrten.</Text>
          ) : (
            savedRuns.map((r) => (
              <View key={r.runId} style={styles.turnRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.turnTitle}>
                    IQ {r.skiIQ} · {r.turnCount} Schwünge · Max {r.maxSpeedKmh} km/h
                  </Text>
                  <Text style={styles.turnTip}>
                    {r.startedAtIso.slice(0, 16).replace('T', ' ')} · -{r.verticalDropM} Hm ·{' '}
                    {(r.distanceM / 1000).toFixed(2)} km
                  </Text>
                </View>
                <View style={styles.assignBtns}>
                  <TouchableOpacity style={styles.chipL} onPress={() => runLogger.shareFile(r.csvUri, 'csv')}>
                    <Text style={styles.chipText}>CSV</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.chipR} onPress={() => runLogger.shareFile(r.jsonUri, 'json')}>
                    <Text style={styles.chipText}>JSON</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#020617' },
  container: { padding: 16, gap: 14 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  logo: { color: '#f8fafc', fontSize: 26, fontWeight: '800' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  label: { color: '#cbd5e1', fontSize: 13 },
  kpiRow: { flexDirection: 'row', gap: 10 },
  kpiCard: { flex: 1, backgroundColor: '#111827', borderRadius: 14, padding: 12, borderWidth: 1, borderColor: '#1f2937' },
  kpiLabel: { color: '#94a3b8', fontSize: 11, fontWeight: '700' },
  kpiValue: { color: '#f8fafc', fontSize: 20, fontWeight: '800', marginTop: 4 },
  kpiValueAccent: { color: '#38bdf8', fontSize: 24, fontWeight: '800', marginTop: 4 },
  actionRow: { flexDirection: 'row', gap: 10 },
  btnPrimary: { flex: 1, backgroundColor: '#0284c7', padding: 13, borderRadius: 12, alignItems: 'center' },
  btnText: { color: '#fff', fontWeight: '700' },
  card: { backgroundColor: '#111827', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: '#1f2937', gap: 8 },
  sectionTitle: { color: '#94a3b8', fontSize: 12, fontWeight: '700', letterSpacing: 1 },
  scanBtn: { backgroundColor: '#2563eb', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 8 },
  scanBtnText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  statusText: { color: '#e2e8f0', fontSize: 13 },
  sensorRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 8, borderTopWidth: 1, borderTopColor: '#1f2937' },
  sensorName: { color: '#f8fafc', fontSize: 13, fontWeight: '600', flex: 1 },
  assignBtns: { flexDirection: 'row', gap: 6 },
  chipL: { backgroundColor: '#0369a1', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  chipR: { backgroundColor: '#c2410c', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  chipText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  muted: { color: '#64748b', fontSize: 13 },
  turnRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 8, borderTopWidth: 1, borderTopColor: '#1f2937' },
  turnTitle: { color: '#f8fafc', fontSize: 13, fontWeight: '700' },
  turnTip: { color: '#94a3b8', fontSize: 12, marginTop: 2 },
  turnScore: { color: '#38bdf8', fontSize: 20, fontWeight: '800', marginLeft: 8 },
});