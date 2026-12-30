import { describe, expect, it } from 'vitest';
import { sensorOrigin } from '@/components/DataOrigin';

describe('sensorOrigin', () => {
  it('marks a sensor fed by the building as real', () => {
    expect(sensorOrigin({ realSensorIds: ['a', 'b'] }, 'a')).toBe('real');
  });

  it('marks every other sensor as test data', () => {
    expect(sensorOrigin({ realSensorIds: ['a'] }, 'c')).toBe('test');
    expect(sensorOrigin({}, 'a')).toBe('test');
    expect(sensorOrigin(null, 'a')).toBe('test');
  });
});
