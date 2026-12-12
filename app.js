import * as THREE from 'three';
import { MindARThree } from 'mindar-image-three';
import { getAllCustomTargets, getCompiledMind } from './shared/db.js';
import { loadAndNormalizeImage, load3DModel } from './shared/loaders.js';

const container = document.getElementById('ar-container');
const videoPool = document.getElementById('video-pool');
const btnMute = document.getElementById('btn-mute');
const btnFlip = document.getElementById('btn-flip');
const permissionOverlay = document.getElementById('permission-overlay');
const btnEnableCam = document.getElementById('btn-enable-cam');

let mindarThree = null;
let isStarted = false;
let isMuted = true;
const allOverlayEntries = [];

/**
 * Load compiled Rust WebAssembly core (pkg/ar_core.wasm)
 */
async function loadRustWasm() {
  const response = await fetch('./pkg/ar_core.wasm');
  let instance;
  if (WebAssembly.instantiateStreaming) {
    try {
      const result = await WebAssembly.instantiateStreaming(response, {});
      instance = result.instance;
    } catch (_) {
      const bytes = await (await fetch('./pkg/ar_core.wasm')).arrayBuffer();
      const result = await WebAssembly.instantiate(bytes, {});
      instance = result.instance;
    }
  } else {
    const bytes = await response.arrayBuffer();
    const result = await WebAssembly.instantiate(bytes, {});
    instance = result.instance;
  }

  const exports = instance.exports;
  return {
    computeUvCrop(videoW, videoH, planeAspect) {
      exports.compute_uv_crop(videoW, videoH, planeAspect);
      const ptr = exports.get_uv_out_ptr();
      return new Float32Array(exports.memory.buffer, ptr, 4);
    },
    smoothOpacity(current, visible, dt) {
      return exports.smooth_opacity(current, visible ? 1 : 0, dt);
    },
  };
}

function normalizeTargetRecord(item) {
  if (Array.isArray(item.overlays)) {
    return {
      id: item.id,
      aspect: item.targetAspect || 16 / 9,
      targetUrl: item.targetBlob ? URL.createObjectURL(item.targetBlob) : item.image,
      overlays: item.overlays.map((ov) => ({
        type: ov.type || 'video',
        resultUrl: ov.resultBlob ? URL.createObjectURL(ov.resultBlob) : ov.resultUrl,
        resultFileName: ov.resultFileName || '',
        posX: ov.posX ?? 0,
        posY: ov.posY ?? 0,
        posZ: ov.posZ ?? (ov.type === '3d' ? 0.25 : 0.02),
        scale: ov.scale ?? 1,
        rotX: ov.rotX ?? (ov.type === '3d' ? 90 : 0),
        rotY: ov.rotY ?? 0,
        rotZ: ov.rotZ ?? 0,
        autoRotate: ov.autoRotate ?? true,
      })),
    };
  }

  // Legacy single-item record
  return {
    id: item.id,
    aspect: item.targetAspect || item.aspect || null,
    targetUrl: item.targetBlob ? URL.createObjectURL(item.targetBlob) : item.image,
    overlays: [
      {
        type: item.type || 'video',
        resultUrl: item.resultBlob
          ? URL.createObjectURL(item.resultBlob)
          : item.video || item.result,
        resultFileName: item.resultFileName || item.video || item.result || '',
        posX: 0,
        posY: 0,
        posZ: item.type === '3d' ? 0.25 : 0.02,
        scale: item.modelScale ?? 1,
        rotX: item.modelRotX ?? (item.type === '3d' ? 90 : 0),
        rotY: item.modelRotY ?? 0,
        rotZ: item.modelRotZ ?? 0,
        autoRotate: item.autoRotate ?? true,
      },
    ],
  };
}

/**
 * Load targets either from IndexedDB (saved via /editor) or default ./assets/targets.json
 */
