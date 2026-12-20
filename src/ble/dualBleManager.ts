import { BleManager, Device, Subscription } from 'react-native-ble-plx';
import {
  WITMOTION_SERVICE_UUID,
  WITMOTION_NOTIFY_UUID,
  WITMOTION_WRITE_UUID,
  CMD_UNLOCK,
  CMD_RATE_50HZ,
  CMD_SAVE_CONFIG,
  bytesToBase64,
  parseWitMotionPacket,
  ImuSample,
} from './witmotionProtocol';

export type BootSide = 'left' | 'right';

export interface DiscoveredSensor {
  id: string;
  name: string;
  rssi: number | null;
}

type SampleCallback = (side: BootSide, sample: ImuSample) => void;
type StatusCallback = (side: BootSide, connected: boolean, deviceName?: string) => void;

class DualBleManager {
  private manager: BleManager;
  private devices: Record<BootSide, Device | null> = { left: null, right: null };
  private subscriptions: Record<BootSide, Subscription | null> = { left: null, right: null };
  private onSampleCb: SampleCallback | null = null;
  private onStatusCb: StatusCallback | null = null;

  constructor() {
    this.manager = new BleManager({
      restoreStateIdentifier: 'carveiq-dual-ble-central',
      restoreStateFunction: (restoredState) => {
        if (restoredState?.connectedPeripherals?.length) {
          console.log('[CarveIQ BLE] Restored peripherals:', restoredState.connectedPeripherals.length);
        }
      },
    });
  }

  public setCallbacks(onSample: SampleCallback, onStatus: StatusCallback) {
    this.onSampleCb = onSample;
    this.onStatusCb = onStatus;
  }

  public startScan(onFound: (sensor: DiscoveredSensor) => void, onError?: (err: string) => void) {
    const seen = new Set<string>();
    // Service-UUID explizit angeben, damit auch iOS-Background-Scans zuverlässig greifen
    this.manager.startDeviceScan(
      [WITMOTION_SERVICE_UUID],
      { allowDuplicates: false },
      (error, device) => {
        if (error) {
          onError?.(error.message);
          return;
        }
        if (!device) return;
        const name = device.name || device.localName || '';
        if (name.startsWith('WT901') && !seen.has(device.id)) {
          seen.add(device.id);
          onFound({ id: device.id, name, rssi: device.rssi });
        }
      }
    );
  }

  public stopScan() {
    this.manager.stopDeviceScan();
  }

  public async connectSensor(side: BootSide, deviceId: string, enable50Hz = true): Promise<void> {
    await this.disconnectSensor(side);

    const device = await this.manager.connectToDevice(deviceId, { autoConnect: false });
    await device.discoverAllServicesAndCharacteristics();
    this.devices[side] = device;

    device.onDisconnected(() => {
      this.devices[side] = null;
      this.subscriptions[side]?.remove();
      this.subscriptions[side] = null;
      this.onStatusCb?.(side, false);
    });

    // Optional direkt auf 50 Hz hochschalten
    if (enable50Hz) {
      await this.configure50Hz(device);
    }

    // Live-Stream abonnieren (FFE4 Notify)
    this.subscriptions[side] = device.monitorCharacteristicForService(
      WITMOTION_SERVICE_UUID,
      WITMOTION_NOTIFY_UUID,
      (error, characteristic) => {
        if (error || !characteristic?.value) return;
        const sample = parseWitMotionPacket(characteristic.value);
        if (sample) {
          this.onSampleCb?.(side, sample);
        }
      }
    );

    this.onStatusCb?.(side, true, device.name ?? deviceId);
  }

  private async configure50Hz(device: Device) {
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      await device.writeCharacteristicWithoutResponseForService(
        WITMOTION_SERVICE_UUID,
        WITMOTION_WRITE_UUID,
        bytesToBase64(CMD_UNLOCK)
      );
      await delay(50);
      await device.writeCharacteristicWithoutResponseForService(
        WITMOTION_SERVICE_UUID,
        WITMOTION_WRITE_UUID,
        bytesToBase64(CMD_RATE_50HZ)
      );
      await delay(50);
      await device.writeCharacteristicWithoutResponseForService(
        WITMOTION_SERVICE_UUID,
        WITMOTION_WRITE_UUID,
        bytesToBase64(CMD_SAVE_CONFIG)
      );
    } catch (err) {
      console.warn('[CarveIQ BLE] 50Hz-Konfiguration übersprungen:', err);
    }
  }

  public async disconnectSensor(side: BootSide) {
    this.subscriptions[side]?.remove();
    this.subscriptions[side] = null;
    const dev = this.devices[side];
    if (dev) {
      try {
        await this.manager.cancelDeviceConnection(dev.id);
      } catch {}
      this.devices[side] = null;
      this.onStatusCb?.(side, false);
    }
  }

  public async disconnectAll() {
    await Promise.all([this.disconnectSensor('left'), this.disconnectSensor('right')]);
  }
}

export const dualBleManager = new DualBleManager();
