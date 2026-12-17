import {itemRoulette} from "./item-roulette.js";
import {raceEffects} from "./race-effects.js";
import {itemPortraits} from "./item-portraits.js";
import {raceLettering,lapBoard} from "./hud-lettering.js";
import {boostScreen} from "./boost-screen.js";
import { loadSourceWorld } from './source-world.js';
import { RoundedBoxGeometry } from "/vendor/three-examples/geometries/RoundedBoxGeometry.js";
import { makeHoverGlow, updateHoverGlow } from "./hover-effects.js";
import { updateDriverLook } from "./driver-look.js";
import { makeItemModel } from "./item-models.js";
import { updateHeldItem, heldItemOrigin } from "./held-item.js";
import { playerViewLayout } from "./player-view.js";
import { driverCameraAnchor } from "./driver-camera-anchor.js";
import { clearChaseView, clearanceLookTarget, smoothChaseCorrection } from "./chase-clearance.js";
import { stadiumBroadcast } from "./stadium-broadcast.js";
import { raceNumerals } from "./hud-numerals.js";
import { cameraCollision } from "./camera-collision.js";
import { GTAOPass } from "/vendor/three-examples/postprocessing/GTAOPass.js";
import * as THREE from "three";
import { updateSourceWheel } from './source-wheel.js';
import { updateGlider } from './glider-animation.js';
import { makeBoostEffect, updateBoostEffect } from './boost-effect.js';
import { updateStarModel, makeStarAura, updateStarAura } from './star-effect.js';
import { EffectComposer } from "/vendor/three-examples/postprocessing/EffectComposer.js";
import { RenderPass } from "/vendor/three-examples/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "/vendor/three-examples/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "/vendor/three-examples/postprocessing/OutputPass.js";
import { RoomEnvironment } from "/vendor/three-examples/environments/RoomEnvironment.js";
import { mergeGeometries } from "/vendor/three-examples/utils/BufferGeometryUtils.js";
import { GameLink } from "../../core/net.js";
import {
  Race,
  CHARACTERS,
  ITEMS,
  ordinal,
  formatTime,
  seeded,
} from "./logic.js";
import {
  activeSurfaceTrack,
  useSourceTrack,
  trackAt,
  surfaceAt,
  TRACK_LENGTH as L,
  TRACK_SAMPLES,
  SECTIONS,
  clamp,
  angle,
  wrap,
} from "./track.js";
import { addAtmosphere } from "./atmosphere.js";
import { roadFrame, chasePose, cameraClearance } from "./visual-frame.js";
import { WheelInput } from "./input.js";
import { KartAudio } from "./audio.js";
import {
  proceduralKart,
  loadKartPack,
  makeGlider,
  rigWheels,
  disposeModel,
} from "./models.js";
import { buildWorld, canvasTexture } from "./world.js";
import { ITEM_ICONS, portrait, loadSourcePortraits } from "./icons.js";
const $ = (id) => document.getElementById(id),
  canvas = $("game"),
  V = THREE.Vector3;
await loadSourcePortraits();
if (document.fonts?.load) await document.fonts.load("900 86px KartMessage");
const renderedItemIcons=itemPortraits();
const updateItemReel=itemRoulette($("item-icon"),{...ITEM_ICONS,...renderedItemIcons},ITEMS);
const updateBoostScreen=boostScreen($("speed-lines"));
let boostFeedback={strength:0,kick:0};
window.addEventListener("error", (e) => {
  $("error").hidden = false;
  $("error").textContent = "The race could not load: " + e.message;
});
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: "high-performance",
});
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.05;
const scene = new THREE.Scene();
const effects=raceEffects(scene,seeded(8703));
scene.background = new THREE.Color("#081325");
scene.fog = new THREE.FogExp2("#111c30", 0.0011);
const camera = new THREE.PerspectiveCamera(
  59,
  innerWidth / innerHeight,
  0.2,
  1100,
);
function makeCameraRig(viewCamera) {
  return {
    camera: viewCamera,
    camTarget: new V(),
    unconstrainedEye: new V(),
    sceneryOffset: new V(),
    cameraAimTarget: new V(),
    cameraAim: new V(),
    cameraUp: new V(0, 1, 0),
    initialized: false,
    lastFlightCamera: null,
    landingCamera: null,
  };
}
const cameraRigs = Array.from({ length: 8 }, (_, slot) =>
  makeCameraRig(slot === 0 ? camera : new THREE.PerspectiveCamera(59, 1, 0.2, 1100)),
);
const pmrem = new THREE.PMREMGenerator(renderer);
const room = new RoomEnvironment();
scene.environment = pmrem.fromScene(room, 0.04).texture;
scene.environmentIntensity = 0.28;
room.dispose();
pmrem.dispose();
scene.add(new THREE.HemisphereLight("#a5c8f4", "#34384a", 0.29));
const key = new THREE.DirectionalLight("#fff3dd", 1.7);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, {
  left: -32,
  right: 32,
  top: 32,
  bottom: -32,
  near: 1,
  far: 150,
});
key.shadow.bias = -0.00035;
key.shadow.normalBias = 0.025;
scene.add(key, key.target);
const fill = new THREE.DirectionalLight("#77baff", 0.32);
fill.position.set(-80, 70, 20);
scene.add(fill);
const trackLights = [-2, -1, 0, 1, 2].map((side) => {
  const light = new THREE.SpotLight(
    side < 0 ? "#c0dbff" : "#fff0d9",
    1500,
    72,
    0.7,
    0.72,
    2,
  );
  scene.add(light, light.target);
  return light;
});
function makeRenderPipeline(viewCamera, samples) {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    samples,
  });
  const viewComposer = new EffectComposer(renderer, target);
  const renderPass = new RenderPass(scene, viewCamera);
  const ao = new GTAOPass(scene, viewCamera, 1, 1);
  ao.updateGtaoMaterial({ radius: 2.2, thickness: 1.1, distanceExponent: 1.5, samples: 8 });
  ao.updatePdMaterial({ radius: 4, samples: 8, depthPhi: 3, normalPhi: 3 });
  ao.blendIntensity = 0.6;
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.18, 0.4, 2.1);
  const output = new OutputPass();
  // Transparent pickups and postprocessing must not punch alpha holes through
  // a player viewport into the page background.
  output.material.fragmentShader = output.material.fragmentShader.replace(
    "gl_FragColor = texture2D( tDiffuse, vUv );",
    "gl_FragColor = vec4(texture2D( tDiffuse, vUv ).rgb, 1.0);",
  );
  viewComposer.addPass(renderPass);
  viewComposer.addPass(ao);
  viewComposer.addPass(bloomPass);
  viewComposer.addPass(output);
  return { camera: viewCamera, composer: viewComposer, renderPass, ao, bloom: bloomPass };
}
const renderPipelines = cameraRigs.map((rig, slot) => makeRenderPipeline(rig.camera, slot === 0 ? 4 : 2));
const composer = renderPipelines[0].composer;
const ambientOcclusion = renderPipelines[0].ao;
const coursePreference = new URLSearchParams(location.search).get('sourceCourse');
let courseDescriptor = null;
if (coursePreference !== '0') {
  try {
    const response = await fetch('/assets/mario-kart/manifest.json');
    if (response.ok) courseDescriptor = (await response.json()).course || null;
  } catch { /* An optional local pack is not required to play. */ }
}
if (!courseDescriptor && coursePreference === '1') courseDescriptor = {model:'stadium-source.glb',route:'stadium-route.json'};
let world;
if (courseDescriptor) {
  try { world = await loadSourceWorld(scene, courseDescriptor); }
  catch (error) { console.warn('Local course pack unavailable; using built-in course:', error.message); }
}
if (!world) world = buildWorld(scene);
if (world.source) {
  useSourceTrack(world.route);
  camera.far = 2500;
  camera.updateProjectionMatrix();
}
// The source stadium has 16:9 panels; generated scenery uses 4:3 panels.
const broadcast = stadiumBroadcast(renderer, scene, world.screenMaterials,
  world.source ? {width:768,height:432} : undefined);
addAtmosphere(scene);
// Consolidate static scenery by material. No dynamic light/firework meshes are
// included; source object transforms are baked, preserving exact geometry.
const twoSidedBoards = [];
world.world.traverse((o) => {
  if (
    o.isMesh &&
    o.geometry.type === "PlaneGeometry" &&
    o.material.map &&
    o.material.side === THREE.DoubleSide
  )
    twoSidedBoards.push(o);
});
for (const front of twoSidedBoards) {
  front.material.side = THREE.FrontSide;
  const back = front.clone();
  back.rotateY(Math.PI);
  back.translateZ(0.025);
  front.parent.add(back);
}
world.world.updateMatrixWorld(true);
const avoidScenery = world.avoidCamera || cameraCollision(world.world);
const staticGroups = new Map(),
  remove = [];
world.world.traverse((o) => {
  // The hero sculpture receives the same finished GLB as the driver pack.
  // Keep its replaceable model outside the irreversible static scenery batch.
  for (let parent = o; parent; parent = parent.parent)
    if (parent.userData.dynamicScenery) return;
  if (
    !o.isMesh ||
    o.isInstancedMesh ||
    world.lights.includes(o) ||
    Array.isArray(o.material)
  )
    return;
  const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
  g.applyMatrix4(o.matrixWorld);
  // Generated primitives differ in uv presence; normalize the merge contract.
  if (!g.getAttribute("uv"))
    g.setAttribute(
      "uv",
      new THREE.Float32BufferAttribute(
        new Float32Array(g.getAttribute("position").count * 2),
        2,
      ),
    );
  const id = o.material.uuid;
  if (!staticGroups.has(id))
    staticGroups.set(id, { mat: o.material, geos: [], cast: false });
  staticGroups.get(id).cast ||= o.castShadow;
  staticGroups.get(id).geos.push(g);
  remove.push(o);
});
for (const o of remove) o.removeFromParent();
for (const { mat, geos, cast } of staticGroups.values()) {
  const g = mergeGeometries(geos);
  if (!g) continue;
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true;
  m.castShadow = cast;
  scene.add(m);
  geos.forEach((x) => x.dispose());
}
let selected = "mario",
  selectedLaps = localStorage.getItem("openwii.kart.laps") === "1" ? 1 : 3,
  paused = false,
  race,
  noticeUntil = 0,
  hitUntil = 0,
  renderCount = 0,
  lastFrame = performance.now(),
  resultsShown = false, resultsPresentation = null;
