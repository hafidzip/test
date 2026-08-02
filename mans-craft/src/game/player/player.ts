/**
 * Player — kinematic character controller with AABB-vs-voxel collision.
 * Axis-separated integration with cell-boundary snapping (never tunnels),
 * swimming physics, and coyote-free instant jumping.
 */

import * as THREE from 'three';
import * as C from '../core/constants';
import { B, DEFS, isWaterId } from '../world/blocks';
import type { World } from '../world/world';

export interface InputState {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  jump: boolean;
  sprint: boolean;
}

const EPS = 0.001;

export class Player {
  readonly pos = new THREE.Vector3(8.5, 45, 8.5); // feet position
  readonly vel = new THREE.Vector3();
  yaw = 0;
  pitch = 0;
  onGround = false;
  inWater = false;
  headInWater = false;
  wasFalling = 0;

  constructor(private world: World) {}

  setSpawn(x: number, y: number, z: number): void {
    this.pos.set(x, y, z);
    this.vel.set(0, 0, 0);
  }

  center(): THREE.Vector3 {
    return new THREE.Vector3(this.pos.x, this.pos.y + C.PLAYER_HEIGHT / 2, this.pos.z);
  }

  eye(): THREE.Vector3 {
    return new THREE.Vector3(this.pos.x, this.pos.y + C.EYE_HEIGHT, this.pos.z);
  }

  private blockAt(x: number, y: number, z: number): number {
    return this.world.getBlockRaw(Math.floor(x), Math.floor(y), Math.floor(z));
  }

  update(dt: number, inp: InputState): void {
    // --- sensing (any water state: source, flowing, falling) ---
    const feetId = this.blockAt(this.pos.x, this.pos.y + 0.3, this.pos.z);
    this.inWater = isWaterId(feetId) || isWaterId(this.blockAt(this.pos.x, this.pos.y + 0.9, this.pos.z));
    this.headInWater = isWaterId(this.blockAt(this.pos.x, this.pos.y + C.EYE_HEIGHT, this.pos.z));

    // --- desired horizontal velocity from yaw ---
    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    const rx = -fz;
    const rz = fx;
    let wx = 0;
    let wz = 0;
    if (inp.forward) { wx += fx; wz += fz; }
    if (inp.back) { wx -= fx; wz -= fz; }
    if (inp.right) { wx += rx; wz += rz; }
    if (inp.left) { wx -= rx; wz -= rz; }
    const len = Math.hypot(wx, wz);
    if (len > 0) { wx /= len; wz /= len; }

    let speed = inp.sprint ? C.SPRINT_SPEED : C.WALK_SPEED;
    if (this.inWater) speed = Math.min(speed, C.SWIM_SPEED);

    const accel = this.onGround ? 14 : 4;
    const k = Math.min(1, accel * dt);
    this.vel.x += (wx * speed - this.vel.x) * k;
    this.vel.z += (wz * speed - this.vel.z) * k;

    // --- vertical ---
    if (this.inWater) {
      this.vel.y -= C.GRAVITY * 0.24 * dt;
      if (inp.jump) this.vel.y += (3.9 - this.vel.y) * Math.min(1, 8 * dt);
      if (this.vel.y < -3.4) this.vel.y = -3.4;
    } else {
      this.wasFalling = this.vel.y;
      this.vel.y -= C.GRAVITY * dt;
      if (this.vel.y < -38) this.vel.y = -38;
      if (inp.jump && this.onGround) {
        this.vel.y = C.JUMP_VELOCITY;
        this.onGround = false;
      }
    }

    // --- integrate with collision (axis separated) ---
    this.moveX(this.vel.x * dt);
    this.moveZ(this.vel.z * dt);
    this.onGround = false;
    this.moveY(this.vel.y * dt);
  }

  private collides(): boolean {
    const hw = C.PLAYER_HALF_WIDTH;
    const x0 = Math.floor(this.pos.x - hw);
    const x1 = Math.floor(this.pos.x + hw);
    const y0 = Math.floor(this.pos.y);
    const y1 = Math.floor(this.pos.y + C.PLAYER_HEIGHT);
    const z0 = Math.floor(this.pos.z - hw);
    const z1 = Math.floor(this.pos.z + hw);
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++)
        for (let z = z0; z <= z1; z++)
          if (this.world.isSolid(x, y, z)) return true;
    return false;
  }

  private moveX(d: number): void {
    if (d === 0) return;
    this.pos.x += d;
    if (!this.collides()) return;
    const hw = C.PLAYER_HALF_WIDTH;
    if (d > 0) this.pos.x = Math.floor(this.pos.x + hw) - hw - EPS;
    else this.pos.x = Math.floor(this.pos.x - hw) + 1 + hw + EPS;
    this.vel.x = 0;
  }

  private moveZ(d: number): void {
    if (d === 0) return;
    this.pos.z += d;
    if (!this.collides()) return;
    const hw = C.PLAYER_HALF_WIDTH;
    if (d > 0) this.pos.z = Math.floor(this.pos.z + hw) - hw - EPS;
    else this.pos.z = Math.floor(this.pos.z - hw) + 1 + hw + EPS;
    this.vel.z = 0;
  }

  private moveY(d: number): void {
    if (d === 0) {
      // still register ground contact when standing still
      this.pos.y -= EPS;
      if (this.collides()) {
        this.pos.y += EPS;
        this.onGround = true;
      } else this.pos.y += EPS;
      return;
    }
    this.pos.y += d;
    if (!this.collides()) return;
    if (d < 0) {
      this.pos.y = Math.floor(this.pos.y) + 1;
      this.vel.y = 0;
      this.onGround = true;
    } else {
      this.pos.y = Math.floor(this.pos.y + C.PLAYER_HEIGHT) - C.PLAYER_HEIGHT - EPS;
      this.vel.y = 0;
    }
  }

  /** horizontal speed (for footsteps / bob / fov) */
  horizontalSpeed(): number {
    return Math.hypot(this.vel.x, this.vel.z);
  }

  /** block id directly beneath the feet (for footstep sounds) */
  groundBlock(): number {
    const id = this.world.getBlockRaw(Math.floor(this.pos.x), Math.floor(this.pos.y - 0.01), Math.floor(this.pos.z));
    return id >= 0 ? id : B.STONE;
  }

  groundSound(): 'grass' | 'dirt' | 'sand' | 'stone' | 'wood' | 'glass' | 'plant' {
    return DEFS[this.groundBlock()].sound;
  }
}
