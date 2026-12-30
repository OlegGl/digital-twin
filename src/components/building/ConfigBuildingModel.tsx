'use client';

import { useMemo } from 'react';
import { Html } from '@react-three/drei';
import * as THREE from 'three';
import type { BuildingConfig, FloorConfig, SiteFeatureConfig, StructureConfig } from '@/lib/buildingSchema';

/**
 * Data-driven massing model: every floor is extruded from its outline, so any
 * building in the store renders — including multi-structure sites where floors
 * carry a `structureId` and an explicit `elevation`.
 */

export interface PlacedFloor {
  floor: FloorConfig;
  base: number;
}

/** Resolve each floor's base height: explicit `elevation`, else stacked by number. */
export function placeFloors(config: BuildingConfig): PlacedFloor[] {
  const sorted = [...config.floors].sort((a, b) => a.number - b.number);
  let stackY = 0;
  return sorted.map((floor) => {
    if (typeof floor.elevation === 'number') return { floor, base: floor.elevation };
    const base = stackY;
    stackY += floor.height;
    return { floor, base };
  });
}

/** Highest point of the model, used for camera and label placement. */
export function modelTop(config: BuildingConfig): number {
  return placeFloors(config).reduce((top, p) => Math.max(top, p.base + p.floor.height), 0);
}

function usePrism(outline: [number, number][], height: number) {
  return useMemo(() => {
    const shape = new THREE.Shape();
    // Shape lives in XY and is rotated onto XZ below; negate z so that the
    // outline's z matches world z (the same frame sensors and MEP nodes use).
    outline.forEach(([x, z], i) => (i === 0 ? shape.moveTo(x, -z) : shape.lineTo(x, -z)));
    shape.closePath();
    const geometry = new THREE.ExtrudeGeometry(shape, { steps: 1, depth: height, bevelEnabled: false });
    return { geometry, edges: new THREE.EdgesGeometry(geometry, 20) };
  }, [outline, height]);
}

const ROT: [number, number, number] = [-Math.PI / 2, 0, 0];

/**
 * Opaque geometry swallows pointer events, so a sensor that cannot be seen
 * behind it cannot be hovered or clicked through it either.
 */
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
export const OCCLUDE = { onPointerOver: stop, onPointerMove: stop, onClick: stop } as const;

/** Floors drawn as opaque volumes: sensors inside them are not visible in the normal view. */
export function isOpaqueFloor(floor: FloorConfig): boolean {
  return floor.type === 'parking' || floor.type === 'mechanical';
}

const DEFAULT_BODY = '#a09888';
const DEFAULT_GLASS = '#7aa7b5';

function FloorVolume({ placed, structure, wireframe }: {
  placed: PlacedFloor;
  structure?: StructureConfig;
  wireframe: boolean;
}) {
  const { floor, base } = placed;
  const slab = Math.min(1.4, floor.height * 0.15);
  const body = usePrism(floor.outline, floor.height - slab);
  const plate = usePrism(floor.outline, slab);
  const full = usePrism(floor.outline, floor.height);

  if (wireframe) {
    return (
      <group position={[0, base, 0]} rotation={ROT}>
        <mesh geometry={full.geometry}>
          <meshBasicMaterial color="#6688aa" transparent opacity={0.025} side={THREE.DoubleSide} depthWrite={false} />
        </mesh>
        <lineSegments geometry={full.edges}>
          <lineBasicMaterial color="#4a6a8a" transparent opacity={floor.type === 'parking' ? 0.18 : 0.3} />
        </lineSegments>
      </group>
    );
  }

  const cladding = structure?.color ?? DEFAULT_BODY;
  const glass = structure?.glassColor ?? DEFAULT_GLASS;
  const solid = isOpaqueFloor(floor);
  const storefront = floor.type === 'retail' || floor.type === 'lobby';

  return (
    <group position={[0, base, 0]}>
      <group rotation={ROT}>
        <mesh geometry={body.geometry} castShadow={solid} receiveShadow={solid} {...(solid ? OCCLUDE : {})}>
          {solid ? (
            <meshStandardMaterial color={floor.type === 'parking' ? '#3d3d44' : '#77736c'} metalness={0.15} roughness={0.85} />
          ) : (
            // Glazing is see-through so the sensor cubes inside each floor stay visible.
            <meshStandardMaterial
              color={glass}
              metalness={0.6}
              roughness={storefront ? 0.12 : 0.22}
              emissive={glass}
              emissiveIntensity={storefront ? 0.25 : 0.1}
              transparent
              opacity={storefront ? 0.3 : 0.24}
              depthWrite={false}
            />
          )}
        </mesh>
        <lineSegments geometry={body.edges}>
          <lineBasicMaterial color="#9fc3d0" transparent opacity={0.28} />
        </lineSegments>
      </group>
      <group position={[0, floor.height - slab, 0]} rotation={ROT}>
        <mesh geometry={plate.geometry} castShadow receiveShadow {...(solid ? OCCLUDE : {})}>
          <meshStandardMaterial
            color={solid ? '#5a5a60' : cladding}
            metalness={0.05}
            roughness={0.9}
            transparent={!solid}
            opacity={solid ? 1 : 0.62}
          />
        </mesh>
      </group>
    </group>
  );
}

