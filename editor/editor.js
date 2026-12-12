import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  getAllCustomTargets,
  saveCustomTargets,
  clearCustomTargets,
} from '../shared/db.js';
import { loadAndNormalizeImage, load3DModel } from '../shared/loaders.js';

// DOM refs
const builderHeading = document.getElementById('builder-heading');
const btnCancelEdit = document.getElementById('btn-cancel-edit');
const inputTitle = document.getElementById('input-title');
const inputTargetImage = document.getElementById('input-target-image');
const previewTarget = document.getElementById('preview-target');
const placeholderTarget = document.getElementById('placeholder-target');

const modeButtons = document.querySelectorAll('.mode-btn');
const advanceLayersBox = document.getElementById('advance-layers-box');
const layerCountEl = document.getElementById('layer-count');
const layerChipsEl = document.getElementById('layer-chips');
const btnNewLayer = document.getElementById('btn-new-layer');

const typeTabs = document.querySelectorAll('.tab-btn');
const resultFileLabel = document.getElementById('result-file-label');
const inputResultFile = document.getElementById('input-result-file');
const previewResultVideo = document.getElementById('preview-result-video');
const previewResultImage = document.getElementById('preview-result-image');
const previewResult3dBadge = document.getElementById('preview-result-3d-badge');
const placeholderResult = document.getElementById('placeholder-result');
const placeholderResultText = document.getElementById('placeholder-result-text');

const presetButtons = document.querySelectorAll('.preset-btn');
const inputPosX = document.getElementById('input-posx');
const inputPosY = document.getElementById('input-posy');
const inputPosZ = document.getElementById('input-posz');
const inputScale = document.getElementById('input-scale');
const valPosX = document.getElementById('val-posx');
const valPosY = document.getElementById('val-posy');
const valPosZ = document.getElementById('val-posz');
const valScale = document.getElementById('val-scale');
const inputRotX = document.getElementById('input-rotx');
const inputRotY = document.getElementById('input-roty');
const inputRotZ = document.getElementById('input-rotz');
const inputAutorotate = document.getElementById('input-autorotate');
const autorotateWrap = document.getElementById('autorotate-wrap');

const btnApplyLayer = document.getElementById('btn-apply-layer');
const btnAddTarget = document.getElementById('btn-add-target');
const btnSave = document.getElementById('btn-save');
const btnReset = document.getElementById('btn-reset');

const stageWrap = document.getElementById('stage-canvas-wrap');
const targetListEl = document.getElementById('target-list');
const targetCountEl = document.getElementById('target-count');
const storageBadge = document.getElementById('storage-badge');
const compileBar = document.getElementById('compile-bar');
const compileStatus = document.getElementById('compile-status');
const compilePercent = document.getElementById('compile-percent');
const compileFill = document.getElementById('compile-fill');
const toastEl = document.getElementById('toast');

// Editor State
let targetsState = [];
let editingTargetIndex = -1; // -1 = creating new target
let currentMode = 'simple'; // 'simple' | 'advance'
let currentTargetBlob = null;
let currentTargetUrl = null;
let currentTargetAspect = 16 / 9;

// Working overlays for the target currently being built/edited
let workingOverlays = [];
let activeLayerIndex = -1; // In advance mode, which layer is selected; -1 = new unsaved layer

let selectedType = 'video';
let pendingResultBlob = null;
let pendingResultUrl = null;
let pendingResultFileName = '';

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toastEl.classList.add('hidden'), 3200);
}

// ==========================================
// 1. LIVE 3D AR STAGE PREVIEW (Three.js + OrbitControls)
// ==========================================
const stageScene = new THREE.Scene();
const stageCamera = new THREE.PerspectiveCamera(45, 1.6, 0.05, 50);
stageCamera.position.set(0, -1.2, 1.85);

const stageRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
stageRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
stageWrap.appendChild(stageRenderer.domElement);

