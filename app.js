import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { EXRLoader } from "three/addons/loaders/EXRLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { USDZExporter } from "three/addons/exporters/USDZExporter.js";

// --- DOM Elements ---
const container = document.getElementById("canvas-container");
const loadingOverlay = document.getElementById("loading-overlay");
const progressFill = document.getElementById("progress-fill");
const loadingText = document.getElementById("loading-progress-text");
const openCounterPill = document.getElementById("open-counter-pill");
const statusSubtitle = document.getElementById("status-subtitle");
const doorToast = document.getElementById("door-toast");
const toastTitle = document.getElementById("toast-title");
const toastMeta = document.getElementById("toast-meta");
const btnToastToggle = document.getElementById("btn-toast-toggle");
const btnStartWebXR = document.getElementById("btn-start-webxr");
const btnIosRoomAr = document.getElementById("btn-ios-room-ar");
const iosArBtnLabel = document.getElementById("ios-ar-btn-label");
const linkIosAnimated = document.getElementById("link-ios-animated");
const hiddenUsdzAnchor = document.getElementById("hidden-usdz-anchor");

let currentMode = "studio"; // "studio" | "webxr"
let arScale = 1.0; // Default 1:1 true room scale for real room floor placement!
let webxrSupported = false;
let xrSession = null;
let xrHitTestSource = null;
let xrHitTestRequested = false;
let xrPlaced = false;
let baseInteractiveUsdzUrl = "./models/kitchen_interactive.usdz";
let baseAnimatedUsdzUrl = "./models/kitchen_animated.usdz";
let customUsdzBlobUrl = null;

// --- Soft Cabinet Hinge Sound Synthesis ---
let audioCtx = null;
function playDoorSound(opening) {
  try {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = new AC();
    }
    if (audioCtx.state === "suspended") audioCtx.resume();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(opening ? 145 : 190, now);
    osc.frequency.exponentialRampToValueAtTime(opening ? 78 : 62, now + 0.085);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.095);
  } catch (_) {
    // Ignore if blocked
  }
}

// --- Three.js Photorealistic Renderer & Scene ---
const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.03, 120);
camera.position.set(0, 2.0, 5.3);

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  alpha: true,
  powerPreference: "high-performance",
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.xr.enabled = true;
container.appendChild(renderer.domElement);

// Fallback RoomEnvironment while loading real architectural interior.exr HDRI
const pmremGenerator = new THREE.PMREMGenerator(renderer);
pmremGenerator.compileEquirectangularShader();
scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.95;

// Load real architectural HDRI for mirror-smooth lacquer clearcoat & stainless steel reflections
new EXRLoader().load(
  "./env/interior.exr",
  (exrTex) => {
    exrTex.mapping = THREE.EquirectangularReflectionMapping;
    const envMap = pmremGenerator.fromEquirectangular(exrTex).texture;
    scene.environment = envMap;
    scene.environmentIntensity = 1.05;
    exrTex.dispose();
  },
  undefined,
  () => {
    // Keep RoomEnvironment fallback if EXR unavailable
  }
);

// Balanced lighting tailored for Cycles-baked Global Illumination textures (preserves baked shadows & warm LED glow without harsh double shadows!)
const ambientLight = new THREE.AmbientLight(0xffffff, 1.35);
scene.add(ambientLight);

const hemiLight = new THREE.HemisphereLight(0xfffaf2, 0xd8dce6, 0.55);
scene.add(hemiLight);

// Subtle shadow-casting key light mainly for floor contact shadow & metallic specular sparkle
const shadowLight = new THREE.DirectionalLight(0xfff6ea, 0.42);
shadowLight.position.set(-3.2, 5.8, 4.2);
shadowLight.castShadow = true;
shadowLight.shadow.mapSize.set(2048, 2048);
shadowLight.shadow.camera.near = 0.5;
shadowLight.shadow.camera.far = 20;
shadowLight.shadow.camera.left = -4.8;
shadowLight.shadow.camera.right = 4.8;
shadowLight.shadow.camera.top = 4.8;
shadowLight.shadow.camera.bottom = -4.8;
shadowLight.shadow.bias = -0.0005;
scene.add(shadowLight);

