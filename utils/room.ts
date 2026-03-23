import * as THREE from "three";

export function createSpatialEnvironment(activeTexture: THREE.Texture) {
  const group = new THREE.Group();

  const SW = 10;          // Screen Width
  const SH = 6.25;        // Screen Height
  const D = 12;           // Depth

  // --- Video Material ---
  const videoMat = new THREE.MeshBasicMaterial({ 
    map: activeTexture, 
    side: THREE.FrontSide, 
    toneMapped: false 
  });

  // --- Walls (The Projection) ---
  const back = new THREE.Mesh(new THREE.PlaneGeometry(SW, SH), videoMat);
  back.position.z = -D; 
  group.add(back);

  const left = new THREE.Mesh(new THREE.PlaneGeometry(D, SH), videoMat);
  left.position.set(-SW/2, 0, -D/2);
  left.rotation.y = Math.PI / 2; 
  group.add(left);

  const right = new THREE.Mesh(new THREE.PlaneGeometry(D, SH), videoMat);
  right.position.set(SW/2, 0, -D/2);
  right.rotation.y = -Math.PI / 2;
  group.add(right);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(SW, D), videoMat);
  floor.position.set(0, -SH/2, -D/2);
  floor.rotation.x = -Math.PI / 2; 
  group.add(floor);

  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(SW, D), videoMat);
  ceil.position.set(0, SH/2, -D/2);
  ceil.rotation.x = Math.PI / 2;
  group.add(ceil);

  // --- Neon Cage (The Structure) ---
  const boxGeo = new THREE.BoxGeometry(SW, SH, D);
  const edges = new THREE.EdgesGeometry(boxGeo);
  const lineMat = new THREE.LineBasicMaterial({ 
    color: 0x00f3ff, 
    transparent: true, 
    opacity: 0.5 
  });
  const cage = new THREE.LineSegments(edges, lineMat);
  cage.position.z = -D/2;
  group.add(cage);

  // --- Audio Reactive Grid (Floor) ---
  const floorGrid = new THREE.GridHelper(SW, 20, 0x00f3ff, 0x111111);
  floorGrid.position.set(0, -SH/2 + 0.05, -D/2);
  floorGrid.scale.z = D/SW; 
  floorGrid.userData = { type: 'reactive-grid' }; 
  group.add(floorGrid);

  // --- Floating Data Particles ---
  const particlesGeo = new THREE.BufferGeometry();
  const count = 600; 
  const positions = new Float32Array(count * 3);
  
  for(let i=0; i<count; i++) {
    positions[i * 3] = (Math.random() - 0.5) * SW * 1.8; 
    positions[i * 3 + 1] = (Math.random() - 0.5) * SH * 1.8; 
    positions[i * 3 + 2] = -Math.random() * D; 
  }
  
  particlesGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  
  const particleMat = new THREE.PointsMaterial({
    color: 0x00f3ff,
    size: 0.08,
    transparent: true,
    opacity: 0.8,
    blending: THREE.AdditiveBlending
  });

  const particles = new THREE.Points(particlesGeo, particleMat);
  particles.userData = { 
    type: 'particles', 
    originalPositions: Float32Array.from(positions) 
  };
  group.add(particles);

  // --- Organic Web (Hand Interaction) ---
  // We create a line segment mesh with a dynamic buffer
  // Max connections estimate: 10 fingers * 10 fingers = 100 lines * 2 verts * 3 floats
  const maxLines = 200;
  const webGeo = new THREE.BufferGeometry();
  const webPositions = new Float32Array(maxLines * 2 * 3); // 2 points per line, 3 coords
  webGeo.setAttribute('position', new THREE.BufferAttribute(webPositions, 3));
  webGeo.setDrawRange(0, 0); // Start empty

  const webMat = new THREE.LineBasicMaterial({
    color: 0xff0055, // Neon Pink for interaction
    transparent: true,
    opacity: 0.8,
    blending: THREE.AdditiveBlending
  });

  const webMesh = new THREE.LineSegments(webGeo, webMat);
  webMesh.userData = { type: 'hand-web' };
  group.add(webMesh);

  return { group, cage, floorGrid, particles, webMesh };
}

// Helper to update web based on hand landmarks
export function updateHandWeb(webMesh: THREE.LineSegments, hands: any[], screenW: number, screenH: number) {
  if (!webMesh || hands.length === 0) {
    webMesh.geometry.setDrawRange(0, 0);
    return;
  }

  // 1. Extract Fingertips from all hands
  // Indices: Thumb(4), Index(8), Middle(12), Ring(16), Pinky(20)
  const tipIndices = [4, 8, 12, 16, 20];
  const points: THREE.Vector3[] = [];

  hands.forEach(hand => {
    tipIndices.forEach(idx => {
      const lm = hand[idx];
      // Convert normalized [0,1] to World Coords
      // x: 0..1 -> -SW/2 .. SW/2
      // y: 0..1 -> SH/2 .. -SH/2 (MediaPipe y is top-down)
      const x = (lm.x - 0.5) * screenW * -1; // Mirror horizontally for webcam feel
      const y = (lm.y - 0.5) * screenH * -1;
      const z = -lm.z * 5; // Scale depth arbitrarily to bring it into the room
      points.push(new THREE.Vector3(x, y, z));
    });
  });

  // 2. Generate connections
  const positions = webMesh.geometry.attributes.position.array as Float32Array;
  let lineCount = 0;
  const maxDistance = 3.0; // Connect if closer than this units

  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const p1 = points[i];
      const p2 = points[j];
      const dist = p1.distanceTo(p2);

      if (dist < maxDistance) {
        // Add line
        positions[lineCount * 6 + 0] = p1.x;
        positions[lineCount * 6 + 1] = p1.y;
        positions[lineCount * 6 + 2] = p1.z;

        positions[lineCount * 6 + 3] = p2.x;
        positions[lineCount * 6 + 4] = p2.y;
        positions[lineCount * 6 + 5] = p2.z;

        lineCount++;
      }
    }
  }

  webMesh.geometry.setDrawRange(0, lineCount * 2);
  webMesh.geometry.attributes.position.needsUpdate = true;
}