const controls = new OrbitControls(stageCamera, stageRenderer.domElement);
controls.enableDamping = true;
controls.target.set(0, 0, 0);

stageScene.add(new THREE.AmbientLight(0xffffff, 1.1));
const stageDirLight = new THREE.DirectionalLight(0xffffff, 1.4);
stageDirLight.position.set(2, 3, 4);
stageScene.add(stageDirLight);

const gridHelper = new THREE.GridHelper(4, 16, 0x00d4ff, 0x1e293b);
gridHelper.rotation.x = Math.PI / 2;
gridHelper.position.z = -0.01;
stageScene.add(gridHelper);

const stageTargetGroup = new THREE.Group();
const stageOverlaysGroup = new THREE.Group();
stageScene.add(stageTargetGroup);
stageScene.add(stageOverlaysGroup);

let stageMixers = [];
let stageAutoRotateItems = [];
let stageVideos = [];

function resizeStage() {
  const w = stageWrap.clientWidth || 420;
  const h = stageWrap.clientHeight || 290;
  stageRenderer.setSize(w, h);
  stageCamera.aspect = w / h;
  stageCamera.updateProjectionMatrix();
}
window.addEventListener('resize', resizeStage);
resizeStage();

const stageClock = new THREE.Clock();
function animateStage() {
  requestAnimationFrame(animateStage);
  const dt = stageClock.getDelta();
  controls.update();
  stageMixers.forEach((m) => m.update(dt));
  stageAutoRotateItems.forEach((g) => {
    g.rotation.z += dt * 0.7;
  });
  stageRenderer.render(stageScene, stageCamera);
}
animateStage();

function clearGroup(group) {
  while (group.children.length > 0) {
    group.remove(group.children[0]);
  }
}

async function refreshStagePreview() {
  // Target photo base plane
  clearGroup(stageTargetGroup);
  const targetUrl = currentTargetBlob
    ? URL.createObjectURL(currentTargetBlob)
    : currentTargetUrl;

  const baseH = 1 / (currentTargetAspect || 16 / 9);
  if (targetUrl) {
    const norm = await loadAndNormalizeImage(targetUrl, 1024);
    const tex = new THREE.Texture(norm.image);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    const mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1 / norm.aspect), mat);
    stageTargetGroup.add(mesh);
  } else {
    const mat = new THREE.MeshBasicMaterial({
      color: 0x1e293b,
      wireframe: true,
    });
    stageTargetGroup.add(new THREE.Mesh(new THREE.PlaneGeometry(1, baseH), mat));
  }

  // Render overlays
  clearGroup(stageOverlaysGroup);
  stageMixers = [];
  stageAutoRotateItems = [];
  stageVideos.forEach((v) => v.pause());
  stageVideos = [];

  const listToPreview = getPreviewOverlaysList();
  for (const ov of listToPreview) {
    const url = ov.resultBlob ? URL.createObjectURL(ov.resultBlob) : ov.resultUrl;
    if (!url) continue;

    if (ov.type === '3d') {
      try {
        const { group, mixer } = await load3DModel(url, ov.resultFileName, {
          scale: ov.scale,
          posX: ov.posX,
          posY: ov.posY,
          posZ: ov.posZ,
          rotX: ov.rotX,
          rotY: ov.rotY,
          rotZ: ov.rotZ,
        });
        stageOverlaysGroup.add(group);
        if (mixer) stageMixers.push(mixer);
        if (ov.autoRotate) stageAutoRotateItems.push(group);
      } catch (_) {
        // ignore preview error for invalid file
      }
    } else if (ov.type === 'image') {
      try {
        const norm = await loadAndNormalizeImage(url, 1024);
        const tex = new THREE.Texture(norm.image);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        const w = ov.scale;
        const h = w / norm.aspect;
        const mesh = new THREE.Mesh(
          new THREE.PlaneGeometry(w, h),
          new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide })
        );
        mesh.position.set(ov.posX, ov.posY, ov.posZ);
        mesh.rotation.set(
          THREE.MathUtils.degToRad(ov.rotX),
          THREE.MathUtils.degToRad(ov.rotY),
          THREE.MathUtils.degToRad(ov.rotZ)
        );
        stageOverlaysGroup.add(mesh);
      } catch (_) {}
    } else {
      const vid = document.createElement('video');
      vid.src = url;
      vid.loop = true;
      vid.muted = true;
      vid.playsInline = true;
      vid.crossOrigin = 'anonymous';
      vid.play().catch(() => {});
      stageVideos.push(vid);

      const tex = new THREE.VideoTexture(vid);
      tex.colorSpace = THREE.SRGBColorSpace;
      const w = ov.scale;
      const h = w / (currentTargetAspect || 16 / 9);
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide })
      );
      mesh.position.set(ov.posX, ov.posY, ov.posZ);
      mesh.rotation.set(
        THREE.MathUtils.degToRad(ov.rotX),
        THREE.MathUtils.degToRad(ov.rotY),
        THREE.MathUtils.degToRad(ov.rotZ)
      );
      stageOverlaysGroup.add(mesh);
    }
  }
}