// Controls
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.065;
controls.target.set(0, 1.15, 0);
controls.minDistance = 0.6;
controls.maxDistance = 18;
controls.maxPolarAngle = Math.PI * 0.495;

// Kitchen Root Anchor
const kitchenAnchor = new THREE.Group();
scene.add(kitchenAnchor);

// Architectural Studio Floor
const studioFloor = new THREE.Mesh(
  new THREE.CircleGeometry(9.5, 64),
  new THREE.MeshStandardMaterial({
    color: 0x181b22,
    roughness: 0.92,
    metalness: 0.04,
    envMapIntensity: 0.18,
  })
);
studioFloor.rotation.x = -Math.PI / 2;
studioFloor.position.y = -0.002;
studioFloor.receiveShadow = true;
scene.add(studioFloor);

// WebXR Ground Contact Shadow Plane
const arShadowPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(12, 12),
  new THREE.ShadowMaterial({ opacity: 0.36 })
);
arShadowPlane.rotation.x = -Math.PI / 2;
arShadowPlane.position.y = -0.001;
arShadowPlane.receiveShadow = true;
arShadowPlane.visible = false;
kitchenAnchor.add(arShadowPlane);

// WebXR Floor Reticle
const reticle = new THREE.Mesh(
  new THREE.RingGeometry(0.11, 0.145, 40).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: 0xf2c385, side: THREE.DoubleSide })
);
reticle.matrixAutoUpdate = false;
reticle.visible = false;
scene.add(reticle);
reticle.add(
  new THREE.Mesh(
    new THREE.CircleGeometry(0.035, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 })
  )
);

// --- Interactive Doors & Drawers Controller ---
const doorControllers = new Map();
const clickableMeshes = [];
const meshToDoorId = new Map();
let activeToastDoorId = null;
let loadedModelRoot = null;

// --- Walking Human Persona around Kitchen Island & through Kitchen Aisle ---
let personaRoot = null;
let personaMixer = null;
let personaState = "walking"; // "walking" | "paused" | "hidden"
let personaProgress = 0.0; // [0, 1) around closed loop

const PERSONA_WAYPOINTS = [
  new THREE.Vector3(-2.40, 0, -0.16),
  new THREE.Vector3(-1.20, 0, -0.16),
  new THREE.Vector3(0.00, 0, -0.16),
  new THREE.Vector3(1.20, 0, -0.16),
  new THREE.Vector3(2.25, 0, -0.16),
  new THREE.Vector3(2.60, 0, 0.22),
  new THREE.Vector3(2.65, 0, 0.80),
  new THREE.Vector3(2.60, 0, 1.38),
  new THREE.Vector3(2.22, 0, 1.74),
  new THREE.Vector3(1.00, 0, 1.76),
  new THREE.Vector3(-0.20, 0, 1.76),
  new THREE.Vector3(-1.40, 0, 1.76),
  new THREE.Vector3(-2.28, 0, 1.74),
  new THREE.Vector3(-2.66, 0, 1.38),
  new THREE.Vector3(-2.70, 0, 0.80),
  new THREE.Vector3(-2.66, 0, 0.22),
];
const personaPathCurve = new THREE.CatmullRomCurve3(PERSONA_WAYPOINTS, true, "catmullrom", 0.45);
const personaLoopLength = personaPathCurve.getLength(); // ~13.65 m
const PERSONA_WALK_SPEED = 1.18; // m/s natural human walking speed

async function loadWalkingPersona() {
  try {
    const loader = new GLTFLoader();
    const gltf = await new Promise((resolve, reject) => {
      loader.load("./models/persona_walker.glb", resolve, undefined, reject);
    });
    personaRoot = new THREE.Group();
    personaRoot.name = "WalkingHumanPersona";
    const charScene = gltf.scene;
    personaRoot.add(charScene);

    charScene.traverse((node) => {
      if (node.isMesh) {
        node.castShadow = true;
        node.receiveShadow = false;
        node.frustumCulled = false;
      }
    });

    kitchenAnchor.add(personaRoot);

    if (gltf.animations && gltf.animations.length > 0) {
      personaMixer = new THREE.AnimationMixer(charScene);
      const walkClip =
        gltf.animations.find((c) => /walk/i.test(c.name)) || gltf.animations[0];
      const action = personaMixer.clipAction(walkClip);
      action.play();
    }
    updatePersonaPose(0);
  } catch (err) {
    console.warn("Persona model load skipped:", err);
  }
}

