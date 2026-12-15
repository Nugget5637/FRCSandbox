import { describe, expect, it } from 'vitest';
import { storageDisplayMode, storageLightColor } from './hud';

describe('storageDisplayMode', () => {
  it('shows a running number for roomy robots (capacity >= 3)', () => {
    expect(storageDisplayMode(3)).toBe('number');
    expect(storageDisplayMode(8)).toBe('number');
    // A REBUILT-style high-capacity robot counts pieces.
    expect(storageDisplayMode(40)).toBe('number');
  });

  it('shows a light for low-capacity pick-and-place robots (capacity <= 2)', () => {
    // REEFSCAPE holds one coral: a light, not a number.
    expect(storageDisplayMode(1)).toBe('light');
    expect(storageDisplayMode(2)).toBe('light');
  });
});

describe('storageLightColor', () => {
  it('is green while a slot is open (held < capacity)', () => {
    expect(storageLightColor(0, 1)).toBe('green');
    expect(storageLightColor(1, 2)).toBe('green');
  });

  it('is red once the robot is full (held >= capacity)', () => {
    expect(storageLightColor(1, 1)).toBe('red');
    expect(storageLightColor(2, 2)).toBe('red');
    // Over-full (shouldn't happen, but stays red) also reads as full.
    expect(storageLightColor(3, 2)).toBe('red');
  });
});
