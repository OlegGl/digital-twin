'use client';

import { useState, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import * as THREE from 'three';
import { SystemNode, SENSOR_COLORS, SENSOR_LABELS } from '@/types';
import { MODEL_EXTENT, markerMaterials } from './sensorModels';
import { nodeGeometry, nodeHitScale } from './nodeModels';

interface Props {
  node: SystemNode;
  onClick: (node: SystemNode) => void;
  /** Drawn faintly, as context behind something else. */
  dim?: boolean;
}

// The click / hover target is a box round the model, so thin models are as easy to hit as bulky ones.
const HIT_BOX = new THREE.BoxGeometry(MODEL_EXTENT, MODEL_EXTENT, MODEL_EXTENT);
const HIT_MATERIAL = new THREE.MeshBasicMaterial({ visible: false });
// The model itself never intercepts pointer events.
const noRaycast = () => null;

/** One piece of equipment on a system: the 3D model of its kind, in the colour of its system. */
export default function SystemNode3D({ node, onClick, dim = false }: Props) {
  const [hovered, setHovered] = useState(false);
  const bodyRef = useRef<THREE.Group>(null);
  const color = SENSOR_COLORS[node.systemType];
  // Shared by every node with the same colour and look — nothing is created per node.
  const materials = markerMaterials(color, hovered ? 'hover' : dim ? 'dim' : 'normal');

  useFrame(() => {
    if (!bodyRef.current) return;
    const target = hovered ? 1.5 : 1;
    const s = bodyRef.current.scale.x;
    bodyRef.current.scale.setScalar(s + (target - s) * 0.15);
  });

  return (
    <group position={[node.position.x, node.position.y, node.position.z]}>
      <group ref={bodyRef}>
        <mesh
          geometry={HIT_BOX}
          material={HIT_MATERIAL}
          scale={nodeHitScale(node.nodeType)}
          onPointerOver={(e) => {
            e.stopPropagation();
            setHovered(true);
            document.body.style.cursor = 'pointer';
          }}
          onPointerOut={() => {
            setHovered(false);
            document.body.style.cursor = 'auto';
          }}
          onClick={(e) => {
            e.stopPropagation();
            onClick(node);
          }}
        />
        <mesh geometry={nodeGeometry(node.nodeType)} material={materials} raycast={noRaycast} />
      </group>

      {/* Hover tooltip */}
      {hovered && (
        <Html distanceFactor={150} style={{ pointerEvents: 'none' }}>
          <div className="bg-[#111118]/95 border border-gray-700 rounded-lg px-3 py-2 text-xs whitespace-nowrap backdrop-blur-sm min-w-[180px]">
            <div className="flex items-center gap-2 mb-1">
              <div
                className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                style={{ backgroundColor: color }}
              />
              <span className="text-[10px] text-gray-400 uppercase tracking-wider">
                {SENSOR_LABELS[node.systemType]}
              </span>
            </div>
            <div className="font-medium text-white text-sm">{node.name}</div>
            <div className="text-gray-500 text-[10px] mt-0.5">
              Floor {node.floor === 8 ? 'Penthouse' : node.floor} · {node.nodeType}
            </div>
            <div className="text-gray-400 text-[10px] mt-1 max-w-[220px] leading-relaxed line-clamp-2">
              {node.description.split(' — ')[0]}
            </div>
          </div>
        </Html>
      )}
    </group>
  );
}