const audio = new KartAudio(),
  wheels = Array.from({ length: 8 }, (_, slot) => new WheelInput({
    invert: slot === 0 && localStorage.getItem("openwii.chargeInvert2") === "1",
  })),
  wheel = wheels[0],
  keys = new Set();
let captureUntil = Array.from({ length: 8 }, () => performance.now() + 3000),
  connectedSlots = new Set(),
  viewSlots = [0],
  viewLayout = playerViewLayout([0], innerWidth, innerHeight),
  usingPhone = false,
  itemPulses = Array(8).fill(false),
  lastRemoteItems = Array(8).fill(false),
  remoteEverConnected = Array(8).fill(false),
  hitUntilBySlot = Array(8).fill(0),
  playerNoteText = Array(8).fill(""),
  playerNoteUntil = Array(8).fill(0),
  latestRemoteInputs = Array.from({ length: 8 }, () => ({ live: false, gas: false, status: "Waiting for remote" }));
const karts = [];
const onlinePlayers = new Map();
let onlineRoomCode = new URLSearchParams(location.search).get("room") || Math.random().toString(36).slice(2, 8).toUpperCase();
let onlineName = (localStorage.getItem("openwii.kart.playerName") || "Player").slice(0, 20);
let onlineCount = 1, lastOnlineSend = 0;
let onlineRoster = [];
let onlineOccupiedCharacters = new Map();
let onlineRoomJoined = false;
let pairedControllerConnected = false;

function removeOnlinePlayer(id) {
  const player = onlinePlayers.get(id);
  if (!player) return;
  scene.remove(player.root);
  disposeModel(player.model);
  onlinePlayers.delete(id);
}
function upsertOnlinePlayer(data) {
  if (!data || !data.id || data.id === link.socket.id) return;
  let player = onlinePlayers.get(data.id);
  const character = CHARACTERS.find(c => c.id === data.character) || CHARACTERS[0];
  if (!player) {
    const root = new THREE.Group();
    const model = proceduralKart(character.id);
    root.add(model);
    scene.add(root);
    player = { root, model, character: character.id, target: new V(data.x || 0, data.y || 0, data.z || 0), heading: Number(data.heading) || 0 };
    onlinePlayers.set(data.id, player);
  }
  if (character.id !== player.character) {
    player.root.remove(player.model);
    disposeModel(player.model);
    player.model = proceduralKart(character.id);
    player.root.add(player.model);
    player.character = character.id;
  }
  if ([data.x, data.y, data.z, data.heading].every(Number.isFinite)) {
    player.target.set(data.x, data.y, data.z);
    player.heading = data.heading;
  }
}
function updateOnlinePlayers(dt) {
  const blend = 1 - Math.exp(-Math.max(0, dt) * 12);
  for (const player of onlinePlayers.values()) {
    player.root.position.lerp(player.target, blend);
    const targetYaw = -player.heading;
    const delta = Math.atan2(Math.sin(targetYaw - player.root.rotation.y), Math.cos(targetYaw - player.root.rotation.y));
    player.root.rotation.y += delta * blend;
  }
}
function syncOnlineRacerVisibility() {
  for (let slot = 1; slot < karts.length; slot += 1) {
    const kart = karts[slot];
    if (!kart) continue;
    const holder = onlineOccupiedCharacters.get(kart.id);
    const visible = !holder || holder.id === link.socket.id;
    kart.root.visible = visible;
    kart.shadow.visible = visible;
  }
}

