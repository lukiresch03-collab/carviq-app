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
  private manager: BleManager | null = null;
  private devices: Record<BootSide, Device | null> = { left: null, right: null };
  private subscriptions: Record<BootSide, Subscription | null> = { left: null, right: null };
  private onSampleCb: SampleCallback | null = null;
  private onStatusCb: StatusCallback | null = null;

  private getManager(): BleManager {
    if (!this.manager) {
      this.manager = new BleManager();
    }
    return this.manager;
  }

  public setCallbacks(onSample: SampleCallback, onStatus: StatusCallback) {
    this.onSampleCb = onSample;
    this.onStatusCb = onStatus;
  }

  public startScan(onFound: (sensor: DiscoveredSensor) => void, onError?: (err: string) => void) {
    const seen = new Set<string>();
    this.getManager().startDeviceScan(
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
    this.manager?.stopDeviceScan();
  }

  public async connectSensor(side: BootSide, deviceId: string, enable50Hz = true): Promise<void> {
    await this.disconnectSensor(side);

    const device = await this.getManager().connectToDevice(deviceId, { autoConnect: false });
    await device.discoverAllServicesAndCharacteristics();
    this.devices[side] = device;

    device.onDisconnected(() => {
      this.devices[side] = null;
      this.subscriptions[side]?.remove();
      this.subscriptions[side] = null;
      this.onStatusCb?.(side, false);
    });

    if (enable50Hz) {
      await this.configure50Hz(device);
    }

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
        await this.manager?.cancelDeviceConnection(dev.id);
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
