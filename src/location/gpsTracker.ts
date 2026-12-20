import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';

const GPS_TASK_NAME = 'CARVEIQ_BACKGROUND_GPS_TASK';

export interface GpsSnapshot {
  timestampMs: number;
  lat: number | null;
  lon: number | null;
  altitudeM: number | null;
  speedKmh: number;
  maxSpeedKmh: number;
  distanceM: number;
  verticalDropM: number;
  accuracyM: number | null;
}

type GpsListener = (snap: GpsSnapshot) => void;

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

class GpsTracker {
  private listener: GpsListener | null = null;
  private snapshot: GpsSnapshot = {
    timestampMs: 0,
    lat: null,
    lon: null,
    altitudeM: null,
    speedKmh: 0,
    maxSpeedKmh: 0,
    distanceM: 0,
    verticalDropM: 0,
    accuracyM: null,
  };

  public setListener(cb: GpsListener | null) {
    this.listener = cb;
  }

  public getLatest(): GpsSnapshot {
    return this.snapshot;
  }

  public resetRunMetrics() {
    this.snapshot = {
      ...this.snapshot,
      maxSpeedKmh: 0,
      distanceM: 0,
      verticalDropM: 0,
    };
  }

  public ingestLocations(locations: Location.LocationObject[]) {
    for (const loc of locations) {
      const { latitude, longitude, altitude, speed, accuracy } = loc.coords;

      // Grobe GPS-Ausreißer (> 25 m Ungenauigkeit) ignorieren
      if (accuracy !== null && accuracy > 25) continue;

      const rawSpeedKmh = speed !== null && speed > 0 ? speed * 3.6 : 0;
      // Leichtes EMA-Smoothing gegen GPS-Jitter
      const smoothedSpeed =
        rawSpeedKmh < 1.5 ? 0 : this.snapshot.speedKmh * 0.35 + rawSpeedKmh * 0.65;

      let addDist = 0;
      if (this.snapshot.lat !== null && this.snapshot.lon !== null) {
        const d = haversineMeters(this.snapshot.lat, this.snapshot.lon, latitude, longitude);
        if (d >= 1.5 && d < 120) addDist = d;
      }

      let addDrop = 0;
      if (this.snapshot.altitudeM !== null && altitude !== null) {
        const diff = this.snapshot.altitudeM - altitude;
        // Nur echte Abfahrt zählen (Rauschfilter 0.5–30 m pro Update)
        if (diff > 0.5 && diff < 30) addDrop = diff;
      }

      this.snapshot = {
        timestampMs: loc.timestamp || Date.now(),
        lat: latitude,
        lon: longitude,
        altitudeM: altitude !== null ? Number(altitude.toFixed(1)) : this.snapshot.altitudeM,
        speedKmh: Number(smoothedSpeed.toFixed(1)),
        maxSpeedKmh: Number(Math.max(this.snapshot.maxSpeedKmh, smoothedSpeed).toFixed(1)),
        distanceM: Math.round(this.snapshot.distanceM + addDist),
        verticalDropM: Math.round(this.snapshot.verticalDropM + addDrop),
        accuracyM: accuracy !== null ? Math.round(accuracy) : null,
      };
    }

    this.listener?.(this.snapshot);
  }

  public async start(): Promise<boolean> {
    const fg = await Location.requestForegroundPermissionsAsync();
    if (fg.status !== 'granted') return false;

    const bg = await Location.requestBackgroundPermissionsAsync();
    const hasStarted = await Location.hasStartedLocationUpdatesAsync(GPS_TASK_NAME);
    if (hasStarted) return true;

    if (bg.status === 'granted') {
      await Location.startLocationUpdatesAsync(GPS_TASK_NAME, {
        accuracy: Location.Accuracy.BestForNavigation,
        timeInterval: 500,
        distanceInterval: 1,
        activityType: Location.ActivityType.Fitness,
        showsBackgroundLocationIndicator: true,
        pausesUpdatesAutomatically: false,
      });
    } else {
      // Fallback: Nur Vordergrund-Tracking, falls "Immer erlauben" abgelehnt wurde
      await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 500, distanceInterval: 1 },
        (loc) => this.ingestLocations([loc])
      );
    }
    return true;
  }

  public async stop() {
    const hasStarted = await Location.hasStartedLocationUpdatesAsync(GPS_TASK_NAME);
    if (hasStarted) {
      await Location.stopLocationUpdatesAsync(GPS_TASK_NAME);
    }
  }
}

export const gpsTracker = new GpsTracker();

TaskManager.defineTask(GPS_TASK_NAME, async ({ data, error }) => {
  if (error || !data) return;
  const { locations } = data as { locations: Location.LocationObject[] };
  if (locations?.length) {
    gpsTracker.ingestLocations(locations);
  }
});