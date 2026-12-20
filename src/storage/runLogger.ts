import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { BootSide } from '../ble/dualBleManager';
import { ImuSample } from '../ble/witmotionProtocol';
import { GpsSnapshot } from '../location/gpsTracker';
import { TurnSummary } from '../engine/carveEngine';

const RUNS_DIR = `${FileSystem.documentDirectory}runs/`;
const CHUNK_SIZE = 500;

const CSV_HEADER =
  'timestamp_iso,t_ms,side,accX,accY,accZ,asX,asY,asZ,angleX,angleY,angleZ,edge_deg,speed_kmh,alt_m,lat,lon\n';

export interface SavedRunMeta {
  runId: string;
  startedAtIso: string;
  endedAtIso: string;
  durationSec: number;
  skiIQ: number;
  turnCount: number;
  maxSpeedKmh: number;
  verticalDropM: number;
  distanceM: number;
  csvUri: string;
  jsonUri: string;
}

class RunLogger {
  private isRecording = false;
  private runId = '';
  private startMs = 0;
  private buffer: string[] = [];
  private chunkUris: string[] = [];
  private writeQueue: Promise<void> = Promise.resolve();

  private async ensureDir() {
    const info = await FileSystem.getInfoAsync(RUNS_DIR);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(RUNS_DIR, { intermediates: true });
    }
  }

  public async startRun(): Promise<string> {
    await this.ensureDir();
    this.startMs = Date.now();
    const d = new Date(this.startMs);
    this.runId = d.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    this.buffer = [];
    this.chunkUris = [];
    this.isRecording = true;
    return this.runId;
  }

  public logSample(side: BootSide, s: ImuSample, edgeDeg: number, gps: GpsSnapshot) {
    if (!this.isRecording) return;

    const line = [
      new Date(s.timestampMs).toISOString(),
      s.timestampMs - this.startMs,
      side,
      s.accX.toFixed(3),
      s.accY.toFixed(3),
      s.accZ.toFixed(3),
      s.asX.toFixed(2),
      s.asY.toFixed(2),
      s.asZ.toFixed(2),
      s.angleX.toFixed(2),
      s.angleY.toFixed(2),
      s.angleZ.toFixed(2),
      edgeDeg.toFixed(2),
      gps.speedKmh.toFixed(1),
      gps.altitudeM !== null ? gps.altitudeM.toFixed(1) : '',
      gps.lat !== null ? gps.lat.toFixed(6) : '',
      gps.lon !== null ? gps.lon.toFixed(6) : '',
    ].join(',');

    this.buffer.push(line);

    if (this.buffer.length >= CHUNK_SIZE) {
      const batch = this.buffer.join('\n') + '\n';
      this.buffer = [];
      this.enqueueChunkWrite(batch);
    }
  }

  private enqueueChunkWrite(content: string) {
    const chunkIdx = this.chunkUris.length;
    const uri = `${RUNS_DIR}tmp_${this.runId}_part_${chunkIdx}.csv`;
    this.chunkUris.push(uri);

    this.writeQueue = this.writeQueue.then(async () => {
      await FileSystem.writeAsStringAsync(uri, content, { encoding: 'utf8' });
    });
  }

  public async stopRun(
    turns: TurnSummary[],
    skiIQ: number,
    gps: GpsSnapshot
  ): Promise<SavedRunMeta | null> {
    if (!this.isRecording) return null;
    this.isRecording = false;

    if (this.buffer.length > 0) {
      this.enqueueChunkWrite(this.buffer.join('\n') + '\n');
      this.buffer = [];
    }
    await this.writeQueue;

    const parts: string[] = [CSV_HEADER];
    for (const uri of this.chunkUris) {
      const txt = await FileSystem.readAsStringAsync(uri, { encoding: 'utf8' });
      parts.push(txt);
      await FileSystem.deleteAsync(uri, { idempotent: true });
    }

    const csvUri = `${RUNS_DIR}carveiq_${this.runId}.csv`;
    const jsonUri = `${RUNS_DIR}carveiq_${this.runId}.json`;

    await FileSystem.writeAsStringAsync(csvUri, parts.join(''), { encoding: 'utf8' });

    const endMs = Date.now();
    const meta: SavedRunMeta = {
      runId: this.runId,
      startedAtIso: new Date(this.startMs).toISOString(),
      endedAtIso: new Date(endMs).toISOString(),
      durationSec: Math.round((endMs - this.startMs) / 1000),
      skiIQ,
      turnCount: turns.length,
      maxSpeedKmh: gps.maxSpeedKmh,
      verticalDropM: gps.verticalDropM,
      distanceM: gps.distanceM,
      csvUri,
      jsonUri,
    };

    const jsonPayload = {
      meta,
      turns: [...turns].reverse(),
    };

    await FileSystem.writeAsStringAsync(jsonUri, JSON.stringify(jsonPayload, null, 2), {
      encoding: 'utf8',
    });

    return meta;
  }

  public async listSavedRuns(): Promise<SavedRunMeta[]> {
    await this.ensureDir();
    const files = await FileSystem.readDirectoryAsync(RUNS_DIR);
    const jsonFiles = files.filter((f) => f.endsWith('.json')).sort().reverse();

    const runs: SavedRunMeta[] = [];
    for (const f of jsonFiles) {
      try {
        const raw = await FileSystem.readAsStringAsync(`${RUNS_DIR}${f}`, { encoding: 'utf8' });
        const parsed = JSON.parse(raw);
        if (parsed?.meta) runs.push(parsed.meta);
      } catch {}
    }
    return runs;
  }

  public async shareFile(uri: string, type: 'csv' | 'json') {
    const canShare = await Sharing.isAvailableAsync();
    if (!canShare) return;
    await Sharing.shareAsync(uri, {
      mimeType: type === 'csv' ? 'text/csv' : 'application/json',
      UTI: type === 'csv' ? 'public.comma-separated-values-text' : 'public.json',
      dialogTitle: `CarveIQ Run (${type.toUpperCase()}) exportieren`,
    });
  }
}

export const runLogger = new RunLogger();