const _pPos = new THREE.Vector3();
const _pTan = new THREE.Vector3();
function updatePersonaPose(dt) {
  if (!personaRoot || personaState === "hidden") return;
  if (personaState === "walking") {
    personaProgress = (personaProgress + (PERSONA_WALK_SPEED * dt) / personaLoopLength) % 1.0;
    if (personaMixer) personaMixer.update(dt);
  }
  personaPathCurve.getPointAt(personaProgress, _pPos);
  personaPathCurve.getTangentAt(personaProgress, _pTan);
  personaRoot.position.set(_pPos.x, 0.002, _pPos.z);
  // Mixamo GLB forward faces +Z in Three.js -> yaw = atan2(tan.x, tan.z)
  personaRoot.rotation.set(0, Math.atan2(_pTan.x, _pTan.z), 0);
}

const btnPersonaToggle = document.getElementById("btn-persona-toggle");
if (btnPersonaToggle) {
  btnPersonaToggle.addEventListener("click", () => {
    if (personaState === "walking") {
      personaState = "paused";
      btnPersonaToggle.textContent = "Persona: Paused";
      btnPersonaToggle.classList.add("active");
    } else if (personaState === "paused") {
      personaState = "hidden";
      if (personaRoot) personaRoot.visible = false;
      btnPersonaToggle.textContent = "Persona: Hidden";
      btnPersonaToggle.classList.remove("active");
    } else {
      personaState = "walking";
      if (personaRoot) personaRoot.visible = true;
      btnPersonaToggle.textContent = "Persona: Walking";
      btnPersonaToggle.classList.add("active");
    }
  });
}

function getOpenDoorsCount() {
  let c = 0;
  for (const ctrl of doorControllers.values()) {
    if (ctrl.isOpen) c++;
  }
  return c;
}

function updateOpenCounterUI() {
  const openCount = getOpenDoorsCount();
  const total = doorControllers.size;
  openCounterPill.textContent = `${openCount} / ${total} Open`;

  if (openCount === 0 && Math.abs(arScale - 1.0) < 0.01) {
    iosArBtnLabel.textContent = "iPhone Room AR (Interactive USDZ)";
  } else if (openCount > 0) {
    iosArBtnLabel.textContent = `iPhone Room AR (${openCount} Open Door${openCount > 1 ? "s" : ""})`;
  } else {
    const scaleTag = arScale <= 0.15 ? "1:10" : "1:4";
    iosArBtnLabel.textContent = `iPhone Room AR (${scaleTag} Scale)`;
  }
}

function showDoorToast(ctrl) {
  activeToastDoorId = ctrl.meta.id;
  toastTitle.textContent = ctrl.meta.label_en || ctrl.meta.id;
  const dims = `${ctrl.meta.width_cm} × ${ctrl.meta.height_cm} cm`;
  const stateTxt = ctrl.isOpen ? "Opened (tap again to close)" : "Closed";
  toastMeta.textContent = `${dims} — ${stateTxt}`;
  btnToastToggle.textContent = ctrl.isOpen ? "Close" : "Open";
  doorToast.classList.remove("hidden");
}

function flashDoorHighlight(ctrl) {
  for (const mat of ctrl.materials) {
    if (!mat.emissive) continue;
    mat.emissive.setHex(0x4a3416);
    ctrl.highlightTimer = 0.24;
  }
}

function toggleDoor(doorId, forceState = null, silent = false) {
  const ctrl = doorControllers.get(doorId);
  if (!ctrl) return;
  const nextState = forceState !== null ? forceState : !ctrl.isOpen;
  if (ctrl.isOpen === nextState) return;
  ctrl.isOpen = nextState;
  ctrl.targetProgress = nextState ? 1.0 : 0.0;
  flashDoorHighlight(ctrl);
  if (!silent) {
    playDoorSound(nextState);
    showDoorToast(ctrl);
  }
  updateOpenCounterUI();
}

