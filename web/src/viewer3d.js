import {
  AdditiveBlending, AnimationMixer, BackSide, Box3, CanvasTexture, Color, DirectionalLight, DoubleSide, GridHelper, Group, LoadingManager, Mesh,
  MeshBasicMaterial, MeshNormalMaterial, MeshStandardMaterial, NeutralToneMapping, OrthographicCamera, PerspectiveCamera, PlaneGeometry, PMREMGenerator,
  Points, PointsMaterial, RepeatWrapping, Scene, ShaderMaterial, Sphere, SphereGeometry, SRGBColorSpace, Timer, Vector3, WebGLRenderer,
} from 'three';
import { t, lang } from './t.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ColladaLoader } from 'three/addons/loaders/ColladaLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { USDLoader } from 'three/addons/loaders/USDLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

let draco;

/** A renderer with lighting and a loader: one for the stage, one for thumbnails. */
function createRig() {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
  renderer.toneMapping = NeutralToneMapping;
  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  // Softer surroundings plus a light over the viewer's shoulder, or white models turn into flat blobs.
  scene.environmentIntensity = 0.5;
  const camera = new PerspectiveCamera(35, 1, 0.01, 1000);
  const light = new DirectionalLight(0xffffff, 1.6);
  light.position.set(-0.8, 1, 0.6);
  camera.add(light, light.target);
  scene.add(camera);
  draco ??= new DRACOLoader().setDecoderPath('libs/draco/');
  const loader = new GLTFLoader()
    .setDRACOLoader(draco)
    .setKTX2Loader(new KTX2Loader().setTranscoderPath('libs/basis/').detectSupport(renderer))
    .setMeshoptDecoder(MeshoptDecoder);
  return { renderer, scene, camera, loader, light };
}

/** Loads any supported format as { scene, animations }. */
async function loadModel(gltfLoader, url) {
  const ext = new URL(url).pathname.split('.').pop().toLowerCase();
  if (ext === 'glb' || ext === 'gltf') return gltfLoader.loadAsync(url);

  // Textures of these formats load on their own after the model is ready, so count them.
  const manager = new LoadingManager();
  const { itemStart, itemEnd } = manager;
  let busy = 0, idle = () => { };
  manager.itemStart = u => { busy++; itemStart(u); };
  manager.itemEnd = u => { itemEnd(u); if (!--busy) idle(); };
  // Exporters love absolute paths from the author's disk: look next to the model instead.
  manager.setURLModifier(u => u.startsWith('blob:') || u.startsWith('data:') ? u
    : u.replaceAll('\\', '/').replace(/\/[a-z]:\/(.*\/)?/i, '/'));

  const read = L => new L(manager).loadAsync(url);
  const solid = g => {
    if (!g.attributes.normal && (g.index || ext === 'stl')) g.computeVertexNormals();
    const look = { color: g.attributes.color ? 0xffffff : 0xb8bcc6, vertexColors: !!g.attributes.color };
    return ext === 'ply' && !g.index ? new Points(g, new PointsMaterial({ ...look, size: 2, sizeAttenuation: false }))
      : new Mesh(g, new MeshStandardMaterial({ ...look, roughness: 0.6, side: 2 }));
  };
  let model;
  if (ext === 'fbx') model = await read(FBXLoader);
  else if (ext === 'dae') model = await read(ColladaLoader);
  else if (ext === '3mf') model = await read(ThreeMFLoader);
  else if (ext === 'usdz') model = await read(USDLoader);
  else if (ext === 'stl') model = solid(await read(STLLoader));
  else if (ext === 'ply') model = solid(await read(PLYLoader));
  else {
    const loader = new OBJLoader(manager);
    const mtl = (await (await fetch(url)).text()).match(/^mtllib\s+(.+?)\s*$/m)?.[1];
    if (mtl) {
      const at = new URL(encodeURIComponent(mtl.split(/[\\/]/).pop()), url).href;
      await new MTLLoader(manager).loadAsync(at).then(m => loader.setMaterials(m), () => { }); // often lost on the way
    }
    model = await loader.loadAsync(url);
  }
  if (busy) await new Promise(r => idle = r);

  const animations = model.animations ?? [];
  const scene = new Group();
  scene.add(model.scene ?? model);
  if (ext === 'stl' || ext === '3mf') scene.rotation.x = -Math.PI / 2; // printing formats keep Z up
  scene.traverse(o => {
    if (!o.isMesh) return;
    o.material = Array.isArray(o.material) ? o.material.map(toStandard) : toStandard(o.material);
  });
  return { scene, animations };
}