const splitHudNodes = new Map();
// Emissive exhaust sheets have no solid surface for ambient occlusion.
// GTAO overrides mesh materials, so shader transparency alone cannot exclude them.
for (const pipeline of renderPipelines) {
  const renderOcclusion = pipeline.ao.render.bind(pipeline.ao);
  pipeline.ao.render = (...args) => {
    const active = karts.map(k => k.boostEffect).filter(effect => effect.visible);
    for (const effect of active) effect.visible = false;
    try { renderOcclusion(...args); }
    finally { for (const effect of active) effect.visible = true; }
  };
}
const shadowTexture = canvasTexture(64, 64, (ctx, w, h) => {
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, "#0009");
  g.addColorStop(1, "#0000");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
});
function updateSplitVisibility() {
  const active = (viewSlots.length > 1 || viewSlots[0] !== 0)
    && !["ready", "results"].includes(race?.state);
  document.body.classList.toggle("multiplayer-race", active);
  $("split-hud").hidden = !active;
}
function syncPlayerViews() {
  // Mario Kart rooms use one full-screen camera per racing screen.
  viewSlots = [0];
  viewLayout = playerViewLayout(viewSlots, innerWidth, innerHeight);
  const overlay = $("split-hud");
  overlay.style.gridTemplateColumns = `repeat(${viewLayout.columns}, minmax(0, 1fr))`;
  overlay.style.gridTemplateRows = `repeat(${viewLayout.rows}, minmax(0, 1fr))`;
  overlay.replaceChildren();
  splitHudNodes.clear();

  if (viewLayout.centerCell !== null) {
    const card = document.createElement("div");
    card.className = "split-center";
    card.style.gridArea = "2 / 2";
    card.innerHTML = `<b>MARIO KART</b><span>8 DRIVERS · MUSHROOM CUP</span>`;
    overlay.append(card);
  }

  for (const view of viewLayout.views) {
    const racer = race?.racers[view.slot];
    if (!racer) continue;
    const panel = document.createElement("section");
    panel.className = "split-player";
    panel.style.gridArea = `${view.row + 1} / ${view.column + 1}`;
    panel.style.setProperty("--driver-color", racer.character.color);
    panel.innerHTML = `<div class="split-id"><b class="split-slot"></b><span class="split-name"></span></div><div class="split-rank"></div><div class="split-lap"></div><div class="split-item"></div><div class="split-speed"></div><div class="split-note"></div>`;
    panel.querySelector(".split-slot").textContent = `P${view.slot + 1}`;
    panel.querySelector(".split-name").textContent = racer.character.name.toUpperCase();
    overlay.append(panel);
    splitHudNodes.set(view.slot, {
      panel,
      rank: panel.querySelector(".split-rank"),
      lap: panel.querySelector(".split-lap"),
      item: panel.querySelector(".split-item"),
      speed: panel.querySelector(".split-speed"),
      note: panel.querySelector(".split-note"),
    });
  }

  for (const view of viewLayout.views) {
    const pipeline = renderPipelines[view.slot];
    const rig = cameraRigs[view.slot];
    if (!pipeline || !rig) continue;
    rig.camera.aspect = view.width / Math.max(1, view.height);
    rig.camera.updateProjectionMatrix();
    pipeline.renderPass.camera = rig.camera;
    pipeline.ao.camera = rig.camera;
    pipeline.composer.setPixelRatio(viewSlots.length === 1 ? Math.min(devicePixelRatio, 1.6) : 1);
    pipeline.composer.setSize(view.width, view.height);
  }
  updateSplitVisibility();
}
function updateSplitHud(now) {
  for (const [slot, ui] of splitHudNodes) {
    const racer = race.racers[slot];
    const remote = latestRemoteInputs[slot];
    ui.rank.textContent = ordinal(race.position(racer)).toUpperCase();
    ui.lap.textContent = `LAP ${Math.min(racer.lap, race.laps)} / ${race.laps}`;
    ui.speed.innerHTML = `${Math.round(Math.abs(racer.speed) * 3.6)}<small>KM/H</small>`;
    ui.item.textContent = racer.item ? racer.item.replaceAll("-", " ").toUpperCase() : "ITEM READY";
    ui.item.style.opacity = racer.item || racer.roulette > 0 ? "1" : ".58";
    ui.panel.classList.toggle("hit", race.time < hitUntilBySlot[slot]);
    let note = playerNoteUntil[slot] > race.time ? playerNoteText[slot] : "";
    if (race.state === "countdown") {
      note = connectedSlots.has(slot) && !wheels[slot].armed
        ? "HOLD LEVEL TO CALIBRATE"
        : race.count > 0 ? String(race.count) : "GO!";
    } else if (!remote.live && connectedSlots.has(slot) && !note) {
      note = "WAITING FOR MOTION";
    }
    ui.note.textContent = note;
    ui.note.hidden = !note;
  }
}
function constructRace() {
  race = new Race({
    character: selected,
    laps: selectedLaps,
    seed: new URLSearchParams(location.search).has("evidence")
      ? 42
      : Math.floor(performance.now()) % 100000,
    onlineGrid: onlineRoomJoined,
    onEvent: onEvent,
  });
  resultsShown = false;resultsPresentation=null;
  $('again').disabled=false;
  for (const k of karts) {
    k.disposed = true;
    scene.remove(k.root, k.shadow);
    disposeModel(k.root);
    k.shadow.geometry.dispose();
    k.shadow.material.dispose();
  }
  karts.length = 0;
  cameraRigs.forEach((rig) => {
    rig.initialized = false;
    rig.lastFlightCamera = null;
    rig.landingCamera = null;
    rig.sceneryOffset.set(0, 0, 0);
    rig.camera.clearViewOffset();
  });
  wheels.forEach((input) => input.reset());
  captureUntil.fill(performance.now() + 3000);
  itemPulses.fill(false);
  lastRemoteItems.fill(false);
  hitUntilBySlot.fill(0);
  playerNoteText.fill("");
  playerNoteUntil.fill(0);
  for (const r of race.racers) {
    const root = new THREE.Group(),
      model = proceduralKart(r.character.id),
      glider = makeGlider(r.character.color,r.character.id),
      hover = makeHoverGlow(),starAura=makeStarAura(),boostEffect=makeBoostEffect();
    root.add(model, glider, hover,starAura,boostEffect);
    scene.add(root);
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(3.8, 4.4),
      new THREE.MeshBasicMaterial({
        map: shadowTexture,
        transparent: true,
        depthWrite: false,
      }),
    );
    shadow.rotation.x = -Math.PI / 2;
    scene.add(shadow);
    karts.push({
      id: r.character.id,
      root,
      model,
      glider,
      hover,
      starAura,
      boostEffect,
      shadow,
      wheels: rigWheels(model),
      source: "procedural",
    });
  }
  syncOnlineRacerVisibility();
  const set = karts.slice();
  loadKartPack(set).then((status) => {
    if (set[0] !== karts[0]) return;
    debug.assets = status;
    const mario = set.find((k) => k.id === "mario" && k.source === "glb");
    if (mario && !world.statue.userData.finishedModel) {
      // Own copies survive race resets and item-driven material changes.
      const sculpture = mario.model.clone(true);
      sculpture.traverse((o) => {
        if (o.geometry) o.geometry = o.geometry.clone();
        if (o.material)
          o.material = Array.isArray(o.material)
            ? o.material.map((m) => m.clone())
            : o.material.clone();
        if (/^wheel-[0-3]$/.test(o.name)) o.rotation.set(0, 0, 0);
      });
      for (const child of [...world.statue.children]) {
        world.statue.remove(child);
        disposeModel(child);
      }
      world.statue.add(sculpture);
      world.statue.userData.finishedModel = true;
    }
  });
  $("results").hidden = true;
  $("pause").hidden = true;
  paused = false;
  syncPlayerViews();
}
const link = new GameLink({
  pairedOnly: true,
  onPairReady: () => {
    if (!pairedControllerConnected) {
      $("pair-status").textContent = "Ready · scan this screen with your controller.";
      $("pair-status").dataset.connected = "false";
    }
  },
  onPairController: ({ connected }) => {
    pairedControllerConnected = !!connected;
    if (pairedControllerConnected) {
      connectedSlots.add(0);
      $("pair-status").textContent = "Controller connected to this screen.";
    } else {
      connectedSlots.delete(0);
      wheels[0].release();
      latestRemoteInputs[0] = { live: false, gas: false, status: "Disconnected" };
      $("pair-status").textContent = "Waiting for this screen’s controller.";
    }
    $("pair-status").dataset.connected = String(pairedControllerConnected);
    $("connection").textContent = pairedControllerConnected
      ? `SCREEN PAIRED · ONLINE ${onlineCount}/8`
      : `SCAN THIS SCREEN TO PAIR · ONLINE ${onlineCount}/8`;
    syncPlayerViews();
  },
  onPairError: ({ reason }) => {
    $("pair-status").textContent = reason === "screen-already-paired"
      ? "This screen already has a controller."
      : "Could not create this screen’s private link.";
  },
  onOrientation: (sample, slot) => {
    if (!Number.isInteger(slot) || slot < 0 || slot >= wheels.length) return;
    usingPhone = true;
    const now = performance.now();
    const input = wheels[slot];
    input.sample(sample, now, {
      canCapture: !input.ref || race?.state === "ready" || race?.state === "countdown" || now < captureUntil[slot],
    });
  },
  onCommand: (cmd, slot) => {
    if (!Number.isInteger(slot) || slot < 0 || slot >= wheels.length) return;
    const now = performance.now();
    const input = wheels[slot];
    if (["steering-mode", "buttons", "button", "button-up"].includes(cmd.type)) usingPhone = true;
    input.command(cmd, now);
    if (cmd.type === "home" && slot === 0) {
      audio.ui('cancel').then(()=>setTimeout(()=>location.href="/",100));
      return;
    }
    if (cmd.type === "recentre" || cmd.type === "calibrate") {
      input.reset();
      captureUntil[slot] = now + 10000;
      playerNoteText[slot] = "HOLD LEVEL TO RECENTER";
      playerNoteUntil[slot] = race.time + 2;
    }
    if (cmd.type === 'button' && cmd.pressed !== false) {
      if (cmd.button === '2' && (paused || ['ready','results'].includes(race.state))) confirm();
      if (race.state === 'ready' && slot === 0) {
        if (['left','right','up','down'].includes(cmd.button)) navigateDriver(cmd.menuDirection || cmd.button);
        if (cmd.button === '1') cancelDriver();
      } else if (!paused && (
        (input.steeringMode === 'buttons' && cmd.button === 'up')
        || (input.steeringMode !== 'buttons' && cmd.button === 'right')
      )) itemPulses[slot] = true;
    }
  },
  onRaceRoster: (payload) => {
    onlineRoster = payload.players || [];
    onlineCount = onlineRoster.length || 1;
    onlineOccupiedCharacters = new Map(onlineRoster.filter(p => p.character).map(p => [p.character, p]));
    const ownPlayer = onlineRoster.find(p => p.id === link.socket.id);
    let characterChanged = false;
    if (ownPlayer?.character && ownPlayer.character !== selected) {
      selected = ownPlayer.character;
      link.raceCharacter = selected;
      characterChanged = true;
      $("chosen").textContent = (CHARACTERS.find(c => c.id === selected)?.name || selected).toUpperCase();
    }
    if (ownPlayer?.character) link.raceCharacter = ownPlayer.character;
    const firstRoomRoster = !onlineRoomJoined;
    onlineRoomJoined = true;
    if (firstRoomRoster || characterChanged) constructRace();
    syncSelectedCharacter();
    refreshCharacterAvailability();
    $("race-status").textContent = `ROOM ${payload.room} · ${onlineCount}/${payload.max} DRIVERS`;
    for (const player of payload.players || []) {
      if (player.id === link.socket.id) continue;
      upsertOnlinePlayer({ id: player.id, name: player.name, ...(player.state || {}), character: player.character });
    }
    for (const id of onlinePlayers.keys())
      if (!(payload.players || []).some(player => player.id === id)) removeOnlinePlayer(id);
    syncOnlineRacerVisibility();
  },
  onRaceState: (state) => {
    if (state.left) { removeOnlinePlayer(state.id); return; }
    upsertOnlinePlayer(state);
  },
  onRaceStart: () => {
    if (race?.state === "ready" && !starting) begin(true);
  },
  onRaceFull: (payload) => {
    $("race-status").textContent = `ROOM FULL · MAX ${payload.max} DRIVERS`;
    $("connection").textContent = "ONLINE ROOM FULL";
  },
  onRaceError: (payload) => { $("race-status").textContent = payload.message || "Could not join room"; },
  onRaceCharacterError: (payload) => {
    if (payload.assigned && payload.assigned !== selected) {
      selected = payload.assigned;
      link.raceCharacter = selected;
      $("chosen").textContent = (CHARACTERS.find(c => c.id === selected)?.name || selected).toUpperCase();
      syncSelectedCharacter();
      constructRace();
    }
    $("race-status").textContent = `${payload.character?.toUpperCase() || "CHARACTER"} TAKEN BY ${payload.occupiedBy || "ANOTHER PLAYER"}`;
    refreshCharacterAvailability();
  },
  onPresence: (p) => {
    if (link.pairedOnly) {
      $("connection").textContent = pairedControllerConnected
        ? `SCREEN PAIRED · ONLINE ${onlineCount}/8`
        : `SCAN THIS SCREEN TO PAIR · ONLINE ${onlineCount}/8`;
      syncPlayerViews();
      return;
    }
    const nextSlots = new Set((p.slots || [])
      .filter((entry) => entry.occupied && entry.slot >= 0 && entry.slot < wheels.length)
      .map((entry) => entry.slot));
    for (const slot of connectedSlots) {
      if (nextSlots.has(slot)) continue;
      wheels[slot].release();
      latestRemoteInputs[slot] = { live: false, gas: false, status: "Disconnected" };
    }
    connectedSlots = nextSlots;
    for (const slot of nextSlots) remoteEverConnected[slot] = true;
    usingPhone = p.controller > 0;
    $("connection").textContent = p.controller
      ? `PHONES ${p.controller}/8 · ${[...nextSlots].map((slot) => `P${slot + 1}`).join(" · ")} · ONLINE ${onlineCount}/8`
      : `KEYBOARD READY · UP TO 8 PHONES · ONLINE ${onlineCount}/8`;
    syncPlayerViews();
    sendProfile();
  },
});
const pairToken = link.createPairing();
fetch(`/api/pairing?token=${encodeURIComponent(pairToken)}`, { cache: "no-store" })
  .then((response) => {
    if (!response.ok) throw new Error("Could not load pairing code");
    return response.json();
  })
  .then(({ qr }) => {
    $("pair-qr").src = qr;
    if (!pairedControllerConnected) {
      $("pair-status").textContent = "Ready · scan this screen with your controller.";
      $("pair-status").dataset.connected = "false";
    }
  })
  .catch(() => { $("pair-status").textContent = "Screen code unavailable · reload to try again."; });
function connectOnlineRoom() {
  const room = $("race-room").value.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24) || onlineRoomCode;
  onlineRoomCode = room;
  onlineName = $("race-name").value.trim().slice(0, 20) || "Player";
  $("race-room").value = room;
  $("race-name").value = onlineName;
  localStorage.setItem("openwii.kart.playerName", onlineName);
  const url = new URL(location.href);
  url.searchParams.set("room", room);
  history.replaceState(null, "", url);
  link.joinRace(room, onlineName, selected);
  $("race-status").textContent = `Joining ${room}…`;
}
$("race-room").value = onlineRoomCode;
$("race-name").value = onlineName;
$("race-join").addEventListener("click", connectOnlineRoom);
$("race-share").addEventListener("click", async () => {
  connectOnlineRoom();
  const invite = new URL(location.href);
  invite.searchParams.set("room", onlineRoomCode);
  try {
    await navigator.clipboard.writeText(invite.href);
    $("race-status").textContent = "INVITE LINK COPIED · SEND IT TO FRIENDS";
  } catch {
    $("race-room").select();
    $("race-status").textContent = "ROOM CODE SELECTED · COPY IT AND SEND THE SAME GAME LINK";
  }
});
connectOnlineRoom();

