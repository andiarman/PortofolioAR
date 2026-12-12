import * as THREE from 'three';
import { MindARThree } from 'mindar-image-three';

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

async function loadTargetsConfig() {
  const res = await fetch('./assets/targets.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('Gagal memuat assets/targets.json');
  const list = await res.json();
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('assets/targets.json kosong');
  }
  return list;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Gagal memuat gambar target: ${src}`));
    img.src = src;
  });
}

/**
 * Use pre-compiled ./assets/targets.mind for instant camera startup when available
 * (for single-target or precompiled multi-target). Otherwise compile targets.json.
 */
async function resolveTargetSource(targets) {
  if (targets.length === 1) {
    try {
      const head = await fetch('./assets/targets.mind', { method: 'HEAD' });
      if (head.ok) {
        return {
          targetSrc: './assets/targets.mind',
          aspects: [targets[0].aspect || (await getAspectFromImage(targets[0].image))],
        };
      }
    } catch (_) {
      // Fall back to runtime compile
    }
  }

  const images = await Promise.all(targets.map((t) => loadImage(t.image)));
  const aspects = images.map((img) => img.naturalWidth / img.naturalHeight);
  const { Compiler } = await import(
    'https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image.prod.js'
  );
  const compiler = new Compiler();
  await compiler.compileImageTargets(images, () => {});
  const exportedBuffer = await compiler.exportData();
  const blob = new Blob([exportedBuffer], { type: 'application/octet-stream' });
  return { targetSrc: URL.createObjectURL(blob), aspects };
}

async function getAspectFromImage(src) {
  const img = await loadImage(src);
  return img.naturalWidth / img.naturalHeight;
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

async function startAR() {
  try {
    permissionOverlay.classList.add('hidden');

    // Load Rust WASM core and target config in parallel for fast startup
    const [wasm, targets] = await Promise.all([loadRustWasm(), loadTargetsConfig()]);
    const { targetSrc, aspects } = await resolveTargetSource(targets);

    // Fast detection tuning:
    // warmupTolerance: 1 -> locks onto photo on the 1st matched frame
    // missTolerance: 8 -> holds steady during brief mobile hand shake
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

    targets.forEach((target, index) => {
      const planeAspect = aspects[index] || 16 / 9;
      const planeHeight = 1 / planeAspect;

      const videoEl = createVideoElement(target.video);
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

      const plane = new THREE.Mesh(geometry, material);
      const anchor = mindarThree.addAnchor(index);
      anchor.group.add(plane);

      const entry = {
        videoEl,
        texture,
        material,
        visible: false,
      };
      targetEntries.push(entry);

      anchor.onTargetFound = () => {
        entry.visible = true;
        videoEl.play().catch((err) => {
          console.warn(`Autoplay video target #${index} tertahan:`, err);
        });
      };

      anchor.onTargetLost = () => {
        entry.visible = false;
        videoEl.pause();
      };
    });

    await mindarThree.start();
    isStarted = true;

    let lastTime = performance.now();
    renderer.setAnimationLoop(() => {
      const now = performance.now();
      const dt = (now - lastTime) * 0.001;
      lastTime = now;

      for (const entry of targetEntries) {
        entry.material.opacity = wasm.smoothOpacity(
          entry.material.opacity,
          entry.visible,
          dt
        );
        if (entry.visible && entry.videoEl.readyState >= entry.videoEl.HAVE_CURRENT_DATA) {
          entry.texture.needsUpdate = true;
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
    entry.videoEl.muted = isMuted;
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

// Manual enable button if browser blocks auto-start
btnEnableCam.addEventListener('click', () => {
  startAR();
});

startAR();
