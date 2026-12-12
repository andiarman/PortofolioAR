import * as THREE from 'three';
import { MindARThree } from 'mindar-image-three';

const container = document.getElementById('ar-container');
const arVideo = document.getElementById('ar-video');
const statusPill = document.getElementById('status-pill');
const statusLabel = document.getElementById('status-label');
const btnMute = document.getElementById('btn-mute');
const btnFlip = document.getElementById('btn-flip');
const permissionOverlay = document.getElementById('permission-overlay');
const btnEnableCam = document.getElementById('btn-enable-cam');

let mindarThree = null;
let isStarted = false;
let currentFacing = 'environment'; // 'environment' (belakang) | 'user' (depan)

/**
 * Resolve imageTargetSrc:
 * Uses pre-compiled ./assets/targets.mind if available;
 * otherwise compiles ./assets/target.jpg in-browser into a Blob URL.
 */
async function getTargetSrc() {
  try {
    const res = await fetch('./assets/targets.mind', { method: 'HEAD' });
    if (res.ok) {
      return './assets/targets.mind';
    }
  } catch (_) {
    // Fallback to runtime compilation
  }

  statusLabel.textContent = 'Memproses target foto arsitektur...';
  const { Compiler } = await import('https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image.prod.js');
  const compiler = new Compiler();

  const img = await new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = './assets/target.jpg';
  });

  await compiler.compileImageTargets([img], (progress) => {
    statusLabel.textContent = `Memproses target foto... ${Math.round(progress)}%`;
  });

  const exportedBuffer = await compiler.exportData();
  const blob = new Blob([exportedBuffer], { type: 'application/octet-stream' });
  return URL.createObjectURL(blob);
}

function getTargetAspectHeight() {
  // target.jpg is 1024x571 -> aspect height relative to width=1
  return 571 / 1024;
}

async function startAR() {
  try {
    permissionOverlay.classList.add('hidden');
    statusLabel.textContent = 'Mengaktifkan kamera AR...';

    const targetSrc = await getTargetSrc();

    mindarThree = new MindARThree({
      container,
      imageTargetSrc: targetSrc,
      uiLoading: 'no',
      uiScanning: 'no',
      uiError: 'no',
      filterMinCF: 0.0001,
      filterBeta: 0.001,
      missTolerance: 5,
      warmupTolerance: 3,
    });

    const { renderer, scene, camera } = mindarThree;

    // Video texture mapped onto a plane matching the exact photo area
    const videoTexture = new THREE.VideoTexture(arVideo);
    videoTexture.colorSpace = THREE.SRGBColorSpace;
    videoTexture.minFilter = THREE.LinearFilter;
    videoTexture.magFilter = THREE.LinearFilter;

    const planeGeometry = new THREE.PlaneGeometry(1, getTargetAspectHeight());
    const planeMaterial = new THREE.MeshBasicMaterial({
      map: videoTexture,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    const videoPlane = new THREE.Mesh(planeGeometry, planeMaterial);

    // Anchor 0 = architectural photo (target.jpg)
    const anchor = mindarThree.addAnchor(0);
    anchor.group.add(videoPlane);

    anchor.onTargetFound = () => {
      statusPill.classList.add('tracking');
      statusLabel.textContent = 'Foto Terdeteksi • Memutar Video AR';
      arVideo.play().catch((err) => {
        console.warn('Autoplay video tertahan:', err);
      });
    };

    anchor.onTargetLost = () => {
      statusPill.classList.remove('tracking');
      statusLabel.textContent = 'Arahkan kamera ke foto arsitektur';
      arVideo.pause();
    };

    await mindarThree.start();
    isStarted = true;
    statusLabel.textContent = 'Arahkan kamera ke foto arsitektur';

    renderer.setAnimationLoop(() => {
      if (arVideo.readyState >= arVideo.HAVE_CURRENT_DATA) {
        videoTexture.needsUpdate = true;
      }
      renderer.render(scene, camera);
    });
  } catch (err) {
    console.error('Gagal memulai WebAR:', err);
    statusLabel.textContent = 'Kamera perlu izin pengguna';
    permissionOverlay.classList.remove('hidden');
  }
}

// Mute / Unmute AR Video
btnMute.addEventListener('click', () => {
  arVideo.muted = !arVideo.muted;
  btnMute.textContent = arVideo.muted ? '🔇' : '🔊';
});

// Flip Camera (Front / Rear)
btnFlip.addEventListener('click', async () => {
  if (!mindarThree || !isStarted) return;
  try {
    mindarThree.switchCamera();
    currentFacing = currentFacing === 'environment' ? 'user' : 'environment';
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