btnToastToggle.addEventListener("click", () => {
  if (activeToastDoorId) toggleDoor(activeToastDoorId);
});

// --- Load Cycles-Baked GLB & Door Metadata ---
async function loadKitchenAssets() {
  const metaRes = await fetch("./models/doors_metadata.json");
  const doorsMeta = await metaRes.json();
  const metaByPivot = new Map(doorsMeta.doors.map((d) => [d.pivot_node, d]));

  const loader = new GLTFLoader();
  const gltf = await new Promise((resolve, reject) => {
    loader.load(
      "./models/kitchen_interactive.glb",
      resolve,
      (xhr) => {
        if (xhr.total) {
          const pct = Math.round((xhr.loaded / xhr.total) * 100);
          progressFill.style.width = `${Math.max(12, pct)}%`;
          loadingText.textContent = `Loading Cycles-rendered 3D model (${pct}%)...`;
        }
      },
      reject
    );
  });

  loadedModelRoot = gltf.scene;
  kitchenAnchor.add(loadedModelRoot);

  loadedModelRoot.traverse((node) => {
    if (node.isMesh) {
      node.castShadow = true;
      node.receiveShadow = false; // Keep pure Cycles raytraced GI shadows clean without real-time shadow acne!
      if (node.material) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (const m of mats) {
          m.envMapIntensity = m.metalness > 0.5 ? 1.35 : 0.95;
        }
      }
    }
  });

  loadedModelRoot.traverse((node) => {
    if (metaByPivot.has(node.name)) {
      const dm = metaByPivot.get(node.name);
      const mats = [];
      node.traverse((child) => {
        if (child.isMesh) {
          if (Array.isArray(child.material)) {
            child.material = child.material.map((m) => m.clone());
            mats.push(...child.material);
          } else if (child.material) {
            child.material = child.material.clone();
            mats.push(child.material);
          }
          clickableMeshes.push(child);
          meshToDoorId.set(child.uuid, dm.id);
        }
      });

      doorControllers.set(dm.id, {
        meta: dm,
        pivot: node,
        basePosition: node.position.clone(),
        baseRotation: node.rotation.clone(),
        isOpen: false,
        progress: 0.0,
        targetProgress: 0.0,
        highlightTimer: 0.0,
        materials: mats,
      });
    }
  });

  updateOpenCounterUI();
  progressFill.style.width = "100%";
  setTimeout(() => {
    loadingOverlay.style.opacity = "0";
    setTimeout(() => loadingOverlay.classList.add("hidden"), 350);
  }, 150);

  window.__KITCHEN_AR__ = {
    doorCount: doorControllers.size,
    toggleDoor,
    openAll: () => setAllDoors(true),
    closeAll: () => setAllDoors(false),
    getOpenCount: getOpenDoorsCount,
    getPersonaLoaded: () => Boolean(personaRoot),
    getPersonaPosition: () => (personaRoot ? personaRoot.position.toArray() : null),
  };

  loadWalkingPersona();
}

function setAllDoors(openState) {
  let idx = 0;
  playDoorSound(openState);
  for (const id of doorControllers.keys()) {
    setTimeout(() => toggleDoor(id, openState, true), idx * 20);
    idx++;
  }
}

document.getElementById("btn-open-all").addEventListener("click", () => setAllDoors(true));
document.getElementById("btn-close-all").addEventListener("click", () => {
  setAllDoors(false);
  doorToast.classList.add("hidden");
});

// --- Camera Presets ---
let camAnim = null;
const CAM_PRESETS = {
  overview: { pos: new THREE.Vector3(0.0, 2.02, 5.25), target: new THREE.Vector3(0, 1.15, 0) },
  cabinets: { pos: new THREE.Vector3(0.0, 1.52, 2.55), target: new THREE.Vector3(0, 1.32, -0.95) },
  island_front: { pos: new THREE.Vector3(0.45, 1.35, 3.45), target: new THREE.Vector3(0.45, 0.65, 0.95) },
  island_back: { pos: new THREE.Vector3(0.55, 1.45, -0.05), target: new THREE.Vector3(0.55, 0.58, 0.95) },
};