/** The stage is lit by an environment map only, which the old material types ignore. */
function toStandard(m) {
  if (!m.isMeshPhongMaterial && !m.isMeshLambertMaterial) return m;
  const { name, color, map, normalMap, bumpMap, alphaMap, aoMap, emissive, emissiveMap, opacity, transparent, alphaTest, side, vertexColors, flatShading } = m;
  return new MeshStandardMaterial({ name, color, map, normalMap, bumpMap, alphaMap, aoMap, emissive, emissiveMap,
    opacity, transparent, alphaTest, side, vertexColors, flatShading, roughness: 0.7 });
}

/** Points the camera at the whole model, slightly from above and from the side. */
function frameObject(camera, root) {
  root.updateMatrixWorld(true);
  const box = new Box3().setFromObject(root, true);
  const ball = box.getBoundingSphere(new Sphere());
  if (!(ball.radius > 0)) { ball.set(new Vector3(), 1); box.setFromCenterAndSize(ball.center, new Vector3(1, 1, 1)); }
  // Just far enough for every corner of the box to be in view.
  const back = new Vector3(0.55, 0.35, 1).normalize();
  const right = new Vector3(0, 1, 0).cross(back).normalize(), up = back.clone().cross(right);
  const tall = Math.tan(camera.fov * Math.PI / 360), wide = tall * camera.aspect;
  let distance = 0;
  for (let i = 0; i < 8; i++) {
    const p = new Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(ball.center);
    distance = Math.max(distance, p.dot(back) + 1.12 * Math.max(Math.abs(p.dot(right)) / wide, Math.abs(p.dot(up)) / tall));
  }
  camera.position.copy(ball.center).addScaledVector(back, distance);
  camera.near = ball.radius / 200;
  camera.far = ball.radius * 200;
  camera.updateProjectionMatrix();
  camera.lookAt(ball.center);
  return ball;
}

function dispose(root) {
  root.traverse(o => {
    o.geometry?.dispose();
    o.skeleton?.dispose();
    for (const m of [o.material].flat()) {
      if (!m) continue;
      for (const t of Object.values(m)) if (t?.isTexture) { t.dispose(); t.source?.data?.close?.(); }
      m.dispose();
    }
  });
}

// ---- looks the edit panel can choose ----