const FEATURE_COLORS: Record<SiteFeatureConfig['kind'], string> = {
  road: '#1b1b27',
  plaza: '#77705f',
  green: '#4a6b3a',
  canopy: '#a6cfdc',
};

function SiteFeature({ feature, wireframe }: { feature: SiteFeatureConfig; wireframe: boolean }) {
  const prism = usePrism(feature.outline, feature.height);
  if (wireframe) {
    if (feature.kind === 'road') return null;
    return (
      <group position={[0, feature.elevation, 0]} rotation={ROT}>
        <lineSegments geometry={prism.edges}>
          <lineBasicMaterial color="#3a5a7a" transparent opacity={0.2} />
        </lineSegments>
      </group>
    );
  }
  const canopy = feature.kind === 'canopy';
  return (
    <group position={[0, feature.elevation, 0]} rotation={ROT}>
      <mesh geometry={prism.geometry} receiveShadow castShadow={feature.kind !== 'road'} {...(canopy ? {} : OCCLUDE)}>
        <meshStandardMaterial
          color={FEATURE_COLORS[feature.kind]}
          metalness={canopy ? 0.5 : 0.05}
          roughness={canopy ? 0.2 : 0.95}
          transparent={canopy}
          opacity={canopy ? 0.6 : 1}
        />
      </mesh>
    </group>
  );
}

function Label({ position, text, subtle }: { position: [number, number, number]; text: string; subtle?: boolean }) {
  return (
    <Html position={position} center zIndexRange={[10, 0]} style={{ pointerEvents: 'none' }}>
      <div
        className={`whitespace-nowrap rounded border px-1.5 py-0.5 backdrop-blur-sm ${
          subtle
            ? 'border-gray-800/60 bg-[#0a0a0f]/60 text-[9px] text-gray-400'
            : 'border-gray-700 bg-[#111118]/85 text-[10px] font-medium text-gray-100'
        }`}
      >
        {text}
      </div>
    </Html>
  );
}

function outlineCentre(outline: [number, number][]): [number, number] {
  const n = outline.length;
  return [outline.reduce((s, p) => s + p[0], 0) / n, outline.reduce((s, p) => s + p[1], 0) / n];
}

interface Props {
  config: BuildingConfig;
  wireframe?: boolean;
  showLabels?: boolean;
  /** Structure whose floating name label is not drawn (it is already named elsewhere in the scene). */
  hideLabelFor?: string;
}

export default function ConfigBuildingModel({ config, wireframe = false, showLabels = true, hideLabelFor }: Props) {
  const placed = useMemo(() => placeFloors(config), [config]);
  const structures = useMemo(
    () => new Map((config.structures ?? []).map((s) => [s.id, s])),
    [config.structures],
  );
  const features = config.site?.features ?? [];

  return (
    <group>
      {features.map((f) => (
        <SiteFeature key={f.id} feature={f} wireframe={wireframe} />
      ))}
      {placed.map((p) => (
        <FloorVolume
          key={p.floor.id}
          placed={p}
          structure={p.floor.structureId ? structures.get(p.floor.structureId) : undefined}
          wireframe={wireframe}
        />
      ))}
      {showLabels &&
        (config.structures ?? []).map((s) =>
          s.label && s.id !== hideLabelFor ? <Label key={s.id} position={[s.label.x, s.label.y, s.label.z]} text={s.name} /> : null,
        )}
      {showLabels &&
        features
          .filter((f) => f.label)
          .map((f) => {
            const [x, z] = outlineCentre(f.outline);
            return <Label key={f.id} position={[x, f.elevation + f.height + 6, z]} text={f.name} subtle />;
          })}
    </group>
  );
}
