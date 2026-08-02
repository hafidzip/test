/**
 * GameEngine — the orchestrator. Owns the renderer, scene graph and main
 * loop; wires input, pointer lock, mining/placing, streaming, VFX, audio
 * and reports UI-facing state to React through a small event surface.
 */

import * as THREE from 'three';
import * as C from './core/constants';
import { createTextures, makeBucketIcon, makeIcon, type TextureSet } from './core/textures';
import { B, BUCKET_ID, DEFS, HOTBAR, isWaterId } from './world/blocks';
import { World } from './world/world';
import { FluidSim } from './world/fluid';
import { WATER_TIME } from './world/mesher';
import { Player, type InputState } from './player/player';
import { raycastVoxel, type RayHit } from './player/raycast';
import { Particles } from './vfx/particles';
import { Sky } from './vfx/sky';
import { LaserTool } from './vfx/laserTool';
import { SoundEngine } from './audio/sound';
import { Spaceship } from './vehicle/spaceship';

export interface HotbarItem {
  id: number;
  name: string;
  icon: string;
}

export interface HudStats {
  fps: number;
  x: number;
  y: number;
  z: number;
  biome: string;
  time: number;
  underwater: boolean;
  muted: boolean;
  isDay: boolean;
  piloting: boolean;
  shipSpeed: number;
  shipAlt: number;
  shipNear: boolean;
}

export interface EngineEvents {
  onProgress: (p: number, label: string) => void;
  onReady: (items: HotbarItem[], seed: number) => void;
  onLock: (locked: boolean) => void;
  onSelect: (index: number) => void;
  onStats: (s: HudStats) => void;
}

const LOAD_LABELS = [
  'Baking pixel textures',
  'Carving mountains',
  'Growing forests',
  'Filling oceans',
  'Placing torches of the sun',
];

const UNDERWATER_FOG = new THREE.Color(0x0a2a5e);

export class GameEngine {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private clock = new THREE.Clock();

  private textures!: TextureSet;
  private world!: World;
  private fluid!: FluidSim;
  private player!: Player;
  private sky!: Sky;
  private particles!: Particles;
  private laser!: LaserTool;
  private ship!: Spaceship;
  private sound = new SoundEngine();

  private piloting = false;
  private flyCam = new THREE.Vector3();
  private tmpSeat = new THREE.Vector3();
  private tmpCam = new THREE.Vector3();

  private aimPoint = new THREE.Vector3();
  private aimDir = new THREE.Vector3();
  private sparkCd = 0;

  private input: InputState = { forward: false, back: false, left: false, right: false, jump: false, sprint: false };
  private mouse = { left: false, right: false };
  private locked = false;
  private everLocked = false;
  private menuYaw = 0;

  private sel = 0;
  private target: RayHit | null = null;
  private breakT = 0;
  private digSoundT = 0;
  private placeCd = 0;

  private highlight!: THREE.LineSegments;
  private crack!: THREE.Mesh;
  private crackMats: THREE.MeshBasicMaterial[] = [];

  private spawn = new THREE.Vector3();
  private bob = 0;
  private walkAcc = 0;
  private fov = 75;
  private fps = 60;
  private statT = 0;
  private wasOnGround = false;
  private prevVelY = 0;
  private wasInWater = false;
  private disposed = false;