function getCurrentFormOverlay() {
  return {
    id:
      activeLayerIndex >= 0 && workingOverlays[activeLayerIndex]
        ? workingOverlays[activeLayerIndex].id
        : `ov-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    type: selectedType,
    resultBlob: pendingResultBlob,
    resultUrl: pendingResultUrl,
    resultFileName: pendingResultFileName,
    posX: Number(inputPosX.value),
    posY: Number(inputPosY.value),
    posZ: Number(inputPosZ.value),
    scale: Number(inputScale.value),
    rotX: Number(inputRotX.value),
    rotY: Number(inputRotY.value),
    rotZ: Number(inputRotZ.value),
    autoRotate: inputAutorotate.checked,
  };
}

function getPreviewOverlaysList() {
  const current = getCurrentFormOverlay();
  if (currentMode === 'simple') {
    return current.resultBlob || current.resultUrl ? [current] : [];
  }
  const copy = [...workingOverlays];
  if (activeLayerIndex >= 0 && activeLayerIndex < copy.length) {
    copy[activeLayerIndex] = current;
  } else if (current.resultBlob || current.resultUrl) {
    copy.push(current);
  }
  return copy;
}

// ==========================================
// 2. FORM, MODE & TRANSFORM CONTROLS
// ==========================================
function syncSliderLabels() {
  valPosX.textContent = Number(inputPosX.value).toFixed(2);
  valPosY.textContent = Number(inputPosY.value).toFixed(2);
  valPosZ.textContent = Number(inputPosZ.value).toFixed(2);
  valScale.textContent = Number(inputScale.value).toFixed(2);
}

[inputPosX, inputPosY, inputPosZ, inputScale, inputRotX, inputRotY, inputRotZ, inputAutorotate].forEach(
  (el) => {
    el.addEventListener('input', () => {
      syncSliderLabels();
      if (currentMode === 'advance' && activeLayerIndex >= 0 && workingOverlays[activeLayerIndex]) {
        workingOverlays[activeLayerIndex] = getCurrentFormOverlay();
      }
      refreshStagePreview();
    });
  }
);

presetButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const p = btn.dataset.preset;
    if (p === 'center') {
      inputPosX.value = 0; inputPosY.value = 0; inputPosZ.value = 0.02;
    } else if (p === 'top') {
      inputPosX.value = 0; inputPosY.value = 0.65; inputPosZ.value = 0.04;
    } else if (p === 'bottom') {
      inputPosX.value = 0; inputPosY.value = -0.65; inputPosZ.value = 0.04;
    } else if (p === 'left') {
      inputPosX.value = -0.95; inputPosY.value = 0; inputPosZ.value = 0.04;
    } else if (p === 'right') {
      inputPosX.value = 0.95; inputPosY.value = 0; inputPosZ.value = 0.04;
    } else if (p === 'float') {
      inputPosX.value = 0; inputPosY.value = 0; inputPosZ.value = 0.45;
    }
    syncSliderLabels();
    if (currentMode === 'advance' && activeLayerIndex >= 0 && workingOverlays[activeLayerIndex]) {
      workingOverlays[activeLayerIndex] = getCurrentFormOverlay();
    }
    refreshStagePreview();
  });
});

modeButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    modeButtons.forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    currentMode = btn.dataset.mode;
    if (currentMode === 'advance') {
      advanceLayersBox.classList.remove('hidden');
      btnApplyLayer.classList.remove('hidden');
      renderLayerChips();
    } else {
      advanceLayersBox.classList.add('hidden');
      btnApplyLayer.classList.add('hidden');
    }
    refreshStagePreview();
  });
});

function setTypeTab(type) {
  selectedType = type;
  typeTabs.forEach((b) => b.classList.toggle('active', b.dataset.type === type));

  if (type === 'video') {
    resultFileLabel.textContent = '4. File Video Hasil AR (Semua Format Video)';
    inputResultFile.accept = 'video/*,.mp4,.webm,.mov,.m4v,.ogv,.ogg,.mkv,.avi';
    placeholderResultText.textContent = 'Pilih file video (MP4, WebM, MOV, OGG, MKV)';
    autorotateWrap.classList.add('hidden');
  } else if (type === 'image') {
    resultFileLabel.textContent = '4. File Gambar Hasil AR (Semua Format Gambar)';
    inputResultFile.accept = 'image/*';
    placeholderResultText.textContent = 'Pilih gambar (JPG, PNG, WebP, GIF, SVG, AVIF)';
    autorotateWrap.classList.add('hidden');
  } else {
    resultFileLabel.textContent = '4. File Model 3D (.glb, .gltf, .obj, .stl, .fbx)';
    inputResultFile.accept = '.glb,.gltf,.obj,.stl,.fbx';
    placeholderResultText.textContent = 'Pilih model 3D (GLB, GLTF, OBJ, STL, FBX)';
    autorotateWrap.classList.remove('hidden');
  }
}

typeTabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    const newType = btn.dataset.type;
    setTypeTab(newType);
    pendingResultBlob = null;
    pendingResultUrl = null;
    pendingResultFileName = '';
    inputResultFile.value = '';
    if (newType === '3d') {
      inputRotX.value = 90;
      inputPosZ.value = 0.25;
    } else {
      inputRotX.value = 0;
      inputPosZ.value = 0.02;
    }
    syncSliderLabels();
    resetResultPreview();
    refreshStagePreview();
  });
});

function resetResultPreview() {
  previewResultVideo.classList.add('hidden');
  previewResultVideo.src = '';
  previewResultImage.classList.add('hidden');
  previewResultImage.src = '';
  previewResult3dBadge.classList.add('hidden');
  placeholderResult.classList.remove('hidden');
}

function showResultPreview(type, url, fileName) {
  resetResultPreview();
  if (!url) return;
  placeholderResult.classList.add('hidden');
  if (type === 'video') {
    previewResultVideo.src = url;
    previewResultVideo.classList.remove('hidden');
    previewResultVideo.play().catch(() => {});
  } else if (type === 'image') {
    previewResultImage.src = url;
    previewResultImage.classList.remove('hidden');
  } else {
    previewResult3dBadge.textContent = `🧊 ${fileName || 'Model 3D'}`;
    previewResult3dBadge.classList.remove('hidden');
  }
}

inputTargetImage.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  currentTargetBlob = file;
  currentTargetUrl = URL.createObjectURL(file);
  const norm = await loadAndNormalizeImage(currentTargetUrl, 1024);
  currentTargetAspect = norm.aspect;
  previewTarget.src = currentTargetUrl;
  previewTarget.classList.remove('hidden');
  placeholderTarget.classList.add('hidden');
  refreshStagePreview();
});

inputResultFile.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  pendingResultBlob = file;
  pendingResultUrl = URL.createObjectURL(file);
  pendingResultFileName = file.name;
  showResultPreview(selectedType, pendingResultUrl, file.name);
  refreshStagePreview();
});

// Advance mode: layer management
function loadLayerIntoForm(ov) {
  setTypeTab(ov.type);
  pendingResultBlob = ov.resultBlob || null;
  pendingResultUrl = ov.resultUrl || (ov.resultBlob ? URL.createObjectURL(ov.resultBlob) : null);
  pendingResultFileName = ov.resultFileName || '';
  inputPosX.value = ov.posX ?? 0;
  inputPosY.value = ov.posY ?? 0;
  inputPosZ.value = ov.posZ ?? 0.02;
  inputScale.value = ov.scale ?? 1;
  inputRotX.value = ov.rotX ?? 0;
  inputRotY.value = ov.rotY ?? 0;
  inputRotZ.value = ov.rotZ ?? 0;
  inputAutorotate.checked = ov.autoRotate ?? true;
  syncSliderLabels();
  showResultPreview(ov.type, pendingResultUrl, pendingResultFileName);
  refreshStagePreview();
}

function clearLayerForm() {
  pendingResultBlob = null;
  pendingResultUrl = null;
  pendingResultFileName = '';
  inputResultFile.value = '';
  inputPosX.value = 0;
  inputPosY.value = 0;
  inputPosZ.value = selectedType === '3d' ? 0.25 : 0.02;
  inputScale.value = 1;
  inputRotX.value = selectedType === '3d' ? 90 : 0;
  inputRotY.value = 0;
  inputRotZ.value = 0;
  syncSliderLabels();
  resetResultPreview();
}

function renderLayerChips() {
  layerCountEl.textContent = workingOverlays.length;
  layerChipsEl.innerHTML = '';
  workingOverlays.forEach((ov, idx) => {
    const chip = document.createElement('div');
    chip.className = `layer-chip ${idx === activeLayerIndex ? 'active' : ''}`;
    const icon = ov.type === '3d' ? '🧊' : ov.type === 'image' ? '🖼️' : '🎬';
    chip.innerHTML = `<span>${icon} #${idx + 1} (${ov.posX.toFixed(1)}, ${ov.posY.toFixed(1)})</span>`;

    const del = document.createElement('span');
    del.className = 'chip-del';
    del.textContent = '×';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      workingOverlays.splice(idx, 1);
      if (activeLayerIndex === idx) {
        activeLayerIndex = -1;
        clearLayerForm();
      } else if (activeLayerIndex > idx) {
        activeLayerIndex--;
      }
      renderLayerChips();
      refreshStagePreview();
    });

    chip.appendChild(del);
    chip.addEventListener('click', () => {
      activeLayerIndex = idx;
      loadLayerIntoForm(ov);
      renderLayerChips();
    });
    layerChipsEl.appendChild(chip);
  });
}