function sendProfile() {
  for (const slot of connectedSlots)
    link.feedback({ type: "controller-profile", profile: "wheel", slot });
}
const profileTimer = setInterval(sendProfile, 850);
function onEvent(e) {
  const racer = race?.racers[e.racer] || race?.player;
  const slot = Number.isInteger(e.racer) ? e.racer : 0;
  const feedbackToRacer = (message) => {
    if (connectedSlots.has(slot)) link.feedback({ ...message, slot });
  };
  if(e.type==='box' && race.boxes[e.box]){const b=race.boxes[e.box];effects.box(surfaceAt(b.s,b.lateral),race.time);}
  if(e.type==='contact'){
    burst(racer,5,'#fff1b8');
    feedbackToRacer({type:'rumble',pattern:[35]});
  }
  if(e.type==='hit' && race?.racers[e.racer]){
    burst(racer,28,e.cause==='blue'?'#98dbff':'#fff0a0');
    if(e.cause==='blue'){
      const ball=new THREE.Mesh(new THREE.SphereGeometry(1,32,20),new THREE.MeshBasicMaterial({color:'#b9eaff',transparent:true,opacity:.65,depthWrite:false,blending:THREE.AdditiveBlending}));
      ball.position.set(racer.x,racer.y+1,racer.z);scene.add(ball);itemImpacts.push({mesh:ball,start:race.time});
    }
  }
  audio.event(e, race);
  if (e.racer === 0 && e.type === 'useItem') {
    $('item-frame').dataset.used=String(race.time);
    $('item-icon').animate([{transform:'scale(1)',opacity:1},{transform:'scale(1.3)',opacity:0}],{duration:150});
  }
  if (e.racer === 0 && e.type === 'itemReady')
    $('item-frame').animate([{filter:'brightness(2)',transform:'scale(1.15)'},{filter:'brightness(1)',transform:'scale(1)'}],{duration:250});
  const labels = {
    rocket: "ROCKET START!",
    burnout: "TOO EARLY!",
    turbo: ["", "MINI-TURBO!", "SUPER MINI-TURBO!", "ULTRA MINI-TURBO!"][
      e.tier
    ],
    finalLap: "FINAL LAP",
    lap: "LAP 2",
    finish: "FINISH!",
    glider: "TAKE FLIGHT!",
    antigrav: "ANTI-GRAVITY",
    hit: "SPIN OUT!",
    bump: "SPIN BOOST!",
  };
  if (labels[e.type]) {
    playerNoteText[slot] = labels[e.type];
    playerNoteUntil[slot] = race.time + 1.5;
    if (e.racer === 0) {
      $('notice').dataset.kind=e.type;
      $('notice').innerHTML=e.type==='finish'?raceLettering('FINISH!'):['lap','finalLap'].includes(e.type)?'<div class="lap-sign"></div>':labels[e.type];
      if(['lap','finalLap'].includes(e.type))$('notice').firstElementChild.innerHTML=lapBoard(e.type==='finalLap'?3:2);
      $('notice').getAnimations().forEach(a=>a.cancel());
      $('notice').animate(e.type==='finish'?[{opacity:0,scale:'1.45'},{opacity:1,scale:'1',offset:.22},{opacity:1,scale:'1'}]:[{opacity:0,translate:'70px 0'},{opacity:1,translate:'0 0',offset:.2},{opacity:1,translate:'0 0',offset:.8},{opacity:0,translate:'20px -25px'}],{duration:1500});
      $("notice").dataset.essential = String(["lap", "finalLap", "finish"].includes(e.type));
      noticeUntil = race.time + 1.5;
    }
  }
  if (e.type === "hit") {
    hitUntilBySlot[slot] = race.time + 1;
    if (slot === 0) hitUntil = race.time + 1;
    burst(racer, 36, "#ffd755");
    feedbackToRacer({ type: "rumble", pattern: [80, 40, 80] });
  }
  if (e.type === "coin") burst(racer, 10, "#ffdf46");
}
let starting = false;
function cancelDriver() {
  audio.ui('cancel');
}
function refreshCharacterAvailability() {
  document.querySelectorAll('.character').forEach((el, i) => {
    const character = CHARACTERS[i];
    const holder = onlineOccupiedCharacters.get(character.id);
    const unavailable = !!holder && holder.id !== link.socket.id;
    el.disabled = unavailable;
    el.title = unavailable ? `Selected by ${holder.name || "another player"}` : character.name;
    el.classList.toggle("taken", unavailable);
  });
}
function syncSelectedCharacter() {
  document.querySelectorAll('.character').forEach((el, i) => {
    const isSelected = CHARACTERS[i].id === selected;
    el.classList.toggle('selected', isSelected);
    el.setAttribute('aria-pressed', String(isSelected));
  });
}
function chooseDriver(index) {
  if (race.state !== 'ready' || starting) return;
  const c=CHARACTERS[(index+CHARACTERS.length)%CHARACTERS.length];
  const holder = onlineOccupiedCharacters.get(c.id);
  if (holder && holder.id !== link.socket.id) {
    $("race-status").textContent = `${c.name.toUpperCase()} ALREADY SELECTED BY ${holder.name || "ANOTHER PLAYER"}`;
    audio.ui('cancel');
    return;
  }
  selected=c.id;
  link.selectRaceCharacter(selected);
  syncSelectedCharacter();
  $('chosen').textContent=c.name;
  constructRace();
  audio.ui('cursor');
}
function selectLaps(laps) {
  if (race.state !== 'ready' || starting) return;
  selectedLaps = laps === 1 ? 1 : 3;
  race.laps = selectedLaps;
  localStorage.setItem('openwii.kart.laps', String(selectedLaps));
  syncLapOptions();
  audio.ui('cursor');
}
function syncLapOptions() {
  document.querySelectorAll('[data-laps]').forEach(button => {
    button.setAttribute('aria-pressed', String(Number(button.dataset.laps) === selectedLaps));
  });
  document.querySelector('#track-label small').textContent = `${selectedLaps} ${selectedLaps === 1 ? 'LAP' : 'LAPS'} · 8 RACERS · MARIO KART STADIUM`;
}
for (const button of document.querySelectorAll('[data-laps]')) {
  button.onclick = () => selectLaps(Number(button.dataset.laps));
}
syncLapOptions();
function navigateDriver(direction) {
  const index=CHARACTERS.findIndex(c=>c.id===selected);
  const step={left:-1,right:1,up:-4,down:4}[direction];
  chooseDriver(index+step);
}
function begin(fromNetwork = false) {
  if (starting) return;
  starting = true;
  const button = $("start"), label = button.innerHTML;
  button.disabled = true;
  button.textContent = "STARTING…";
  // Audio sample decoding may take seconds on mobile. Never make it a
  // prerequisite for starting the race after the user's tap.
  void audio.ui('start').catch(() => {});
  starting = false;
  button.disabled = false;
  button.innerHTML = label;
  wheels.forEach((input) => input.reset());
  captureUntil.fill(performance.now() + 3000);
  itemPulses.fill(false);
  race.start();
  if (!fromNetwork) link.startRace();
  $("intro").hidden = true;
  $("track-label").hidden = true;
  $("hud").hidden = false;
  $("results").hidden = true;
  noticeUntil = 0;
  updateSplitVisibility();
}
function confirm() {
  if (paused) {
    resume();
    return;
  }
  if (race.state === 'ready') {
    begin();
  }
  else if (race.state === "results" && resultsPresentation?.done) {
    constructRace();
    begin();
  }
}
$("start").onclick = confirm;
$("again").onclick = confirm;
$("resume").onclick = resume;
$("mute").onclick = () => {
  audio.engine.enabled = !audio.engine.enabled;
  audio.engine.master?.gain.setValueAtTime(
    audio.engine.enabled ? 0.55 : 0,
    audio.engine.ctx.currentTime,
  );
  $("mute").textContent = audio.engine.enabled ? "♪ SOUND ON" : "♪ SOUND OFF";
};
for (const c of CHARACTERS) {
  const b = document.createElement("button");
  b.className = "character" + (c.id === selected ? " selected" : "");
  b.setAttribute("aria-label", c.name);
  b.innerHTML = `<img src="${portrait(c)}" alt="${c.name}">`;
  b.setAttribute('aria-pressed',String(c.id===selected));
  b.onclick = () => chooseDriver(CHARACTERS.indexOf(c));
  $("characters").append(b);
}
refreshCharacterAvailability();
function pause(reason = "Take a breath. The race will wait.") {
  if (["ready", "results"].includes(race.state)) return;
  paused = true;
  $("hud").getAnimations({subtree:true}).forEach(a=>a.pause());
  keys.clear();
  wheels.forEach((input) => input.release());
  $("pause-reason").textContent = reason;
  $("pause").hidden = false;
  audio.engine.ctx?.suspend();
}
function resume() {
  paused = false;
  $("hud").getAnimations({subtree:true}).forEach(a=>{if(a.playState==="paused")a.play();});
  $("pause").hidden = true;
  lastFrame = performance.now();
  audio.ui('confirm');
}
document.addEventListener('click', e => {
  const button=e.target.closest('button, a');
  if(!button || button.matches('.character,[data-laps],#start,#again,#resume'))return;
  if(button.matches('a[href="/"]')&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey){
    e.preventDefault();audio.ui('cancel').then(()=>setTimeout(()=>location.href='/',100));
  }else audio.ui('confirm');
});
window.addEventListener("keydown", (e) => {
  const handled = [
    "ArrowLeft",
    "ArrowRight",
    "ArrowUp",
    "ArrowDown",
    "KeyZ",
    "KeyX",
    "ShiftLeft",
    "ShiftRight",
    "Space",
    "Enter",
    "Escape",
    "KeyR",
    "KeyI",
  ];
  if (handled.includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  if (race.state === 'ready' && e.code.startsWith('Arrow')) {
    navigateDriver(e.code.slice(5).toLowerCase());
    return;
  }
  if (e.code === 'Escape' && race.state === 'ready') { cancelDriver(); return; }
  if (e.code === "Enter") confirm();
  if (e.code === "Space") itemPulses[0] = true;
  if (e.code === "Escape") paused ? resume() : pause();
  if (e.code === "KeyR") {
    wheel.reset();
    captureUntil[0] = performance.now() + 10000;
    if (connectedSlots.has(0) && race.state === "racing")
      pause("Level the wheel for a moment, then press 2 or Enter.");
  }
  if (e.code === "KeyI") {
    wheel.invert = !wheel.invert;
    localStorage.setItem("openwii.chargeInvert2", wheel.invert ? "1" : "0");
  }
});
window.addEventListener("keyup", (e) => keys.delete(e.code));
window.addEventListener("blur", () => {
  keys.clear();
  if (race?.state === "racing")
    pause("Window lost focus. Press Enter to resume.");
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) pause("The race paused while this tab was hidden.");
  else if (paused) queueMicrotask(() => audio.engine.ctx?.suspend());
});
window.addEventListener("pagehide", () => {
  clearInterval(profileTimer);
  for (const slot of connectedSlots)
    link.feedback({ type: "controller-profile", profile: "default", slot });
  audio.stop();
});
// Pickups: shared geometries, predictable pools, no allocation as racers lap.
const pickupRoot = new THREE.Group();
scene.add(pickupRoot);
const coinParts = [new THREE.CylinderGeometry(0.62, 0.62, 0.14, 40)];
for (const side of [-1, 1]) {
  const rim = new THREE.TorusGeometry(0.52, 0.035, 8, 40);
  rim.rotateX(Math.PI / 2);
  rim.translate(0, side * 0.088, 0);
  const stamp = new THREE.CapsuleGeometry(0.07, 0.55, 4, 8);
  stamp.rotateX(Math.PI / 2);
  stamp.translate(0, side * 0.1, 0);
  coinParts.push(rim, stamp);
}
const coinGeo = mergeGeometries(coinParts),
  coinMat = new THREE.MeshStandardMaterial({
    color: "#ffd637",
    metalness: 0.68,
    roughness: 0.25,
    emissive: "#b98a12",
    emissiveIntensity: 0.22,
  });
