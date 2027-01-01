'use client';

import { useMemo, type ReactNode } from 'react';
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

/**
 * How a floor is drawn relative to the view's focus:
 * `normal` — as built; `open` — the focused volume, with opaque levels made
 * see-through so the points inside can be seen and picked; `ghost` — outside
 * the focus, reduced to a faint outline. When one floor is picked it is `cut`
 * open (no slab above it) and the floors over it are `hidden`, like a section
 * through the building.
 */
export type FloorMode = 'normal' | 'open' | 'cut' | 'ghost' | 'hidden';

/** A click that was not the end of a camera drag. */
const isTap = (e: { delta: number }) => e.delta <= 4;
const PICK_VOLUME = { pickVolume: true };
const NO_RAYCAST = () => null;

function FloorVolume({ placed, structure, wireframe, mode = 'normal', emphasis, onPick }: {
  placed: PlacedFloor;
  structure?: StructureConfig;
  wireframe: boolean;
  mode?: FloorMode;
  /**
   * Fault focus (x-ray only): `core` floors hold the problem and are drawn
   * bright with a tinted plate; `involved` floors hold something relevant;
   * `ghost` floors are only there to place the others.
   */
  emphasis?: 'core' | 'involved' | 'ghost';
  /** Called when the volume itself is clicked (not a point inside it). */
  onPick?: () => void;
}) {
  const { floor, base } = placed;
  const slab = Math.min(1.4, floor.height * 0.15);
  const body = usePrism(floor.outline, floor.height - slab);
  const plate = usePrism(floor.outline, slab);
  const full = usePrism(floor.outline, floor.height);

  // Glass does not block the ray, so every volume behind the pointer hears the
  // click: only the nearest one picks, and never when a point is under the pointer.
  const pick = onPick
    ? (e: { delta: number; object: THREE.Object3D; intersections: Array<{ object: THREE.Object3D }> }) => {
        if (!isTap(e)) return;
        if (e.intersections.some((i) => i.object.userData.sensorPoint)) return;
        const nearest = e.intersections.find((i) => i.object.userData.pickVolume);
        if (nearest && nearest.object !== e.object) return;
        onPick();
      }
    : undefined;

  if (mode === 'hidden') return null;

  if (wireframe && emphasis) {
    const core = emphasis === 'core';
    return (
      <group position={[0, base, 0]} rotation={ROT}>
        {/* Only the floors that hold the problem get a tinted volume: fifty see-through volumes are costly and say nothing. */}
        {core && (
          <mesh geometry={full.geometry} raycast={NO_RAYCAST}>
            <meshBasicMaterial color="#9fc6ee" transparent opacity={0.07} side={THREE.DoubleSide} depthWrite={false} />
          </mesh>
        )}
        <lineSegments geometry={full.edges}>
          <lineBasicMaterial color={core ? '#cfe6ff' : '#4a6a8a'} transparent opacity={core ? 0.75 : emphasis === 'involved' ? 0.3 : 0.09} />
        </lineSegments>
      </group>
    );
  }

  if (wireframe || mode === 'ghost') {
    const ghost = mode === 'ghost';
    const focused = wireframe && (mode === 'open' || mode === 'cut');
    return (
      <group position={[0, base, 0]} rotation={ROT}>
        <mesh geometry={full.geometry} onClick={pick} userData={PICK_VOLUME}>
          <meshBasicMaterial color="#6688aa" transparent opacity={focused ? 0.06 : 0.025} side={THREE.DoubleSide} depthWrite={false} />
        </mesh>
        <lineSegments geometry={full.edges}>
          <lineBasicMaterial
            color={focused ? '#8fb8de' : '#4a6a8a'}
            transparent
            opacity={ghost ? 0.13 : focused ? 0.55 : floor.type === 'parking' ? 0.18 : 0.3}
          />
        </lineSegments>
      </group>
    );
  }

  const cladding = structure?.color ?? DEFAULT_BODY;
  const glass = structure?.glassColor ?? DEFAULT_GLASS;
  // In focus, parking and plant levels open up so their points can be seen and picked.
  const cut = mode === 'cut';
  const opened = (mode === 'open' || cut) && isOpaqueFloor(floor);
  const solid = isOpaqueFloor(floor) && !opened;
  const storefront = floor.type === 'retail' || floor.type === 'lobby';

  return (
    <group position={[0, base, 0]}>
      <group rotation={ROT}>
        <mesh
          geometry={body.geometry}
          castShadow={solid}
          receiveShadow={solid}
          {...(solid ? OCCLUDE : {})}
          userData={PICK_VOLUME}
          onClick={solid ? (e) => { e.stopPropagation(); pick?.(e); } : pick}
        >
          {solid ? (
            <meshStandardMaterial color={floor.type === 'parking' ? '#3d3d44' : '#77736c'} metalness={0.15} roughness={0.85} />
          ) : opened ? (
            <meshStandardMaterial
              color={floor.type === 'parking' ? '#5a5a66' : '#8a857c'}
              metalness={0.1}
              roughness={0.8}
              transparent
              opacity={0.22}
              depthWrite={false}
            />
          ) : (
            // Glazing is see-through so the sensor markers inside each floor stay visible.
            <meshStandardMaterial
              color={glass}
              metalness={0.6}
              roughness={storefront ? 0.12 : 0.22}
              emissive={glass}
              emissiveIntensity={storefront ? 0.25 : 0.1}
              transparent
              opacity={cut ? 0.14 : storefront ? 0.3 : 0.24}
              depthWrite={false}
            />
          )}
        </mesh>
        <lineSegments geometry={body.edges}>
          <lineBasicMaterial color="#9fc3d0" transparent opacity={0.28} />
        </lineSegments>
      </group>
      {/* A cut floor has no slab over it: the points inside are seen from above. */}
      {!cut && <group position={[0, floor.height - slab, 0]} rotation={ROT}>
        <mesh geometry={plate.geometry} castShadow receiveShadow {...(solid ? OCCLUDE : {})}>
          <meshStandardMaterial
            color={solid ? '#5a5a60' : cladding}
            metalness={0.05}
            roughness={0.9}
            transparent={!solid}
            opacity={solid ? 1 : 0.62}
          />
        </mesh>
      </group>}
      {cut && (
        <group position={[0, 0.2, 0]} rotation={ROT}>
          <mesh geometry={plate.geometry} receiveShadow>
            <meshStandardMaterial color={cladding} metalness={0.05} roughness={0.9} transparent opacity={0.5} depthWrite={false} />
          </mesh>
        </group>
      )}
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
  // (`wireframe` is also set for raised features while a structure is focused.)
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
  /** The structure (and optionally one of its floors) the view is focused on: everything else is ghosted. */
  focusStructureId?: string | null;
  focusFloorId?: string | null;
  /** Ground-level site features are reduced to outlines (the focus is below them). */
  ghostSite?: boolean;
  /** A structure's volume was clicked. */
  onStructurePick?: (structureId: string) => void;
  /** Replaces the plain name label of a structure (interactive world markers). */
  renderStructureLabel?: (structure: StructureConfig) => ReactNode;
  /** Fault focus: floors that hold the problem (`core`) or something relevant (`involved`); every other floor is ghosted. X-ray only. */
  floorEmphasis?: ReadonlyMap<string, 'core' | 'involved'>;
}

export default function ConfigBuildingModel({
  config,
  wireframe = false,
  showLabels = true,
  hideLabelFor,
  focusStructureId = null,
  focusFloorId = null,
  ghostSite = false,
  onStructurePick,
  renderStructureLabel,
  floorEmphasis,
}: Props) {
  const placed = useMemo(() => placeFloors(config), [config]);
  const structures = useMemo(
    () => new Map((config.structures ?? []).map((s) => [s.id, s])),
    [config.structures],
  );
  const features = config.site?.features ?? [];
  const focusBase = placed.find((p) => p.floor.id === focusFloorId)?.base ?? Infinity;

  return (
    <group>
      {features.map((f) => (
        <SiteFeature
          key={f.id}
          feature={f}
          // Roofs, terraces and canopies step back with the structures they sit on.
          wireframe={wireframe || ghostSite || (!!focusStructureId && f.elevation > 1)}
        />
      ))}
      {placed.map((p) => (
        <FloorVolume
          key={p.floor.id}
          placed={p}
          structure={p.floor.structureId ? structures.get(p.floor.structureId) : undefined}
          wireframe={wireframe}
          emphasis={floorEmphasis ? floorEmphasis.get(p.floor.id) ?? 'ghost' : undefined}
          mode={
            !focusStructureId
              ? 'normal'
              : p.floor.structureId !== focusStructureId
                ? 'ghost'
                : !focusFloorId
                  ? 'open'
                  : p.floor.id === focusFloorId
                    ? 'cut'
                    : p.base > focusBase
                      ? 'hidden'
                      : 'ghost'
          }
          onPick={
            onStructurePick && p.floor.structureId && p.floor.structureId !== focusStructureId
              ? () => onStructurePick(p.floor.structureId as string)
              : undefined
          }
        />
      ))}
      {showLabels &&
        (config.structures ?? []).map((s) =>
          s.id === hideLabelFor ? null : renderStructureLabel ? (
            <group key={s.id}>{renderStructureLabel(s)}</group>
          ) : s.label ? (
            <Label key={s.id} position={[s.label.x, s.label.y, s.label.z]} text={s.name} />
          ) : null,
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