/** Surroundings that light the model: a few made on the spot, nothing downloaded. */
function envScene(name) {
  if (name === 'studio' || name === 'dark') return new RoomEnvironment();
  const s = new Scene();
  if (name === 'neutral') { s.background = new Color(0.55, 0.55, 0.55); return s; }
  // outdoor: sky above, warm ground below, a bright sun
  const sky = new Mesh(new SphereGeometry(10, 32, 16), new ShaderMaterial({
    side: BackSide, depthWrite: false,
    vertexShader: 'varying vec3 p; void main() { p = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 p; void main() {
      vec3 top = vec3(0.35, 0.55, 0.95), horizon = vec3(0.92, 0.94, 0.97), ground = vec3(0.32, 0.27, 0.22);
      vec3 c = p.y > 0.0 ? mix(horizon, top, pow(p.y, 0.6)) : mix(horizon, ground, pow(-p.y, 0.4));
      gl_FragColor = vec4(c, 1.0); }`,
  }));
  const sun = new Mesh(new SphereGeometry(0.6, 16, 8), new MeshBasicMaterial({ color: new Color(30, 28, 24) }));
  sun.position.set(-4, 6, 3);
  s.add(sky, sun);
  return s;
}
const ENV_POWER = { studio: 0.5, dark: 0.12, neutral: 0.7, outdoor: 0.6 };

/** A soft round shadow drawn once and laid under the model. */
let blob;
function shadowTexture() {
  if (blob) return blob;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d'), r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(0,0,0,0.55)'); r.addColorStop(0.6, 'rgba(0,0,0,0.25)'); r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  return blob = new CanvasTexture(c);
}
let checker;
function checkerTexture() {
  if (checker) return checker;
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    g.fillStyle = (x + y) % 2 ? '#e8e8e8' : '#3a7bd5';
    g.fillRect(x * 64, y * 64, 64, 64);
    g.fillStyle = (x + y) % 2 ? '#3a7bd5' : '#fff';
    g.font = '18px sans-serif';
    g.fillText(String.fromCharCode(65 + x) + (8 - y), x * 64 + 6, y * 64 + 22);
  }
  checker = new CanvasTexture(c);
  checker.wrapS = checker.wrapT = RepeatWrapping;
  checker.colorSpace = SRGBColorSpace;
  return checker;
}

export function createViewer(container) {
  const { renderer, scene, camera, light, loader } = createRig();
  const ortho = new OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
  let cam = camera;
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.zoomToCursor = true;
  controls.autoRotateSpeed = 4; // a turn in 15 seconds
  container.append(renderer.domElement);

  let root = null, mixer = null, paused = false, wire = false, request = 0, frame = 0, animations = [];
  let mode = localStorage.plain === '1' ? 'clay' : 'normal'; // clay: grey instead of the model's own materials and textures
  let ball = null, floor = null;
  const look = { env: 'studio', envPower: 1, light: 1, az: -53, el: 45, warmth: 0, grid: false, shadow: false, fov: 35 };

  // Replacement materials, one per kind of object, so points stay points and colours baked into vertices stay visible.
  const made = new Map();
  const stand = (m, kind) => {
    const key = kind + (m.isPointsMaterial ? 'p' : 'm') + (m.vertexColors ? 'v' : '') + (m.side ?? 0) + (m.skinning ? 's' : '');
    if (made.has(key)) return made.get(key);
    let r;
    if (m.isPointsMaterial) r = new PointsMaterial({ color: kind === 'xray' ? 0x88aaff : 0xc8c8c8, size: m.size, sizeAttenuation: m.sizeAttenuation, vertexColors: m.vertexColors && kind !== 'xray' });
    else if (kind === 'normals') r = new MeshNormalMaterial({ side: m.side });
    else if (kind === 'uv') r = new MeshStandardMaterial({ map: checkerTexture(), roughness: 0.8, side: m.side });
    else if (kind === 'xray') r = new MeshBasicMaterial({ color: 0x88aaff, transparent: true, opacity: 0.18, depthWrite: false, side: DoubleSide, blending: AdditiveBlending });
    else r = new MeshStandardMaterial({ color: 0xc8c8c8, roughness: 0.75, metalness: 0, side: m.side, vertexColors: m.vertexColors });
    made.set(key, r);
    return r;
  };
  const timer = new Timer();

  // Draws only when something moves, so an idle window costs nothing.
  const wake = () => { frame ||= requestAnimationFrame(tick); };
  function tick(now) {
    frame = 0;
    if (!root) return;
    timer.update(now);
    const playing = mixer && !paused;
    if (playing) mixer.update(Math.min(timer.getDelta(), 0.1) * speed);
    const moving = controls.update(timer.getDelta());
    renderer.render(scene, cam);
    if (playing || moving || controls.autoRotate) wake();
  }
  controls.addEventListener('change', wake);
  let speed = 1;

  function fitOrtho() {
    const w = container.clientWidth || 1, h = container.clientHeight || 1;
    const dist = cam === ortho ? (ortho.userData.span ?? 2) : camera.position.distanceTo(controls.target);
    const span = cam === ortho ? dist : 2 * dist * Math.tan(camera.fov * Math.PI / 360);
    ortho.userData.span = span;
    ortho.left = -span * w / h / 2; ortho.right = span * w / h / 2; ortho.top = span / 2; ortho.bottom = -span / 2;
    ortho.near = -(ball?.radius ?? 10) * 50; ortho.far = (ball?.radius ?? 10) * 50;
    ortho.updateProjectionMatrix();
  }

  new ResizeObserver(() => {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    renderer.setPixelRatio(devicePixelRatio);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (cam === ortho) fitOrtho();
    if (root) { renderer.render(scene, cam); wake(); }
  }).observe(container);

  function frameRoot() {
    if (!root) return;
    const persp = cam === camera;
    if (!persp) useCamera(false);
    ball = frameObject(camera, root);
    controls.target.copy(ball.center);
    controls.minDistance = ball.radius / 50;
    controls.maxDistance = ball.radius * 30;
    controls.update();
    if (!persp) useCamera(true);
    wake();
  }
  function clear() {
    request++;
    if (!root) return;
    mixer?.stopAllAction();
    applyMaterials('normal'); // the model's own materials go back so that they get freed
    scene.remove(root);
    dispose(root);
    root = mixer = null;
    animations = [];
    renderer.clear();
  }
  function applyWireframe() {
    root?.traverse(o => { for (const m of [o.material].flat()) if (m && 'wireframe' in m) m.wireframe = wire; });
    wake();
  }
  function applyMaterials(m = mode) {
    root?.traverse(o => {
      if (!o.material) return;
      if (o.userData.own) { o.material = o.userData.own; delete o.userData.own; }
      if (m === 'normal') return;
      o.userData.own = o.material;
      o.material = Array.isArray(o.material) ? o.material.map(x => stand(x, m)) : stand(o.material, m);
    });
  }

  // ---- surroundings, light, floor ----
  function applyLook() {
    const pmrem = new PMREMGenerator(renderer);
    scene.environment?.dispose();
    const env = envScene(look.env);
    scene.environment = pmrem.fromScene(env, 0.04).texture;
    pmrem.dispose();
    env.traverse?.(o => { o.geometry?.dispose(); o.material?.dispose?.(); });
    scene.environmentIntensity = ENV_POWER[look.env] * look.envPower;
    const az = look.az * Math.PI / 180, el = look.el * Math.PI / 180;
    light.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    light.intensity = 1.6 * look.light;
    const w = look.warmth; // -1 cold … 1 warm
    light.color.setRGB(1, 1, 1).lerp(w > 0 ? new Color(1, 0.8, 0.6) : new Color(0.75, 0.85, 1), Math.abs(w));
    camera.fov = look.fov;
    camera.updateProjectionMatrix();
    placeFloor();
    wake();
  }
  function placeFloor() {
    if (floor) { scene.remove(floor); floor.traverse(o => { o.geometry?.dispose(); if (o.material !== undefined && o.material.map !== blob) o.material?.dispose?.(); }); floor = null; }
    if (!root || (!look.grid && !look.shadow)) return;
    root.updateMatrixWorld(true);
    const box = new Box3().setFromObject(root, true), size = box.getSize(new Vector3()), c = box.getCenter(new Vector3());
    const r = Math.max(size.x, size.z, 1e-6);
    floor = new Group();
    floor.position.set(c.x, box.min.y - r * 0.001, c.z);
    if (look.shadow) {
      const s = new Mesh(new PlaneGeometry(r * 1.6, r * 1.6), new MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false }));
      s.rotation.x = -Math.PI / 2;
      floor.add(s);
    }
    if (look.grid) {
      const step = Math.pow(10, Math.floor(Math.log10(r / 2)));
      const n = Math.ceil(r * 3 / step / 2) * 2;
      const g = new GridHelper(n * step, n, 0x8a8d96, 0x4a4d55);
      g.material.transparent = true; g.material.opacity = 0.55;
      floor.add(g);
    }
    scene.add(floor);
  }

  // ---- camera ----
  function useCamera(flat) {
    const from = cam, to = flat ? ortho : camera;
    if (from === to) return;
    if (flat) { fitOrtho(); ortho.position.copy(camera.position); ortho.quaternion.copy(camera.quaternion); ortho.zoom = 1; ortho.updateProjectionMatrix(); }
    else {
      const span = (ortho.userData.span ?? 2) / ortho.zoom;
      const dir = new Vector3().subVectors(ortho.position, controls.target).normalize();
      camera.position.copy(controls.target).addScaledVector(dir, span / 2 / Math.tan(camera.fov * Math.PI / 360));
      camera.quaternion.copy(ortho.quaternion);
    }
    to.add(light, light.target);
    scene.add(to);
    scene.remove(from);
    cam = to;
    controls.object = to;
    controls.update();
    wake();
  }
  function view(which) {
    if (!root) return;
    const dir = { front: [0, 0, 1], back: [0, 0, -1], side: [1, 0, 0], left: [-1, 0, 0], top: [0, 1, 0], bottom: [0, -1, 0] }[which];
    const d = cam.position.distanceTo(controls.target);
    cam.position.copy(controls.target).addScaledVector(new Vector3(...dir), d);
    cam.up.set(0, 1, 0);
    if (which === 'top' || which === 'bottom') cam.position.z += d * 1e-4; // straight down confuses the orbit
    cam.lookAt(controls.target);
    controls.update();
    wake();
  }

  // ---- light by mouse: Shift + drag ----
  let lightDrag = null;
  container.addEventListener('pointerdown', e => {
    if (!e.shiftKey || !moveLight || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    lightDrag = { x: e.clientX, y: e.clientY, az: look.az, el: look.el };
    container.setPointerCapture(e.pointerId);
  }, true);
  container.addEventListener('pointermove', e => {
    if (!lightDrag) return;
    e.stopPropagation();
    look.az = lightDrag.az - (e.clientX - lightDrag.x) * 0.4;
    look.el = Math.max(-85, Math.min(85, lightDrag.el + (e.clientY - lightDrag.y) * 0.4));
    applyLook();
    onLook?.(look);
  }, true);
  container.addEventListener('pointerup', e => { if (lightDrag) { lightDrag = null; e.stopPropagation(); } }, true);
  let moveLight = false, onLook = null;

  function info() {
    let triangles = 0, vertices = 0, meshes = 0;
    const materials = new Set(), textures = new Map();
    root?.traverse(o => {
      if (!o.isMesh && !o.isPoints) return;
      meshes++;
      const g = o.geometry, count = o.count ?? 1;
      vertices += g.attributes.position.count * count;
      if (o.isMesh) triangles += (g.index ?? g.attributes.position).count / 3 * count;
      for (const m of [o.userData.own ?? o.material].flat()) {
        if (!m) continue;
        materials.add(m);
        for (const t of Object.values(m)) if (t?.isTexture && t.image) textures.set(t.uuid, { name: t.name || m.name || '', w: t.image.width ?? 0, h: t.image.height ?? 0 });
      }
    });
    const size = root ? new Box3().setFromObject(root, true).getSize(new Vector3()) : new Vector3();
    return { triangles: Math.round(triangles), vertices, meshes, materials: materials.size, textures: [...textures.values()], animations: animations.length, size: size.toArray() };
  }

  /** The current view as a PNG, `scale` times the window, on a background or transparent. */
  async function snapshot(scale = 1, background = null) {
    const w = Math.round(container.clientWidth * scale), h = Math.round(container.clientHeight * scale);
    const max = renderer.capabilities.maxTextureSize;
    const k = Math.min(1, max / Math.max(w, h));
    const out = document.createElement('canvas');
    out.width = Math.round(w * k); out.height = Math.round(h * k);
    const g = out.getContext('2d');
    if (background) { g.fillStyle = background; g.fillRect(0, 0, out.width, out.height); }
    renderer.setPixelRatio(1);
    renderer.setSize(out.width, out.height, false);
    renderer.render(scene, cam);
    g.drawImage(renderer.domElement, 0, 0); // same task as render, so the buffer is intact
    renderer.setPixelRatio(devicePixelRatio);
    renderer.setSize(container.clientWidth, container.clientHeight, false);
    renderer.render(scene, cam);
    return new Promise(r => out.toBlob(r, 'image/png'));
  }

  async function exportAs(format) {
    if (!root) throw new Error(t('нет модели'));
    const was = mode;
    applyMaterials('normal');
    try {
      if (format === 'glb' || format === 'gltf') {
        const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
        const data = await new GLTFExporter().parseAsync(root, { binary: format === 'glb', animations, onlyVisible: true });
        return new Blob([format === 'glb' ? data : JSON.stringify(data)], { type: format === 'glb' ? 'model/gltf-binary' : 'model/gltf+json' });
      }
      if (format === 'obj') {
        const { OBJExporter } = await import('three/addons/exporters/OBJExporter.js');
        return new Blob([new OBJExporter().parse(root)], { type: 'text/plain' });
      }
      if (format === 'stl') {
        const { STLExporter } = await import('three/addons/exporters/STLExporter.js');
        return new Blob([new STLExporter().parse(root, { binary: true })], { type: 'model/stl' });
      }
      throw new Error(t('формат {0}', format));
    } finally { applyMaterials(was); applyWireframe(); }
  }

  return {
    clear,
    frame: frameRoot,
    async load(url) {
      clear();
      const my = request;
      const gltf = await loadModel(loader, url);
      if (my !== request) { dispose(gltf.scene); return ''; }
      root = gltf.scene;
      scene.add(root);
      paused = false;
      animations = gltf.animations;
      if (gltf.animations.length) {
        mixer = new AnimationMixer(root);
        mixer.clipAction(gltf.animations[0]).play();
        mixer.update(0);
      }
      camera.aspect = container.clientWidth / container.clientHeight || 1;
      frameRoot();
      applyMaterials();
      applyWireframe();
      placeFloor();
      const { triangles } = info();
      return t('{0} треуг.', triangles.toLocaleString(lang())) + (gltf.animations.length ? '  ·  ' + t('анимаций: {0}', gltf.animations.length) : '');
    },
    togglePause() { paused = !paused; wake(); },
    toggleSpin() { controls.autoRotate = !controls.autoRotate; wake(); },
    toggleWireframe() { wire = !wire; applyWireframe(); },
    get textures() { return mode !== 'clay'; },
    setTextures(on) {
      mode = on ? 'normal' : 'clay';
      localStorage.plain = on ? '0' : '1';
      applyMaterials();
      applyWireframe();
    },
    // for the edit panel
    get look() { return { ...look }; },
    setLook(changes) { Object.assign(look, changes); applyLook(); },
    resetLook() { Object.assign(look, { env: 'studio', envPower: 1, light: 1, az: -53, el: 45, warmth: 0, grid: false, shadow: false, fov: 35 }); useCamera(false); applyLook(); },
    get mode() { return mode; },
    setMode(m) { mode = m; if (m === 'normal' || m === 'clay') localStorage.plain = m === 'clay' ? '1' : '0'; applyMaterials(); applyWireframe(); },
    get flat() { return cam === ortho; },
    setFlat(on) { useCamera(on); },
    view,
    lightByMouse(on, changed) { moveLight = on; onLook = changed; },
    info,
    snapshot,
    exportAs,
  };
}

let thumbs;
export async function renderThumb(url) {
  thumbs ??= createRig();
  const { renderer, scene, camera, loader } = thumbs;
  renderer.setSize(320, 320, false);
  const { scene: root } = await loadModel(loader, url);
  scene.add(root);
  try {
    frameObject(camera, root);
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/webp', 0.85); // same task as render, so the buffer is intact
  } finally {
    scene.remove(root);
    dispose(root);
  }
}
