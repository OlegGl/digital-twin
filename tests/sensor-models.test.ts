import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SensorType, SENSOR_COLORS } from '@/types';
import { MODEL_EXTENT, TONE_INDEX, markerMaterials, sensorGeometry } from '@/components/building/sensorModels';

const types = Object.values(SensorType);

describe('sensor 3D models', () => {
  it('has a model for every sensor type, and no two types share one', () => {
    const signatures = types.map((t) => {
      const g = sensorGeometry(t);
      const size = g.boundingBox!.getSize(new THREE.Vector3());
      return `${g.getAttribute('position').count}:${size.x.toFixed(2)}:${size.y.toFixed(2)}:${size.z.toFixed(2)}`;
    });
    expect(new Set(signatures).size).toBe(types.length);
  });

  it.each(types)('%s fits the click target and is centred on the point', (t) => {
    const box = sensorGeometry(t).boundingBox!;
    const size = box.getSize(new THREE.Vector3());
    const centre = box.getCenter(new THREE.Vector3());
    expect(Math.max(size.x, size.y, size.z)).toBeLessThanOrEqual(MODEL_EXTENT + 1e-6);
    // Not a speck either: at least as tall or wide as the 5 ft cube it replaces.
    expect(Math.max(size.x, size.y, size.z)).toBeGreaterThanOrEqual(5);
    expect(centre.length()).toBeLessThan(1);
  });

  it.each(types)('%s stays cheap: one geometry, at most three draw groups, main colour first', (t) => {
    const g = sensorGeometry(t);
    expect(g.groups.length).toBeGreaterThanOrEqual(1);
    expect(g.groups.length).toBeLessThanOrEqual(3);
    expect(g.groups[0].materialIndex).toBe(TONE_INDEX.main);
    expect(g.getAttribute('position').count / 3).toBeLessThan(1500); // triangles
    expect(g.getAttribute('normal')).toBeDefined();
  });

  it('shares geometries and materials between sensors', () => {
    for (const t of types) expect(sensorGeometry(t)).toBe(sensorGeometry(t));
    const a = markerMaterials(SENSOR_COLORS[SensorType.HVAC], 'normal');
    expect(markerMaterials(SENSOR_COLORS[SensorType.HVAC], 'normal')).toBe(a);
    expect(markerMaterials(SENSOR_COLORS[SensorType.HVAC], 'hover')).not.toBe(a);
  });

  it('keeps the system colour as the main colour and uses neutral accents', () => {
    for (const t of types) {
      const [main, dark, light] = markerMaterials(SENSOR_COLORS[t], 'normal');
      expect(`#${main.color.getHexString()}`).toBe(SENSOR_COLORS[t].toLowerCase());
      for (const accent of [dark, light]) {
        const { r, g, b } = accent.color;
        // Slate grey: no channel far from the others (so never red, never violet).
        expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(0.1);
      }
    }
  });

  it('draws a prominent marker in the late pass, with the depth test on', () => {
    const [main] = markerMaterials('#f59e0b', 'prominent');
    expect(main.transparent).toBe(true);
    expect(main.depthTest).toBe(true);
    expect(markerMaterials(SENSOR_COLORS[SensorType.GAS], 'normal')[0].transparent).toBe(false);
  });
});