const boxGeo = new RoundedBoxGeometry(1.7, 1.7, 1.7, 3, 0.055),
  boxMat = new THREE.MeshPhysicalMaterial({
    color: "#c9edb3",
    roughness: 0.08,
    metalness: 0.45,
    envMapIntensity: 1.4,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    iridescence: 1,
    iridescenceIOR: 1.3,
    clearcoat: 1,
    emissive: "#6c9e6a",
    emissiveIntensity: 0.18,
  });
const qTex = canvasTexture(128, 128, (c) => {
  c.clearRect(0, 0, 128, 128);
  const sheen = c.createLinearGradient(0, 0, 128, 128);
  sheen.addColorStop(0, "#eeff83b0");
  sheen.addColorStop(0.45, "#94edaf50");
  sheen.addColorStop(1, "#5ba8ea95");
  c.fillStyle = sheen;
  c.fillRect(3, 3, 122, 122);
  c.fillStyle = "#e7ffffbb";
  for (const [x, y, r] of [
    [18, 105, 6],
    [32, 111, 3],
    [109, 20, 5],
  ]) {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
  }
  c.strokeStyle = "#e8ffbca0";
  c.lineWidth = 3;
  c.strokeRect(3, 3, 122, 122);
  c.strokeStyle = "#fffed9a0";
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(9, 44);
  c.lineTo(9, 9);
  c.lineTo(47, 9);
  c.stroke();
  // A broad, bevel-like question glyph reads as a solid object at race speed.
  const glyph = new Path2D(
    "M35 44 C35 7 103 7 103 43 C103 61 81 65 79 77 L78 84 L56 84 L56 67 C57 56 80 54 80 43 C80 30 58 30 58 43 L58 47 Z M56 93 L78 93 L78 113 L56 113 Z",
  );
  c.save();
  c.translate(2, 3);
  c.lineJoin = "round";
  c.lineWidth = 12;
  c.strokeStyle = "#145196";
  c.stroke(glyph);
  c.restore();
  c.lineJoin = "round";
  c.lineWidth = 7;
  c.strokeStyle = "#219bde";
  c.stroke(glyph);
  const enamel = c.createLinearGradient(40, 20, 80, 110);
  enamel.addColorStop(0, "#ffffed");
  enamel.addColorStop(0.65, "#eaffff");
  enamel.addColorStop(1, "#b7e9f9");
  c.fillStyle = enamel;
  c.fill(glyph);
});
const qMat = new THREE.MeshStandardMaterial({
  map: qTex,
  color: "#fff",
  transparent: true,
  alphaTest: 0.1,
  depthWrite: false,
  emissive: "#8199d1",
  emissiveMap: qTex,
  emissiveIntensity: 0.5,
  roughness: 0.2,
});
let coinMeshes = [],
  boxMeshes = [];
function attachPickup(object, p, height) {
  const n = p.normal || {x:0,y:1,z:0};
  if (activeSurfaceTrack) {
    const holder = new THREE.Group();
    holder.position.set(p.x+n.x*height,p.y+n.y*height,p.z+n.z*height);
    holder.quaternion.setFromUnitVectors(new V(0,1,0),new V(n.x,n.y,n.z));
    object.position.set(0,0,0);holder.add(object);pickupRoot.add(holder);
  } else {
    object.position.set(p.x,p.y+height,p.z);pickupRoot.add(object);
  }
}
function syncPickupPools() {
  pickupRoot.clear();
  coinMeshes = race.coins.map((c) => {
    const m = new THREE.Mesh(coinGeo, coinMat),
      p = surfaceAt(c.s, c.lateral);
    m.rotation.x = Math.PI / 2;
    attachPickup(m,p,1.35);
    return m;
  });
  boxMeshes = race.boxes.map((b) => {
    const g = new THREE.Group(),
      p = surfaceAt(b.s, b.lateral);

    const m = new THREE.Mesh(boxGeo, boxMat);
    g.add(m);
    for (const [position, rotation] of [
      [
        [0, 0, 0.857],
        [0, 0, 0],
      ],
      [
        [0, 0, -0.857],
        [0, Math.PI, 0],
      ],
      [
        [0.857, 0, 0],
        [0, Math.PI / 2, 0],
      ],
      [
        [-0.857, 0, 0],
        [0, -Math.PI / 2, 0],
      ],
      [
        [0, 0.857, 0],
        [-Math.PI / 2, 0, 0],
      ],
      [
        [0, -0.857, 0],
        [Math.PI / 2, 0, 0],
      ],
    ]) {
      const q = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.6), qMat);
      q.position.set(...position);
      q.rotation.set(...rotation);
      g.add(q);
    }
    attachPickup(g,p,1.8);
    return g;
  });
}
// Sparks and impact stars are recycled. Particles are cosmetic; every hit and
// charge comes from logic.js, which never references these pools.
const maxParticles = 450,
  particleGeo = new THREE.BufferGeometry(),
  particlePos = new Float32Array(maxParticles * 3),
  particleColor = new Float32Array(maxParticles * 3);
particleGeo.setAttribute("position", new THREE.BufferAttribute(particlePos, 3));
particleGeo.setAttribute("color", new THREE.BufferAttribute(particleColor, 3));
const particleTex = canvasTexture(32, 32, (c) => {
  const g = c.createRadialGradient(16, 16, 1, 16, 16, 16);
  g.addColorStop(0, "white");
  g.addColorStop(0.3, "#fff9");
  g.addColorStop(1, "#fff0");
  c.fillStyle = g;
  c.fillRect(0, 0, 32, 32);
});
const points = new THREE.Points(
  particleGeo,
  new THREE.PointsMaterial({
    map: particleTex,
    size: 0.24,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  }),
);
points.frustumCulled = false;
scene.add(points);
const particles = Array.from({ length: maxParticles }, () => ({
  life: 0,
  x: 0,
  y: -500,
  z: 0,
  vx: 0,
  vy: 0,
  vz: 0,
}));
let pi = 0;
const visualRng = seeded(76);
function particle(x, y, z, vx, vy, vz, color, life = 0.45) {
  const i = pi++ % maxParticles,
    p = particles[i];
  Object.assign(p, { x, y, z, vx, vy, vz, life });
  new THREE.Color(color).toArray(particleColor, i * 3);
}
function burst(r, n, color) {
  for (let i = 0; i < n; i++)
    particle(
      r.x,
      r.y + 1.4,
      r.z,
      (visualRng() - 0.5) * 12,
      visualRng() * 8,
      (visualRng() - 0.5) * 12,
      color,
      0.7,
    );
}
const objectMeshes = new Map();
const itemImpacts=[];
const basis = new THREE.Matrix4(),
  basisX = new V(),
  basisY = new V(),
  basisZ = new V();
