import { BootSide } from '../ble/dualBleManager';
import { ImuSample } from '../ble/witmotionProtocol';

export interface TurnSummary {
  id: number;
  direction: 'Links' | 'Rechts';
  durationSec: number;
  peakEdgeAvg: number;
  peakEdgeLeft: number;
  peakEdgeRight: number;
  edgeSimilarity: number; // 0-100 %
  edgingSpeed: number;    // deg/s
  maxG: number;
  turnScore: number;      // CARV-inspirierter Ski:IQ (0-160)
  coachingTip: string;
  speedKmh: number;
  estRadiusM: number | null;
  lat: number | null;
  lon: number | null;
}

export interface LiveTelemetry {
  edgeLeft: number;
  edgeRight: number;
  edgeMean: number;
  gForce: number;
  edgingRate: number;
  skiIQ: number;
  turnCount: number;
  lastTurn: TurnSummary | null;
}

interface SensorFilterState {
  angle: number;
  zeroOffset: number;
  lastAccRawAngle: number;
  lastTs: number | null;
  gForce: number;
  edgingRate: number;
  sign: 1 | -1; // rechts standardmäßig -1 (gespiegelt montiert)
}

export class CarveEngine {
  private state: Record<BootSide, SensorFilterState> = {
    left:  { angle: 0, zeroOffset: 0, lastAccRawAngle: 0, lastTs: null, gForce: 1, edgingRate: 0, sign: 1 },
    right: { angle: 0, zeroOffset: 0, lastAccRawAngle: 0, lastTs: null, gForce: 1, edgingRate: 0, sign: -1 },
  };

  private activeDir: 'Links' | 'Rechts' | null = null;
  private turnStartMs = 0;
  private peakLeft = 0;
  private peakRight = 0;
  private maxRate = 0;
  private maxG = 1;
  private maxSpeedKmh = 0;
  private latestLat: number | null = null;
  private latestLon: number | null = null;
  private diffSum = 0;
  private sampleCount = 0;
  private smoothedEdge = 0;

  private turns: TurnSummary[] = [];
  private onTurnCompleted?: (turn: TurnSummary) => void;

  constructor(onTurnCompleted?: (turn: TurnSummary) => void) {
    this.onTurnCompleted = onTurnCompleted;
  }

  public invertSide(side: BootSide) {
    this.state[side].sign = this.state[side].sign === 1 ? -1 : 1;
  }

  /** Nullpunkt im geraden Stand auf flachem Schnee setzen */
  public calibrateZero() {
    (['left', 'right'] as BootSide[]).forEach((side) => {
      this.state[side].zeroOffset = this.state[side].lastAccRawAngle;
      this.state[side].angle = 0;
    });
    this.smoothedEdge = 0;
  }

  public resetSession() {
    this.turns = [];
    this.activeDir = null;
    this.maxSpeedKmh = 0;
    this.calibrateZero();
  }

  public ingest(
    side: BootSide,
    sample: ImuSample,
    speedKmh = 0,
    lat: number | null = null,
    lon: number | null = null
  ): LiveTelemetry {
    this.latestLat = lat;
    this.latestLon = lon;

    const s = this.state[side];
    const accZ = sample.accZ * s.sign;
    const gyroY = sample.asY * s.sign;

    const accMag = Math.sqrt(sample.accX ** 2 + sample.accY ** 2 + sample.accZ ** 2);
    const accAngleRaw = (Math.atan2(accZ, sample.accX) * 180) / Math.PI;
    s.lastAccRawAngle = accAngleRaw;
    s.gForce = accMag;
    s.edgingRate = gyroY;

    const accEst = accAngleRaw - s.zeroOffset;

    if (s.lastTs === null) {
      s.angle = accEst;
    } else {
      const dt = Math.min(0.2, Math.max(0.005, (sample.timestampMs - s.lastTs) / 1000));
      // Bei > 1.15g dominiert Zentrifugalkraft -> Gyroskop stark gewichten
      const alpha = Math.abs(accMag - 1.0) > 0.15 ? 0.995 : 0.90;
      s.angle = alpha * (s.angle + gyroY * dt) + (1 - alpha) * accEst;
    }
    s.lastTs = sample.timestampMs;

    this.updateTurnDetector(sample.timestampMs, speedKmh);
    return this.getSnapshot();
  }