btnNewLayer.addEventListener('click', () => {
  activeLayerIndex = -1;
  clearLayerForm();
  renderLayerChips();
  refreshStagePreview();
});

btnApplyLayer.addEventListener('click', () => {
  if (!pendingResultBlob && !pendingResultUrl) {
    showToast('Pilih file hasil (Video / Gambar / 3D) untuk layer ini!');
    return;
  }
  const ov = getCurrentFormOverlay();
  if (activeLayerIndex >= 0 && activeLayerIndex < workingOverlays.length) {
    workingOverlays[activeLayerIndex] = ov;
    showToast(`Layer #${activeLayerIndex + 1} diperbarui!`);
  } else {
    workingOverlays.push(ov);
    activeLayerIndex = workingOverlays.length - 1;
    showToast(`Layer #${workingOverlays.length} ditambahkan ke area!`);
  }
  renderLayerChips();
  refreshStagePreview();
});

// ==========================================
// 3. ADD / EDIT TARGET IN LIST
// ==========================================
function resetWholeBuilder() {
  editingTargetIndex = -1;
  builderHeading.textContent = '+ Buat Target AR';
  btnAddTarget.textContent = '+ Tambahkan Target ke Daftar';
  btnCancelEdit.classList.add('hidden');
  inputTitle.value = '';
  currentTargetBlob = null;
  currentTargetUrl = null;
  currentTargetAspect = 16 / 9;
  inputTargetImage.value = '';
  previewTarget.classList.add('hidden');
  placeholderTarget.classList.remove('hidden');
  workingOverlays = [];
  activeLayerIndex = -1;
  clearLayerForm();
  renderLayerChips();
  refreshStagePreview();
}

