// Game: renderer/scene glue, sky + voxel clouds, practice targets with
// wobble physics, input + pointer lock, bullet bridge, and the main loop.
import * as THREE from 'three';
import { World, B, BLOCK_COLORS, WORLD_HEIGHT, WORLD_SIZE } from './World';
import { LaserTool, LaserState } from './laserTool';
import { Player, MoveInput } from './Player';
import { buildBody, BodyRig, MATS, box } from './models';
import { WeaponSystem, GameBridge, HudPush } from './WeaponSystem';
import { Effects } from './effects';
import { AudioSynth } from './audio';
import { targetTexture } from './textures';
import { Spring1 } from './anim';
import { EnemyManager } from './Enemy';
import { Inventory, BLOCK_NAMES, FOODS } from './Inventory';
import { ItemDropManager } from './ItemDrop';
import { HeldBlockTool } from './HeldBlockTool';
import { buildExtrudedItem, paintDrumstick } from './textures';

export interface HudState {
  locked: boolean;
  weaponId: string; name: string; slot: number;
  ammo: number; mag: number;
  reloading: boolean; reloadT: number;
  scoped: boolean; ads: number;
  spread: number;
  hitSeq: number;
  targetsHit: number;
  demolition: number;
  fps: number;
  session: number;
  switchAt: number;
  hp: number; maxHp: number;
  kills: number;
  wave: number;
  enemiesAlive: number;
  damageSeq: number;
  dead: boolean;
  respawnIn: number;
  mineCharge: number;
  blocksMined: number;
  enemiesEnabled: boolean;
  inventoryOpen: boolean;
  heldBlockId: number | null;
}

interface Target {
  group: THREE.Group;
  board: THREE.Mesh;
  boardMat: THREE.MeshLambertMaterial;
  wobbleX: Spring1; wobbleZ: Spring1;
  flash: number;
  baseRot: number;
}

/** Seconds the death scene plays before respawning. */
const DEATH_DURATION = 4;


const LASER_NAME = "MK-7 'PROSPECTOR'";
const LASER_RANGE = 8;

/** Seconds of continuous beam needed to cut each block type. */
const BLOCK_HARDNESS: Record<number, number> = {
  [B.GRASS]: 0.32, [B.DIRT]: 0.3, [B.SAND]: 0.26,
  [B.LEAVES]: 0.2, [B.CACTUS]: 0.3, [B.WOOL]: 0.34,
  [B.SANDSTONE]: 0.55, [B.PLANK]: 0.5, [B.LOG]: 0.6,
  [B.STONE]: 0.85, [B.COBBLE]: 0.8, [B.ORE]: 1.35,
  [B.BEDROCK]: Infinity,
};

const SKY_VERT = `
varying vec3 vPos;
void main(){ vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
`;
const SKY_FRAG = `
varying vec3 vPos;
void main(){
  float h = normalize(vPos).y;
  vec3 top = vec3(0.42,0.65,1.0);
  vec3 mid = vec3(0.69,0.83,1.0);
  vec3 bot = vec3(0.85,0.9,0.97);
  vec3 c = h > 0.25 ? mix(mid, top, (h-0.25)/0.75) : mix(bot, mid, max(h+0.08,0.0)/0.33);
  gl_FragColor = vec4(c,1.0);
}
`;

export class Game {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private world: World;
  private player = new Player();
  private body: BodyRig;
  private weapons: WeaponSystem;
  private effects: Effects;
  private audio = new AudioSynth();
  private clock = new THREE.Clock();
  private raf = 0;
  private disposed = false;

  private onHud: (h: Partial<HudState>) => void;
  private hud: HudState = {
    locked: false, weaponId: 'rifle', name: "AR-77 'SENTINEL'", slot: 2,
    ammo: 30, mag: 30, reloading: false, reloadT: 0, scoped: false, ads: 0,
    spread: 8, hitSeq: 0, targetsHit: 0, demolition: 0, fps: 0, session: 1, switchAt: 0,
    hp: 100, maxHp: 100, kills: 0, wave: 1, enemiesAlive: 0, damageSeq: 0, dead: false, respawnIn: 0,
    mineCharge: 0, blocksMined: 0, enemiesEnabled: true, inventoryOpen: false, heldBlockId: null,
  };
  public inventory = new Inventory();
  private itemDrops!: ItemDropManager;
  private heldBlock!: HeldBlockTool;
  private selectionBox!: THREE.LineSegments;
  private enemiesEnabled = true;
  private laser!: LaserTool;
  private toolMode: 'gun' | 'laser' | 'block' | 'food' = 'gun';
  private currentSlot = 2;
  private rmbDown = false;
  private placeCooldown = 0;

  // food / eating
  private heldFood!: THREE.Group;
  private eating = false;
  private eatT = 0;
  private biteAcc = 0;
  private readT = 0;
  private mineKey = '';
  private mineCharge = 0;
  private sparkAcc = 0;
  private lastMinePush = -1;
  private enemies!: EnemyManager;
  private maxHp = 100;
  private invulnT = 0;
  private deadTimer = 0;
  private lastHpPush = -1;
  private droppedGun: { mesh: THREE.Object3D; vel: THREE.Vector3; spin: THREE.Vector3; settled: boolean } | null = null;

  // input
  private keys = new Set<string>();
  private triggerDown = false;
  private triggerHeld = false;
  private adsHeld = false;
  private moveIn: MoveInput = { fw: false, bk: false, lf: false, rt: false, jump: false, sprint: false, crouch: false };

  private targets: Target[] = [];
  private raycaster = new THREE.Raycaster();
  private clouds: THREE.Group[] = [];
  private bodyGroup: THREE.Group;

  private frames = 0;
  private fpsTimer = 0;
  private time = 0;
  private baseFov = 75;

