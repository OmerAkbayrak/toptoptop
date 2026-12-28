import * as THREE from 'three';
import { createJerseyTexture, createShadowDiscTexture } from './textures';
import { TeamId } from './types';

export interface ArticulatedPlayerRig {
  root: THREE.Group;
  bodyRoot: THREE.Group;
  hips: THREE.Group;
  torso: THREE.Group;
  headGroup: THREE.Group;
  leftShoulder: THREE.Group;
  leftElbow: THREE.Group;
  rightShoulder: THREE.Group;
  rightElbow: THREE.Group;
  leftHip: THREE.Group;
  leftKnee: THREE.Group;
  leftAnkle: THREE.Group;
  rightHip: THREE.Group;
  rightKnee: THREE.Group;
  rightAnkle: THREE.Group;
  shadowDisc: THREE.Mesh;
  selectRing: THREE.Group;
  selectArrow: THREE.Mesh;
  targetRing: THREE.Mesh;
  disposables: { dispose: () => void }[];
}

const SKIN_TONES = ['#f2c8a4', '#e0a97e', '#c6885b', '#a86e46', '#7b4c2b', '#f5d7be'];
const HAIR_COLORS = ['#18120e', '#2f1f14', '#50341d', '#7c5528', '#14151a', '#3d2618'];
const BOOT_COLORS = ['#f97316', '#06b6d4', '#ef4444', '#facc15', '#10b981', '#e2e8f0'];

let sharedShadowTex: THREE.CanvasTexture | null = null;

function getSharedShadowTex(): THREE.CanvasTexture {
  if (!sharedShadowTex) sharedShadowTex = createShadowDiscTexture();
  return sharedShadowTex;
}

/**
 * Clean sculpted low-poly boot profile extruded once per rig (replaces overlapping box+sphere+studs).
 * Local origin is ankle joint; sole bottom sits at y = -0.060 for exact turf contact.
 */
function createLowPolyBootGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  // Side profile (x = forward +Z, y = up +Y)
  s.moveTo(-0.072, -0.044); // heel base
  s.lineTo(0.165, -0.044);  // toe base
  s.lineTo(0.188, -0.022);  // upturned cleat tip
  s.lineTo(0.115, 0.012);   // vamp slope
  s.lineTo(0.025, 0.036);   // instep collar front
  s.lineTo(-0.055, 0.038);  // heel collar back
  s.lineTo(-0.076, 0.002);  // heel counter
  s.closePath();

  const geo = new THREE.ExtrudeGeometry(s, {
    depth: 0.088,
    bevelEnabled: true,
    bevelThickness: 0.006,
    bevelSize: 0.005,
    bevelSegments: 1,
  });
  // Center along X (extrusion axis) and map shape-X -> +Z forward
  geo.translate(0, 0, -0.044);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Clean stylized low-poly athletic player rig.
 * - Flat-shaded crisp facets for modern low-poly aesthetic & lower shader cost.
 * - Strict non-overlapping joint offsets with faceted joint caps so limbs never clip or show gaps.
 * - Significantly fewer draw calls than high-segment rigs for smooth mobile performance.
 */
