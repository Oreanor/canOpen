import {
  AnimationMixer, Box3, DirectionalLight, Group, LoadingManager, Mesh, MeshStandardMaterial, NeutralToneMapping, PerspectiveCamera, PMREMGenerator,
  Points, PointsMaterial, Scene, Sphere, Timer, Vector3, WebGLRenderer,
} from 'three';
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
  return { renderer, scene, camera, loader };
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

export function createViewer(container) {
  const { renderer, scene, camera, loader } = createRig();
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.zoomToCursor = true;
  controls.autoRotateSpeed = 4; // a turn in 15 seconds
  container.append(renderer.domElement);

  let root = null, mixer = null, paused = false, wire = false, request = 0, frame = 0;
  const timer = new Timer();

  // Draws only when something moves, so an idle window costs nothing.
  const wake = () => { frame ||= requestAnimationFrame(tick); };
  function tick(now) {
    frame = 0;
    if (!root) return;
    timer.update(now);
    const playing = mixer && !paused;
    if (playing) mixer.update(Math.min(timer.getDelta(), 0.1));
    const moving = controls.update(timer.getDelta());
    renderer.render(scene, camera);
    if (playing || moving || controls.autoRotate) wake();
  }
  controls.addEventListener('change', wake);

  new ResizeObserver(() => {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    renderer.setPixelRatio(devicePixelRatio);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (root) { renderer.render(scene, camera); wake(); }
  }).observe(container);

  function frameRoot() {
    if (!root) return;
    const ball = frameObject(camera, root);
    controls.target.copy(ball.center);
    controls.minDistance = ball.radius / 50;
    controls.maxDistance = ball.radius * 30;
    controls.update();
    wake();
  }
  function clear() {
    request++;
    if (!root) return;
    mixer?.stopAllAction();
    scene.remove(root);
    dispose(root);
    root = mixer = null;
    renderer.clear();
  }
  function applyWireframe() {
    root?.traverse(o => { for (const m of [o.material].flat()) if (m) m.wireframe = wire; });
    wake();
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
      if (gltf.animations.length) {
        mixer = new AnimationMixer(root);
        mixer.clipAction(gltf.animations[0]).play();
        mixer.update(0);
      }
      camera.aspect = container.clientWidth / container.clientHeight || 1;
      frameRoot();
      applyWireframe();
      let triangles = 0;
      root.traverse(o => {
        if (o.isMesh) triangles += (o.geometry.index ?? o.geometry.attributes.position).count / 3 * (o.count ?? 1);
      });
      return `${Math.round(triangles).toLocaleString('ru')} треуг.` + (gltf.animations.length ? `  ·  анимаций: ${gltf.animations.length}` : '');
    },
    togglePause() { paused = !paused; wake(); },
    toggleSpin() { controls.autoRotate = !controls.autoRotate; wake(); },
    toggleWireframe() { wire = !wire; applyWireframe(); },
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