document.querySelectorAll("[data-cam]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("[data-cam]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const preset = CAM_PRESETS[btn.dataset.cam];
    if (!preset || currentMode !== "studio") return;
    camAnim = {
      startPos: camera.position.clone(),
      endPos: preset.pos.clone(),
      startTarget: controls.target.clone(),
      endTarget: preset.target.clone(),
      t: 0,
    };
  });
});

// --- Scale Switcher ---
function applyActiveScale(newScale) {
  arScale = newScale;
  document.querySelectorAll(".scale-btn").forEach((b) => {
    b.classList.toggle("active", Math.abs(Number(b.dataset.scale) - newScale) < 0.001);
  });
  if (currentMode === "webxr") {
    kitchenAnchor.scale.setScalar(arScale);
  }
  updateOpenCounterUI();
}

document.querySelectorAll(".scale-btn").forEach((btn) => {
  btn.addEventListener("click", () => applyActiveScale(Number(btn.dataset.scale)));
});

// --- Raycasting Tap Handler (3D Studio & Android WebXR Room AR) ---
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let pointerDownInfo = null;

function isUiElement(target) {
  return Boolean(
    target &&
      target.closest &&
      (target.closest(".top-hud") ||
        target.closest(".bottom-dock") ||
        target.closest(".door-toast") ||
        target.closest(".xr-banner") ||
        target.closest(".modal-backdrop") ||
        target.closest("#loading-overlay"))
  );
}

window.addEventListener(
  "pointerdown",
  (e) => {
    if (isUiElement(e.target)) {
      pointerDownInfo = null;
      return;
    }
    pointerDownInfo = { x: e.clientX, y: e.clientY, time: performance.now() };
  },
  { passive: true }
);

window.addEventListener(
  "pointerup",
  (e) => {
    if (!pointerDownInfo || isUiElement(e.target)) return;
    const dx = e.clientX - pointerDownInfo.x;
    const dy = e.clientY - pointerDownInfo.y;
    const dt = performance.now() - pointerDownInfo.time;
    pointerDownInfo = null;
    if (Math.hypot(dx, dy) > 12 || dt > 500) return;

    if (currentMode === "webxr" && !xrPlaced && reticle.visible) {
      placeKitchenAtReticle();
      return;
    }

    ndc.x = (e.clientX / window.innerWidth) * 2 - 1;
    ndc.y = -(e.clientY / window.innerHeight) * 2 + 1;

    let activeCam = camera;
    if (renderer.xr.isPresenting) {
      const xrCam = renderer.xr.getCamera();
      activeCam = xrCam.cameras && xrCam.cameras.length > 0 ? xrCam.cameras[0] : xrCam;
    }

    raycaster.setFromCamera(ndc, activeCam);
    const hits = raycaster.intersectObjects(clickableMeshes, false);
    if (hits.length > 0) {
      const doorId = meshToDoorId.get(hits[0].object.uuid);
      if (doorId) toggleDoor(doorId);
    }
  },
  { passive: true }
);

