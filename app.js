import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MindARThree } from 'mindar-image-three';
import {
  getAllCustomTargets,
  getCompiledMind,
  saveGalleryPhoto,
  getGalleryPhotos,
  deleteGalleryPhoto,
} from './shared/db.js?v=2';
import { loadAndNormalizeImage, load3DModel } from './shared/loaders.js?v=2';

const container = document.getElementById('ar-container');
const videoPool = document.getElementById('video-pool');
const btnWebXR = document.getElementById('btn-webxr');
const btnGallery = document.getElementById('btn-gallery');
const galleryThumbImg = document.getElementById('gallery-thumb-img');
const galleryThumbIcon = document.getElementById('gallery-thumb-icon');
const btnCapture = document.getElementById('btn-capture');
const btnMute = document.getElementById('btn-mute');
const btnFlip = document.getElementById('btn-flip');
const shutterFlash = document.getElementById('shutter-flash');
const saveToast = document.getElementById('save-toast');
const galleryModal = document.getElementById('gallery-modal');
const btnCloseGallery = document.getElementById('btn-close-gallery');
const galleryGrid = document.getElementById('gallery-grid');
const permissionOverlay = document.getElementById('permission-overlay');
const btnEnableCam = document.getElementById('btn-enable-cam');

let mindarThree = null;
let isStarted = false;
let isMuted = true;
let captureRequested = false;
const allOverlayEntries = [];

// Interactive touch/pointer gesture state for active 3D/AR items
const gestureState = {
  userScale: 1,
  userRotZ: 0,
  dragging: false,
  lastX: 0,
  pinchDist: 0,
};

/**
 * Load upgraded 2026 Rust WebAssembly AR Core (pkg/ar_core.wasm)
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
      const ptr = exports.get_out_ptr();
      return new Float32Array(exports.memory.buffer, ptr, 4);
    },
    smoothOpacity(current, visible, dt) {
      return exports.smooth_opacity(current, visible ? 1 : 0, dt);
    },
    smoothScale(current, visible, dt) {
      return exports.smooth_scale(current, visible ? 1 : 0, dt);
    },
    estimateLighting(rgbaPixels) {
      const samplePtr = exports.get_sample_ptr();
      const dst = new Uint8Array(exports.memory.buffer, samplePtr, 1024);
      dst.set(rgbaPixels.subarray(0, 1024));
      exports.estimate_lighting(Math.min(256, rgbaPixels.length / 4));
      const outPtr = exports.get_out_ptr();
      return new Float32Array(exports.memory.buffer, outPtr, 4);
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

    // Enable soft shadows on 3D meshes
    group.traverse((child) => {
      if (child.isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });

    // Wrap in pivot for smooth spring scale + user gesture rotation
    const pivot = new THREE.Group();
    pivot.add(group);
    pivot.scale.setScalar(0.01);
    pivot.visible = false;
    anchor.group.add(pivot);

    return {
      type: '3d',
      pivot,
      group,
      mixer,
      baseRotZ: group.rotation.z,
      animScale: 0.01,
      autoRotate: ov.autoRotate,
      visible: false,
      rawOverlay: ov,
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

    return { type: 'image', mesh, material, visible: false };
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
    mesh,
    material,
    visible: false,
  };
}

async function attachTarget(anchor, target, wasm) {
  const has3D = target.overlays.some((o) => o.type === '3d');
  if (has3D) {
    // Invisible shadow-catcher plane resting on the scanned photo
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(2.2, 2.2),
      new THREE.ShadowMaterial({ opacity: 0.32 })
    );
    shadowPlane.receiveShadow = true;
    shadowPlane.position.z = 0.002;
    anchor.group.add(shadowPlane);
  }

  const entries = await Promise.all(
    target.overlays.map((ov) => createOverlayEntry(anchor, ov, target.aspect, wasm))
  );
  allOverlayEntries.push(...entries);

  anchor.onTargetFound = () => {
    for (const entry of entries) {
      entry.visible = true;
      if (entry.type === '3d') {
        entry.pivot.visible = true;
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
      if (entry.type === 'video') {
        entry.videoEl.pause();
      }
    }
  };
}

function setupTouchGestures() {
  container.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.floating-controls')) return;
    gestureState.dragging = true;
    gestureState.lastX = e.clientX;
  });

  window.addEventListener('pointermove', (e) => {
    if (!gestureState.dragging) return;
    const dx = e.clientX - gestureState.lastX;
    gestureState.lastX = e.clientX;
    gestureState.userRotZ += dx * 0.01;
  });

  window.addEventListener('pointerup', () => {
    gestureState.dragging = false;
  });

  container.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        if (gestureState.pinchDist > 0) {
          const factor = dist / gestureState.pinchDist;
          gestureState.userScale = Math.max(0.4, Math.min(2.5, gestureState.userScale * factor));
        }
        gestureState.pinchDist = dist;
      }
    },
    { passive: true }
  );

  container.addEventListener('touchend', () => {
    gestureState.pinchDist = 0;
  });

  container.addEventListener(
    'wheel',
    (e) => {
      const delta = e.deltaY > 0 ? 0.94 : 1.06;
      gestureState.userScale = Math.max(0.4, Math.min(2.5, gestureState.userScale * delta));
    },
    { passive: true }
  );
}

/**
 * Check WebXR Immersive AR (Hit-Test) availability for 2026 XR devices
 */