async function loadAppTargets() {
  const customTargets = await getAllCustomTargets();
  if (customTargets.length > 0) {
    const compiledMind = await getCompiledMind();
    const targets = customTargets.map(normalizeTargetRecord);

    if (compiledMind) {
      const mindBlob = new Blob([compiledMind], { type: 'application/octet-stream' });
      return {
        targets,
        targetSrc: URL.createObjectURL(mindBlob),
      };
    }

    const targetSrc = await compileRuntimeTargets(targets);
    return { targets, targetSrc };
  }

  const res = await fetch('./assets/targets.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('Gagal memuat assets/targets.json');
  const list = await res.json();
  const targets = list.map(normalizeTargetRecord);

  if (targets.length === 1) {
    try {
      const head = await fetch('./assets/targets.mind', { method: 'HEAD' });
      if (head.ok) {
        if (!targets[0].aspect) {
          const norm = await loadAndNormalizeImage(targets[0].targetUrl);
          targets[0].aspect = norm.aspect;
        }
        return { targets, targetSrc: './assets/targets.mind' };
      }
    } catch (_) {}
  }

  const targetSrc = await compileRuntimeTargets(targets);
  return { targets, targetSrc };
}

async function compileRuntimeTargets(targets) {
  const normalized = await Promise.all(targets.map((t) => loadAndNormalizeImage(t.targetUrl)));
  normalized.forEach((n, i) => {
    targets[i].aspect = n.aspect;
  });
  const { Compiler } = await import(
    'https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image.prod.js'
  );
  const compiler = new Compiler();
  await compiler.compileImageTargets(
    normalized.map((n) => n.image),
    () => {}
  );
  const exportedBuffer = await compiler.exportData();
  const blob = new Blob([exportedBuffer], { type: 'application/octet-stream' });
  return URL.createObjectURL(blob);
}

function createVideoElement(src) {
  const video = document.createElement('video');
  video.src = src;
  video.loop = true;
  video.muted = isMuted;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  videoPool.appendChild(video);
  return video;
}

async function createOverlayEntry(anchor, ov, baseAspect, wasm) {
  if (ov.type === '3d') {
    const { group, mixer } = await load3DModel(ov.resultUrl, ov.resultFileName, {
      scale: ov.scale,
      posX: ov.posX,
      posY: ov.posY,
      posZ: ov.posZ,
      rotX: ov.rotX,
      rotY: ov.rotY,
      rotZ: ov.rotZ,
    });
    group.visible = false;
    anchor.group.add(group);

    return {
      type: '3d',
      group,
      mixer,
      autoRotate: ov.autoRotate,
      visible: false,
    };
  }

  if (ov.type === 'image') {
    const norm = await loadAndNormalizeImage(ov.resultUrl, 2048);
    const texture = new THREE.Texture(norm.image);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;

    const w = ov.scale ?? 1;
    const h = w / norm.aspect;
    const geometry = new THREE.PlaneGeometry(w, h);
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      toneMapped: false,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(ov.posX, ov.posY, ov.posZ);
    mesh.rotation.set(
      THREE.MathUtils.degToRad(ov.rotX),
      THREE.MathUtils.degToRad(ov.rotY),
      THREE.MathUtils.degToRad(ov.rotZ)
    );
    anchor.group.add(mesh);

    return { type: 'image', material, visible: false };
  }

  // Video overlay
  const planeAspect = baseAspect || 16 / 9;
  const w = ov.scale ?? 1;
  const h = w / planeAspect;
  const videoEl = createVideoElement(ov.resultUrl);
  const texture = new THREE.VideoTexture(videoEl);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;

  videoEl.addEventListener('loadedmetadata', () => {
    const [rx, ry, ox, oy] = wasm.computeUvCrop(
      videoEl.videoWidth,
      videoEl.videoHeight,
      planeAspect
    );
    texture.repeat.set(rx, ry);
    texture.offset.set(ox, oy);
  });

  const geometry = new THREE.PlaneGeometry(w, h);
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    toneMapped: false,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(ov.posX, ov.posY, ov.posZ);
  mesh.rotation.set(
    THREE.MathUtils.degToRad(ov.rotX),
    THREE.MathUtils.degToRad(ov.rotY),
    THREE.MathUtils.degToRad(ov.rotZ)
  );
  anchor.group.add(mesh);

  return {
    type: 'video',
    videoEl,
    texture,
    material,
    visible: false,
  };
}

async function attachTarget(anchor, target, wasm) {
  const entries = await Promise.all(
    target.overlays.map((ov) => createOverlayEntry(anchor, ov, target.aspect, wasm))
  );
  allOverlayEntries.push(...entries);

  anchor.onTargetFound = () => {
    for (const entry of entries) {
      entry.visible = true;
      if (entry.type === '3d') {
        entry.group.visible = true;
      } else if (entry.type === 'video') {
        entry.videoEl.play().catch((err) => {
          console.warn('Autoplay video tertahan:', err);
        });
      }
    }
  };

  anchor.onTargetLost = () => {
    for (const entry of entries) {
      entry.visible = false;
      if (entry.type === '3d') {
        entry.group.visible = false;
      } else if (entry.type === 'video') {
        entry.videoEl.pause();
      }
    }
  };
}

async function startAR() {
  try {
    permissionOverlay.classList.add('hidden');

    const [wasm, appData] = await Promise.all([loadRustWasm(), loadAppTargets()]);
    const { targets, targetSrc } = appData;

    mindarThree = new MindARThree({
      container,
      imageTargetSrc: targetSrc,
      maxTrack: Math.max(2, targets.length),
      uiLoading: 'no',
      uiScanning: 'no',
      uiError: 'no',
      filterMinCF: 0.0001,
      filterBeta: 0.0015,
      missTolerance: 8,
      warmupTolerance: 1,
    });

    const { renderer, scene, camera } = mindarThree;

    scene.add(new THREE.AmbientLight(0xffffff, 1.1));
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.4);
    dirLight.position.set(1.5, 3, 2.5);
    scene.add(dirLight);

    await Promise.all(
      targets.map((target, index) => {
        const anchor = mindarThree.addAnchor(index);
        return attachTarget(anchor, target, wasm);
      })
    );

    await mindarThree.start();
    isStarted = true;

    let lastTime = performance.now();
    renderer.setAnimationLoop(() => {
      const now = performance.now();
      const dt = (now - lastTime) * 0.001;
      lastTime = now;

      for (const entry of allOverlayEntries) {
        if (entry.type === '3d') {
          if (entry.visible) {
            if (entry.mixer) entry.mixer.update(dt);
            if (entry.autoRotate) entry.group.rotation.z += dt * 0.7;
          }
        } else {
          entry.material.opacity = wasm.smoothOpacity(
            entry.material.opacity,
            entry.visible,
            dt
          );
          if (
            entry.type === 'video' &&
            entry.visible &&
            entry.videoEl.readyState >= entry.videoEl.HAVE_CURRENT_DATA
          ) {
            entry.texture.needsUpdate = true;
          }
        }
      }
      renderer.render(scene, camera);
    });
  } catch (err) {
    console.error('Gagal memulai WebAR:', err);
    permissionOverlay.classList.remove('hidden');
  }
}

btnMute.addEventListener('click', () => {
  isMuted = !isMuted;
  btnMute.textContent = isMuted ? '🔇' : '🔊';
  for (const entry of allOverlayEntries) {
    if (entry.videoEl) {
      entry.videoEl.muted = isMuted;
    }
  }
});

btnFlip.addEventListener('click', () => {
  if (!mindarThree || !isStarted) return;
  try {
    mindarThree.switchCamera();
  } catch (err) {
    console.warn('Switch camera tidak didukung di perangkat ini:', err);
  }
});

btnEnableCam.addEventListener('click', () => {
  startAR();
});

startAR();