btnCancelEdit.addEventListener('click', resetWholeBuilder);

btnAddTarget.addEventListener('click', () => {
  if (!currentTargetBlob && !currentTargetUrl) {
    showToast('Pilih foto yang akan disorot kamera terlebih dahulu!');
    return;
  }

  let overlaysToSave = [];
  if (currentMode === 'simple') {
    const single = getCurrentFormOverlay();
    if (!single.resultBlob && !single.resultUrl) {
      showToast('Pilih file hasil AR (Video / Gambar / Model 3D)!');
      return;
    }
    overlaysToSave = [single];
  } else {
    overlaysToSave = [...workingOverlays];
    if (activeLayerIndex === -1 && (pendingResultBlob || pendingResultUrl)) {
      overlaysToSave.push(getCurrentFormOverlay());
    }
    if (overlaysToSave.length === 0) {
      showToast('Mode Advance membutuhkan minimal 1 layer hasil!');
      return;
    }
  }

  const targetObj = {
    id:
      editingTargetIndex >= 0
        ? targetsState[editingTargetIndex].id
        : `target-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: inputTitle.value.trim() || `Target ${targetsState.length + 1}`,
    mode: currentMode,
    targetBlob: currentTargetBlob,
    targetUrl: currentTargetUrl,
    targetAspect: currentTargetAspect,
    overlays: overlaysToSave,
  };

  if (editingTargetIndex >= 0) {
    targetsState[editingTargetIndex] = targetObj;
    showToast('Target diperbarui! Jangan lupa klik "Simpan & Kompilasi AR".');
  } else {
    targetsState.push(targetObj);
    showToast('Target ditambahkan! Klik "Simpan & Kompilasi AR" untuk mengaktifkan.');
  }

  resetWholeBuilder();
  renderList();
});

function editTarget(idx) {
  const item = targetsState[idx];
  editingTargetIndex = idx;
  builderHeading.textContent = `✏️ Edit: ${item.title}`;
  btnAddTarget.textContent = '✓ Simpan Perubahan Target';
  btnCancelEdit.classList.remove('hidden');

  inputTitle.value = item.title;
  currentTargetBlob = item.targetBlob || null;
  currentTargetUrl =
    item.targetUrl || (item.targetBlob ? URL.createObjectURL(item.targetBlob) : null);
  currentTargetAspect = item.targetAspect || 16 / 9;
  if (currentTargetUrl) {
    previewTarget.src = currentTargetUrl;
    previewTarget.classList.remove('hidden');
    placeholderTarget.classList.add('hidden');
  }

  currentMode = item.mode || (item.overlays.length > 1 ? 'advance' : 'simple');
  modeButtons.forEach((b) => b.classList.toggle('active', b.dataset.mode === currentMode));

  workingOverlays = item.overlays.map((o) => ({ ...o }));
  if (currentMode === 'advance') {
    advanceLayersBox.classList.remove('hidden');
    btnApplyLayer.classList.remove('hidden');
    activeLayerIndex = workingOverlays.length > 0 ? 0 : -1;
    if (activeLayerIndex === 0) loadLayerIntoForm(workingOverlays[0]);
    renderLayerChips();
  } else {
    advanceLayersBox.classList.add('hidden');
    btnApplyLayer.classList.add('hidden');
    activeLayerIndex = -1;
    if (workingOverlays[0]) loadLayerIntoForm(workingOverlays[0]);
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderList() {
  targetCountEl.textContent = targetsState.length;
  targetListEl.innerHTML = '';

  if (targetsState.length === 0) {
    targetListEl.innerHTML =
      '<p style="color:#8ea1be;font-size:0.84rem">Belum ada target. Buat target baru di panel kiri.</p>';
    return;
  }

  targetsState.forEach((item, idx) => {
    const card = document.createElement('div');
    card.className = 'target-item';

    const targetSrc = item.targetBlob
      ? URL.createObjectURL(item.targetBlob)
      : item.targetUrl;

    const overlays = item.overlays || [];
    const resultHtml = overlays
      .map((ov) => {
        const resSrc = ov.resultBlob ? URL.createObjectURL(ov.resultBlob) : ov.resultUrl;
        if (ov.type === 'image') {
          return `<img class="pair-thumb" src="${resSrc}" title="${ov.resultFileName || 'Gambar'}" />`;
        }
        if (ov.type === 'video') {
          return `<video class="pair-thumb" src="${resSrc}" muted playsinline title="${ov.resultFileName || 'Video'}"></video>`;
        }
        return `<div class="mini-3d-badge" title="${ov.resultFileName || 'Model 3D'}">🧊 3D</div>`;
      })
      .join('');

    const modeTag =
      item.mode === 'advance' || overlays.length > 1
        ? `<span class="type-pill">ADVANCE (${overlays.length} hasil)</span>`
        : `<span class="type-pill">${(overlays[0]?.type || 'video').toUpperCase()}</span>`;

    card.innerHTML = `
      <div class="target-pair">
        <div class="pair-box">
          <img class="pair-thumb" src="${targetSrc}" alt="Target" />
          <div>
            <div class="pair-label">Di-scan</div>
            <div style="font-size:0.78rem;color:#cbd5e1">Foto #${idx + 1}</div>
          </div>
        </div>
        <div class="pair-arrow">→</div>
        <div class="pair-box">
          <div class="result-thumbs">${resultHtml}</div>
        </div>
      </div>
      <div class="target-footer">
        <div class="target-title">${item.title}${modeTag}</div>
        <div class="target-actions">
          <button class="btn btn-ghost btn-xs btn-edit">✏️ Edit</button>
          <button class="btn-delete">Hapus</button>
        </div>
      </div>
    `;

    card.querySelector('.btn-edit').addEventListener('click', () => editTarget(idx));
    card.querySelector('.btn-delete').addEventListener('click', () => {
      targetsState.splice(idx, 1);
      renderList();
    });

    targetListEl.appendChild(card);
  });
}

// ==========================================
// 4. SAVE & COMPILE TO INDEXEDDB
// ==========================================
btnSave.addEventListener('click', async () => {
  if (targetsState.length === 0) {
    showToast('Tambahkan minimal 1 target foto sebelum menyimpan.');
    return;
  }

  btnSave.disabled = true;
  compileBar.classList.remove('hidden');
  compileStatus.textContent = 'Menyiapkan gambar target...';
  compilePercent.textContent = '0%';
  compileFill.style.width = '0%';

  try {
    const preparedTargets = [];
    const normalizedImages = [];

    for (const item of targetsState) {
      let targetBlob = item.targetBlob;
      if (!targetBlob && item.targetUrl) {
        targetBlob = await (await fetch(item.targetUrl)).blob();
      }
      const norm = await loadAndNormalizeImage(URL.createObjectURL(targetBlob), 1024);
      normalizedImages.push(norm.image);

      const preparedOverlays = [];
      for (const ov of item.overlays) {
        let resultBlob = ov.resultBlob;
        if (!resultBlob && ov.resultUrl) {
          resultBlob = await (await fetch(ov.resultUrl)).blob();
        }
        preparedOverlays.push({
          id: ov.id,
          type: ov.type,
          resultBlob,
          resultFileName: ov.resultFileName || ov.resultUrl || 'asset',
          posX: ov.posX ?? 0,
          posY: ov.posY ?? 0,
          posZ: ov.posZ ?? 0.02,
          scale: ov.scale ?? 1,
          rotX: ov.rotX ?? 0,
          rotY: ov.rotY ?? 0,
          rotZ: ov.rotZ ?? 0,
          autoRotate: ov.autoRotate ?? true,
        });
      }

      preparedTargets.push({
        id: item.id,
        title: item.title,
        mode: item.mode || (preparedOverlays.length > 1 ? 'advance' : 'simple'),
        targetBlob,
        targetAspect: norm.aspect,
        overlays: preparedOverlays,
      });
    }

    compileStatus.textContent = `Mengompilasi ${normalizedImages.length} target AR...`;
    const { Compiler } = await import(
      'https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image.prod.js'
    );
    const compiler = new Compiler();
    await compiler.compileImageTargets(normalizedImages, (progress) => {
      const pct = Math.round(progress);
      compilePercent.textContent = `${pct}%`;
      compileFill.style.width = `${pct}%`;
    });

    const compiledBuffer = await compiler.exportData();
    await saveCustomTargets(preparedTargets, compiledBuffer);

    targetsState = preparedTargets;
    storageBadge.textContent = 'Tersimpan di Browser (Custom)';
    compileStatus.textContent = 'Selesai! Siap digunakan di Kamera AR.';
    showToast('Berhasil disimpan! Silakan klik "Buka Kamera AR".');
    renderList();
  } catch (err) {
    console.error(err);
    showToast(`Gagal menyimpan: ${err.message}`);
  } finally {
    btnSave.disabled = false;
  }
});

btnReset.addEventListener('click', async () => {
  await clearCustomTargets();
  resetWholeBuilder();
  await initLoad();
  showToast('Dikembalikan ke target bawaan (default).');
});

async function initLoad() {
  setTypeTab('video');
  syncSliderLabels();
  const custom = await getAllCustomTargets();
  if (custom.length > 0) {
    // Migrate legacy single-result items if any
    targetsState = custom.map((item) => {
      if (Array.isArray(item.overlays)) return item;
      return {
        id: item.id,
        title: item.title,
        mode: 'simple',
        targetBlob: item.targetBlob,
        targetAspect: item.targetAspect,
        overlays: [
          {
            id: `ov-${item.id}`,
            type: item.type || 'video',
            resultBlob: item.resultBlob,
            resultFileName: item.resultFileName,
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
    });
    storageBadge.textContent = 'Tersimpan di Browser (Custom)';
  } else {
    storageBadge.textContent = 'Mode Default (assets/targets.json)';
    try {
      const res = await fetch('../assets/targets.json', { cache: 'no-store' });
      const defaults = await res.json();
      targetsState = defaults.map((d) => ({
        id: d.id,
        title: d.title,
        mode: 'simple',
        targetUrl: `../${d.image.replace(/^\.\//, '')}`,
        targetAspect: d.aspect || 16 / 9,
        overlays: [
          {
            id: `ov-${d.id}`,
            type: d.type || 'video',
            resultUrl: `../${(d.video || d.result).replace(/^\.\//, '')}`,
            resultFileName: d.video || d.result,
            posX: 0,
            posY: 0,
            posZ: 0.02,
            scale: 1,
            rotX: 0,
            rotY: 0,
            rotZ: 0,
            autoRotate: true,
          },
        ],
      }));
    } catch (_) {
      targetsState = [];
    }
  }
  renderList();
  refreshStagePreview();
}

initLoad();