async function checkWebXRSupport(targets) {
  if (!('xr' in navigator)) return;
  try {
    const supported = await navigator.xr.isSessionSupported('immersive-ar');
    if (!supported) return;

    const first3D = targets.flatMap((t) => t.overlays).find((o) => o.type === '3d');
    if (!first3D) return;

    btnWebXR.classList.remove('hidden');
    btnWebXR.addEventListener('click', () => launchWebXRSession(first3D));
  } catch (_) {}
}

async function launchWebXRSession(overlay3D) {
  try {
    if (mindarThree) {
      mindarThree.stop();
    }
    const xrRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    xrRenderer.xr.enabled = true;
    xrRenderer.toneMapping = THREE.ACESFilmicToneMapping;

    const xrScene = new THREE.Scene();
    const xrCamera = new THREE.PerspectiveCamera();
    const pmrem = new THREE.PMREMGenerator(xrRenderer);
    xrScene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    xrScene.add(new THREE.AmbientLight(0xffffff, 1.0));

    const { group } = await load3DModel(overlay3D.resultUrl, overlay3D.resultFileName, {
      scale: 0.45 * (overlay3D.scale ?? 1),
      posX: 0,
      posY: 0,
      posZ: 0,
      rotX: 0,
      rotY: 0,
      rotZ: 0,
    });
    group.visible = false;
    xrScene.add(group);

    const reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.08, 0.11, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x00d4ff })
    );
    reticle.matrixAutoUpdate = false;
    reticle.visible = false;
    xrScene.add(reticle);

    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'],
    });
    xrRenderer.xr.setReferenceSpaceType('local');
    await xrRenderer.xr.setSession(session);

    const viewerSpace = await session.requestReferenceSpace('viewer');
    const hitTestSource = await session.requestHitTestSource({ space: viewerSpace });

    const controller = xrRenderer.xr.getController(0);
    controller.addEventListener('select', () => {
      if (reticle.visible) {
        group.position.setFromMatrixPosition(reticle.matrix);
        group.visible = true;
      }
    });
    xrScene.add(controller);

    xrRenderer.setAnimationLoop((_, frame) => {
      if (frame) {
        const refSpace = xrRenderer.xr.getReferenceSpace();
        const hits = frame.getHitTestResults(hitTestSource);
        if (hits.length > 0) {
          const pose = hits[0].getPose(refSpace);
          reticle.visible = true;
          reticle.matrix.fromArray(pose.transform.matrix);
        } else {
          reticle.visible = false;
        }
      }
      xrRenderer.render(xrScene, xrCamera);
    });
  } catch (err) {
    console.warn('WebXR session gagal:', err);
  }
}