  constructor(container: HTMLElement, onHud: (h: Partial<HudState>) => void) {
    this.container = container;
    this.onHud = onHud;

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.domElement.className = 'game-canvas';
    // Enable shadow mapping
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(this.baseFov, container.clientWidth / container.clientHeight, 0.03, 500);
    this.scene.add(this.camera);

    // atmosphere
    this.scene.fog = new THREE.Fog(0xd4e4f2, 55, 210);
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(320, 16, 12),
      new THREE.ShaderMaterial({ vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.BackSide, fog: false, depthWrite: false })
    );
    this.scene.add(sky);

    const hemi = new THREE.HemisphereLight(0xcfe0ff, 0x9a8a6a, 1.0);
    hemi.layers.enable(2); // Illuminate the shadow-only player model on layer 2
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff1cf, 1.35);
    sun.position.set(60, 110, 40);
    sun.castShadow = true;
    sun.shadow.mapSize.width = 1024;
    sun.shadow.mapSize.height = 1024;
    sun.shadow.camera.near = 0.5;
    sun.shadow.camera.far = 300;
    // Orthographic viewport matching the chunk training grounds
    const sd = 70;
    sun.shadow.camera.left = -sd;
    sun.shadow.camera.right = sd;
    sun.shadow.camera.top = sd;
    sun.shadow.camera.bottom = -sd;
    sun.shadow.bias = -0.0006;
    sun.layers.enable(2); // Enable sun to render shadows for the layer 2 body
    this.scene.add(sun);

    // pixel sun
    const sunSprite = new THREE.Mesh(
      new THREE.PlaneGeometry(22, 22),
      new THREE.MeshBasicMaterial({ color: 0xfffbe0, fog: false })
    );
    sunSprite.position.set(180, 180, 120);
    sunSprite.lookAt(0, 0, 0);
    this.scene.add(sunSprite);

    // world + player
    this.world = new World();
    this.scene.add(this.world.group);
    this.player.spawnAt(this.world.spawn);
    this.player.pos.y = this.world.highestY(Math.floor(this.world.spawn.x), Math.floor(this.world.spawn.z)) + 1.01;
    this.player.onStep = (alt) => this.audio.step(alt);
    this.player.onLand = (i) => this.audio.land(i);

    // look-down body (only visible in shadows, invisible to FPS camera)
    this.body = buildBody();
    this.bodyGroup = this.body.group;
    this.bodyGroup.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.castShadow = true;
        child.receiveShadow = false;
      }
      child.layers.set(2); // Strictly layer 2 so the main camera (layer 0) never renders it in first person
    });
    this.scene.add(this.bodyGroup);

    // effects
    this.effects = new Effects(this.scene, this.world, this.player.pos, (pos) => this.handleExplosion(pos));

    // weapons
    const bridge: GameBridge = {
      fireShot: (m, d, def) => this.fireShot(m, d, def.id),
      launchRocket: (m, d) => this.launchRocket(m, d),
      casing: (p, r, big) => this.effects.casing(p, r, big, this.player.vel),
    };
    this.weapons = new WeaponSystem(this.camera, this.player, this.audio, bridge, (h) => this.pushWeaponHud(h));

    // enemies
    this.enemies = new EnemyManager(this.player, {
      world: this.world,
      effects: this.effects,
      audio: this.audio,
      camera: this.camera,
      onPlayerHit: (dmg, from) => this.damagePlayer(dmg, from),
      onEnemyKilled: () => { this.hud.kills++; this.onHud({ kills: this.hud.kills }); },
    });

    // laser mining tool (hotbar slot 6)
    this.laser = new LaserTool(this.scene, this.camera);

    // item drops & held block viewmodel
    this.itemDrops = new ItemDropManager(this.scene, this.world, this.inventory, this.audio, () => {
      this.syncHotbarMode();
    });
    this.heldBlock = new HeldBlockTool(this.scene, this.camera);

    // held food — Minecraft-style extruded item (each pixel = a 3D voxel cube)
    // Built from the same 16×16 sprite Minecraft uses for cooked_chicken
    this.heldFood = buildExtrudedItem(paintDrumstick, 0.017, 0.034);
    // MC first-person item orientation: tilted so you see the face + edge
    this.heldFood.position.set(0.38, -0.32, -0.52);
    this.heldFood.rotation.set(0.35, -0.55, 0.25);
    this.heldFood.scale.setScalar(1.15);
    this.heldFood.visible = false;
    this.camera.add(this.heldFood);

    // block target outline (Minecraft block wireframe)
    const lineGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.002, 1.002, 1.002));
    const lineMat = new THREE.LineBasicMaterial({ color: 0x000000, linewidth: 2, transparent: true, opacity: 0.6 });
    this.selectionBox = new THREE.LineSegments(lineGeo, lineMat);
    this.selectionBox.visible = false;
    this.scene.add(this.selectionBox);

    this.buildClouds();
    this.buildTargets();
    this.attachInput();
    this.loop();
  }

  // ---------------------------------------------------------------- tools & inventory
  public syncHotbarMode() {
    this.selectSlot(this.currentSlot, true);
  }

  public toggleEnemies(enabled?: boolean) {
    this.enemiesEnabled = enabled !== undefined ? enabled : !this.enemiesEnabled;
    this.enemies.setEnabled(this.enemiesEnabled);
    this.hud.enemiesEnabled = this.enemiesEnabled;
    this.onHud({ enemiesEnabled: this.enemiesEnabled, enemiesAlive: this.enemies.aliveCount });
  }

  public toggleInventory(open?: boolean) {
    const want = open !== undefined ? open : !this.hud.inventoryOpen;
    this.hud.inventoryOpen = want;
    if (want && document.pointerLockElement) {
      document.exitPointerLock();
    }
    this.onHud({ inventoryOpen: want, heldBlockId: this.hud.heldBlockId });
  }

  public selectSlot(idx: number, forceRefresh = false) {
    if (idx < 0 || idx >= 6 || this.hud.dead) return;
    this.currentSlot = idx;
    this.eating = false;   // dropping out of food mode cancels any eating

    const slotItem = this.inventory.hotbar[idx];

    if (slotItem && slotItem.kind === 'food') {
      this.toolMode = 'food';
      this.stopMining();
      this.weapons.setHolstered(true);
      const food = FOODS[slotItem.foodId] ?? { name: 'Food', heal: 10 };
      this.hud.weaponId = `food_${slotItem.foodId}`;
      this.hud.heldBlockId = null;
      this.hud.name = `${food.name} (${slotItem.count})`;
      this.onHud({
        weaponId: this.hud.weaponId,
        name: this.hud.name,
        slot: idx,
        ammo: slotItem.count,
        mag: 64,
        reloading: false,
        reloadT: 0,
        scoped: false,
        ads: 0,
        heldBlockId: null,
        switchAt: forceRefresh ? this.hud.switchAt : Date.now(),
      });
      return;
    }

    if (slotItem && slotItem.kind === 'block') {
      this.toolMode = 'block';
      this.stopMining();
      this.weapons.setHolstered(true);
      this.heldBlock.setBlock(slotItem.blockId);
      this.hud.weaponId = `block_${slotItem.blockId}`;
      this.hud.heldBlockId = slotItem.blockId;
      this.hud.name = `${BLOCK_NAMES[slotItem.blockId] ?? 'Block'} (${slotItem.count})`;
      this.onHud({
        weaponId: this.hud.weaponId,
        name: this.hud.name,
        slot: idx,
        ammo: slotItem.count,
        mag: 64,
        reloading: false,
        reloadT: 0,
        scoped: false,
        ads: 0,
        heldBlockId: slotItem.blockId,
        switchAt: forceRefresh ? this.hud.switchAt : Date.now(),
      });
      return;
    }

    this.hud.heldBlockId = null;

    if (slotItem && slotItem.kind === 'weapon' && slotItem.weaponId === 'laser') {
      if (this.toolMode === 'laser' && !forceRefresh) return;
      this.toolMode = 'laser';
      this.weapons.setHolstered(true);
      this.audio.foley('grab');
      this.hud.weaponId = 'laser';
      this.hud.name = LASER_NAME;
      this.onHud({
        weaponId: 'laser', name: LASER_NAME, slot: idx,
        ammo: -1, mag: 0, reloading: false, reloadT: 0,
        scoped: false, ads: 0, heldBlockId: null, switchAt: Date.now(),
      });
      return;
    }

    const weaponId = (slotItem && slotItem.kind === 'weapon') ? slotItem.weaponId : 'handgun';
    this.toolMode = 'gun';
    this.stopMining();
    this.weapons.setHolstered(false);
    this.weapons.switchTo(weaponId);
    this.weapons.refreshHud();
    this.onHud({ heldBlockId: null, switchAt: Date.now() });
  }

  private stopMining() {
    this.mineKey = '';
    this.mineCharge = 0;
    this.audio.setLaser(false);
    if (this.hud.mineCharge !== 0) {
      this.hud.mineCharge = 0;
      this.onHud({ mineCharge: 0 });
    }
  }

  /** Place block mechanics & held block viewmodel update. */
  private updateBlockPlacement(dt: number) {
    if (this.placeCooldown > 0) this.placeCooldown -= dt;

    const origin = this.camera.position.clone();
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    const hit = this.world.raycast(origin, dir, 8);

    // Targeted block highlight wireframe
    if (hit && !this.hud.dead) {
      this.selectionBox.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
      this.selectionBox.visible = true;
    } else {
      this.selectionBox.visible = false;
    }

    // ---- food mode: Minecraft-style eating (hold RMB to eat, release to cancel)
    if (this.toolMode === 'food' && !this.hud.dead) {
      this.heldBlock.update(dt, false, this.player.speedSmooth);

      const slot = this.inventory.hotbar[this.currentSlot];
      if (!slot || slot.kind !== 'food' || slot.count <= 0) {
        this.eating = false;
        this.syncHotbarMode();
        this.heldFood.visible = false;
        return;
      }

      // Hold RMB to eat — release cancels instantly (exactly like Minecraft)
      if (this.adsHeld && this.hud.locked) {
        if (!this.eating) {
          this.eating = true;
          this.eatT = 0;
          this.biteAcc = 0;
        }
      } else if (this.eating) {
        this.eating = false;
        this.eatT = 0;
        this.biteAcc = 0;
      }

      this.heldFood.visible = true;
      this.readT += dt;

      // Base idle pose — MC first-person item hold (lower-right, tilted)
      const baseX = 0.40, baseY = -0.46, baseZ = -0.56;
      const baseRX = 0.35, baseRY = -0.55, baseRZ = 0.25;

      if (!this.eating) {
        // Idle sway (subtle walk bob when moving)
        const bob = Math.min(1, this.player.speedSmooth / 5);
        const swx = Math.sin(this.readT * 4.5) * 0.004 * (0.35 + bob);
        const swy = -Math.abs(Math.cos(this.readT * 4.5)) * 0.005 * (0.35 + bob);
        this.heldFood.position.set(baseX + swx, baseY + swy, baseZ);
        this.heldFood.rotation.set(baseRX, baseRY, baseRZ);
        return;
      }

      // ================================================================
      // Minecraft eating animation
      // ================================================================
      // MC eats for 32 ticks (1.6s). While holding use:
      //   1. Item stays low-right and only bumps upward toward the mouth
      //   2. A fast triangular bob (~4 Hz) jabs the item up-down near bottom
      //   3. Item face tilts toward the camera on each chomp
      //   4. Food-crumb particles spray from the mouth each bite
      //   5. On finish: consume, heal, particle burst, return to idle
      // ================================================================
      const EAT_DUR = 1.6;           // 32 ticks
      this.eatT += dt;
      this.biteAcc += dt;
      const p = Math.min(1, this.eatT / EAT_DUR);

      // Ease-in rise toward the mouth (first 20% of the eat)
      const rise = Math.min(1, p / 0.2);
      const riseE = rise * rise * (3 - 2 * rise); // smoothstep

      // MC chomp: a triangle-wave bob at ~4 Hz. Using abs(sin) gives the
      // characteristic "jab up, fall down" feel rather than a smooth sine.
      const CHOMP_HZ = 4.0;
      const raw = Math.sin(this.eatT * CHOMP_HZ * Math.PI * 2);
      const chomp = Math.abs(raw);                  // 0→1→0 triangle-ish
      const chompDir = raw >= 0 ? 1 : -1;           // for rotation flip

      // Amplitude grows slightly as the eat progresses
      const amp = 0.026 + p * 0.018;

      // Position: rise toward center-mouth, then bob
      this.heldFood.position.set(
        baseX - riseE * 0.07,                         // slight slide toward center
        baseY + riseE * 0.11 + chomp * amp,           // stays near bottom
        baseZ + riseE * 0.06 - chomp * 0.012          // subtle pull closer
      );

      // Rotation: tilt the face toward the camera on each chomp
      this.heldFood.rotation.set(
        baseRX + riseE * 0.25 + chomp * 0.35,         // tip forward into mouth
        baseRY + riseE * 0.2,                          // yaw toward center
        baseRZ + chompDir * chomp * 0.12               // slight roll wobble
      );

      // Bite SFX + crumb particles every ~0.25s (one per chomp cycle)
      if (this.biteAcc > 0.25) {
        this.biteAcc = 0;
        this.audio.foley('grab');
        // Crumbs spray from just in front of the camera (mouth area)
        const mouth = this.camera.position.clone()
          .addScaledVector(this.getLookDir(), 0.3)
          .add(new THREE.Vector3(0, -0.05, 0));
        for (let i = 0; i < 5; i++) {
          this.effects.spawnParticle(
            mouth,
            new THREE.Vector3(
              (Math.random() - 0.5) * 1.8,
              -0.5 + Math.random() * 1.2,
              (Math.random() - 0.5) * 1.8
            ),
            [0xa05a28, 0xc87838, 0x7a4018, 0xd89850, 0xe8e0c8][i % 5],
            0.015 + Math.random() * 0.018,
            0.35 + Math.random() * 0.3,
            true
          );
        }
      }

      // Finished eating
      if (p >= 1) {
        this.eating = false;
        this.eatT = 0;
        this.inventory.consumeAt({ isHotbar: true, index: this.currentSlot });
        const food = FOODS[slot.foodId];
        this.hud.hp = Math.min(this.maxHp, this.hud.hp + (food?.heal ?? 10));
        this.onHud({ hp: this.hud.hp });
        this.audio.ding();
        // Final crumb burst
        const head = this.camera.position.clone().addScaledVector(this.getLookDir(), 0.32);
        for (let i = 0; i < 8; i++) {
          this.effects.spawnParticle(
            head,
            new THREE.Vector3((Math.random() - 0.5) * 2.2, Math.random() * 1.5, (Math.random() - 0.5) * 2.2),
            [0xa05a28, 0xc87838, 0xe8e0c8][i % 3],
            0.02 + Math.random() * 0.02, 0.5 + Math.random() * 0.3, true
          );
        }
        this.syncHotbarMode();
      }
      return;
    }

    // ---- neither block nor food mode: hide the held block model
    if (this.toolMode !== 'block' || this.hud.dead) {
      this.heldBlock.update(dt, false, this.player.speedSmooth);
      this.heldFood.visible = false;
      return;
    }

    this.heldFood.visible = false;

    const slotItem = this.inventory.hotbar[this.currentSlot];
    if (!slotItem || slotItem.kind !== 'block' || slotItem.count <= 0) {
      this.syncHotbarMode();
      this.heldBlock.update(dt, false, this.player.speedSmooth);
      return;
    }

    this.heldBlock.setBlock(slotItem.blockId);
    this.heldBlock.update(dt, true, this.player.speedSmooth);

    // Place block on RMB
    if (hit && (this.rmbDown || this.adsHeld) && this.placeCooldown <= 0 && this.hud.locked) {
      const px = hit.x + hit.normal.x;
      const py = hit.y + hit.normal.y;
      const pz = hit.z + hit.normal.z;

      if (py >= 0 && py < WORLD_HEIGHT && px >= 0 && px < WORLD_SIZE && pz >= 0 && pz < WORLD_SIZE) {
        if (this.world.get(px, py, pz) === B.AIR) {
          // Check collision with player AABB
          const hw = this.player.halfW, h = this.player.height;
          const p = this.player.pos;
          const intersectX = px < p.x + hw && px + 1 > p.x - hw;
          const intersectY = py < p.y + h && py + 1 > p.y;
          const intersectZ = pz < p.z + hw && pz + 1 > p.z - hw;

          if (!intersectX || !intersectY || !intersectZ) {
            this.world.set(px, py, pz, slotItem.blockId);
            this.enemies.notifyWorldChanged(new THREE.Vector3(px + 0.5, py + 0.5, pz + 0.5));
            this.inventory.consumeBlock({ isHotbar: true, index: this.currentSlot });
            this.audio.blockPlace();
            this.heldBlock.triggerPlace();
            this.placeCooldown = 0.22;
            this.syncHotbarMode();
          }
        }
      }
    }
  }

  private getLookDir(): THREE.Vector3 {
    const d = new THREE.Vector3();
    this.camera.getWorldDirection(d);
    return d;
  }

  /** Beam raycast, progressive block cutting, sparks and debris. */
  private updateLaser(dt: number) {
    const active = this.toolMode === 'laser' && !this.hud.dead;
    let target: THREE.Vector3 | null = null;
    let mining = false;

    if (active) {
      const origin = this.camera.position.clone();
      const dir = new THREE.Vector3();
      this.camera.getWorldDirection(dir);
      const hit = this.world.raycast(origin, dir, LASER_RANGE);

      if (hit) {
        target = hit.point;
        const hardness = BLOCK_HARDNESS[hit.block] ?? 0.8;

        if (this.triggerHeld && this.hud.locked && Number.isFinite(hardness)) {
          const key = `${hit.x},${hit.y},${hit.z}`;
          if (key !== this.mineKey) { this.mineKey = key; this.mineCharge = 0; }
          mining = true;
          this.mineCharge += dt / hardness;

          // molten sparks flying off the cut
          const color = BLOCK_COLORS[hit.block] ?? 0x999999;
          this.sparkAcc += dt;
          while (this.sparkAcc > 0.03) {
            this.sparkAcc -= 0.03;
            const v = new THREE.Vector3(
              hit.normal.x + (Math.random() - 0.5) * 1.7,
              hit.normal.y + Math.random() * 1.5 + 0.3,
              hit.normal.z + (Math.random() - 0.5) * 1.7
            ).normalize().multiplyScalar(1.6 + Math.random() * 2.4);
            this.effects.spawnParticle(
              hit.point, v,
              Math.random() < 0.55 ? 0xffb03a : color,
              0.016 + Math.random() * 0.018, 0.3 + Math.random() * 0.3, true
            );
            if (Math.random() < 0.14) this.audio.laserSizzle();
          }
          if (Math.random() < dt * 7) {
            this.effects.puff(hit.point, hit.normal, 0.18, 0.5, '#c9c2b6');
          }

          // block destroyed
          if (this.mineCharge >= 1) {
            this.world.set(hit.x, hit.y, hit.z, B.AIR);
            const c = new THREE.Vector3(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
            this.itemDrops.spawn(hit.block, c);
            this.enemies.notifyWorldChanged(c);
            for (let i = 0; i < 12; i++) {
              this.effects.spawnParticle(
                c.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 0.8)),
                new THREE.Vector3((Math.random() - 0.5) * 4, 1.5 + Math.random() * 3.5, (Math.random() - 0.5) * 4),
                color, 0.045 + Math.random() * 0.05, 0.6 + Math.random() * 0.5, true
              );
            }
            this.effects.puff(c, new THREE.Vector3(0, 1, 0), 0.5, 0.8, '#b8b0a2');
            this.audio.blockBreak();
            this.mineCharge = 0;
            this.mineKey = '';
            this.hud.blocksMined++;
            this.onHud({ blocksMined: this.hud.blocksMined });
          }
        }
      }
    }

    if (!mining) {
      this.mineCharge = Math.max(0, this.mineCharge - dt * 1.6);
      if (this.mineCharge === 0) this.mineKey = '';
    }

    this.audio.setLaser(mining, this.mineCharge);

    const st: LaserState = {
      visible: active,
      firing: mining,
      target,
      charge: Math.min(1, this.mineCharge),
      speed: this.player.speedSmooth,
    };
    this.laser.update(dt, st);

    // throttle mining-bar HUD updates
    const q = Math.round(Math.min(1, this.mineCharge) * 20);
    if (q !== this.lastMinePush) {
      this.lastMinePush = q;
      this.hud.mineCharge = q / 20;
      this.onHud({ mineCharge: this.hud.mineCharge });
    }
  }

  // ---------------------------------------------------------------- combat
  private damagePlayer(dmg: number, from: THREE.Vector3) {
    if (this.hud.dead || this.invulnT > 0 || !this.hud.locked) return;
    this.hud.hp = Math.max(0, this.hud.hp - dmg);
    this.hud.damageSeq++;
    this.audio.hurt();
    this.player.addShake(0.012);
    if (this.hud.hp <= 0) this.killPlayer(from);
  }

  /** Full death sequence: collapse, weapon drop, body ragdoll, slow-mo. */
  private killPlayer(from?: THREE.Vector3) {
    this.hud.dead = true;
    this.deadTimer = 0;
    this.hud.respawnIn = DEATH_DURATION;
    this.player.startDeath(from);
    this.stopMining();
    if (this.toolMode === 'gun') {
      this.weapons.startDeath();
      this.spawnDroppedWeapon();
    }
    this.audio.playerDie();
    // blood burst at the camera
    const head = this.camera.position.clone();
    for (let i = 0; i < 16; i++) {
      this.effects.spawnParticle(
        head,
        new THREE.Vector3((Math.random() - 0.5) * 4, Math.random() * 3, (Math.random() - 0.5) * 4),
        [0xd0342c, 0x8e1f18, 0x5c1410][i % 3],
        0.04 + Math.random() * 0.04, 0.9 + Math.random() * 0.5, true
      );
    }
    this.onHud({ dead: true, respawnIn: DEATH_DURATION });
  }

  /** Clone the current viewmodel into the world so it tumbles to the dirt. */
  private spawnDroppedWeapon() {
    const rig = this.weapons.rig;
    const gun = rig.gun.clone(true);
    const wp = new THREE.Vector3();
    const wq = new THREE.Quaternion();
    rig.gun.getWorldPosition(wp);
    rig.gun.getWorldQuaternion(wq);
    gun.position.copy(wp);
    gun.quaternion.copy(wq);
    gun.scale.set(1, 1, 1);
    gun.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.castShadow = true; m.frustumCulled = true; }
    });
    this.scene.add(gun);

    const fwd = new THREE.Vector3();
    this.camera.getWorldDirection(fwd);
    this.droppedGun = {
      mesh: gun,
      vel: fwd.multiplyScalar(1.5).add(new THREE.Vector3((Math.random() - 0.5) * 0.9, 1.1, (Math.random() - 0.5) * 0.9)),
      spin: new THREE.Vector3((Math.random() - 0.5) * 7, (Math.random() - 0.5) * 7, (Math.random() - 0.5) * 7),
      settled: false,
    };
  }

  private updateDroppedWeapon(dt: number) {
    const g = this.droppedGun;
    if (!g || g.settled) return;
    g.vel.y -= 22 * dt;
    g.mesh.position.addScaledVector(g.vel, dt);
    g.mesh.rotation.x += g.spin.x * dt;
    g.mesh.rotation.y += g.spin.y * dt;
    g.mesh.rotation.z += g.spin.z * dt;
    const bx = Math.floor(g.mesh.position.x);
    const by = Math.floor(g.mesh.position.y - 0.06);
    const bz = Math.floor(g.mesh.position.z);
    if (this.world.solid(bx, by, bz) && g.vel.y < 0) {
      g.mesh.position.y = by + 1.07;
      g.vel.y *= -0.3;
      g.vel.x *= 0.5; g.vel.z *= 0.5;
      g.spin.multiplyScalar(0.42);
      this.audio.foley('grab');
      if (Math.abs(g.vel.y) < 0.7) {
        g.settled = true;
        g.vel.set(0, 0, 0);
        g.spin.set(0, 0, 0);
        g.mesh.rotation.x = 0;   // lie flat on the ground
        g.mesh.rotation.z = 0;
      }
    }
  }

  private respawn() {
    this.hud.hp = this.maxHp;
    this.hud.dead = false;
    this.hud.respawnIn = 0;
    this.invulnT = 2.0;
    this.player.resetDeath();
    this.weapons.resetDeath();
    this.player.spawnAt(this.world.spawn);
    this.player.pos.y = this.world.highestY(Math.floor(this.world.spawn.x), Math.floor(this.world.spawn.z)) + 1.01;
    this.player.vel.set(0, 0, 0);
    if (this.droppedGun) { this.scene.remove(this.droppedGun.mesh); this.droppedGun = null; }
    this.bodyGroup.rotation.set(0, 0, 0);
    this.enemies.clear(this.scene);
    this.enemies.wave = 0;
    this.onHud({ hp: this.hud.hp, dead: false, respawnIn: 0 });
  }

  // ---------------------------------------------------------------- sky
  private buildClouds() {
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.88, fog: false });
    for (let i = 0; i < 12; i++) {
      const g = new THREE.Group();
      const n = 3 + Math.floor(Math.random() * 4);
      for (let j = 0; j < n; j++) {
        const w = 4 + Math.random() * 8;
        const d = 3 + Math.random() * 6;
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, 1.1, d), mat);
        m.position.set((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 6);
        g.add(m);
      }
      g.position.set((Math.random() - 0.5) * 220, 36 + Math.random() * 10, (Math.random() - 0.5) * 220);
      this.clouds.push(g);
      this.scene.add(g);
    }
  }

  // ---------------------------------------------------------------- targets
  private buildTargets() {
    const tex = targetTexture();
    const cx = this.world.spawn.x - 0.5;
    const cz = this.world.spawn.z - 0.5;
    const spots: [number, number, number][] = [ // dx, dz, scale
      [-5, -16, 1], [0, -17.5, 1], [5, -16, 1],
      [-9, -26, 1.15], [3, -29, 1.15],
      [-2, -40, 1.3], [12, -34, 1.3],
      [-14, -34, 1.3],
    ];
    for (const [dx, dz, s] of spots) {
      const x = Math.floor(cx + dx), z = Math.floor(cz + dz);
      const gy = this.world.highestY(x, z) + 1;
      const group = new THREE.Group();
      group.position.set(x + 0.5, gy, z + 0.5);
      // post
      box(group, 0.14, 1.7, 0.14, 0, 0.85, 0, MATS.wood);
      // board (raycastable)
      const boardMat = new THREE.MeshLambertMaterial({ map: tex });
      const woolMat = new THREE.MeshLambertMaterial({ map: MATS.skin.map });
      const board = new THREE.Mesh(
        new THREE.BoxGeometry(0.95 * s, 1.25 * s, 0.12),
        [woolMat, woolMat, woolMat, woolMat, boardMat, boardMat]
      );
      board.position.y = 1.75 + s * 0.4;
      group.add(board);
      // cap
      box(group, 0.2, 0.1, 0.2, 0, 1.72, 0, MATS.wood);
      group.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.castShadow = true;
          child.receiveShadow = true;
        }
      });
      this.scene.add(group);
      this.targets.push({
        group, board, boardMat,
        wobbleX: new Spring1(140, 6), wobbleZ: new Spring1(140, 6),
        flash: 0, baseRot: board.position.y,
      });
    }
    void B;
  }

  private hitTarget(t: Target, dir: THREE.Vector3) {
    t.wobbleX.impulse(THREE.MathUtils.clamp(-dir.y * 30, -8, 8) + THREE.MathUtils.randFloatSpread(4));
    t.wobbleZ.impulse(THREE.MathUtils.randFloatSpread(9));
    t.flash = 1;
    this.audio.ding();
    this.hud.targetsHit++;
    this.hud.hitSeq++;
    this.onHud({ targetsHit: this.hud.targetsHit, hitSeq: this.hud.hitSeq });
  }

  // ---------------------------------------------------------------- shooting bridge
  private fireShot(muzzle: THREE.Vector3, dir: THREE.Vector3, weaponId: string) {
    const origin = this.camera.position.clone();
    const worldHit = this.world.raycast(origin, dir, 130);

    // gunshots alert nearby enemies that haven't spotted the player yet
    if (this.enemiesEnabled) this.enemies.alertNearby(origin, weaponId === 'sniper' ? 70 : 50);

    // targets
    let targetHit: { t: Target; dist: number; point: THREE.Vector3 } | null = null;
    this.raycaster.set(origin, dir);
    this.raycaster.far = 130;
    for (const t of this.targets) {
      const hits = this.raycaster.intersectObject(t.board, false);
      if (hits.length) {
        const h = hits[0];
        if (!targetHit || h.distance < targetHit.dist) targetHit = { t, dist: h.distance, point: h.point.clone() };
      }
    }

    // enemies (highest priority when closest)
    const enemyHit = this.enemies.raycast(origin, dir, 130);

    const useEnemy = enemyHit && (!worldHit || enemyHit.dist < worldHit.dist - 0.05) && (!targetHit || enemyHit.dist < targetHit.dist - 0.05);
    const useTarget = !useEnemy && targetHit && (!worldHit || targetHit.dist < worldHit.dist - 0.05);
    const end = useEnemy ? enemyHit!.point : useTarget ? targetHit!.point : worldHit ? worldHit.point : origin.clone().addScaledVector(dir, 130);

    // Anchor the flash + tracer to the weapon's muzzle bone so they track the
    // gun exactly while strafing/turning instead of hanging in world space.
    const muzzleBone = this.weapons.rig.muzzle;
    this.effects.tracer(muzzle, end, muzzleBone);
    this.effects.muzzleFlash(muzzle, weaponId === 'sniper' ? 1.6 : 1, muzzleBone);

    if (useEnemy) {
      const eh = enemyHit!;
      eh.enemy.takeDamage(weaponId === 'sniper' ? 50 : weaponId === 'bazooka' ? 999 : 12, eh.point, eh.headshot);
      this.hud.hitSeq++;
      if (eh.headshot) this.audio.headshot(); else this.audio.enemyHit();
      this.onHud({ hitSeq: this.hud.hitSeq });
    } else if (useTarget) {
      this.hitTarget(targetHit!.t, dir);
      this.effects.puff(targetHit!.point, dir.clone().negate(), 0.25, 0.5, '#ffffff');
    } else if (worldHit) {
      this.effects.impact(worldHit.point, worldHit.normal, worldHit.block);
      if ((worldHit.block === B.STONE || worldHit.block === B.ORE || worldHit.block === B.COBBLE) && Math.random() < 0.3) {
        this.audio.ricochet();
      }
    }
  }

  private launchRocket(muzzle: THREE.Vector3, dir: THREE.Vector3) {
    this.effects.launchRocket(muzzle.clone().addScaledVector(dir, 0.4), dir);
    this.audio.whoosh();
    // back-blast
    const back = muzzle.clone().addScaledVector(dir, -0.5);
    for (let i = 0; i < 5; i++) {
      this.effects.puff(back, dir.clone().negate().add(new THREE.Vector3((Math.random() - 0.5) * 0.6, 0.2, (Math.random() - 0.5) * 0.6)), 0.3, 0.5, '#e8e2d5');
    }
    this.player.addShake(0.03);
  }

  private handleExplosion(pos: THREE.Vector3) {
    const dist = pos.distanceTo(this.player.pos);
    if (this.enemiesEnabled) this.enemies.damageInRadius(pos, 3.4, 120);
    const destroyed = this.world.destroySphere(pos, 2.9, (x, y, z, id) => {
      this.itemDrops.spawn(id, new THREE.Vector3(x + 0.5, y + 0.5, z + 0.5));
    });
    if (destroyed > 0) {
      this.enemies.notifyWorldChanged(pos, 34);
      for (let i = 0; i < Math.min(14, destroyed); i++) {
        this.effects.spawnParticle(
          pos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2, Math.random(), (Math.random() - 0.5) * 2)),
          new THREE.Vector3((Math.random() - 0.5) * 9, 4 + Math.random() * 8, (Math.random() - 0.5) * 9),
          0xd8cd9c, 0.08 + Math.random() * 0.06, 0.9 + Math.random() * 0.6, true
        );
      }
      this.hud.demolition += destroyed;
      this.onHud({ demolition: this.hud.demolition });
    }
    this.audio.explosion(dist);
    this.player.addShake(THREE.MathUtils.clamp(0.05 - dist * 0.0022, 0.004, 0.05));
    for (const t of this.targets) {
      const d = t.group.position.distanceTo(pos);
      if (d < 8) {
        t.wobbleX.impulse(THREE.MathUtils.randFloatSpread(14));
        t.wobbleZ.impulse(THREE.MathUtils.randFloatSpread(14));
        t.flash = 1;
      }
    }
  }

  private pushWeaponHud(h: HudPush) {
    if (this.toolMode !== 'gun') return;   // firearms only update HUD when active
    this.currentSlot = h.slot;
    const changedWeapon = h.weaponId !== this.hud.weaponId;
    Object.assign(this.hud, h);
    this.onHud({
      weaponId: h.weaponId, name: h.name, slot: h.slot, ammo: h.ammo, mag: h.mag,
      reloading: h.reloading, reloadT: h.reloadT, scoped: h.scoped, ads: h.ads,
      heldBlockId: null,
      ...(changedWeapon ? { switchAt: Date.now() } : {}),
    });
  }

  // ---------------------------------------------------------------- input
  private attachInput() {
    const el = this.renderer.domElement;
    el.addEventListener('click', () => {
      this.audio.unlock();
      if (document.pointerLockElement !== el) el.requestPointerLock();
    });
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === el;
      this.hud.locked = locked;
      this.onHud({ locked });
      if (!locked) { this.keys.clear(); this.triggerHeld = false; this.adsHeld = false; }
    });
    document.addEventListener('mousemove', (e) => {
      if (!this.hud.locked) return;
      const dx = THREE.MathUtils.clamp(e.movementX, -260, 260);
      const dy = THREE.MathUtils.clamp(e.movementY, -260, 260);
      const s = 0.0021 * this.weapons.sensFactor();
      this.player.yaw -= dx * s;
      this.player.pitch -= dy * s;
      this.player.pitch = THREE.MathUtils.clamp(this.player.pitch, -1.52, 1.52);
      this.weapons.notifyLook(dx, dy);
    });
    document.addEventListener('mousedown', (e) => {
      if (!this.hud.locked) return;
      if (e.button === 0) { this.triggerDown = true; this.triggerHeld = true; }
      if (e.button === 2) { this.adsHeld = true; this.rmbDown = true; }
    });
    document.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.triggerHeld = false;
      if (e.button === 2) { this.adsHeld = false; this.rmbDown = false; }
    });
    document.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('wheel', (e) => {
      if (!this.hud.locked) return;
      const n = 6;
      this.selectSlot((this.currentSlot + (e.deltaY > 0 ? 1 : -1) + n) % n);
    }, { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'Tab') {
        e.preventDefault();
        this.toggleInventory();
        return;
      }
      // stop Ctrl from triggering browser shortcuts while playing
      if (this.hud.locked && (e.code === 'ControlLeft' || e.code === 'ControlRight')) {
        e.preventDefault();
      }
      if (!this.hud.locked) return;
      if (this.toolMode === 'gun') {
        if (e.code === 'KeyR') this.weapons.startReload();
        if (e.code === 'KeyF') this.weapons.inspect();
      }
      const slotKeys = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6'];
      const idx = slotKeys.indexOf(e.code);
      if (idx >= 0) this.selectSlot(idx);
    });
    document.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('resize', this.handleResize);
  }

  private handleResize = () => {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };

  // ---------------------------------------------------------------- loop
  private loop = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.time += dt;

    // inputs -> player
    const mi = this.moveIn;
    mi.fw = this.keys.has('KeyW') || this.keys.has('ArrowUp');
    mi.bk = this.keys.has('KeyS') || this.keys.has('ArrowDown');
    mi.lf = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    mi.rt = this.keys.has('KeyD') || this.keys.has('ArrowRight');
    mi.jump = this.keys.has('Space');
    mi.sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    mi.crouch = this.keys.has('ControlLeft') || this.keys.has('ControlRight');

    const alive = !this.hud.dead;
    this.player.update(dt, mi, this.world, this.hud.locked && alive);
    this.player.applyToCamera(this.camera, dt);

    // death / respawn flow
    if (this.hud.dead) {
      this.deadTimer += dt;
      const shown = Math.ceil(Math.max(0, DEATH_DURATION - this.deadTimer));
      if (shown !== this.hud.respawnIn) { this.hud.respawnIn = shown; this.onHud({ respawnIn: shown }); }
      this.updateDroppedWeapon(dt);
      // the shadow-casting body collapses onto its side as well
      const k = Math.min(1, this.deadTimer / 0.85);
      const e = k * k * (3 - 2 * k);
      this.bodyGroup.rotation.z = THREE.MathUtils.lerp(this.bodyGroup.rotation.z, 1.5, e * 0.35);
      if (this.deadTimer >= DEATH_DURATION) this.respawn();
    }
    if (this.invulnT > 0) this.invulnT -= dt;

    // slow-motion while the death scene plays out
    const timeScale = this.hud.dead ? THREE.MathUtils.lerp(0.35, 0.85, Math.min(1, this.deadTimer / 2.5)) : 1;
    const sdt = dt * timeScale;

    // enemies
    if (this.hud.locked) this.enemies.update(sdt);
    const aliveN = this.enemies.aliveCount;
    if (aliveN !== this.hud.enemiesAlive || this.enemies.wave !== this.hud.wave) {
      this.hud.enemiesAlive = aliveN;
      this.hud.wave = this.enemies.wave;
      this.onHud({ enemiesAlive: aliveN, wave: this.hud.wave });
    }
    if (this.hud.hp !== this.lastHpPush) {
      this.lastHpPush = this.hud.hp;
      this.onHud({ hp: this.hud.hp });
    }

    // fov: ads zoom / scope zoom / sprint widen
    const def = this.weapons.def;
    const ads = this.weapons.adsT;
    let fovT = this.baseFov - (this.baseFov - def.adsFov) * ads;
    fovT += this.player.sprintAmt * 5 * (1 - ads);
    if (Math.abs(this.camera.fov - fovT) > 0.02) {
      this.camera.fov += (fovT - this.camera.fov) * Math.min(1, dt * 14);
      this.camera.updateProjectionMatrix();
    }

    const canAct = alive && this.hud.locked && this.toolMode === 'gun';
    this.weapons.update(dt, this.time, canAct && this.triggerDown, canAct && this.triggerHeld, canAct && this.adsHeld);
    this.updateLaser(dt);
    this.updateBlockPlacement(sdt);
    this.itemDrops.update(sdt, this.player.pos);
    this.triggerDown = false;
    this.rmbDown = false;

    this.effects.update(sdt);
    this.world.update();

    // body follows player (frozen in place while collapsing)
    this.bodyGroup.position.set(this.player.pos.x, this.player.pos.y, this.player.pos.z);
    if (alive) {
      this.bodyGroup.rotation.y = this.player.yaw;
      this.body.update(this.player.movePhase, Math.min(1, this.player.speedSmooth / 6.5), !this.player.onGround);
      // squash the shadow-casting body while crouching so the silhouette matches
      const cs = 1 - this.player.crouchAmt * 0.3;
      this.bodyGroup.scale.set(1, cs, 1);
    }

    // clouds drift
    for (const c of this.clouds) {
      c.position.x += dt * 0.55;
      if (c.position.x > 150) c.position.x = -150;
    }

    // targets
    for (const t of this.targets) {
      t.wobbleX.update(dt);
      t.wobbleZ.update(dt);
      t.board.rotation.x = t.wobbleX.v * 0.06;
      t.board.rotation.z = t.wobbleZ.v * 0.06;
      t.board.rotation.y = t.wobbleZ.v * 0.02;
      if (t.flash > 0) {
        t.flash = Math.max(0, t.flash - dt * 4);
        t.boardMat.emissive.setScalar(t.flash * 0.3);
      }
    }

    // crosshair spread
    const spread = 7 + this.weapons.bloomPx * 26 + Math.min(1, this.player.speedSmooth / 6) * 9 * (1 - ads * 0.9);
    this.hud.spread = spread;

    // fps + session ticker
    this.frames++;
    this.fpsTimer += dt;
    if (this.fpsTimer > 0.5) {
      this.hud.fps = Math.round(this.frames / this.fpsTimer);
      this.hud.session = 1 - (this.time % 300) / 300;
      this.onHud({ fps: this.hud.fps, session: this.hud.session, spread: this.hud.spread });
      this.frames = 0;
      this.fpsTimer = 0;
    }
    // spread updates ~12x/s to keep crosshair fluid without re-render spam
    if (Math.floor(this.time * 12) !== Math.floor((this.time - dt) * 12)) {
      this.onHud({ spread: this.hud.spread });
    }

    this.renderer.render(this.scene, this.camera);
  };

  dispose() {
    this.disposed = true;
    this.audio.setLaser(false);
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.handleResize);
    this.renderer.dispose();
    this.container.removeChild(this.renderer.domElement);
  }
}