export function createPlayerRig(
  renderer: THREE.WebGLRenderer,
  team: TeamId,
  number: number,
  isGK: boolean,
  isSoftwareGl: boolean
): ArticulatedPlayerRig {
  const disposables: { dispose: () => void }[] = [];

  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  root.add(bodyRoot);

  // Taller, imposing goalkeeper build (~1.96m)
  if (isGK) {
    bodyRoot.scale.set(1.08, 1.14, 1.06);
  }

  const primary = isGK
    ? team === 'home'
      ? '#eab308'
      : '#10b981'
    : team === 'home'
      ? '#1d4ed8'
      : '#dc2626';
  const secondary = isGK ? '#1e293b' : team === 'home' ? '#93c5fd' : '#fca5a5';
  const accent = isGK ? '#0f172a' : team === 'home' ? '#f8fafc' : '#fef08a';
  const shortColor = isGK ? '#0f172a' : team === 'home' ? '#f1f5f9' : '#18181b';
  const sockColor = isGK ? primary : team === 'home' ? '#1e40af' : '#b91c1c';
  const cuffColor = isGK ? '#0f172a' : accent;

  const skinColor = SKIN_TONES[(number * 3 + (team === 'away' ? 2 : 0)) % SKIN_TONES.length];
  const hairColor = HAIR_COLORS[(number * 5 + (team === 'away' ? 1 : 3)) % HAIR_COLORS.length];
  const bootColor = BOOT_COLORS[(number + (team === 'away' ? 3 : 0)) % BOOT_COLORS.length];

  const jerseyBackTex = createJerseyTexture(renderer, primary, secondary, accent, number, false);
  const jerseyFrontTex = createJerseyTexture(renderer, primary, secondary, accent, number, true);
  disposables.push(jerseyBackTex, jerseyFrontTex);

  const flatMat = (color: string, roughness = 0.78, metalness = 0.02) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness, metalness, flatShading: true });
    disposables.push(m);
    return m;
  };

  const jerseyBackMat = new THREE.MeshStandardMaterial({
    map: jerseyBackTex,
    roughness: 0.76,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const jerseyFrontMat = new THREE.MeshStandardMaterial({
    map: jerseyFrontTex,
    roughness: 0.76,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  disposables.push(jerseyBackMat, jerseyFrontMat);

  const kitMat = flatMat(primary, 0.76);
  const cuffMat = flatMat(cuffColor, 0.74, 0.04);
  const shortMat = flatMat(shortColor, 0.82, 0.0);
  const sockMat = flatMat(sockColor, 0.84, 0.0);
  const skinMat = flatMat(skinColor, 0.62, 0.0);
  const hairMat = flatMat(hairColor, 0.88, 0.0);
  const bootMat = flatMat(bootColor, 0.36, 0.22);
  const soleMat = flatMat('#0f172a', 0.88, 0.0);
  const gloveMat = flatMat('#f8fafc', 0.6, 0.0);
  const captainBandMat = flatMat('#facc15', 0.56, 0.05);
  const eyeMat = new THREE.MeshBasicMaterial({ color: '#111827' });
  disposables.push(eyeMat);

  const enableShadow = !isSoftwareGl;

  // ---------------- HIPS / PELVIS ----------------
  // Exact standing height: hips (0.925) + hip (-0.055) + knee (-0.405) + ankle (-0.405) + sole (-0.060) = 0.000
  const hips = new THREE.Group();
  hips.position.set(0, 0.925, 0);
  bodyRoot.add(hips);

  const pelvisGeo = new THREE.CylinderGeometry(0.15, 0.162, 0.145, 8);
  pelvisGeo.scale(1.12, 1, 0.72);
  pelvisGeo.rotateY(Math.PI / 8); // align flat face to +Z/-Z
  const pelvisMesh = new THREE.Mesh(pelvisGeo, shortMat);
  pelvisMesh.castShadow = enableShadow;
  hips.add(pelvisMesh);
  disposables.push(pelvisGeo);

  // Waist trim strictly above pelvis face (no overlap)
  const bandGeo = new THREE.CylinderGeometry(0.152, 0.152, 0.026, 8);
  bandGeo.scale(1.125, 1, 0.73);
  bandGeo.rotateY(Math.PI / 8);
  const bandMesh = new THREE.Mesh(bandGeo, cuffMat);
  bandMesh.position.y = 0.072;
  hips.add(bandMesh);
  disposables.push(bandGeo);

  // ---------------- TORSO (V-tapered Low-Poly Athlete) ----------------
  const torso = new THREE.Group();
  torso.position.set(0, 0.085, 0);
  hips.add(torso);

  // Sculpted V-taper chest core (narrower waist, broad athletic shoulders)
  const chestGeo = new THREE.CylinderGeometry(0.215, 0.148, 0.44, 6);
  chestGeo.scale(1.06, 1, 0.64);
  chestGeo.rotateY(Math.PI / 6); // flat front (+Z) & back (-Z) panels!
  const chestMesh = new THREE.Mesh(chestGeo, kitMat);
  chestMesh.position.set(0, 0.22, 0);
  chestMesh.castShadow = enableShadow;
  torso.add(chestMesh);
  disposables.push(chestGeo);

  // Clean tapered jersey panels matching the exact hexagonal chest facet angle (zero gap, zero corner poke, zero z-fighting)
  const panelGeo = new THREE.PlaneGeometry(0.18, 0.36, 1, 1);
  const posAttr = panelGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const py = posAttr.getY(i);
    const halfW = py > 0 ? 0.112 : 0.077;
    posAttr.setX(i, posAttr.getX(i) > 0 ? halfW : -halfW);
  }
  panelGeo.computeVertexNormals();

  const frontPanel = new THREE.Mesh(panelGeo, jerseyFrontMat);
  frontPanel.position.set(0, 0.22, 0.106);
  frontPanel.rotation.x = -0.084;
  torso.add(frontPanel);

  const backPanel = new THREE.Mesh(panelGeo, jerseyBackMat);
  backPanel.position.set(0, 0.22, -0.106);
  backPanel.rotation.order = 'YXZ';
  backPanel.rotation.y = Math.PI;
  backPanel.rotation.x = -0.084;
  torso.add(backPanel);
  disposables.push(panelGeo);

  // Clean angular collar perched on top of torso (y = 0.44)
  const collarGeo = new THREE.CylinderGeometry(0.082, 0.118, 0.036, 8);
  collarGeo.rotateY(Math.PI / 8);
  const collarMesh = new THREE.Mesh(collarGeo, cuffMat);
  collarMesh.position.set(0, 0.452, 0);
  torso.add(collarMesh);
  disposables.push(collarGeo);

  // ---------------- HEAD & VARIED LOW-POLY HAIRSTYLES ----------------
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.468, 0);
  torso.add(headGroup);

  const neckGeo = new THREE.CylinderGeometry(0.046, 0.06, 0.088, 6);
  const neck = new THREE.Mesh(neckGeo, skinMat);
  neck.position.set(0, 0.042, 0);
  headGroup.add(neck);
  disposables.push(neckGeo);

  const headGeo = new THREE.IcosahedronGeometry(0.118, 1);
  headGeo.scale(0.86, 1.07, 0.94);
  const head = new THREE.Mesh(headGeo, skinMat);
  head.position.set(0, 0.19, 0);
  head.castShadow = enableShadow;
  headGroup.add(head);
  disposables.push(headGeo);

  // Low-poly ears seated cleanly on sides
  const earGeo = new THREE.BoxGeometry(0.02, 0.042, 0.028);
  const earL = new THREE.Mesh(earGeo, skinMat);
  earL.position.set(-0.104, 0.19, -0.008);
  const earR = new THREE.Mesh(earGeo, skinMat);
  earR.position.set(0.104, 0.19, -0.008);
  headGroup.add(earL, earR);
  disposables.push(earGeo);

  // 3 distinct clean low-poly hairstyle silhouettes (no dome z-fighting!)
  const hairStyle = (number + (team === 'away' ? 1 : 0)) % 3;
  if (hairStyle === 0) {
    // Swept angular crop
    const crownGeo = new THREE.IcosahedronGeometry(0.122, 0);
    crownGeo.scale(0.92, 0.56, 0.96);
    const crown = new THREE.Mesh(crownGeo, hairMat);
    crown.position.set(0, 0.278, -0.01);
    crown.rotation.x = -0.18;
    const backHairGeo = new THREE.BoxGeometry(0.165, 0.088, 0.068);
    const backHair = new THREE.Mesh(backHairGeo, hairMat);
    backHair.position.set(0, 0.228, -0.095);
    headGroup.add(crown, backHair);
    disposables.push(crownGeo, backHairGeo);
  } else if (hairStyle === 1) {
    // Crisp short fade
    const fadeGeo = new THREE.CylinderGeometry(0.098, 0.105, 0.062, 8);
    fadeGeo.scale(0.95, 1, 1.02);
    const fade = new THREE.Mesh(fadeGeo, hairMat);
    fade.position.set(0, 0.285, -0.006);
    const napeGeo = new THREE.BoxGeometry(0.155, 0.072, 0.055);
    const nape = new THREE.Mesh(napeGeo, hairMat);
    nape.position.set(0, 0.232, -0.094);
    headGroup.add(fade, nape);
    disposables.push(fadeGeo, napeGeo);
  } else {
    // Athletic styled crest
    const topGeo = new THREE.OctahedronGeometry(0.105, 0);
    topGeo.scale(0.96, 0.62, 1.12);
    const top = new THREE.Mesh(topGeo, hairMat);
    top.position.set(0, 0.292, 0.005);
    top.rotation.x = -0.22;
    const sideBackGeo = new THREE.BoxGeometry(0.168, 0.082, 0.062);
    const sideBack = new THREE.Mesh(sideBackGeo, hairMat);
    sideBack.position.set(0, 0.23, -0.095);
    headGroup.add(top, sideBack);
    disposables.push(topGeo, sideBackGeo);
  }

  // Sharp low-poly facial landmarks placed cleanly on front surface
  const noseGeo = new THREE.ConeGeometry(0.017, 0.038, 4);
  const nose = new THREE.Mesh(noseGeo, skinMat);
  nose.rotation.x = Math.PI * 0.44;
  nose.position.set(0, 0.175, 0.114);
  headGroup.add(nose);

  const browGeo = new THREE.BoxGeometry(0.036, 0.009, 0.012);
  const browL = new THREE.Mesh(browGeo, hairMat);
  browL.position.set(-0.036, 0.218, 0.104);
  const browR = new THREE.Mesh(browGeo, hairMat);
  browR.position.set(0.036, 0.218, 0.104);

  const eyeGeo = new THREE.BoxGeometry(0.02, 0.013, 0.01);
  const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
  eyeL.position.set(-0.036, 0.198, 0.106);
  const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
  eyeR.position.set(0.036, 0.198, 0.106);
  headGroup.add(browL, browR, eyeL, eyeR);
  disposables.push(noseGeo, browGeo, eyeGeo);

  // ---------------- ARMS (Socketed Faceted Joints, Zero Gaps/Overlap) ----------------
  const shoulderCapGeo = new THREE.IcosahedronGeometry(0.06, 0);
  const upperArmGeo = new THREE.CylinderGeometry(0.052, 0.044, 0.21, 6);
  const sleeveTrimGeo = new THREE.CylinderGeometry(0.049, 0.046, 0.028, 6);
  const elbowCapGeo = new THREE.IcosahedronGeometry(0.038, 0);
  const forearmGeo = new THREE.CylinderGeometry(0.04, 0.032, 0.21, 6);
  const wristGeo = new THREE.CylinderGeometry(0.034, 0.034, 0.026, 6);
  const handGeo = isGK
    ? new THREE.BoxGeometry(0.084, 0.104, 0.046)
    : new THREE.BoxGeometry(0.058, 0.078, 0.036);
  disposables.push(shoulderCapGeo, upperArmGeo, sleeveTrimGeo, elbowCapGeo, forearmGeo, wristGeo, handGeo);

  const buildArm = (side: -1 | 1) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.23, 0.405, 0);
    torso.add(shoulder);

    const cap = new THREE.Mesh(shoulderCapGeo, kitMat);
    cap.castShadow = enableShadow;
    shoulder.add(cap);

    const upper = new THREE.Mesh(upperArmGeo, kitMat);
    upper.position.set(0, -0.115, 0);
    upper.castShadow = enableShadow;
    shoulder.add(upper);

    const trim = new THREE.Mesh(sleeveTrimGeo, cuffMat);
    trim.position.set(0, -0.222, 0);
    shoulder.add(trim);

    // Captain armband on left upper arm for #10 / #9
    if (side === -1 && (number === 10 || number === 9)) {
      const capBand = new THREE.Mesh(wristGeo, captainBandMat);
      capBand.scale.set(1.48, 1.35, 1.48);
      capBand.position.set(0, -0.12, 0);
      shoulder.add(capBand);
    }

    const elbow = new THREE.Group();
    elbow.position.set(0, -0.245, 0);
    shoulder.add(elbow);

    const eCap = new THREE.Mesh(elbowCapGeo, isGK ? kitMat : skinMat);
    elbow.add(eCap);

    const fore = new THREE.Mesh(forearmGeo, isGK ? kitMat : skinMat);
    fore.position.set(0, -0.115, 0);
    fore.castShadow = enableShadow;
    elbow.add(fore);

    const tape = new THREE.Mesh(wristGeo, isGK ? cuffMat : gloveMat);
    tape.position.set(0, -0.222, 0);
    elbow.add(tape);

    const hand = new THREE.Mesh(handGeo, isGK ? gloveMat : skinMat);
    hand.position.set(0, -0.272, 0);
    elbow.add(hand);

    return { shoulder, elbow };
  };

  const leftArm = buildArm(-1);
  const rightArm = buildArm(1);

  // ---------------- LEGS (Socketed Joints + Extruded Low-Poly Cleats) ----------------
  const hipSocketGeo = new THREE.IcosahedronGeometry(0.072, 0);
  const thighShortGeo = new THREE.CylinderGeometry(0.078, 0.068, 0.21, 6);
  const thighSkinGeo = new THREE.CylinderGeometry(0.061, 0.052, 0.19, 6);
  const kneeCapGeo = new THREE.IcosahedronGeometry(0.05, 0);
  const sockCuffGeo = new THREE.CylinderGeometry(0.055, 0.053, 0.044, 6);
  const shinSockGeo = new THREE.CylinderGeometry(0.052, 0.041, 0.31, 6);
  const bootGeo = createLowPolyBootGeometry();
  const solePlateGeo = new THREE.BoxGeometry(0.094, 0.016, 0.248);
  disposables.push(
    hipSocketGeo,
    thighShortGeo,
    thighSkinGeo,
    kneeCapGeo,
    sockCuffGeo,
    shinSockGeo,
    bootGeo,
    solePlateGeo
  );

  const buildLeg = (side: -1 | 1) => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.098, -0.055, 0);
    hips.add(hip);

    const hCap = new THREE.Mesh(hipSocketGeo, shortMat);
    hip.add(hCap);

    const shortLeg = new THREE.Mesh(thighShortGeo, shortMat);
    shortLeg.position.set(0, -0.108, 0);
    shortLeg.castShadow = enableShadow;
    hip.add(shortLeg);

    const bareThigh = new THREE.Mesh(thighSkinGeo, skinMat);
    bareThigh.position.set(0, -0.305, 0);
    hip.add(bareThigh);

    const knee = new THREE.Group();
    knee.position.set(0, -0.405, 0);
    hip.add(knee);

    const kCap = new THREE.Mesh(kneeCapGeo, skinMat);
    knee.add(kCap);

    const sockCuff = new THREE.Mesh(sockCuffGeo, cuffMat);
    sockCuff.position.set(0, -0.062, 0);
    knee.add(sockCuff);

    const sock = new THREE.Mesh(shinSockGeo, sockMat);
    sock.position.set(0, -0.238, 0);
    sock.castShadow = enableShadow;
    knee.add(sock);

    const ankle = new THREE.Group();
    ankle.position.set(0, -0.405, 0);
    knee.add(ankle);

    const boot = new THREE.Mesh(bootGeo, bootMat);
    boot.castShadow = enableShadow;
    ankle.add(boot);

    // Distinct cleat sole plate touching turf cleanly at y = -0.060
    const sole = new THREE.Mesh(solePlateGeo, soleMat);
    sole.position.set(0, -0.052, 0.048);
    ankle.add(sole);

    return { hip, knee, ankle };
  };

  const leftLeg = buildLeg(-1);
  const rightLeg = buildLeg(1);

  // Soft radial contact shadow decal beneath feet
  const shadowGeo = new THREE.PlaneGeometry(isGK ? 1.32 : 1.12, isGK ? 1.32 : 1.12);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: getSharedShadowTex(),
    transparent: true,
    depthWrite: false,
    opacity: 0.7,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
  shadowDisc.rotation.x = -Math.PI / 2;
  shadowDisc.position.y = 0.02;
  root.add(shadowDisc);
  disposables.push(shadowGeo, shadowMat);

  // Controlled locked player turf ring
  const selectRing = new THREE.Group();
  const ringGeo = new THREE.RingGeometry(0.54, 0.68, 24);
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#34d399',
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.rotation.x = -Math.PI / 2;
  ringMesh.position.y = 0.032;
  selectRing.add(ringMesh);

  const arrowShape = new THREE.Shape();
  arrowShape.moveTo(0, 0.24);
  arrowShape.lineTo(-0.14, 0);
  arrowShape.lineTo(0.14, 0);
  arrowShape.closePath();
  const arrowGeo = new THREE.ShapeGeometry(arrowShape);
  const arrowMat = new THREE.MeshBasicMaterial({
    color: '#facc15',
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const selectArrow = new THREE.Mesh(arrowGeo, arrowMat);
  selectArrow.rotation.x = Math.PI / 2;
  selectArrow.position.set(0, 0.036, 0.72);
  selectRing.add(selectArrow);
  selectRing.visible = false;
  root.add(selectRing);
  disposables.push(ringGeo, ringMat, arrowGeo, arrowMat);

  // Pass-receiver target ring
  const targetRingGeo = new THREE.RingGeometry(0.48, 0.62, 20);
  const targetRingMat = new THREE.MeshBasicMaterial({
    color: '#38bdf8',
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const targetRing = new THREE.Mesh(targetRingGeo, targetRingMat);
  targetRing.rotation.x = -Math.PI / 2;
  targetRing.position.y = 0.032;
  targetRing.visible = false;
  root.add(targetRing);
  disposables.push(targetRingGeo, targetRingMat);

  return {
    root,
    bodyRoot,
    hips,
    torso,
    headGroup,
    leftShoulder: leftArm.shoulder,
    leftElbow: leftArm.elbow,
    rightShoulder: rightArm.shoulder,
    rightElbow: rightArm.elbow,
    leftHip: leftLeg.hip,
    leftKnee: leftLeg.knee,
    leftAnkle: leftLeg.ankle,
    rightHip: rightLeg.hip,
    rightKnee: rightLeg.knee,
    rightAnkle: rightLeg.ankle,
    shadowDisc,
    selectRing,
    selectArrow,
    targetRing,
    disposables,
  };
}
