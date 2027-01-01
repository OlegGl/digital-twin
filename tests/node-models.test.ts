import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { TONE_INDEX } from '@/components/building/sensorModels';
import { NODE_EXTENT, NODE_KINDS, nodeGeometry, nodeHitScale, nodeKind } from '@/components/building/nodeModels';
import { NODE_KIND_LABELS } from '@/components/building/NodeKindIcon';
import { MEPNodeTypeEnum } from '@/lib/buildingSchema';

describe('system equipment 3D models', () => {
  it('covers every kind a building file can hold', () => {
    expect([...NODE_KINDS].sort()).toEqual([...MEPNodeTypeEnum.options].sort());
    for (const k of NODE_KINDS) expect(NODE_KIND_LABELS[k]).toBeTruthy();
  });

  it('has a different model for every kind', () => {
    const signatures = NODE_KINDS.map((k) => {
      const g = nodeGeometry(k);
      const size = g.boundingBox!.getSize(new THREE.Vector3());
      return `${g.getAttribute('position').count}:${size.x.toFixed(2)}:${size.y.toFixed(2)}:${size.z.toFixed(2)}`;
    });
    expect(new Set(signatures).size).toBe(NODE_KINDS.length);
  });

  it.each(NODE_KINDS)('%s is centred on the node and exactly its stated size', (k) => {
    const box = nodeGeometry(k).boundingBox!;
    const size = box.getSize(new THREE.Vector3());
    expect(Math.max(size.x, size.y, size.z)).toBeCloseTo(NODE_EXTENT[k], 5);
    expect(box.getCenter(new THREE.Vector3()).length()).toBeLessThan(1e-6);
    // The click box encloses the model.
    expect(nodeHitScale(k) * 6.5).toBeCloseTo(NODE_EXTENT[k], 5);
  });

  it.each(NODE_KINDS)('%s stays cheap: one shared geometry, at most three draw groups, system colour first', (k) => {
    const g = nodeGeometry(k);
    expect(nodeGeometry(k)).toBe(g);
    expect(g.groups.length).toBeGreaterThanOrEqual(1);
    expect(g.groups.length).toBeLessThanOrEqual(3);
    expect(g.groups[0].materialIndex).toBe(TONE_INDEX.main);
    expect(g.getAttribute('position').count / 3).toBeLessThan(1500); // triangles
  });

  it('keeps the old order of sizes: where a system starts is largest, fittings smallest', () => {
    expect(NODE_EXTENT.source).toBeGreaterThan(NODE_EXTENT.equipment);
    expect(NODE_EXTENT.equipment).toBeGreaterThan(NODE_EXTENT.panel);
    expect(NODE_EXTENT.panel).toBeGreaterThan(NODE_EXTENT.terminal);
    expect(NODE_EXTENT.terminal).toBeGreaterThan(NODE_EXTENT.junction);
  });

  it('draws an unknown kind as plain equipment instead of failing', () => {
    expect(nodeKind('something-new')).toBe('equipment');
    expect(nodeGeometry('something-new')).toBe(nodeGeometry('equipment'));
  });
});