async function startAR() {
  try {
    permissionOverlay.classList.add('hidden');

    const [wasm, appData] = await Promise.all([loadRustWasm(), loadAppTargets()]);
    const { targets, targetSrc } = appData;

    checkWebXRSupport(targets);
    setupTouchGestures();

    mindarThree = new MindARThree({
      container,
      imageTargetSrc: targetSrc,
      maxTrack: Math.max(2, targets.length),
      uiLoading: 'no',
      uiScanning: 'no',
      uiError: 'no',
      filterMinCF: 0.00015,
      filterBeta: 0.002,
      missTolerance: 6,
      warmupTolerance: 1,
    });

    const { renderer, scene, camera } = mindarThree;

    // 2026 PBR Rendering Pipeline: ACES Filmic + On-Demand Soft Shadows + PMREM Studio Env
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.9);
    scene.add(ambientLight);

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.4);
    dirLight.position.set(1.5, 3, 2.5);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.set(1024, 1024);
    scene.add(dirLight);

    await Promise.all(
      targets.map((target, index) => {
        const anchor = mindarThree.addAnchor(index);
        return attachTarget(anchor, target, wasm);
      })
    );

    await mindarThree.start();
    isStarted = true;

    // Offscreen 16x16 canvas for Rust WASM real-time camera light estimation
    const lightCanvas = document.createElement('canvas');
    lightCanvas.width = 16;
    lightCanvas.height = 16;
    const lightCtx = lightCanvas.getContext('2d', { willReadFrequently: true });
    let lastLightCheck = 0;

    let lastTime = performance.now();
    renderer.setAnimationLoop(() => {
      const now = performance.now();
      const dt = (now - lastTime) * 0.001;
      lastTime = now;

      const hasVisible3D = allOverlayEntries.some((e) => e.type === '3d' && e.visible);

      // Run Real-Time Camera Light Estimation & shadow updates only when a 3D model is visible
      if (hasVisible3D) {
        renderer.shadowMap.needsUpdate = true;
        if (now - lastLightCheck > 250 && mindarThree.video && mindarThree.video.readyState >= 2) {
          lastLightCheck = now;
          lightCtx.drawImage(mindarThree.video, 0, 0, 16, 16);
          const pixels = lightCtx.getImageData(0, 0, 16, 16).data;
          const [intensity, rTint, gTint, bTint] = wasm.estimateLighting(pixels);
          dirLight.intensity += (intensity * 1.2 - dirLight.intensity) * 0.25;
          dirLight.color.setRGB(rTint, gTint, bTint);
          ambientLight.intensity += (intensity * 0.75 - ambientLight.intensity) * 0.25;
        }
      }

      for (const entry of allOverlayEntries) {
        if (entry.type === '3d') {
          entry.animScale = wasm.smoothScale(entry.animScale, entry.visible, dt);
          if (entry.animScale < 0.02 && !entry.visible) {
            entry.pivot.visible = false;
          } else {
            entry.pivot.visible = true;
            entry.pivot.scale.setScalar(entry.animScale * gestureState.userScale);
          }

          if (entry.visible) {
            if (entry.mixer) entry.mixer.update(dt);
            if (entry.autoRotate) {
              entry.baseRotZ += dt * 0.7;
            }
            entry.group.rotation.z = entry.baseRotZ + gestureState.userRotZ;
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

      if (captureRequested) {
        captureRequested = false;
        performCompositeCapture(mindarThree.video, renderer.domElement);
      }
    });
  } catch (err) {
    console.error('Gagal memulai WebAR:', err);
    permissionOverlay.classList.remove('hidden');
  }
}

function triggerShutterFlash() {
  shutterFlash.classList.add('active');
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      shutterFlash.classList.remove('active');
    });
  });
}

