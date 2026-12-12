import * as THREE from 'three';
import { MindARThree } from 'mindar-image-three';

const container = document.getElementById('ar-container');
const videoPool = document.getElementById('video-pool');
const statusPill = document.getElementById('status-pill');
const statusLabel = document.getElementById('status-label');
const btnMute = document.getElementById('btn-mute');
const btnFlip = document.getElementById('btn-flip');
const permissionOverlay = document.getElementById('permission-overlay');
const btnEnableCam = document.getElementById('btn-enable-cam');

let mindarThree = null;
let isStarted = false;
let isMuted = true;
const activeTargets = new Set();
const targetEntries = [];

/**
 * Load target definitions from ./assets/targets.json
 */
async function loadTargetsConfig() {
  const res = await fetch('./assets/targets.json', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('Gagal memuat assets/targets.json');
  }
  const list = await res.json();
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('assets/targets.json kosong');
  }
  return list;
}

/**
 * Load an HTMLImageElement and resolve with its natural dimensions
 */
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
 * Compile all target images into a single MindAR target buffer
 */
async function compileTargets(images) {
  statusLabel.textContent = `Memproses ${images.length} target foto...`;
  const { Compiler } = await import(
    'https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image.prod.js'
  );
  const compiler = new Compiler();

  await compiler.compileImageTargets(images, (progress) => {
    statusLabel.textContent = `Memproses target foto... ${Math.round(progress)}%`;
  });

  const exportedBuffer = await compiler.exportData();
  const blob = new Blob([exportedBuffer], { type: 'application/octet-stream' });
  return URL.createObjectURL(blob);
}

/**
 * Crop VideoTexture UVs (object-fit: cover) so the video never stretches
 * even if the video's aspect ratio differs from the target photo.
 */
function fitVideoTextureToPlane(texture, videoEl, planeAspect) {
  if (!videoEl.videoWidth || !videoEl.videoHeight) return;
  const videoAspect = videoEl.videoWidth / videoEl.videoHeight;

  if (Math.abs(videoAspect - planeAspect) < 0.01) {
    texture.repeat.set(1, 1);
    texture.offset.set(0, 0);
    return;
  }

  if (videoAspect > planeAspect) {
    // Video is wider than photo: crop left/right
    const scaleX = planeAspect / videoAspect;
    texture.repeat.set(scaleX, 1);
    texture.offset.set((1 - scaleX) / 2, 0);
  } else {
    // Video is taller than photo: crop top/bottom
    const scaleY = videoAspect / planeAspect;
    texture.repeat.set(1, scaleY);
    texture.offset.set(0, (1 - scaleY) / 2);
  }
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

function updateStatusUI() {
  if (activeTargets.size > 0) {
    statusPill.classList.add('tracking');
    statusLabel.textContent =
      activeTargets.size === 1
        ? 'Foto Terdeteksi • Memutar Video AR'
        : `${activeTargets.size} Foto Terdeteksi • Memutar Video AR`;
  } else {
    statusPill.classList.remove('tracking');
    statusLabel.textContent = 'Arahkan kamera ke foto arsitektur';
  }
}

async function startAR() {
  try {
    permissionOverlay.classList.add('hidden');
    statusLabel.textContent = 'Mengaktifkan kamera AR...';

    const targets = await loadTargetsConfig();
    const images = await Promise.all(targets.map((t) => loadImage(t.image)));
    const targetSrc = await compileTargets(images);

    // maxTrack >= 2 allows tracking multiple photos simultaneously in frame.
    // Tuned One-Euro Filter (filterMinCF / filterBeta) + missTolerance reduces
    // hand-shake wobble and stretching on mobile cameras.
    mindarThree = new MindARThree({
      container,
      imageTargetSrc: targetSrc,
      maxTrack: Math.max(2, targets.length),
      uiLoading: 'no',
      uiScanning: 'no',
      uiError: 'no',
      filterMinCF: 0.00005,
      filterBeta: 0.0006,
      missTolerance: 12,
      warmupTolerance: 4,
    });

    const { renderer, scene, camera } = mindarThree;

    targets.forEach((target, index) => {
      const img = images[index];
      const planeAspect = img.naturalWidth / img.naturalHeight;
      const planeHeight = img.naturalHeight / img.naturalWidth;

      const videoEl = createVideoElement(target.video);
      const texture = new THREE.VideoTexture(videoEl);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;

      videoEl.addEventListener('loadedmetadata', () => {
        fitVideoTextureToPlane(texture, videoEl, planeAspect);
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
        index,
        videoEl,
        texture,
        material,
        visible: false,
      };
      targetEntries.push(entry);

      anchor.onTargetFound = () => {
        entry.visible = true;
        activeTargets.add(index);
        updateStatusUI();
        videoEl.play().catch((err) => {
          console.warn(`Autoplay video target #${index} tertahan:`, err);
        });
      };

      anchor.onTargetLost = () => {
        entry.visible = false;
        activeTargets.delete(index);
        updateStatusUI();
        videoEl.pause();
      };
    });

    await mindarThree.start();
    isStarted = true;
    updateStatusUI();

    renderer.setAnimationLoop(() => {
      for (const entry of targetEntries) {
        // Smooth opacity fade-in to prevent harsh flicker on hand shake
        const targetOpacity = entry.visible ? 1 : 0;
        entry.material.opacity += (targetOpacity - entry.material.opacity) * 0.22;

        if (entry.visible && entry.videoEl.readyState >= entry.videoEl.HAVE_CURRENT_DATA) {
          entry.texture.needsUpdate = true;
        }
      }
      renderer.render(scene, camera);
    });
  } catch (err) {
    console.error('Gagal memulai WebAR:', err);
    statusLabel.textContent = 'Kamera perlu izin pengguna';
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

// Start immediately on load for full-camera experience
startAR();