window.addEventListener(
  "pointermove",
  (e) => {
    if (currentMode !== "studio" || e.pointerType !== "mouse" || isUiElement(e.target)) return;
    ndc.x = (e.clientX / window.innerWidth) * 2 - 1;
    ndc.y = -(e.clientY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(clickableMeshes, false);
    renderer.domElement.style.cursor = hits.length > 0 ? "pointer" : "grab";
  },
  { passive: true }
);

// --- Android Chrome Native 6-DoF WebXR Surface-Locked Room AR ---
async function checkWebXRSupport() {
  if (navigator.xr && navigator.xr.isSessionSupported) {
    try {
      webxrSupported = await navigator.xr.isSessionSupported("immersive-ar");
    } catch (_) {
      webxrSupported = false;
    }
  }
  if (webxrSupported) {
    btnStartWebXR.classList.remove("hidden");
    // Hide iOS USDZ buttons on Android WebXR phones for a super clean single-button UX
    btnIosRoomAr.classList.add("hidden");
    linkIosAnimated.classList.add("hidden");
  }
}

function placeKitchenAtReticle() {
  if (!reticle.visible) return;
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  reticle.matrix.decompose(pos, quat, scl);

  kitchenAnchor.position.copy(pos);
  const xrCam = renderer.xr.getCamera();
  const camPos = new THREE.Vector3().setFromMatrixPosition(xrCam.matrixWorld);
  const angle = Math.atan2(camPos.x - pos.x, camPos.z - pos.z);
  kitchenAnchor.rotation.set(0, angle, 0);
  kitchenAnchor.scale.setScalar(arScale);
  kitchenAnchor.visible = true;

  xrPlaced = true;
  reticle.visible = false;
  document.getElementById("xr-place-text").textContent =
    "Locked to surface! Tap any cabinet door or island drawer to open and close.";
  document.getElementById("btn-xr-place").classList.add("hidden");
  document.getElementById("btn-xr-reposition").classList.remove("hidden");
}

document.getElementById("btn-xr-place").addEventListener("click", placeKitchenAtReticle);
document.getElementById("btn-xr-reposition").addEventListener("click", () => {
  xrPlaced = false;
  document.getElementById("btn-xr-place").classList.remove("hidden");
  document.getElementById("btn-xr-reposition").classList.add("hidden");
  document.getElementById("xr-place-text").textContent =
    "Point at a flat surface and tap Lock Kitchen Here";
});

btnStartWebXR.addEventListener("click", async () => {
  try {
    const overlayEl = document.getElementById("ar-overlay");
    xrSession = await navigator.xr.requestSession("immersive-ar", {
      requiredFeatures: ["hit-test"],
      optionalFeatures: ["dom-overlay", "local-floor"],
      domOverlay: { root: overlayEl },
    });
    renderer.xr.setReferenceSpaceType("local");
    await renderer.xr.setSession(xrSession);

    currentMode = "webxr";
    xrPlaced = false;
    xrHitTestRequested = false;
    xrHitTestSource = null;

    studioFloor.visible = false;
    arShadowPlane.visible = true;
    kitchenAnchor.visible = false;
    renderer.setClearColor(0x000000, 0);

    statusSubtitle.textContent = "WebXR Active — Scan floor or table to place kitchen";
    document.getElementById("btn-exit-ar").classList.remove("hidden");
    document.getElementById("ar-launch-row").classList.add("hidden");
    document.getElementById("studio-views-row").classList.add("hidden");
    document.getElementById("ar-transform-row").classList.remove("hidden");
    document.getElementById("xr-place-banner").classList.remove("hidden");
    document.getElementById("btn-xr-place").classList.remove("hidden");
    document.getElementById("btn-xr-reposition").classList.add("hidden");

    xrSession.addEventListener("end", () => {
      xrSession = null;
      xrHitTestSource = null;
      xrHitTestRequested = false;
      reticle.visible = false;
      restoreStudioMode();
    });
  } catch (err) {
    alert("WebXR AR could not start: " + err.message);
  }
});

function restoreStudioMode() {
  currentMode = "studio";
  studioFloor.visible = true;
  arShadowPlane.visible = false;
  reticle.visible = false;

  kitchenAnchor.visible = true;
  kitchenAnchor.position.set(0, 0, 0);
  kitchenAnchor.rotation.set(0, 0, 0);
  kitchenAnchor.scale.setScalar(1.0);

  camera.position.set(0, 2.02, 5.25);
  controls.enabled = true;
  controls.target.set(0, 1.15, 0);
  controls.update();

  statusSubtitle.textContent = "Click or tap any cabinet door or island drawer to open & close";
  document.getElementById("btn-exit-ar").classList.add("hidden");
  document.getElementById("xr-place-banner").classList.add("hidden");
  document.getElementById("ar-launch-row").classList.remove("hidden");
  document.getElementById("ar-transform-row").classList.add("hidden");
  document.getElementById("studio-views-row").classList.remove("hidden");
}

document.getElementById("btn-rot-left").addEventListener("click", () => {
  kitchenAnchor.rotation.y -= THREE.MathUtils.degToRad(15);
});
document.getElementById("btn-rot-right").addEventListener("click", () => {
  kitchenAnchor.rotation.y += THREE.MathUtils.degToRad(15);
});
document.getElementById("btn-ar-down").addEventListener("click", () => {
  kitchenAnchor.position.y -= 0.08;
});
document.getElementById("btn-ar-up").addEventListener("click", () => {
  kitchenAnchor.position.y += 0.08;
});
document.getElementById("btn-exit-ar").addEventListener("click", () => {
  if (xrSession) xrSession.end();
  else restoreStudioMode();
});

// --- Apple iOS / iPadOS ARKit Room-Locked Quick Look (Interactive USDZ + Live Custom Door State Export!) ---
btnIosRoomAr.addEventListener("click", async () => {
  if (!loadedModelRoot) return;
  const openCount = getOpenDoorsCount();

  // Case 1: All doors closed and 1:1 scale -> open pre-compiled Apple Preliminary_Behavior Interactive USDZ instantaneously!
  if (openCount === 0 && Math.abs(arScale - 1.0) < 0.01) {
    hiddenUsdzAnchor.href = baseInteractiveUsdzUrl;
    hiddenUsdzAnchor.removeAttribute("download");
    hiddenUsdzAnchor.click();
    return;
  }

  // Case 2: User opened specific doors/drawers or chose 1:10 / 1:4 scale -> dynamically export exact current 3D state to USDZ for room-locked iPhone ARKit!
  const prevLabel = iosArBtnLabel.textContent;
  btnIosRoomAr.disabled = true;
  iosArBtnLabel.textContent = "Preparing Room AR Model...";

  try {
    const exporter = new USDZExporter();
    const prevScale = loadedModelRoot.scale.clone();
    loadedModelRoot.scale.setScalar(arScale);
    loadedModelRoot.updateMatrixWorld(true);

    const arraybuffer = await exporter.parseAsync(loadedModelRoot, {
      maxTextureSize: 1024,
    });

    loadedModelRoot.scale.copy(prevScale);
    loadedModelRoot.updateMatrixWorld(true);

    if (customUsdzBlobUrl) URL.revokeObjectURL(customUsdzBlobUrl);
    const blob = new Blob([arraybuffer], { type: "model/vnd.usdz+zip" });
    customUsdzBlobUrl = URL.createObjectURL(blob);

    hiddenUsdzAnchor.href = customUsdzBlobUrl;
    hiddenUsdzAnchor.setAttribute("download", "kitchen_room_ar.usdz");
    hiddenUsdzAnchor.click();
  } catch (err) {
    console.warn("Live USDZ export fallback to prebuilt USDZ:", err);
    hiddenUsdzAnchor.href = baseInteractiveUsdzUrl;
    hiddenUsdzAnchor.removeAttribute("download");
    hiddenUsdzAnchor.click();
  } finally {
    btnIosRoomAr.disabled = false;
    iosArBtnLabel.textContent = prevLabel;
  }
});

// --- QR Code & Local/GitHub Pages Info ---
async function initServerOrStaticInfo() {
  const pageUrl = window.location.href.split("?")[0];
  try {
    const res = await fetch("./api/info");
    if (!res.ok) throw new Error("Static host");
    const info = await res.json();
    document.getElementById("qr-image").src = info.qrDataUrl;
    document.getElementById("qr-url-text").textContent = info.httpsUrl;

    // On local Wi-Fi with self-signed HTTPS, route prebuilt USDZ links over HTTP LAN port so iOS Quick Look never rejects self-signed SSL
    const isLocalIp =
      location.hostname !== "localhost" &&
      location.hostname !== "127.0.0.1" &&
      !location.hostname.endsWith(".github.io");
    if (isLocalIp && info.usdzHttpUrl) {
      baseInteractiveUsdzUrl = info.usdzHttpUrl;
      baseAnimatedUsdzUrl = info.usdzHttpUrl.replace(
        "kitchen_interactive.usdz",
        "kitchen_animated.usdz"
      );
      linkIosAnimated.href = baseAnimatedUsdzUrl;
    }
  } catch (_) {
    // Hosted statically (e.g., GitHub Pages https://<user>.github.io/<repo>/)!
    document.getElementById("qr-url-text").textContent = pageUrl;
    document.getElementById("qr-image").src =
      "https://api.qrserver.com/v1/create-qr-code/?size=300x300&margin=10&data=" +
      encodeURIComponent(pageUrl);
  }
}

document.getElementById("btn-qr-modal").addEventListener("click", () => {
  document.getElementById("qr-modal").classList.remove("hidden");
});
document.getElementById("btn-close-qr").addEventListener("click", () => {
  document.getElementById("qr-modal").classList.add("hidden");
});
document.getElementById("qr-modal").addEventListener("click", (e) => {
  if (e.target.id === "qr-modal") {
    document.getElementById("qr-modal").classList.add("hidden");
  }
});

// --- Resize ---
window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// --- Main Animation Loop ---
let prevTime = performance.now();

renderer.setAnimationLoop((timestamp, xrFrame) => {
  const dt = Math.min((timestamp - prevTime) / 1000, 0.1);
  prevTime = timestamp;

  // Smooth hinge & drawer interpolation
  const speed = 7.8;
  for (const ctrl of doorControllers.values()) {
    const diff = ctrl.targetProgress - ctrl.progress;
    if (Math.abs(diff) > 0.0005) {
      ctrl.progress += diff * Math.min(1, dt * speed);
      if (Math.abs(ctrl.targetProgress - ctrl.progress) < 0.001) {
        ctrl.progress = ctrl.targetProgress;
      }
      const p = ctrl.progress;
      const dm = ctrl.meta;
      if (dm.three_type === "rotate") {
        ctrl.pivot.rotation[dm.three_axis] =
          ctrl.baseRotation[dm.three_axis] + dm.three_target_rad * p;
      } else if (dm.three_type === "translate") {
        ctrl.pivot.position[dm.three_axis] =
          ctrl.basePosition[dm.three_axis] + dm.three_target_m * p;
      }
    }

    if (ctrl.highlightTimer > 0) {
      ctrl.highlightTimer = Math.max(0, ctrl.highlightTimer - dt);
      if (ctrl.highlightTimer === 0) {
        for (const mat of ctrl.materials) {
          if (mat.emissive) mat.emissive.setHex(0x000000);
        }
      }
    }
  }

  // Update walking human persona along closed loop around island & kitchen aisle
  updatePersonaPose(dt);

  // Smooth camera preset transitions
  if (camAnim && currentMode === "studio") {
    camAnim.t = Math.min(1, camAnim.t + dt * 2.4);
    const ease = 1 - Math.pow(1 - camAnim.t, 3);
    camera.position.lerpVectors(camAnim.startPos, camAnim.endPos, ease);
    controls.target.lerpVectors(camAnim.startTarget, camAnim.endTarget, ease);
    if (camAnim.t >= 1) camAnim = null;
  }

  if (currentMode === "studio") {
    controls.update();
  } else if (currentMode === "webxr" && xrFrame) {
    const referenceSpace = renderer.xr.getReferenceSpace();
    const session = renderer.xr.getSession();
    if (!xrHitTestRequested && session) {
      session.requestReferenceSpace("viewer").then((viewerSpace) => {
        session.requestHitTestSource({ space: viewerSpace }).then((source) => {
          xrHitTestSource = source;
        });
      });
      xrHitTestRequested = true;
    }
    if (xrHitTestSource && !xrPlaced && referenceSpace) {
      const hitTestResults = xrFrame.getHitTestResults(xrHitTestSource);
      if (hitTestResults.length > 0) {
        const hit = hitTestResults[0];
        const pose = hit.getPose(referenceSpace);
        if (pose) {
          reticle.visible = true;
          reticle.matrix.fromArray(pose.transform.matrix);
        }
      } else {
        reticle.visible = false;
      }
    }
  }

  renderer.render(scene, camera);
});

// Initialize
checkWebXRSupport();
initServerOrStaticInfo();
loadKitchenAssets().catch((err) => {
  console.error("Failed loading kitchen GLB:", err);
  loadingText.textContent = "Error loading 3D model: " + err.message;
});