function performCompositeCapture(camVideo, glCanvas) {
  try {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const viewW = window.innerWidth;
    const viewH = window.innerHeight;

    const outCanvas = document.createElement('canvas');
    outCanvas.width = Math.round(viewW * dpr);
    outCanvas.height = Math.round(viewH * dpr);
    const ctx = outCanvas.getContext('2d');
    ctx.scale(dpr, dpr);

    // 1. Draw live camera feed at its exact screen rect
    if (camVideo && camVideo.readyState >= 2) {
      const vRect = camVideo.getBoundingClientRect();
      const isMirrored = (camVideo.style.transform || '').includes('scaleX(-1)');
      ctx.save();
      if (isMirrored) {
        ctx.translate(vRect.left + vRect.width, vRect.top);
        ctx.scale(-1, 1);
        ctx.drawImage(camVideo, 0, 0, vRect.width, vRect.height);
      } else {
        ctx.drawImage(camVideo, vRect.left, vRect.top, vRect.width, vRect.height);
      }
      ctx.restore();
    }

    // 2. Composite WebGL AR overlay canvas on top at its exact screen rect
    if (glCanvas) {
      const cRect = glCanvas.getBoundingClientRect();
      ctx.drawImage(glCanvas, cRect.left, cRect.top, cRect.width, cRect.height);
    }

    triggerShutterFlash();

    outCanvas.toBlob(
      async (blob) => {
        if (!blob) return;
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const fileName = `PortofolioAR-${ts}.jpg`;

        // 1. Save to IndexedDB In-App Gallery
        await saveGalleryPhoto({
          id: `photo-${Date.now()}`,
          blob,
          fileName,
          createdAt: Date.now(),
        });
        await refreshGalleryThumb();

        // 2. Save directly to device Downloads/Gallery (.jpg is auto-indexed by Android Gallery)
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);

        saveToast.classList.remove('hidden');
        clearTimeout(performCompositeCapture._toastTimer);
        performCompositeCapture._toastTimer = setTimeout(
          () => saveToast.classList.add('hidden'),
          2000
        );
      },
      'image/jpeg',
      0.95
    );
  } catch (err) {
    console.error('Gagal mengambil gambar AR:', err);
  }
}

async function refreshGalleryThumb() {
  try {
    const photos = await getGalleryPhotos();
    if (photos.length > 0 && photos[0].blob) {
      galleryThumbImg.src = URL.createObjectURL(photos[0].blob);
      galleryThumbImg.classList.remove('hidden');
      galleryThumbIcon.classList.add('hidden');
    } else {
      galleryThumbImg.classList.add('hidden');
      galleryThumbIcon.classList.remove('hidden');
    }
  } catch (_) {}
}

async function openGalleryModal() {
  galleryModal.classList.remove('hidden');
  galleryGrid.innerHTML = '';
  const photos = await getGalleryPhotos();

  if (photos.length === 0) {
    galleryGrid.innerHTML =
      '<p style="color:#94a3b8;font-size:0.9rem;grid-column:1/-1;">Belum ada foto AR yang diambil.</p>';
    return;
  }

  for (const photo of photos) {
    const url = URL.createObjectURL(photo.blob);
    const card = document.createElement('div');
    card.className = 'gallery-card';

    const img = document.createElement('img');
    img.src = url;
    img.alt = photo.fileName;

    const actions = document.createElement('div');
    actions.className = 'gallery-card-actions';

    const saveBtn = document.createElement('button');
    saveBtn.textContent = '💾 Simpan';
    saveBtn.addEventListener('click', async () => {
      const file = new File([photo.blob], photo.fileName, { type: 'image/jpeg' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: 'PortofolioAR' });
          return;
        } catch (_) {}
      }
      const a = document.createElement('a');
      a.href = url;
      a.download = photo.fileName;
      a.click();
    });

    const delBtn = document.createElement('button');
    delBtn.textContent = '🗑️';
    delBtn.addEventListener('click', async () => {
      await deleteGalleryPhoto(photo.id);
      await refreshGalleryThumb();
      await openGalleryModal();
    });

    actions.appendChild(saveBtn);
    actions.appendChild(delBtn);
    card.appendChild(img);
    card.appendChild(actions);
    galleryGrid.appendChild(card);
  }
}

btnGallery.addEventListener('click', openGalleryModal);
btnCloseGallery.addEventListener('click', () => galleryModal.classList.add('hidden'));
refreshGalleryThumb();

btnCapture.addEventListener('click', () => {
  if (!isStarted) return;
  captureRequested = true;
});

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