const frameTimes = [];
let previousDrawTime = 0;
function updateCameraFor(slot, dt, now) {
  const p = race.racers[slot];
  const k = karts[slot];
  const rig = cameraRigs[slot];
  const camera = rig.camera;
  const viewport = viewLayout.views.find((view) => view.slot === slot)
    || { width: innerWidth, height: innerHeight };
  const desired = chasePose(p.jump ? { ...p, surfaceForward: null, surfaceNormal: { x: 0, y: 1, z: 0 } } : p);

  if (activeSurfaceTrack && race.state === "racing" && !debug.snapCamera) {
    if (p.gliding) {
      rig.lastFlightCamera = { eye: {}, aim: {}, up: { ...desired.up } };
      for (const axis of ["x", "y", "z"]) {
        rig.lastFlightCamera.eye[axis] = desired.eye[axis] - p[axis];
        rig.lastFlightCamera.aim[axis] = desired.aim[axis] - p[axis];
      }
      rig.landingCamera = null;
    } else {
      if (rig.lastFlightCamera) {
        rig.landingCamera = { ...rig.lastFlightCamera, started: race.time };
        rig.lastFlightCamera = null;
      }
      if (rig.landingCamera) {
        const blend = THREE.MathUtils.smoothstep(race.time - rig.landingCamera.started, 0, .45);
        for (const axis of ["x", "y", "z"]) {
          desired.eye[axis] = THREE.MathUtils.lerp(p[axis] + rig.landingCamera.eye[axis], desired.eye[axis], blend);
          desired.aim[axis] = THREE.MathUtils.lerp(p[axis] + rig.landingCamera.aim[axis], desired.aim[axis], blend);
          desired.up[axis] = THREE.MathUtils.lerp(rig.landingCamera.up[axis], desired.up[axis], blend);
        }
        if (blend === 1) rig.landingCamera = null;
      }
    }
  } else {
    rig.lastFlightCamera = rig.landingCamera = null;
  }

  const finishBlend = p.finishTime === null
    ? 0
    : THREE.MathUtils.smoothstep(race.time - (p.finishedAt ?? race.finishedAt ?? race.time), 0, .9);
  if (p.finishTime !== null) {
    const frame = roadFrame(p.s, p.lateral, p.heading, p.surfaceForward, p.surfaceNormal);
    const orbit = Math.PI * (1 - finishBlend), radius = THREE.MathUtils.lerp(9.6, 8, finishBlend);
    for (const axis of ["x", "y", "z"]) {
      desired.eye[axis] = p[axis] + radius * (frame.forward[axis] * Math.cos(orbit) + frame.right[axis] * Math.sin(orbit)) + frame.up[axis] * THREE.MathUtils.lerp(3.65, 2.8, finishBlend);
      desired.aim[axis] = THREE.MathUtils.lerp(desired.aim[axis], p[axis] + frame.up[axis] * 1.4, finishBlend);
    }
  }

  if (race.state === "ready") {
    const t = -p.heading - Math.PI * .31 + Math.sin(now * .00008) * .045;
    rig.camTarget.set(p.x + Math.cos(t) * 7.6, p.y + 3.7, p.z + Math.sin(t) * 7.6);
    rig.cameraAimTarget.set(p.x - Math.sin(t) * 2.65, p.y + 1.3, p.z + Math.cos(t) * 2.65);
    rig.cameraUp.set(0, 1, 0);
  } else {
    rig.camTarget.set(desired.eye.x, desired.eye.y, desired.eye.z);
    rig.cameraAimTarget.set(desired.aim.x, desired.aim.y, desired.aim.z);
    rig.cameraUp.lerp(new V(desired.up.x, desired.up.y, desired.up.z), 1 - Math.exp(-dt * 7)).normalize();
  }
  if (!rig.initialized || debug.snapCamera) {
    rig.unconstrainedEye.copy(rig.camTarget);
    rig.sceneryOffset.set(0, 0, 0);
    rig.cameraAim.copy(rig.cameraAimTarget);
    rig.cameraUp.set(desired.up.x, desired.up.y, desired.up.z);
    if (race.state === "ready") rig.cameraUp.set(0, 1, 0);
    rig.initialized = true;
  } else {
    rig.unconstrainedEye.lerp(rig.camTarget, 1 - Math.exp(-dt * 13));
    rig.cameraAim.lerp(rig.cameraAimTarget, 1 - Math.exp(-dt * 13));
  }

  const before = cameraClearance(rig.unconstrainedEye, p.s);
  camera.position.copy(before);
  const normal = activeSurfaceTrack && !p.gliding
    ? p.surfaceNormal || surfaceAt(p.s, p.lateral).normal
    : { x: 0, y: 1, z: 0 };
  const focus = new V(p.x + normal.x * 1.3, p.y + normal.y * 1.3, p.z + normal.z * 1.3);
  const head = driverCameraAnchor(k.model, focus);
  const upperHead = driverCameraAnchor(k.model, focus, true);
  const resolved = clearChaseView(focus, head, camera.position, new V(normal.x, normal.y, normal.z), avoidScenery, upperHead);
  camera.position.copy(smoothChaseCorrection(before, resolved, focus, upperHead, avoidScenery, rig.sceneryOffset, dt));
  camera.position.copy(cameraClearance(camera.position, p.s));
  camera.up.copy(rig.cameraUp);
  camera.lookAt(clearanceLookTarget(before, camera.position, head, rig.cameraAim));

  const feedback = slot === 0
    ? boostFeedback
    : { strength: clamp((p.boost || 0) / 1.8, 0, 1), kick: 0 };
  camera.fov += (57 + feedback.strength * 5 + feedback.kick * 2 + (p.gliding ? 3 : 0) - camera.fov) * (1 - Math.exp(-dt * 6));
  if (finishBlend > 0) camera.setViewOffset(viewport.width, viewport.height, viewport.width * .22 * finishBlend, 0, viewport.width, viewport.height);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
  return camera;
}
function draw(dt, now) {
  const p = race.player,
    time = race.time;
  world.update(
    now / 1000,
    race.state === "countdown" ? race.count : race.state === "ready" ? 3 : 0,
  );
  for (const [i, r] of race.racers.entries()) {
    const k = karts[i],
      path = activeSurfaceTrack ? surfaceAt(r.s,r.lateral) : trackAt(r.s);
    const cast = viewSlots.some((slot) => {
      const driver = race.racers[slot];
      return driver && Math.hypot(r.x - driver.x, r.z - driver.z) < 18;
    });
    if (k.cast !== cast) {
      k.model.traverse((o) => {
        if (o.isMesh) o.castShadow = cast;
      });
      k.cast = cast;
    }
    const hop = r.hop > 0 ? Math.sin((r.hop / 0.36) * Math.PI) * 0.7 : 0;
    k.root.position.set(r.x, r.y + hop + 0.1, r.z);
    if (activeSurfaceTrack && !r.gliding) {
      const n = r.surfaceNormal||path.normal;
      k.root.position.set(r.x+n.x*(hop+.1),r.y+n.y*(hop+.1),r.z+n.z*(hop+.1));
    }
    if (!r.gliding) {
      const frame = roadFrame(r.s, r.lateral, r.heading, r.surfaceForward, r.surfaceNormal);
      basisX.set(frame.right.x, frame.right.y, frame.right.z);
      basisY.set(frame.up.x, frame.up.y, frame.up.z);
      basisZ.set(-frame.forward.x, -frame.forward.y, -frame.forward.z);
      basis.makeBasis(basisX, basisY, basisZ);
      k.root.quaternion.setFromRotationMatrix(basis);
    } else {
      // Preserve the last actual ground pose through the wing opening. The
      // source ramp descends steeply; instantly applying flat flight rotates
      // the kart by roughly 57 degrees in a single frame.
      if (activeSurfaceTrack && k.wasGliding === false)
        k.launchOrientation = k.root.quaternion.clone();
      k.root.rotation.set(-0.08, -r.heading, 0, "YXZ");
      if (activeSurfaceTrack && k.launchOrientation && r.flight < .32) {
        k.flightOrientation ||= new THREE.Quaternion();
        k.flightOrientation.copy(k.root.quaternion);
        k.root.quaternion.slerpQuaternions(k.launchOrientation, k.flightOrientation,
          THREE.MathUtils.smoothstep(r.flight || 0, 0, .32));
      }
    }
    if(r.jump){
      if(!k.wasJumping)k.jumpOrientation=k.root.quaternion.clone();
      const flat=new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.atan2(r.jump.velocity,Math.max(20,r.speed)),-r.heading,0,'YXZ'));
      k.root.quaternion.slerpQuaternions(k.jumpOrientation,flat,THREE.MathUtils.smoothstep(r.jump.age,0,.16));
    }
    k.wasJumping=!!r.jump;
    if(r.landing>0)k.root.position.y-=Math.sin((1-r.landing/.24)*Math.PI)*.16;
    k.wasGliding = r.gliding;
    if (!r.gliding) k.launchOrientation = null;
    k.model.rotation.y = r.spin > 0 ? time * 15 : r.drift ? -r.drift * 0.25 : 0;
    k.model.rotation.z = (r.gliding ? -r.steer * 0.15 : -r.steer * 0.07) + Math.sin((r.contactAnimation||0)/.42*Math.PI*2)*(r.contactAnimation||0)*.55*(r.contactSide||.4);
    updateDriverLook(k, r, race.racers, paused ? 0 : dt, race.state === "racing");
    updateHeldItem(k.model, r, paused ? 0 : dt);
    updateBoostEffect(k.boostEffect,k.model,r.boost,time+i*.17);
    updateStarModel(k.model,r.star>0,(time*.65+i*.1)%1);
    updateStarAura(k.starAura,r.star>0,time+i*.17,innerHeight);
    if(!paused) k.wheelHover = (k.wheelHover||0) + ((r.anti?1:0)-(k.wheelHover||0))*(1-Math.exp(-dt*18));
    for (const [wi, w] of k.wheels.entries()) {
      if (!w) continue;
      if (w.userData.glow) w.userData.glow.visible = r.anti;
      if (w.userData.rolling && !paused)
        w.userData.rolling.rotation.x -= (r.speed * dt) / 0.39;
      const hover = w.userData.sourceTireMeshes ? (k.wheelHover||0) : r.anti?1:0;
      updateSourceWheel(w,hover);
      w.rotation.z = hover * ((wi % 2 ? 1 : -1) * Math.PI) / 2;
      w.rotation.y = wi < 2 ? -r.steer * 0.32 : 0;
    }
    updateHoverGlow(k, r, hop);
    updateGlider(k.glider,r,time);
    // The airborne spline is the flight corridor, not a physical surface.
    // Its lower landing road is at ground level; the shadow belongs there.
    k.shadow.position.set(r.x, r.gliding ? 0.09 : r.y + 0.04, r.z);
    if (activeSurfaceTrack && r.gliding && !path.glide) k.shadow.position.y = path.y + .09;
    if (activeSurfaceTrack && !r.gliding) {
      const n=r.surfaceNormal||path.normal;k.shadow.position.set(r.x+n.x*.04,r.y+n.y*.04,r.z+n.z*.04);
    }
    if(r.jump){const g=activeSurfaceTrack.support(r,{x:0,y:1,z:0})||path;k.shadow.position.set(r.x,g.y+.04,r.z);}
    k.shadow.material.opacity = r.gliding||r.jump ? 0.2 : 0.7;
    if (!r.gliding) {
      k.shadow.quaternion.copy(k.root.quaternion);
      k.shadow.rotateX(-Math.PI / 2);
    } else k.shadow.rotation.set(-Math.PI / 2, 0, r.heading);
    effects.tire(r,roadFrame(r.s,r.lateral,r.heading,r.surfaceForward,r.surfaceNormal),paused?0:dt);
  }
  updateOnlinePlayers(dt);
  effects.update(paused?0:dt,innerHeight);
  for (const [i, m] of coinMeshes.entries()) {
    m.visible = race.coins[i].respawn === 0;
    m.rotation.z = now * 0.003;
  }
  for (const [i, g] of boxMeshes.entries()) {
    g.visible = race.boxes[i].respawn === 0;
    g.rotation.y = now * 0.001;
    g.rotation.z = Math.sin(now * 0.001 + i) * 0.2;
  }
  const alive = new Set();
  for (const o of race.objects) {
    alive.add(o.id);
    if (!objectMeshes.has(o.id)) {
      const m = makeItemModel(o.type);
      m.userData.release = heldItemOrigin(karts[o.owner].model) || new V(race.racers[o.owner].x, race.racers[o.owner].y+2, race.racers[o.owner].z);
      objectMeshes.set(o.id, m);
      scene.add(m);
    }
    const m = objectMeshes.get(o.id),
      p = surfaceAt(o.s, o.lateral);
    const n=p.normal||{x:0,y:1,z:0}, height=o.type === "blue" ? 4 : .12;
    m.position.set(p.x+n.x*height,p.y+n.y*height,p.z+n.z*height);
    if(o.type==='blue' && o.attack!=null){
      const target=race.racers.find(r=>r.id===o.target),t=o.attack;
      if(target){const orbit=t<.55?2*(1-t/.75):0, a=t*14;
        m.position.set(target.x+Math.cos(a)*orbit,target.y+4.5*(1-THREE.MathUtils.smoothstep(t,.55,.85)),target.z+Math.sin(a)*orbit);}
    }
    const releaseTime=o.type==='banana'?.42:.22, t=Math.min(1,o.age/releaseTime);
    if(t<1){m.position.lerpVectors(m.userData.release,m.position,t);m.position.addScaledVector(new V(n.x,n.y,n.z),Math.sin(t*Math.PI)*(o.type==='banana'?.6:1.4));}
    if (activeSurfaceTrack) {
      m.quaternion.setFromUnitVectors(new V(0,1,0),new V(n.x,n.y,n.z));
      m.rotateY(o.type==='banana'?0:o.age*12);
    } else m.rotation.y = o.type==='banana'?0:o.age*12;
  }
  for (const [id, m] of objectMeshes)
    if (!alive.has(id)) {
      scene.remove(m);
      m.traverse((o) => {
        o.geometry?.dispose();
        if (o.material) o.material.dispose();
      });
      objectMeshes.delete(id);
    }
  for(let i=itemImpacts.length-1;i>=0;i--){const impact=itemImpacts[i],age=race.time-impact.start;
    impact.mesh.scale.setScalar(.5+Math.min(1,age/.24)*6);impact.mesh.material.opacity=Math.max(0,.7*(1-age/.5));
    if(age>.5||age<0){scene.remove(impact.mesh);impact.mesh.geometry.dispose();impact.mesh.material.dispose();itemImpacts.splice(i,1);}
  }
  particles.forEach((p, i) => {
    p.life -= paused ? 0 : dt;
    if (p.life > 0) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vy -= 8 * dt;
      particlePos.set([p.x, p.y, p.z], i * 3);
    } else particlePos[i * 3 + 1] = -500;
  });
  particleGeo.attributes.position.needsUpdate = true;
  particleGeo.attributes.color.needsUpdate = true;
  boostFeedback=updateBoostScreen(race.time,p.boost);
  for (const slot of viewSlots) updateCameraFor(slot, dt, now);
  key.position.set(p.x - 30, p.y + 60, p.z + 25);
  for (let i = 0; i < trackLights.length; i++) {
    const stationIndex = Math.floor(p.s / 38) + i - 2,
      station = stationIndex * 38,
      side = stationIndex % 2 ? 1 : -1;
    const wrappedStation = ((station % L) + L) % L;
    const pit = wrappedStation < 82 || wrappedStation > L - 42;
    const underpass = wrappedStation >= 95 && wrappedStation <= 135;
    // Place the crossing light beneath its ceiling. The previous elevated
    // spotlight illuminated the road through a solid roof without a shadow map.
    const at = surfaceAt(station, side * (underpass ? 7 : pit ? 10 : 14));
    const light = trackLights[i];
    const lift=underpass ? 6.2 : pit ? 12.7 : 15, n=at.normal||{x:0,y:1,z:0};
    light.position.set(at.x+n.x*lift, at.y+n.y*lift, at.z+n.z*lift);
    const target = surfaceAt(station + (underpass ? 1 : 6), -side * 3);
    light.target.position.set(target.x, target.y, target.z);
    light.color.set(
      underpass
        ? "#ffe0a6"
        : pit
          ? "#ffdfa8"
          : side < 0
            ? "#c0dbff"
            : "#fff0d9",
    );
    light.intensity = underpass ? 85 : pit ? 950 : 1500;
    light.distance = underpass ? 28 : 72;
    light.angle = underpass ? 0.85 : 0.7;
  }
  key.target.position.set(p.x, p.y, p.z);
  key.target.updateMatrixWorld();
  renderer.info.reset();
  renderer.info.autoReset = false;
  broadcast.update(now, cameraRigs[0].camera);
  renderer.setRenderTarget(null);
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, innerWidth, innerHeight);
  renderer.setClearColor("#081325", 1);
  renderer.clear(true, true, true);
  renderer.setScissorTest(true);
  renderer.shadowMap.needsUpdate = true;
  for (const view of viewLayout.views) {
    const pipeline = renderPipelines[view.slot];
    const bottom = innerHeight - view.y - view.height;
    renderer.setViewport(view.x, bottom, view.width, view.height);
    renderer.setScissor(view.x, bottom, view.width, view.height);
    pipeline.composer.render(dt);
  }
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, innerWidth, innerHeight);
  renderCount++;
  if (previousDrawTime && !document.hidden) {
    frameTimes.push(now - previousDrawTime);
    if (frameTimes.length > 18000) frameTimes.shift();
  }
  previousDrawTime = now;
  updateHUD();
}
function updateHUD() {
  document.body.classList.toggle("racing", race.state !== "ready");
  updateSplitVisibility();
  const p = race.player,
    position = race.position(p);
  raceNumerals($("coins"), String(p.coins).padStart(2, "0"));
  raceNumerals($("lap"), `${p.lap}/${race.laps}`);
  if($('position').dataset.rank!==String(position)){
    $('position').dataset.rank=String(position);
    $('position').innerHTML=raceLettering(String(position),position===1?'gold':position===2?'silver':position===3?'bronze':'orange')+`<sup>${ordinal(position).replace(String(position),'')}</sup>`;
    $('position').animate([{scale:'1.2'},{scale:'1'}],{duration:240});
  }
  $("speed-number").textContent = Math.round(Math.abs(p.speed) * 3.6);
  $("speed-bar").style.width =
    Math.min(100, (Math.abs(p.speed) / 55) * 100) + "%";
  const recentlyUsed=!p.item && p.itemUse?.age<.16;
  $("item-frame").classList.toggle("empty", !p.item && p.roulette <= 0 && !recentlyUsed);
  updateItemReel(race.time,p.roulette,p.item || (recentlyUsed?p.itemUse.type:null));
  $("item-caption").textContent =
    p.roulette > 0
      ? "ROULETTE"
      : p.item
        ? { green: "GREEN SHELL", red: "RED SHELL", blue: "BLUE SHELL" }[
            p.item
          ] || p.item.toUpperCase()
        : "ITEM";
  $("drift-meter").style.opacity = p.drift ? 1 : 0;
  $("drift-fill").style.width = Math.min(100, (p.charge / 3.4) * 100) + "%";
  $("drift-fill").style.background = [
    "#eef6ff",
    "#43d5ff",
    "#ffaa31",
    "#d986ff",
  ][p.tier];
  $("drift-label").textContent = [
    "HOLD THE DRIFT",
    "MINI-TURBO",
    "SUPER MINI-TURBO",
    "ULTRA MINI-TURBO",
  ][p.tier];

  $("hit-flash").style.opacity = race.time < hitUntil ? 0.6 : 0;
  $("notice").hidden = race.time > noticeUntil || race.state === "countdown";
  $("countdown").hidden = !(
    race.state === "countdown" ||
    (race.state === "racing" && race.time < 3.65)
  );
  const waiting=usingPhone && race.state==='countdown' && !wheel.armed;
  const count=waiting?'':race.count?String(race.count):'GO!';
  $('wheel-ready').hidden=!waiting;
  $('lamps').style.opacity=waiting?'.35':'1';
  if($('count-number').dataset.value!==count){
    $('count-number').dataset.value=count;
    $('count-number').innerHTML=count?raceLettering(count):'';
    $('count-number').getAnimations().forEach(a=>a.cancel());
    if(count && count!=='GO!')$('count-number').animate([{opacity:0,scale:'1.5'},{opacity:1,scale:'1',offset:.18},{opacity:1,scale:'1',offset:.7},{opacity:0,scale:'.9'}],{duration:950});
    if(count==='GO!')$('count-number').animate([{opacity:0,scale:'1.4'},{opacity:1,scale:'1',offset:.2},{opacity:1,scale:'1',offset:.7},{opacity:0,scale:'1.12'}],{duration:650});
  }
  $("lamps").classList.toggle("go", race.count === 0);
  $("lamps")
    .querySelectorAll("i")
    .forEach((el, i) => el.classList.toggle("on", i < 4 - race.count));
  drawMap();
  if (race.state === "results" && !resultsShown && audio.resultsReady) {
    resultsShown = true;
    $("results").hidden = false;
    $("hud").hidden = true;
    const standings=race.standings.slice();
    const winner=standings[0];
    $("result-summary").textContent =
      `${winner.character.name} · P${winner.id + 1} WINS · ${formatTime(winner.finishTime)}`;
    resultsPresentation={started:performance.now(),duration:1.2,done:false,times:standings.map(r=>r.finishTime)};
    $('again').disabled=true;
    audio.presentResults(race,resultsPresentation.duration);
    $("standings").innerHTML = standings
      .map(
        (r, i) =>
          `<div class="standing ${r.id === 0 ? "me" : ""} ${connectedSlots.has(r.id) || r.id === 0 ? "human" : ""}" style="--row:${i};--driver-color:${r.character.color}"><b>${i + 1}</b><img src="${portrait(r.character)}" alt=""><span>P${r.id + 1} · ${r.character.name}</span><span class="time">${r.finishTime === null ? "—" : formatTime(0)}</span></div>`,
      )
      .join("");
  }
  if(resultsShown&&resultsPresentation&&!resultsPresentation.done){
    const elapsed=(performance.now()-resultsPresentation.started)/1000;
    const progress=Math.max(0,Math.min(1,(elapsed-.12)/(resultsPresentation.duration-.12)));
    document.querySelectorAll('#standings .time').forEach((el,i)=>el.textContent=resultsPresentation.times[i] === null ? '—' : formatTime(resultsPresentation.times[i]*progress));
    if(progress===1){resultsPresentation.done=true;$('again').disabled=false;}
  }
  updateSplitHud(performance.now());
}
const mapCtx = $("minimap").getContext("2d");
const mapPortraits = new Map(
  CHARACTERS.map((c) => {
    const im = new Image();
    im.src = portrait(c);
    return [c.id, im];
  }),
);
function drawMap() {
  const c = mapCtx,
    w = 250,
    h = 220,
    to = (x, z) => [
      22 + ((x + 220) / 450) * (w - 44),
      14 + ((z + 240) / 470) * (h - 28),
    ];
  c.clearRect(0, 0, w, h);
  c.lineJoin = "round";
  for (const [width, color] of [
    [10, "#19335050"],
    [7, "#f1f7ffb8"],
  ]) {
    c.beginPath();
    TRACK_SAMPLES.forEach((p, i) => {
      const q = to(p.x, p.z);
      i ? c.lineTo(...q) : c.moveTo(...q);
    });
    c.closePath();
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke();
  }
  const start = trackAt(0),
    q = to(start.x, start.z);
  c.fillStyle = "#ffe879";
  c.fillRect(q[0] - 3, q[1] - 4, 6, 8);
  for (const r of [...race.racers].reverse()) {
    const q = to(r.x, r.z);
    c.beginPath();
    c.arc(...q, r.id ? 4 : 6, 0, Math.PI * 2);
    c.fillStyle = r.character.color;
    c.fill();
    c.strokeStyle = r.id ? "#eef5ff" : "#fff8a1";
    c.lineWidth = r.id ? 1.3 : 3;
    c.stroke();
    const icon = mapPortraits.get(r.character.id);
    if (icon?.complete) {
      const size = r.id ? 15 : 21;
      c.drawImage(icon, q[0] - size / 2, q[1] - size / 2, size, size);
    }
  }
}
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.max(0, Math.min((now - lastFrame) / 1000, 0.1));
  lastFrame = now;
  if (!debug.freeze && !paused) {
    const inputs = wheels.map((playerWheel, slot) => {
      const remote = playerWheel.read(now);
      latestRemoteInputs[slot] = remote;
      const keyboard = slot === 0 && [
        "KeyZ", "KeyX", "ArrowLeft", "ArrowRight", "ShiftLeft", "ShiftRight", "Space",
      ].some((code) => keys.has(code));
      const keyboardSteering = slot === 0 && (keys.has("ArrowLeft") || keys.has("ArrowRight"));
      const human = slot === 0
        ? keyboard || (!remoteEverConnected[slot] && !connectedSlots.has(slot))
          || (connectedSlots.has(slot) && remote.live && playerWheel.armed)
        : connectedSlots.has(slot) && remote.live && playerWheel.armed;
      const input = {
        human,
        live: remote.live || keyboard,
        gas: (slot === 0 && keys.has("KeyZ")) || remote.gas,
        brake: (slot === 0 && keys.has("KeyX")) || remote.brake,
        drift: (slot === 0 && (keys.has("ShiftLeft") || keys.has("ShiftRight"))) || remote.drift,
        steer: keyboardSteering
          ? (keys.has("ArrowRight") ? 1 : 0) - (keys.has("ArrowLeft") ? 1 : 0)
          : remote.steer,
        item: itemPulses[slot] || (remote.item && !lastRemoteItems[slot])
          || (slot === 0 && keys.has("Space")),
      };
      lastRemoteItems[slot] = remote.item;
      itemPulses[slot] = false;
      return input;
    });
    race.update(dt, inputs);
    audio.update(race);
    const p1Remote = latestRemoteInputs[0];
    $("wheel-status").textContent = connectedSlots.has(0)
      ? p1Remote.status + (wheel.invert ? " · inverted" : "")
      : "Z gas · X brake · Shift drift · Space item";
  }
  if (now - lastOnlineSend >= 50 && race?.player) {
    lastOnlineSend = now;
    const p = race.player, character = CHARACTERS.find(c => c.id === selected) || CHARACTERS[0];
    link.sendRaceState({ x: p.x, y: p.y, z: p.z, heading: p.heading, character: selected, color: character.color });
  }
  draw(dt || 1 / 60, now);
}
// Explicit developer harness, enabled only by ?evidence=1. Scenario captures
// stage states and are labeled as such in the evidence report; normal keyboard
// and full-race checks are separate. No hidden gameplay shortcuts are shipped.
const debug = {
  get race() {
    return race;
  },
  wheel,
  karts,
  assets: null,
  sourceCourse: !!world.source,
  freeze: false,
  snapCamera: false,
  get audioState() {
    return {
      gain: audio.engine.master?.gain.value,
      frequency: audio.motor?.osc.frequency.value,
      state: audio.engine.ctx?.state,
      enabled: audio.engine.enabled,
      samples: audio.original.state,
      overrides: [...audio.engine.overrides]
        .filter(([, buffer]) => buffer)
        .map(([name]) => name),
    };
  },
  get paused() {
    return paused;
  },
  get renderCount() {
    return renderCount;
  },
  rayAt(x, y) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(
      new THREE.Vector2((x / innerWidth) * 2 - 1, 1 - (y / innerHeight) * 2),
      camera,
    );
    return ray
      .intersectObjects(scene.children, true)
      .slice(0, 5)
      .map((h) => ({
        name: h.object.name,
        material: h.object.material?.name,
        racer: (() => {
          for (let node = h.object; node; node = node.parent) {
            const kart = karts.find((k) => k.root === node);
            if (kart) return kart.id;
          }
          return null;
        })(),
        color: h.object.material?.color?.getHexString(),
        type: h.object.geometry?.type,
        distance: h.distance,
        point: h.point.toArray(),
        face: h.faceIndex,
      }));
  },
  get broadcastFrames() {
    return broadcast.frames;
  },
  get statue() {
    return world.statue;
  },
  get cameraState() {
    const safe = cameraClearance(camera.position, race.player.s);
    return {
      eye: camera.position.toArray(),
      quaternion: camera.quaternion.toArray(),
      up: camera.up.toArray(),
      fov: camera.fov,
      clearance: Math.hypot(safe.x-camera.position.x,safe.y-camera.position.y,safe.z-camera.position.z),
    };
  },
  get frameTimes() {
    return frameTimes.slice();
  },
  get stats() {
    return {
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
    };
  },
};
if (new URLSearchParams(location.search).get("evidence") === "1") {
  window.__kart = debug;
  debug.audioStream = () => audio.original.capture?.stream;
  debug.audioUpdate = () => audio.update(race);
  debug.place = (s, { lateral = 0, speed = 30, lap = 1 } = {}) => {
    const p = surfaceAt(s, lateral),
      r = race.player;
    Object.assign(r, {
      s: wrap(s, L),
      progress: s + (lap - 1) * L,
      x: p.x,
      y: p.y,
      z: p.z,
      lateral,
      heading: p.heading,
      surfaceForward: null,
      surfaceNormal: null,
      speed,
      lap,
      nextCheckpoint: (Math.floor((s + (lap - 1) * L) / (L / 8)) + 1) * (L / 8),
      checkpoints: Math.floor((s + (lap - 1) * L) / (L / 8)),
      anti: p.anti,
    });
    debug.snapCamera = true;
  };
  debug.stage = (name) => {
    constructRace();
    syncPickupPools();
    race.start();
    race.state = "racing";
    race.time = 10;
    $("intro").hidden = true;
    $("track-label").hidden = true;
    $("hud").hidden = false;
    debug.freeze = true;
    const r = race.player;
    if (name === "start") {
      race.state = "countdown";
      race.count = 3;
      race.time = 0.5;
      r.speed = 0;
    }
    if (name === "drift") {
      debug.place(controlDistancesFor("drift"));
      r.drift = 1;
      r.charge = 3.5;
      r.tier = 3;
      r.steer = 0.6;
      noticeUntil = 0;
    }
    if (name === "antigrav") {
      debug.place(SECTIONS.antiStart + 330);
      r.anti = true;
    }
    if (name === "glider") {
      debug.place(SECTIONS.glideStart + 35);
      r.gliding = true;
      r.y = 30;
      r.flightY = 30;
      r.flight = 1;
      r.anti = false;
    }
    if (name === "hit") {
      debug.place(170);
      race.hit(r, "red");
    }
    if (name === "results") {
      // Run the real CPU planner and finish-line logic for all eight racers.
      race = new Race({ character: selected, seed: 42, onEvent: () => {} });
      race.start();
      for (let i = 0; i < 30000 && race.state !== "results"; i++)
        race.update(1 / 120, race.cpuInput(race.player));
      debug.snapCamera = true;
    }
    debug.snapCamera = true;
    draw(1 / 60, performance.now());
  };
  debug.step = (seconds, input) => {
    for (let i = 0; i < seconds * 120; i++)
      race.update(
        1 / 120,
        typeof input === "string" && input === "cpu"
          ? race.cpuInput(race.player)
          : input,
      );
    draw(1 / 60, performance.now());
  };
  debug.resume = resume;
}
function controlDistancesFor() {
  return 310;
}
constructRace();
syncPickupPools();
audio.prepare();
requestAnimationFrame(frame);
window.addEventListener("resize", () => {
  renderer.setSize(innerWidth, innerHeight);
  syncPlayerViews();
});

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}
$("fullscreen").addEventListener("click", toggleFullscreen);
window.addEventListener("keydown", (e) => {
  if (e.repeat) return;
  if (e.code === "KeyF") toggleFullscreen();
  if (e.code === "KeyC") document.body.classList.toggle("capture");
});
