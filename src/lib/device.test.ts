import { describe, expect, it } from 'vitest';
import { deviceOf, type DeviceSigns } from './device';

const mouse: DeviceSigns = { ua: '', platform: 'Win32', touchPoints: 0, coarse: false, anyFine: true, shortSide: 1080 };
const finger: DeviceSigns = { ...mouse, touchPoints: 5, coarse: true, anyFine: false };
const UA = {
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  chromebook: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  pixel: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  androidTablet: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  firefoxPhone: 'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0',
};

describe('telling computers from phones and tablets', () => {
  it('lets every computer in', () => {
    expect(deviceOf({ ...mouse, ua: UA.windows })).toBe('computer');
    expect(deviceOf({ ...mouse, ua: UA.mac, platform: 'MacIntel' })).toBe('computer');
    expect(deviceOf({ ...mouse, ua: UA.linux, platform: 'Linux x86_64' })).toBe('computer');
    expect(deviceOf({ ...mouse, ua: UA.chromebook, platform: 'Linux x86_64', touchPoints: 10 })).toBe('computer');
  });
  it('lets in computers that also have a touch screen, or a very small one', () => {
    expect(deviceOf({ ...mouse, ua: UA.windows, touchPoints: 10 })).toBe('computer');
    expect(deviceOf({ ...finger, ua: UA.windows, anyFine: true })).toBe('computer');
    expect(deviceOf({ ...mouse, ua: UA.windows, shortSide: 480 })).toBe('computer');
  });
  it('recognises phones and tablets', () => {
    for (const ua of [UA.iphone, UA.pixel, UA.androidTablet, UA.firefoxPhone]) expect(deviceOf({ ...finger, ua, platform: 'Linux armv81', shortSide: 390 })).toBe('mobile');
  });
  it('is not fooled by an iPad or a phone asking for the desktop site', () => {
    expect(deviceOf({ ...finger, ua: UA.mac, platform: 'MacIntel', shortSide: 820 })).toBe('mobile');
    expect(deviceOf({ ...mouse, ua: UA.mac, platform: 'MacIntel', touchPoints: 5, shortSide: 820 })).toBe('mobile'); // with a trackpad
    expect(deviceOf({ ...finger, ua: UA.linux, platform: 'Linux armv81', shortSide: 412 })).toBe('mobile');
    expect(deviceOf({ ...finger, ua: UA.linux, platform: 'Linux armv81', shortSide: 412, anyFine: true })).toBe('mobile'); // with a pen
  });
  it('asks a convertible without its keyboard to attach one', () => {
    expect(deviceOf({ ...finger, ua: UA.windows })).toBe('touch');
    expect(deviceOf({ ...finger, ua: UA.linux, platform: 'Linux armv81', shortSide: 800 })).toBe('touch');
  });
});