  constructor(private canvas: HTMLCanvasElement, private events: EngineEvents) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.camera = new THREE.PerspectiveCamera(75, 1, 0.08, 900);
    this.camera.rotation.order = 'YXZ';
    this.resize();
    window.addEventListener('resize', this.resize);
  }

  // ------------------------------------------------------------------- init

  async init(): Promise<void> {
    this.textures = createTextures();

    const mats = {
      opaque: new THREE.MeshLambertMaterial({ map: this.textures.atlas, vertexColors: true }),
      cutout: new THREE.MeshLambertMaterial({
        map: this.textures.atlas, vertexColors: true, alphaTest: 0.4, side: THREE.DoubleSide,
      }),
      water: new THREE.MeshLambertMaterial({
        map: this.textures.water, vertexColors: true, transparent: true, opacity: 0.78,
        side: THREE.DoubleSide,
      }),
    };
    // shader injection: per-cell flow vectors scroll the water texture,
    // so streams visibly flow, waterfalls rush down, and pools stay still
    mats.water.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = WATER_TIME;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute vec2 aFlow;\nvarying vec2 vFlow;'
        )
        .replace(
          '#include <uv_vertex>',
          '#include <uv_vertex>\nvFlow = aFlow;'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform float uTime;\nvarying vec2 vFlow;'
        )
        .replace(
          '#include <map_fragment>',
          `vec4 sampledDiffuseColor = texture2D( map, vMapUv + vFlow * uTime );
           diffuseColor *= sampledDiffuseColor;`
        );
    };

    const seed = (Math.random() * 0x7fffffff) | 0;
    this.world = new World(seed, mats);
    this.scene.add(this.world.group);

    // dynamic water: revalidate flow whenever blocks change near water
    this.fluid = new FluidSim(this.world);
    this.world.onChanged = (x, y, z, oldId, newId) => {
      if (isWaterId(oldId) || isWaterId(newId)) {
        this.fluid.pokeAround(x, y, z);
        return;
      }
      const offsets = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
      for (const [ox, oy, oz] of offsets) {
        if (isWaterId(this.world.getBlockRaw(x + ox, y + oy, z + oz))) {
          this.fluid.pokeAround(x, y, z);
          return;
        }
      }
    };

    this.sky = new Sky(this.scene);
    this.particles = new Particles(this.scene);
    this.laser = new LaserTool(this.scene, this.camera);
    // ship is placed after the world exists (needed for ground sampling);
    // parked below + fully initialized once we know the spawn

    // block selection highlight + crack overlay
    this.highlight = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.002, 1.002, 1.002)),
      new THREE.LineBasicMaterial({ color: 0x0a0a0a, transparent: true, opacity: 0.75 })
    );
    this.highlight.visible = false;
    this.scene.add(this.highlight);

    this.crackMats = this.textures.cracks.map(
      (t) => new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 })
    );
    this.crack = new THREE.Mesh(new THREE.BoxGeometry(1.004, 1.004, 1.004), this.crackMats[0]);
    this.crack.visible = false;
    this.crack.renderOrder = 10;
    this.scene.add(this.crack);

    // player + spawn (terrain-scanned for a pleasant, dry location)
    this.player = new Player(this.world);
    const [sx, sz] = this.world.gen.findSpawn();
    const spawnH = this.world.gen.heightAt(sx, sz);
    this.spawn.set(sx + 0.5, spawnH + 1.01, sz + 0.5);
    this.player.setSpawn(this.spawn.x, this.spawn.y, this.spawn.z);
    this.player.yaw = Math.PI / 4;
    this.menuYaw = this.player.yaw;
    // seed the world's nearest-image camera before preloading chunks
    this.world.syncChunkOffsets(this.spawn.x, this.spawn.z);

    // park a ready-to-fly spaceship on nearby flat ground
    this.ship = new Spaceship(this.scene, this.world, this.particles);
    this.ship.placeNear(this.world.gen, sx, sz);

    // ---- budgeted world preload with progress ----
    const total = World.cellsInRadius(C.VIEW_DISTANCE);
    let loaded = 0;
    let labelIdx = -1;
    while (true) {
      loaded += this.world.update(this.player.pos.x, this.player.pos.z, 32);
      if (!this.world.pendingWork) break;
      const p = Math.min(0.99, loaded / total);
      const idx = Math.min(LOAD_LABELS.length - 1, Math.floor(p * LOAD_LABELS.length));
      if (idx !== labelIdx) {
        labelIdx = idx;
        this.events.onProgress(p, LOAD_LABELS[idx]);
      } else this.events.onProgress(p, LOAD_LABELS[labelIdx]);
      await this.nextFrame();
      if (this.disposed) return;
    }
    this.events.onProgress(1, 'World ready');

    this.addListeners();

    const items: HotbarItem[] = HOTBAR.map((id) =>
      id === BUCKET_ID
        ? { id, name: 'Water Bucket', icon: makeBucketIcon() }
        : { id, name: DEFS[id].name, icon: makeIcon(this.textures.atlasCanvas, DEFS[id].icon) }
    );
    this.events.onReady(items, seed);
    this.events.onSelect(this.sel);

    this.clock.start();
    this.renderer.setAnimationLoop(this.tick);
  }

  private nextFrame(): Promise<void> {
    return new Promise((r) => requestAnimationFrame(() => r()));
  }

  // ------------------------------------------------------------------ input

  requestLock(): void {
    this.sound.ensure();
    if (document.pointerLockElement !== this.canvas) {
      try {
        const p = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
        if (p && typeof p.catch === 'function') p.catch(() => undefined);
      } catch {
        /* browser rejected – user can click again */
      }
    }
  }

  private addListeners(): void {
    document.addEventListener('pointerlockchange', this.onLockChange);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('mousedown', this.onMouseDown);
    document.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
  }

  private removeListeners(): void {
    document.removeEventListener('pointerlockchange', this.onLockChange);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    document.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('mousedown', this.onMouseDown);
    document.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
  }

  private onContextMenu = (e: Event): void => e.preventDefault();

  private onLockChange = (): void => {
    this.locked = document.pointerLockElement === this.canvas;
    if (this.locked) this.everLocked = true;
    else {
      this.input = { forward: false, back: false, left: false, right: false, jump: false, sprint: false };
      this.mouse.left = false;
      this.mouse.right = false;
      this.breakT = 0;
      this.crack.visible = false;
      if (this.piloting) this.sound.setShip(0, 0); // idle the hum while paused
    }
    this.events.onLock(this.locked);
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.locked) return;
    switch (e.code) {
      case 'KeyW': this.input.forward = true; break;
      case 'KeyS': this.input.back = true; break;
      case 'KeyA': this.input.left = true; break;
      case 'KeyD': this.input.right = true; break;
      case 'Space': this.input.jump = true; e.preventDefault(); break;
      case 'ShiftLeft': case 'ShiftRight': this.input.sprint = true; break;
      case 'KeyM': this.sound.setMuted(!this.sound.muted); break;
      case 'KeyE':
        if (this.piloting) this.exitShip();
        else if (this.ship && this.ship.distanceTo(this.player.eye()) < 6) this.boardShip();
        break;
      default:
        if (e.code.startsWith('Digit')) {
          const n = parseInt(e.code.slice(5), 10);
          if (n >= 1 && n <= HOTBAR.length) this.select(n - 1);
        }
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    switch (e.code) {
      case 'KeyW': this.input.forward = false; break;
      case 'KeyS': this.input.back = false; break;
      case 'KeyA': this.input.left = false; break;
      case 'KeyD': this.input.right = false; break;
      case 'Space': this.input.jump = false; break;
      case 'ShiftLeft': case 'ShiftRight': this.input.sprint = false; break;
    }
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.locked) return;
    this.player.yaw -= e.movementX * 0.0022;
    this.player.pitch -= e.movementY * 0.0022;
    this.player.pitch = Math.max(-1.55, Math.min(1.55, this.player.pitch));
  };

  private onMouseDown = (e: MouseEvent): void => {
    if (!this.locked || this.piloting) return;
    if (e.button === 0) {
      this.mouse.left = true;
      this.breakT = 0;
    } else if (e.button === 2) {
      this.mouse.right = true;
      this.tryPlace();
      this.placeCd = 0.24;
    }
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) {
      this.mouse.left = false;
      this.breakT = 0;
      this.crack.visible = false;
    } else if (e.button === 2) this.mouse.right = false;
  };

  private onWheel = (e: WheelEvent): void => {
    if (!this.locked) return;
    e.preventDefault();
    this.select((this.sel + (e.deltaY > 0 ? 1 : -1) + HOTBAR.length) % HOTBAR.length);
  };

  private select(i: number): void {
    if (i === this.sel) return;
    this.sel = i;
    this.sound.playClick();
    this.events.onSelect(i);
  }

  // -------------------------------------------------------------- main loop

  private resize = (): void => {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };

  private tick = (): void => {
    if (this.disposed) return;
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const fpsNow = 1 / Math.max(dt, 1e-4);
    this.fps += (fpsNow - this.fps) * 0.06;

    if (this.locked) this.tickPlay(dt);
    else this.tickMenuCamera(dt);

    // water: per-cell flow is shader-driven (+ subtle global shimmer for pools)
    WATER_TIME.value += dt;
    this.textures.water.offset.x += dt * 0.003;
    this.textures.water.offset.y += dt * 0.006;

    this.fluid.update(dt);
    this.world.update(this.player.pos.x, this.player.pos.z, 6);
    // toroidal rendering: pull every meshed chunk to its nearest-image copy
    this.world.syncChunkOffsets(this.camera.position.x, this.camera.position.z);
    if (this.ship && !this.piloting) this.ship.updateParked(dt);
    this.particles.update(dt);
    this.sky.update(dt, this.camera.position);
    this.sound.update(dt, this.sky.isDay);
    this.applyUnderwaterFx();
    this.reportStats(dt);

    this.renderer.render(this.scene, this.camera);
  };

  private tickMenuCamera(dt: number): void {
    if (this.everLocked) {
      // paused — frozen first-person view, tool holstered
      this.syncCamera(dt);
      this.laser.update(dt, { visible: false, firing: false, target: null, charge: 0, speed: 0 });
      return;
    }
    // cinematic orbit while on the title screen
    this.menuYaw += dt * 0.05;
    const r = 15;
    const cx = this.spawn.x + Math.cos(this.menuYaw) * r;
    const cz = this.spawn.z + Math.sin(this.menuYaw) * r;
    this.camera.position.set(cx, this.spawn.y + 9.5, cz);
    this.camera.lookAt(this.spawn.x, this.spawn.y + 2.5, this.spawn.z);
    this.laser.update(dt, { visible: false, firing: false, target: null, charge: 0, speed: 0 });
  }

  private boardShip(): void {
    this.piloting = true;
    this.flyCam.copy(this.camera.position);
    this.highlight.visible = false;
    this.crack.visible = false;
    this.mouse.left = false;
    this.mouse.right = false;
    this.breakT = 0;
    this.sound.playBoard();
  }

  private exitShip(): void {
    this.piloting = false;
    this.sound.playDisembark();
    this.sound.stopShip();
    // step out beside the ship onto safe ground
    const yaw = this.ship.yaw;
    for (const sign of [1, -1]) {
      const px = this.ship.pos.x + Math.cos(yaw) * 4.2 * sign;
      const pz = this.ship.pos.z - Math.sin(yaw) * 4.2 * sign;
      for (let y = Math.min(this.ship.pos.y + 8, 95); y > 2; y--) {
        const bx = Math.floor(px);
        const bz = Math.floor(pz);
        if (this.world.isSolid(bx, y, bz)) continue;
        if (
          !this.world.isSolid(bx, y + 1, bz) &&
          this.world.isSolid(bx, y - 1, bz)
        ) {
          this.player.setSpawn(bx + 0.5, y, bz + 0.5);
          this.player.yaw = yaw;
          return;
        }
      }
    }
    // worst case: pop out on top of the ship
    this.player.setSpawn(this.ship.pos.x, this.ship.pos.y + 3, this.ship.pos.z);
    this.player.yaw = yaw;
  }

  private tickPilot(dt: number): void {
    const p = this.player;
    this.ship.updatePilot(dt, p.yaw, p.pitch, {
      forward: this.input.forward,
      back: this.input.back,
      left: this.input.left,
      right: this.input.right,
      up: this.input.jump,
      down: this.input.sprint,
    }, this.sound);

    // player body rides along so streaming / minimap / respawn stay coherent
    p.pos.set(this.ship.pos.x, this.ship.pos.y - 0.2, this.ship.pos.z);
    p.vel.set(0, 0, 0);
    p.inWater = false;
    p.headInWater = false;
    this.wasInWater = false;

    // ---- chase camera: orbit behind the ship, clamped against terrain ----
    const yaw = p.yaw;
    const pitch = p.pitch;
    const cp = Math.cos(pitch);
    const fx = -Math.sin(yaw) * cp;
    const fyy = Math.sin(pitch);
    const fz = -Math.cos(yaw) * cp;
    this.aimDir.set(fx, fyy, fz); // reuse as view dir

    // march outward; stop short of the first solid block. The minimum
    // distance may SHRINK, never grow past the hit — a forced floor here was
    // what shoved the camera underground when the ship hovered low
    let dist = 11;
    for (let t = 0.75; t < 11.5; t += 0.5) {
      if (this.world.isSolid(
        Math.floor(this.ship.pos.x - fx * t),
        Math.floor(this.ship.pos.y + 1.2 - fyy * t),
        Math.floor(this.ship.pos.z - fz * t)
      )) {
        dist = t - 0.8;
        break;
      }
    }
    dist = Math.max(1.6, Math.min(11, dist));

    this.tmpCam.set(
      this.ship.pos.x - fx * dist,
      this.ship.pos.y + 2.3 - fyy * dist,
      this.ship.pos.z - fz * dist
    );
    this.flyCam.lerp(this.tmpCam, Math.min(1, 11 * dt));

    // rescue pass: if the smoothed camera is still embedded (hill dips,
    // cave ceilings), slide it toward the ship until it's in free space
    for (let i = 0; i < 16; i++) {
      if (!this.world.isSolid(
        Math.floor(this.flyCam.x),
        Math.floor(this.flyCam.y),
        Math.floor(this.flyCam.z)
      )) break;
      this.flyCam.x += (this.ship.pos.x - this.flyCam.x) * 0.2;
      this.flyCam.y += (this.ship.pos.y + 2.3 - this.flyCam.y) * 0.2 + 0.15;
      this.flyCam.z += (this.ship.pos.z - this.flyCam.z) * 0.2;
    }
    this.camera.position.copy(this.flyCam);

    // frame the ship slightly ahead of its position
    this.tmpSeat.set(
      this.ship.pos.x + fx * 3.2,
      this.ship.pos.y + 1.0 + fyy * 3.2,
      this.ship.pos.z + fz * 3.2
    );
    this.camera.lookAt(this.tmpSeat);

    // speed-driven FOV kick
    const targetFov = 75 + (this.ship.speed() / 28) * 7;
    this.fov += (targetFov - this.fov) * Math.min(1, 6 * dt);
    if (Math.abs(this.fov - this.camera.fov) > 0.05) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }

    this.laser.update(dt, { visible: false, firing: false, target: null, charge: 0, speed: 0 });
  }

  private tickPlay(dt: number): void {
    if (this.piloting) {
      this.tickPilot(dt);
      return;
    }
    const p = this.player;
    this.prevVelY = p.vel.y;
    p.update(dt, this.input);

    // fell out of the world -> respawn
    if (p.pos.y < -12) p.setSpawn(this.spawn.x, this.spawn.y, this.spawn.z);

    // landing thud
    if (p.onGround && !this.wasOnGround && this.prevVelY < -9.5) {
      this.sound.playLand(-this.prevVelY / 12);
    }
    this.wasOnGround = p.onGround;

    // splash on water entry
    if (p.inWater && !this.wasInWater) this.sound.playSplash();
    this.wasInWater = p.inWater;

    // footsteps
    const hs = p.horizontalSpeed();
    if (p.onGround && hs > 0.8 && !p.inWater) {
      this.walkAcc += hs * dt;
      if (this.walkAcc > 2.1) {
        this.walkAcc = 0;
        this.sound.playStep(p.groundSound());
      }
    } else this.walkAcc = Math.min(this.walkAcc, 1.9);

    // head bob distance-driven
    if (p.onGround && hs > 0.5) this.bob += dt * hs * 1.6;

    this.updateTarget();
    this.updateMining(dt);

    this.placeCd -= dt;
    if (this.mouse.right && this.placeCd <= 0) {
      this.tryPlace();
      this.placeCd = 0.24;
    }

    this.syncCamera(dt);

    this.laser.update(dt, {
      visible: true,
      firing: this.mouse.left && this.target !== null,
      target: this.target ? this.aimPoint : null,
      charge: this.breakT,
      speed: hs,
    });
  }

  private syncCamera(dt: number): void {
    const p = this.player;
    const bobY = Math.abs(Math.sin(this.bob)) * 0.055;
    const bobX = Math.cos(this.bob * 0.5) * 0.02;
    this.camera.position.set(
      p.pos.x + Math.cos(p.yaw) * bobX,
      p.pos.y + C.EYE_HEIGHT + bobY,
      p.pos.z + Math.sin(p.yaw) * bobX
    );
    this.camera.rotation.set(p.pitch, p.yaw, 0);

    const targetFov = this.input.sprint && p.horizontalSpeed() > C.WALK_SPEED + 0.4 ? 83 : 75;
    this.fov += (targetFov - this.fov) * Math.min(1, 8 * dt);
    if (Math.abs(this.fov - this.camera.fov) > 0.05) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  // ----------------------------------------------------------- interactions

  private updateTarget(): void {
    this.camera.getWorldDirection(this.aimDir);
    const eye = this.player.eye();
    this.aimPoint.copy(eye);
    const hit = raycastVoxel(this.world, eye.x, eye.y, eye.z, this.aimDir.x, this.aimDir.y, this.aimDir.z, C.REACH);

    const changed =
      (hit === null) !== (this.target === null) ||
      (hit && this.target && (hit.x !== this.target.x || hit.y !== this.target.y || hit.z !== this.target.z));

    this.target = hit;
    if (changed) this.breakT = 0;

    if (hit) {
      this.highlight.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
      this.highlight.visible = true;
      // laser impact point: on the block surface, facing the eye
      this.aimPoint.addScaledVector(this.aimDir, Math.max(0.01, hit.dist - 0.02));
    } else {
      this.highlight.visible = false;
      this.crack.visible = false;
    }
  }

  private updateMining(dt: number): void {
    if (!this.mouse.left || !this.target) {
      if (!this.target) this.crack.visible = false;
      return;
    }
    const d = DEFS[this.target.id];
    if (!isFinite(d.hardness)) {
      this.crack.visible = false;
      return; // bedrock
    }

    this.digSoundT -= dt;
    if (this.digSoundT <= 0) {
      this.digSoundT = 0.24;
      this.sound.playDig(d.sound);
    }

    // laser sparks at the impact point
    this.sparkCd -= dt;
    if (this.sparkCd <= 0) {
      this.sparkCd = 0.075;
      this.particles.burst(
        this.aimPoint.x, this.aimPoint.y, this.aimPoint.z,
        [...d.colors, 0xffe6b8, 0xff8a3c, 0xfff3df],
        4, 2.4
      );
    }

    this.breakT += dt / Math.max(0.05, d.hardness);
    const stage = Math.min(4, Math.floor(this.breakT * 5));
    this.crack.material = this.crackMats[stage];
    this.crack.position.set(this.target.x + 0.5, this.target.y + 0.5, this.target.z + 0.5);
    this.crack.visible = true;

    if (this.breakT >= 1) {
      const { x, y, z, id } = this.target;
      this.world.setBlock(x, y, z, B.AIR);
      this.particles.burst(x + 0.5, y + 0.5, z + 0.5, DEFS[id].colors, 26, 3.6);
      this.sound.playBreak(d.sound);
      this.breakT = 0;
      this.crack.visible = false;
      this.target = null;
      this.updateTarget();
    }
  }

  private playerIntersectsBlock(bx: number, by: number, bz: number): boolean {
    const p = this.player.pos;
    const hw = C.PLAYER_HALF_WIDTH;
    return (
      bx + 1 > p.x - hw && bx < p.x + hw &&
      by + 1 > p.y && by < p.y + C.PLAYER_HEIGHT &&
      bz + 1 > p.z - hw && bz < p.z + hw
    );
  }

  private tryPlace(): void {
    const hit = this.target;
    if (!hit) return;
    // clicking directly on a plant replaces it in place (Minecraft behavior)
    const atPlant = DEFS[hit.id].cross === true;
    const x = atPlant ? hit.x : hit.x + hit.nx;
    const y = atPlant ? hit.y : hit.y + hit.ny;
    const z = atPlant ? hit.z : hit.z + hit.nz;

    const existing = this.world.getBlockRaw(x, y, z);
    if (existing === -1) return;

    const selId = HOTBAR[this.sel];
    if (selId === BUCKET_ID) {
      this.useBucket(x, y, z, existing);
      return;
    }

    const exDef = DEFS[existing];
    const replaceable = existing === B.AIR || isWaterId(existing) || (exDef.cross ?? false);
    if (!replaceable) return;

    const d = DEFS[selId];
    if (d.solid && this.playerIntersectsBlock(x, y, z)) return;

    this.world.setBlock(x, y, z, selId);
    this.particles.burst(x + 0.5, y + 0.5, z + 0.5, d.colors, 8, 1.7);
    this.sound.playPlace(d.sound);
  }

  /** water bucket: pour a source into the aimed cell, or scoop water out of it */
  private useBucket(x: number, y: number, z: number, existing: number): void {
    // scoop: aimed cell holds water (source or flowing) -> remove it; the sim
    // cascades drainage of everything that depended on it
    if (isWaterId(existing)) {
      this.world.setBlock(x, y, z, B.AIR);
      this.particles.burst(x + 0.5, y + 0.5, z + 0.5, [0x3a66de, 0x5c8af4, 0xbfd8ff], 12, 2.2);
      this.sound.playSplash();
      return;
    }
    const exDef = DEFS[existing];
    if (existing !== B.AIR && !(exDef.cross ?? false)) return;
    // pour a source; flow simulation takes it from here
    this.world.setBlock(x, y, z, B.WATER);
    this.particles.burst(x + 0.5, y + 0.5, z + 0.5, [0x3a66de, 0x5c8af4, 0xbfd8ff], 16, 2.6);
    this.sound.playSplash();
  }

  // ------------------------------------------------------------------- misc

  private applyUnderwaterFx(): void {
    const fog = this.scene.fog as THREE.Fog | null;
    if (!fog) return;
    if (this.player.headInWater) {
      fog.color.copy(UNDERWATER_FOG);
      fog.near = 1;
      fog.far = 20;
    }
  }

  private reportStats(dt: number): void {
    this.statT -= dt;
    if (this.statT > 0) return;
    this.statT = 0.25;
    const p = this.player.pos;
    let shipAlt = 0;
    if (this.piloting && this.ship) {
      // altitude above terrain: scan down from the hull
      for (let y = Math.floor(this.ship.pos.y); y > 0; y--) {
        if (this.world.isSolid(Math.floor(this.ship.pos.x), y, Math.floor(this.ship.pos.z))) {
          shipAlt = Math.round(this.ship.pos.y - y);
          break;
        }
      }
    }
    this.events.onStats({
      fps: Math.round(this.fps),
      x: Math.floor(C.wrapBlock(p.x)),
      y: Math.floor(p.y),
      z: Math.floor(C.wrapBlock(p.z)),
      biome: this.world.gen.biomeDefAt(Math.floor(p.x), Math.floor(p.z)).name,
      time: this.sky.time,
      underwater: this.player.headInWater,
      muted: this.sound.muted,
      isDay: this.sky.isDay,
      piloting: this.piloting,
      shipSpeed: Math.round(this.ship ? this.ship.speed() : 0),
      shipAlt,
      shipNear: !this.piloting && !!this.ship && this.ship.distanceTo(this.player.eye()) < 6,
    });
  }

  /** used by the minimap overlay */
  getWorld(): World {
    return this.world;
  }

  getPlayer(): Player {
    return this.player;
  }

  dispose(): void {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.sound.stopShip();
    this.removeListeners();
    window.removeEventListener('resize', this.resize);
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Points) {
        o.geometry.dispose();
        const m = o.material as THREE.Material | THREE.Material[];
        if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
        else m.dispose();
      }
    });
    this.renderer.dispose();
  }
}
