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
const targetEntries = [];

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

/**
 * Load targets either from IndexedDB (saved via /editor) or default ./assets/targets.json
 */
async function loadAppTargets() {
  const customTargets = await getAllCustomTargets();
  if (customTargets.length > 0) {
    const compiledMind = await getCompiledMind();
    const targets = customTargets.map((item) => ({
      id: item.id,
      type: item.type || 'video',
      aspect: item.targetAspect || 16 / 9,
      targetUrl: item.targetBlob ? URL.createObjectURL(item.targetBlob) : null,
      resultUrl: item.resultBlob ? URL.createObjectURL(item.resultBlob) : null,
      resultFileName: item.resultFileName || '',
      modelScale: item.modelScale ?? 1,
      modelRotX: item.modelRotX ?? 90,
      modelRotY: item.modelRotY ?? 0,
      modelRotZ: item.modelRotZ ?? 0,
      autoRotate: item.autoRotate ?? true,
    }));

    if (compiledMind) {
      const mindBlob = new Blob([compiledMind], { type: 'application/octet-stream' });
      return {
        targets,
        targetSrc: URL.createObjectURL(mindBlob),
      };
    }

    // Fallback compile if compiledMind missing
    const targetSrc = await compileRuntimeTargets(targets);
    return { targets, targetSrc };
  }

  // Default static targets from assets/targets.json
  const res = await fetch('./assets/targets.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('Gagal memuat assets/targets.json');
  const list = await res.json();

  const targets = list.map((d) => ({
    id: d.id,
    type: d.type || 'video',
    aspect: d.aspect || null,
    targetUrl: d.image,
    resultUrl: d.video || d.result,
    resultFileName: d.video || d.result || '',
    modelScale: d.modelScale ?? 1,
    modelRotX: d.modelRotX ?? 90,
    modelRotY: d.modelRotY ?? 0,
    modelRotZ: d.modelRotZ ?? 0,
    autoRotate: d.autoRotate ?? true,
  }));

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
    } catch (_) {
      // Fallback
    }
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

async function attachTargetContent(anchor, target, wasm) {
  const planeAspect = target.aspect || 16 / 9;
  const planeHeight = 1 / planeAspect;

  if (target.type === '3d') {
    const { group, mixer } = await load3DModel(target.resultUrl, target.resultFileName, {
      scale: target.modelScale,
      rotX: target.modelRotX,
      rotY: target.modelRotY,
      rotZ: target.modelRotZ,
    });
    group.visible = false;
    anchor.group.add(group);

    const entry = {
      type: '3d',
      group,
      mixer,
      autoRotate: target.autoRotate,
      visible: false,
    };
    targetEntries.push(entry);

    anchor.onTargetFound = () => {
      entry.visible = true;
      group.visible = true;
    };
    anchor.onTargetLost = () => {
      entry.visible = false;
      group.visible = false;
    };
    return;
  }

  if (target.type === 'image') {
    const norm = await loadAndNormalizeImage(target.resultUrl, 2048);
    const texture = new THREE.Texture(norm.image);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;

    const [rx, ry, ox, oy] = wasm.computeUvCrop(norm.width, norm.height, planeAspect);
    texture.repeat.set(rx, ry);
    texture.offset.set(ox, oy);

    const geometry = new THREE.PlaneGeometry(1, planeHeight);
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      toneMapped: false,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
    });
    anchor.group.add(new THREE.Mesh(geometry, material));

    const entry = { type: 'image', material, visible: false };
    targetEntries.push(entry);

    anchor.onTargetFound = () => {
      entry.visible = true;
    };
    anchor.onTargetLost = () => {
      entry.visible = false;
    };
    return;
  }

  // Default: 'video' (supports all browser-playable video formats)
  const videoEl = createVideoElement(target.resultUrl);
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

  const geometry = new THREE.PlaneGeometry(1, planeHeight);
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    toneMapped: false,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
  });

  anchor.group.add(new THREE.Mesh(geometry, material));

  const entry = {
    type: 'video',
    videoEl,
    texture,
    material,
    visible: false,
  };
  targetEntries.push(entry);

  anchor.onTargetFound = () => {
    entry.visible = true;
    videoEl.play().catch((err) => {
      console.warn('Autoplay video tertahan:', err);
    });
  };

  anchor.onTargetLost = () => {
    entry.visible = false;
    videoEl.pause();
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

    // Lighting for 3D models
    scene.add(new THREE.AmbientLight(0xffffff, 1.1));
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.4);
    dirLight.position.set(1.5, 3, 2.5);
    scene.add(dirLight);

    await Promise.all(
      targets.map((target, index) => {
        const anchor = mindarThree.addAnchor(index);
        return attachTargetContent(anchor, target, wasm);
      })
    );

    await mindarThree.start();
    isStarted = true;

    let lastTime = performance.now();
    renderer.setAnimationLoop(() => {
      const now = performance.now();
      const dt = (now - lastTime) * 0.001;
      lastTime = now;

      for (const entry of targetEntries) {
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

// Mute / Unmute all AR videos
btnMute.addEventListener('click', () => {
  isMuted = !isMuted;
  btnMute.textContent = isMuted ? '🔇' : '🔊';
  for (const entry of targetEntries) {
    if (entry.videoEl) {
      entry.videoEl.muted = isMuted;
    }
  }
});

// Flip Camera (Front / Rear)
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