  private updateTurnDetector(nowMs: number, speedKmh: number) {
    const eL = this.state.left.angle;
    const eR = this.state.right.angle;
    const eMean = 0.5 * (eL + eR);
    this.smoothedEdge = 0.75 * this.smoothedEdge + 0.25 * eMean;

    const currentG = Math.max(this.state.left.gForce, this.state.right.gForce);
    const currentRate = Math.abs(0.5 * (this.state.left.edgingRate + this.state.right.edgingRate));

    // Hysterese ±4° für sauberen Kantenwechsel
    const detectedDir: 'Links' | 'Rechts' | null =
      this.smoothedEdge < -4 ? 'Links' : this.smoothedEdge > 4 ? 'Rechts' : null;

    if (detectedDir && detectedDir !== this.activeDir) {
      this.finalizeActiveTurn(nowMs);
      this.activeDir = detectedDir;
      this.turnStartMs = nowMs;
      this.peakLeft = Math.abs(eL);
      this.peakRight = Math.abs(eR);
      this.maxRate = currentRate;
      this.maxG = currentG;
      this.maxSpeedKmh = speedKmh;
      this.diffSum = Math.abs(eL - eR);
      this.sampleCount = 1;
    } else if (this.activeDir) {
      this.peakLeft = Math.max(this.peakLeft, Math.abs(eL));
      this.peakRight = Math.max(this.peakRight, Math.abs(eR));
      this.maxRate = Math.max(this.maxRate, currentRate);
      this.maxG = Math.max(this.maxG, currentG);
      this.maxSpeedKmh = Math.max(this.maxSpeedKmh, speedKmh);
      this.diffSum += Math.abs(eL - eR);
      this.sampleCount++;
    }
  }

  private finalizeActiveTurn(endMs: number) {
    if (!this.activeDir || this.sampleCount < 5) return;
    const durationSec = (endMs - this.turnStartMs) / 1000;
    const peakAvg = 0.5 * (this.peakLeft + this.peakRight);

    if (durationSec < 0.6 || peakAvg < 10) return;

    const meanDiff = this.diffSum / this.sampleCount;
    const edgeSimilarity = Math.max(0, Math.min(100, 100 - meanDiff * 3.5));

    const angleScore = Math.min(160, (peakAvg / 55) * 145);
    const simScore = (edgeSimilarity / 100) * 155;
    const speedScore = Math.min(160, (this.maxRate / 120) * 150);
    const turnScore = Math.round(angleScore * 0.45 + simScore * 0.35 + speedScore * 0.2);

    const insidePeak = this.activeDir === 'Links' ? this.peakLeft : this.peakRight;
    const outsidePeak = this.activeDir === 'Links' ? this.peakRight : this.peakLeft;

    let coachingTip = 'Starker, paralleler Schwung!';
    if (outsidePeak - insidePeak > 6) {
      coachingTip = 'Innenski aktiver mit aufkanten (A-Frame reduzieren).';
    } else if (this.maxRate < 45) {
      coachingTip = 'Schnellerer Kantenwechsel aus der Auslösung.';
    } else if (peakAvg < 28) {
      coachingTip = 'Mehr Hüftknick für höheren Aufkantwinkel.';
    }

    const vMs = this.maxSpeedKmh / 3.6;
    const lateralG = Math.sqrt(Math.max(0, this.maxG * this.maxG - 1));
    const estRadiusM =
      this.maxSpeedKmh >= 12 && lateralG >= 0.2
        ? Number(((vMs * vMs) / (9.81 * lateralG)).toFixed(1))
        : null;

    const summary: TurnSummary = {
      id: this.turns.length + 1,
      direction: this.activeDir,
      durationSec: Number(durationSec.toFixed(2)),
      peakEdgeAvg: Number(peakAvg.toFixed(1)),
      peakEdgeLeft: Number(this.peakLeft.toFixed(1)),
      peakEdgeRight: Number(this.peakRight.toFixed(1)),
      edgeSimilarity: Math.round(edgeSimilarity),
      edgingSpeed: Math.round(this.maxRate),
      maxG: Number(this.maxG.toFixed(2)),
      turnScore,
      coachingTip,
      speedKmh: Number(this.maxSpeedKmh.toFixed(1)),
      estRadiusM,
      lat: this.latestLat,
      lon: this.latestLon,
    };

    this.turns.unshift(summary);
    this.onTurnCompleted?.(summary);
  }

  public getSnapshot(): LiveTelemetry {
    const avgIQ = this.turns.length
      ? Math.round(
          this.turns.slice(0, 10).reduce((a, t) => a + t.turnScore, 0) /
            Math.min(10, this.turns.length)
        )
      : 0;

    return {
      edgeLeft: Number(this.state.left.angle.toFixed(1)),
      edgeRight: Number(this.state.right.angle.toFixed(1)),
      edgeMean: Number(this.smoothedEdge.toFixed(1)),
      gForce: Number(Math.max(this.state.left.gForce, this.state.right.gForce).toFixed(2)),
      edgingRate: Math.round(
        0.5 * (Math.abs(this.state.left.edgingRate) + Math.abs(this.state.right.edgingRate))
      ),
      skiIQ: avgIQ,
      turnCount: this.turns.length,
      lastTurn: this.turns[0] ?? null,
    };
  }

  public getTurns(): TurnSummary[] {
    return this.turns;
  }
}