import * as THREE from 'three';
import { ArticulatedPlayerRig } from './playerModel';
import { AnimState, DiveHeight } from './types';

export interface PlayerAnimData {
  state: AnimState;
  stateTime: number;
  stateDuration: number;
  stridePhase: number;
  speed: number;
  maxSpeed: number;
  isGK: boolean;
  hasBall: boolean;
  turnLean: number; // -1..1
  kickPower: number; // 0..1
  kickFoot: 'right' | 'left';
  curveSpin: number; // -1..1 visual whip lean
  callingPass?: boolean;
  gkDiveHeight?: DiveHeight;
}

function damp(curr: number, target: number, lambda: number, dt: number): number {
  return THREE.MathUtils.damp(curr, target, lambda, dt);
}

/**
 * Enhanced procedural biomechanical football animation solver.
 * Uses smooth S-curve easing, springy stride compression, heel-to-toe ankle roll,
 * plant-foot bracing during shot wind-ups, finesse whip torso lean, and extended GK dives.
 */
export function updatePlayerAnimation(
  rig: ArticulatedPlayerRig,
  anim: PlayerAnimData,
  dt: number,
  elapsed: number
) {
  anim.stateTime += dt;

  let bodyY = 0;
  let bodyRotX = 0;
  let bodyRotZ = 0;
  let bodyRotY = 0;

  let hipsY = 0.925;
  let hipsRotX = 0;
  let hipsRotY = 0;
  let hipsRotZ = 0;

  let torsoRotX = 0;
  let torsoRotY = 0;
  let torsoRotZ = 0;

  let headRotX = 0;
  let headRotY = 0;

  let lShX = 0, lShZ = 0.16, lElX = -0.22;
  let rShX = 0, rShZ = -0.16, rElX = -0.22;

  let lHipX = 0, lHipZ = 0, lKneeX = 0.08, lAnkX = 0;
  let rHipX = 0, rHipZ = 0, rKneeX = 0.08, rAnkX = 0;

  let blend = 14;
  const speedNorm = Math.min(1.3, anim.speed / Math.max(0.1, anim.maxSpeed));

  switch (anim.state) {
    case 'idle': {
      const breath = Math.sin(elapsed * 2.5 + anim.stridePhase);
      const sway = Math.sin(elapsed * 1.3 + anim.stridePhase * 0.7);
      hipsY = (anim.isGK ? 0.82 : 0.925) + breath * 0.01;
      hipsRotZ = sway * (anim.isGK ? 0.032 : 0.016);
      torsoRotX = anim.isGK ? 0.25 : 0.055 + breath * 0.016;
      torsoRotY = sway * 0.028;
      lHipX = -0.12;
      lHipZ = anim.isGK ? -0.12 : -0.04;
      lKneeX = anim.isGK ? 0.48 : 0.14;
      rHipX = -0.08;
      rHipZ = anim.isGK ? 0.12 : 0.04;
      rKneeX = anim.isGK ? 0.48 : 0.14;
      lShX = anim.isGK ? -0.58 : 0.04;
      rShX = anim.isGK ? -0.58 : -0.04;
      lShZ = anim.isGK ? 0.54 : 0.16;
      rShZ = anim.isGK ? -0.54 : -0.16;
      lElX = anim.isGK ? -0.88 : -0.26;
      rElX = anim.isGK ? -0.88 : -0.26;
      blend = 9.5;
      break;
    }

    case 'locomotion': {
      const freq = 5.4 + speedNorm * 8.4;
      anim.stridePhase += dt * freq;
      const p = anim.stridePhase;
      const s = Math.sin(p);
      const c = Math.cos(p);
      const s2 = Math.sin(p * 2);

      // Springy vertical athletic cadence (two dips per full stride cycle)
      const strideBob = Math.abs(s) * (0.048 + speedNorm * 0.062) - s2 * 0.012;
      const swing = (anim.hasBall ? 0.6 : 0.72) * (0.28 + speedNorm * 0.9);
      const forwardLean = 0.08 + speedNorm * (anim.hasBall ? 0.17 : 0.29);

      hipsY = 0.91 + strideBob - speedNorm * 0.048;
      hipsRotY = s * 0.14 * speedNorm;
      hipsRotZ = c * 0.055 * speedNorm;
      hipsRotX = forwardLean * 0.22;

      torsoRotX = forwardLean;
      torsoRotY = -s * 0.2 * speedNorm;
      torsoRotZ = THREE.MathUtils.clamp(-anim.turnLean * 0.34, -0.36, 0.36);

      headRotX = -forwardLean * 0.6;
      headRotY = THREE.MathUtils.clamp(anim.turnLean * 0.25, -0.25, 0.25);

      // Left leg with realistic heel-strike / toe-off roll
      lHipX = -s * swing;
      lKneeX = Math.max(0.06, (c + 0.38) * 0.86 * speedNorm + (anim.hasBall ? 0.2 : 0.07));
      lAnkX = THREE.MathUtils.clamp(-c * 0.32 * speedNorm + s * 0.14, -0.42, 0.42);

      // Right leg opposite phase
      rHipX = s * swing;
      rKneeX = Math.max(0.06, (-c + 0.38) * 0.86 * speedNorm + (anim.hasBall ? 0.2 : 0.07));
      rAnkX = THREE.MathUtils.clamp(c * 0.32 * speedNorm - s * 0.14, -0.42, 0.42);

      // Athletic sprint arm drive
      const armSwing = 0.76 * (0.22 + speedNorm * 0.95);
      lShX = s * armSwing;
      lShZ = 0.18 + speedNorm * 0.14;
      lElX = -0.68 - speedNorm * 0.62 - Math.max(0, -s) * 0.18;

      rShX = -s * armSwing;
      rShZ = -0.18 - speedNorm * 0.14;
      rElX = -0.68 - speedNorm * 0.62 - Math.max(0, s) * 0.18;
      blend = 19;
      break;
    }

    case 'kick':
    case 'pass': {
      const dur = Math.max(0.3, anim.stateDuration);
      const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
      const isPower = anim.state === 'kick';
      const pwr = isPower ? 0.7 + anim.kickPower * 0.55 : 0.66;
      const right = anim.kickFoot === 'right';
      const whip = anim.curveSpin * 0.28;

      if (t < 0.3) {
        // Wind-up: plant foot planted firmly forward, kicking leg loaded back
        const w = 1 - Math.pow(1 - t / 0.3, 2);
        hipsY = 0.89 - w * 0.055;
        torsoRotX = -0.18 * w * pwr;
        torsoRotY = (right ? -0.52 : 0.52) * w * pwr;
        torsoRotZ = whip * w;
        if (right) {
          rHipX = 1.04 * w * pwr;
          rKneeX = 1.32 * w;
          rAnkX = 0.22 * w;
          lHipX = -0.42 * w;
          lKneeX = 0.34 * w;
          lShX = -0.95 * w;
          lShZ = 0.78 * w;
          rShX = 0.55 * w;
        } else {
          lHipX = 1.04 * w * pwr;
          lKneeX = 1.32 * w;
          lAnkX = 0.22 * w;
          rHipX = -0.42 * w;
          rKneeX = 0.34 * w;
          rShX = -0.95 * w;
          rShZ = -0.78 * w;
          lShX = 0.55 * w;
        }
      } else if (t < 0.56) {
        // Explosive strike snap-through with whip lean
        const k = (t - 0.3) / 0.26;
        const ease = 1 - Math.pow(1 - k, 3);
        hipsY = 0.86 + ease * 0.04;
        torsoRotX = 0.28 * ease * pwr;
        torsoRotY = (right ? 0.48 : -0.48) * ease * pwr;
        torsoRotZ = -whip * ease;
        if (right) {
          rHipX = THREE.MathUtils.lerp(1.04 * pwr, -1.35 * pwr, ease);
          rKneeX = THREE.MathUtils.lerp(1.32, 0.08, ease);
          rAnkX = 0.52;
          rHipZ = -whip * 0.6;
          lHipX = -0.34;
          lKneeX = 0.28;
          lShX = 0.42;
          lShZ = 0.8;
          rShX = -0.82 * ease;
        } else {
          lHipX = THREE.MathUtils.lerp(1.04 * pwr, -1.35 * pwr, ease);
          lKneeX = THREE.MathUtils.lerp(1.32, 0.08, ease);
          lAnkX = 0.52;
          lHipZ = -whip * 0.6;
          rHipX = -0.34;
          rKneeX = 0.28;
          rShX = 0.42;
          rShZ = -0.8;
          lShX = -0.82 * ease;
        }
      } else {
        // Smooth follow-through & athletic landing recovery
        const f = (t - 0.56) / 0.44;
        const sf = f * f * (3 - 2 * f);
        torsoRotX = THREE.MathUtils.lerp(0.28 * pwr, 0.07, sf);
        torsoRotY = (right ? 0.42 : -0.42) * (1 - sf);
        if (right) {
          rHipX = THREE.MathUtils.lerp(-1.35 * pwr, -0.08, sf);
          rKneeX = THREE.MathUtils.lerp(0.08, 0.36, sf);
        } else {
          lHipX = THREE.MathUtils.lerp(-1.35 * pwr, -0.08, sf);
          lKneeX = THREE.MathUtils.lerp(0.08, 0.36, sf);
        }
      }
      blend = 30;
      break;
    }

    case 'slideTackle': {
      const dur = Math.max(0.58, anim.stateDuration);
      const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
      const dip = t < 0.68 ? 1 - Math.pow(1 - Math.min(1, t / 0.16), 3) : 1 - (t - 0.68) / 0.32;
      bodyY = -0.6 * dip;
      bodyRotX = -1.28 * dip;
      bodyRotZ = 0.34 * dip;
      hipsY = 0.89;
      torsoRotX = 0.28 * dip;
      rHipX = -0.38 * dip;
      rKneeX = 0.06;
      rAnkX = 0.4 * dip;
      lHipX = 0.48 * dip;
      lKneeX = 1.48 * dip;
      lShZ = 0.9 * dip;
      rShZ = -0.68 * dip;
      lShX = 0.58 * dip;
      rShX = -0.42 * dip;
      blend = 26;
      break;
    }

    case 'standingTackle': {
      const dur = Math.max(0.34, anim.stateDuration);
      const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
      const lunge = Math.sin(t * Math.PI);
      hipsY = 0.91 - 0.18 * lunge;
      torsoRotX = 0.42 * lunge;
      torsoRotY = -0.3 * lunge;
      rHipX = -1.14 * lunge;
      rKneeX = 0.16 * lunge;
      lHipX = 0.48 * lunge;
      lKneeX = 0.58 * lunge;
      lShZ = 0.56 * lunge;
      rShZ = -0.56 * lunge;
      blend = 25;
      break;
    }

    case 'skill': {
      // Crisp 360° Roulette / Step-Over skill move
      const dur = Math.max(0.42, anim.stateDuration);
      const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const weave = Math.sin(t * Math.PI * 2);
      bodyRotY = ease * Math.PI * 2;
      hipsY = 0.85 + Math.abs(Math.sin(t * Math.PI)) * 0.07;
      torsoRotX = 0.24;
      lHipZ = Math.max(0, weave * 0.5);
      rHipZ = Math.min(0, weave * 0.5);
      lHipX = weave * 0.58;
      rHipX = -weave * 0.58;
      lKneeX = 0.44;
      rKneeX = 0.44;
      lShZ = 0.58;
      rShZ = -0.58;
      blend = 28;
      break;
    }

    case 'header': {
      const dur = Math.max(0.46, anim.stateDuration);
      const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
      const jump = Math.sin(t * Math.PI);
      bodyY = jump * 0.68;
      torsoRotX = t < 0.4 ? -0.38 * jump : 0.46 * jump;
      headRotX = t < 0.4 ? -0.38 : 0.52;
      lKneeX = 0.76 * jump;
      rKneeX = 0.72 * jump;
      lShZ = 0.72 * jump;
      rShZ = -0.72 * jump;
      blend = 24;
      break;
    }

    case 'gkDiveLeft':
    case 'gkDiveRight': {
      // Fixed sign: facing +Z (or rotated 180 for away), +rotZ tilts head toward -X (screen RIGHT)
      const side = anim.state === 'gkDiveRight' ? 1 : -1;
      const heightMode = anim.gkDiveHeight || 'mid';
      const dur = Math.max(0.72, anim.stateDuration);
      const t = THREE.MathUtils.clamp(anim.stateTime / dur, 0, 1);
      const ext = t < 0.74 ? 1 - Math.pow(1 - Math.min(1, t / 0.16), 3) : 1 - (t - 0.74) / 0.26;
      const arc = Math.sin(t * Math.PI);

      if (heightMode === 'low') {
        bodyY = arc * 0.08 - 0.42 * ext;
        bodyRotZ = side * 1.54 * ext;
      } else if (heightMode === 'high') {
        // Diagonal upward corner leap!
        bodyY = arc * 0.96;
        bodyRotZ = side * 1.12 * ext;
      } else {
        bodyY = arc * 0.42 - 0.18 * ext;
        bodyRotZ = side * 1.46 * ext;
      }

      lShX = -2.95 * ext;
      rShX = -2.95 * ext;
      lShZ = 0.12;
      rShZ = -0.12;
      lElX = -0.05;
      rElX = -0.05;
      lHipX = 0.14 * ext;
      rHipX = -0.16 * ext;
      lKneeX = heightMode === 'high' ? 0.48 * ext : 0.3 * ext;
      rKneeX = heightMode === 'high' ? 0.22 * ext : 0.3 * ext;
      blend = 26;
      break;
    }

    case 'gkCatch': {
      hipsY = 0.85;
      torsoRotX = 0.28;
      lShX = -1.32;
      rShX = -1.32;
      lElX = -0.72;
      rElX = -0.72;
      blend = 22;
      break;
    }

    case 'celebrate': {
      const hop = Math.abs(Math.sin(elapsed * 7.6 + anim.stridePhase));
      bodyY = hop * 0.22;
      torsoRotX = -0.2;
      lShX = -2.45;
      rShX = -2.45;
      lShZ = 0.72;
      rShZ = -0.72;
      lElX = -0.18;
      rElX = -0.18;
      lKneeX = hop * 0.58;
      rKneeX = (1 - hop) * 0.48;
      blend = 14;
      break;
    }
  }

  // Layered arm-raise call-for-pass gesture!
  if (anim.callingPass && anim.state !== 'kick' && anim.state !== 'pass' && anim.state !== 'slideTackle') {
    const wave = Math.sin(elapsed * 9.5) * 0.16;
    rShX = -2.85 + wave;
    rShZ = -0.28 + wave * 0.5;
    rElX = -0.18;
  }

  rig.bodyRoot.position.y = damp(rig.bodyRoot.position.y, bodyY, blend, dt);
  rig.bodyRoot.rotation.x = damp(rig.bodyRoot.rotation.x, bodyRotX, blend, dt);
  rig.bodyRoot.rotation.z = damp(rig.bodyRoot.rotation.z, bodyRotZ, blend, dt);
  rig.bodyRoot.rotation.y =
    anim.state === 'skill' ? bodyRotY : damp(rig.bodyRoot.rotation.y, 0, 12, dt);

  rig.hips.position.y = damp(rig.hips.position.y, hipsY, blend, dt);
  rig.hips.rotation.x = damp(rig.hips.rotation.x, hipsRotX, blend, dt);
  rig.hips.rotation.y = damp(rig.hips.rotation.y, hipsRotY, blend, dt);
  rig.hips.rotation.z = damp(rig.hips.rotation.z, hipsRotZ, blend, dt);

  rig.torso.rotation.x = damp(rig.torso.rotation.x, torsoRotX, blend, dt);
  rig.torso.rotation.y = damp(rig.torso.rotation.y, torsoRotY, blend, dt);
  rig.torso.rotation.z = damp(rig.torso.rotation.z, torsoRotZ, blend, dt);

  rig.headGroup.rotation.x = damp(rig.headGroup.rotation.x, headRotX, blend, dt);
  rig.headGroup.rotation.y = damp(rig.headGroup.rotation.y, headRotY, blend, dt);

  rig.leftShoulder.rotation.x = damp(rig.leftShoulder.rotation.x, lShX, blend, dt);
  rig.leftShoulder.rotation.z = damp(rig.leftShoulder.rotation.z, lShZ, blend, dt);
  rig.leftElbow.rotation.x = damp(rig.leftElbow.rotation.x, lElX, blend, dt);

  rig.rightShoulder.rotation.x = damp(rig.rightShoulder.rotation.x, rShX, blend, dt);
  rig.rightShoulder.rotation.z = damp(rig.rightShoulder.rotation.z, rShZ, blend, dt);
  rig.rightElbow.rotation.x = damp(rig.rightElbow.rotation.x, rElX, blend, dt);

  rig.leftHip.rotation.x = damp(rig.leftHip.rotation.x, lHipX, blend, dt);
  rig.leftHip.rotation.z = damp(rig.leftHip.rotation.z, lHipZ, blend, dt);
  rig.leftKnee.rotation.x = damp(rig.leftKnee.rotation.x, lKneeX, blend, dt);
  rig.leftAnkle.rotation.x = damp(rig.leftAnkle.rotation.x, lAnkX, blend, dt);

  rig.rightHip.rotation.x = damp(rig.rightHip.rotation.x, rHipX, blend, dt);
  rig.rightHip.rotation.z = damp(rig.rightHip.rotation.z, rHipZ, blend, dt);
  rig.rightKnee.rotation.x = damp(rig.rightKnee.rotation.x, rKneeX, blend, dt);
  rig.rightAnkle.rotation.x = damp(rig.rightAnkle.rotation.x, rAnkX, blend, dt);

  const shadowScale = THREE.MathUtils.clamp(1 - rig.bodyRoot.position.y * 0.42, 0.55, 1.25);
  rig.shadowDisc.scale.setScalar(shadowScale);
}
