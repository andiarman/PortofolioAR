import * as THREE from 'three';
import {
  getAllCustomTargets,
  saveCustomTargets,
  clearCustomTargets,
} from '../shared/db.js';
import { loadAndNormalizeImage, load3DModel } from '../shared/loaders.js';

const inputTitle = document.getElementById('input-title');
const inputTargetImage = document.getElementById('input-target-image');
const previewTarget = document.getElementById('preview-target');
const placeholderTarget = document.getElementById('placeholder-target');

const typeTabs = document.querySelectorAll('.tab-btn');
const resultFileLabel = document.getElementById('result-file-label');
const inputResultFile = document.getElementById('input-result-file');
const previewResultVideo = document.getElementById('preview-result-video');
const previewResultImage = document.getElementById('preview-result-image');
const previewResult3d = document.getElementById('preview-result-3d');
const placeholderResult = document.getElementById('placeholder-result');
const placeholderResultText = document.getElementById('placeholder-result-text');

const options3d = document.getElementById('options-3d');
const inputScale = document.getElementById('input-scale');
const scaleVal = document.getElementById('scale-val');
const inputAutorotate = document.getElementById('input-autorotate');
const inputRotX = document.getElementById('input-rotx');
const inputRotY = document.getElementById('input-roty');
const inputRotZ = document.getElementById('input-rotz');

const btnAddTarget = document.getElementById('btn-add-target');
const btnSave = document.getElementById('btn-save');
const btnReset = document.getElementById('btn-reset');
const targetListEl = document.getElementById('target-list');
const targetCountEl = document.getElementById('target-count');
const storageBadge = document.getElementById('storage-badge');

const compileBar = document.getElementById('compile-bar');
const compileStatus = document.getElementById('compile-status');
const compilePercent = document.getElementById('compile-percent');
const compileFill = document.getElementById('compile-fill');
const toastEl = document.getElementById('toast');

let selectedType = 'video';
let pendingTargetBlob = null;
let pendingResultBlob = null;
let pendingResultFileName = '';
let targetsState = [];
let previewRenderer = null;

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toastEl.classList.add('hidden'), 3200);
}

// Switch result type tab (video / image / 3d)
typeTabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    typeTabs.forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    selectedType = btn.dataset.type;

    pendingResultBlob = null;
    pendingResultFileName = '';
    inputResultFile.value = '';
    resetResultPreview();

    if (selectedType === 'video') {
      resultFileLabel.textContent = '3. File Video Hasil AR (Semua Format Video)';
      inputResultFile.accept = 'video/*,.mp4,.webm,.mov,.m4v,.ogv,.ogg,.mkv,.avi';
      placeholderResultText.textContent = 'Pilih file video (MP4, WebM, MOV, OGG, MKV, dll)';
      options3d.classList.add('hidden');
    } else if (selectedType === 'image') {
      resultFileLabel.textContent = '3. File Gambar Hasil AR (Semua Format Gambar)';
      inputResultFile.accept = 'image/*';
      placeholderResultText.textContent = 'Pilih gambar (JPG, PNG, WebP, GIF, SVG, AVIF, dll)';
      options3d.classList.add('hidden');
    } else {
      resultFileLabel.textContent = '3. File Model 3D (.glb, .gltf, .obj, .stl, .fbx)';
      inputResultFile.accept = '.glb,.gltf,.obj,.stl,.fbx';
      placeholderResultText.textContent = 'Pilih model 3D (GLB, GLTF, OBJ, STL, FBX)';
      options3d.classList.remove('hidden');
    }
  });
});

inputScale.addEventListener('input', () => {
  scaleVal.textContent = Number(inputScale.value).toFixed(1);
});

function resetResultPreview() {
  previewResultVideo.classList.add('hidden');
  previewResultVideo.src = '';
  previewResultImage.classList.add('hidden');
  previewResultImage.src = '';
  previewResult3d.classList.add('hidden');
  previewResult3d.innerHTML = '';
  placeholderResult.classList.remove('hidden');
}

inputTargetImage.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  pendingTargetBlob = file;
  previewTarget.src = URL.createObjectURL(file);
  previewTarget.classList.remove('hidden');
  placeholderTarget.classList.add('hidden');
});

inputResultFile.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  pendingResultBlob = file;
  pendingResultFileName = file.name;
  resetResultPreview();
  placeholderResult.classList.add('hidden');

  const url = URL.createObjectURL(file);
  if (selectedType === 'video') {
    previewResultVideo.src = url;
    previewResultVideo.classList.remove('hidden');
    previewResultVideo.play().catch(() => {});
  } else if (selectedType === 'image') {
    previewResultImage.src = url;
    previewResultImage.classList.remove('hidden');
  } else {
    previewResult3d.classList.remove('hidden');
    await render3DPreview(url, file.name);
  }
});

async function render3DPreview(url, fileName) {
  previewResult3d.innerHTML = '';
  const w = previewResult3d.clientWidth || 320;
  const h = 190;

  if (previewRenderer) {
    previewRenderer.dispose();
  }
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setSize(w, h);
  previewResult3d.appendChild(renderer.domElement);
  previewRenderer = renderer;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 100);
  camera.position.set(0, 0.3, 2.2);

  scene.add(new THREE.AmbientLight(0xffffff, 1.0));
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.5);
  dirLight.position.set(2, 4, 3);
  scene.add(dirLight);

  try {
    const { group, mixer } = await load3DModel(url, fileName, {
      scale: Number(inputScale.value),
      rotX: 0,
      rotY: 0,
      rotZ: 0,
    });
    group.position.set(0, 0, 0);
    scene.add(group);

    const clock = new THREE.Clock();
    function tick() {
      if (!previewResult3d.contains(renderer.domElement)) return;
      requestAnimationFrame(tick);
      const dt = clock.getDelta();
      if (mixer) mixer.update(dt);
      group.rotation.y += dt * 0.8;
      renderer.render(scene, camera);
    }
    tick();
  } catch (err) {
    previewResult3d.innerHTML = `<p style="color:#fca5a5;font-size:12px;padding:12px">${err.message}</p>`;
  }
}

btnAddTarget.addEventListener('click', () => {
  if (!pendingTargetBlob) {
    showToast('Pilih foto target terlebih dahulu!');
    return;
  }
  if (!pendingResultBlob) {
    showToast('Pilih file hasil AR (Video / Gambar / Model 3D)!');
    return;
  }

  const title =
    inputTitle.value.trim() ||
    `Target ${targetsState.length + 1} (${selectedType.toUpperCase()})`;

  targetsState.push({
    id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title,
    type: selectedType,
    targetBlob: pendingTargetBlob,
    resultBlob: pendingResultBlob,
    resultFileName: pendingResultFileName,
    modelScale: Number(inputScale.value),
    modelRotX: Number(inputRotX.value),
    modelRotY: Number(inputRotY.value),
    modelRotZ: Number(inputRotZ.value),
    autoRotate: inputAutorotate.checked,
  });

  // Reset form
  inputTitle.value = '';
  pendingTargetBlob = null;
  pendingResultBlob = null;
  pendingResultFileName = '';
  inputTargetImage.value = '';
  inputResultFile.value = '';
  previewTarget.classList.add('hidden');
  placeholderTarget.classList.remove('hidden');
  resetResultPreview();

  renderList();
  showToast('Ditambahkan! Klik "Simpan & Kompilasi AR" untuk menerapkan.');
});

function renderList() {
  targetCountEl.textContent = targetsState.length;
  targetListEl.innerHTML = '';

  if (targetsState.length === 0) {
    targetListEl.innerHTML =
      '<p style="color:#8ea1be;font-size:0.86rem">Belum ada target. Tambahkan target baru di sebelah kiri.</p>';
    return;
  }

  targetsState.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'target-item';

    const thumb = document.createElement('img');
    thumb.className = 'target-thumb';
    thumb.src = item.targetBlob
      ? URL.createObjectURL(item.targetBlob)
      : item.targetUrl;

    const meta = document.createElement('div');
    meta.className = 'target-meta';
    const typeLabel = item.type === '3d' ? 'MODEL 3D' : item.type.toUpperCase();
    meta.innerHTML = `
      <h3>${item.title}</h3>
      <p><span class="type-pill">${typeLabel}</span>${item.resultFileName || item.resultUrl || ''}</p>
    `;

    const delBtn = document.createElement('button');
    delBtn.className = 'btn-delete';
    delBtn.textContent = 'Hapus';
    delBtn.addEventListener('click', () => {
      targetsState.splice(idx, 1);
      renderList();
    });

    row.appendChild(thumb);
    row.appendChild(meta);
    row.appendChild(delBtn);
    targetListEl.appendChild(row);
  });
}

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
    // Convert any default URL entries into Blobs so everything is self-contained in IndexedDB
    const prepared = [];
    const normalizedImages = [];

    for (const item of targetsState) {
      let targetBlob = item.targetBlob;
      if (!targetBlob && item.targetUrl) {
        targetBlob = await (await fetch(item.targetUrl)).blob();
      }
      let resultBlob = item.resultBlob;
      if (!resultBlob && item.resultUrl) {
        resultBlob = await (await fetch(item.resultUrl)).blob();
      }

      const norm = await loadAndNormalizeImage(URL.createObjectURL(targetBlob));
      normalizedImages.push(norm.image);

      prepared.push({
        id: item.id,
        title: item.title,
        type: item.type,
        targetBlob,
        targetAspect: norm.aspect,
        resultBlob,
        resultFileName: item.resultFileName || item.resultUrl || 'asset',
        modelScale: item.modelScale ?? 1,
        modelRotX: item.modelRotX ?? 90,
        modelRotY: item.modelRotY ?? 0,
        modelRotZ: item.modelRotZ ?? 0,
        autoRotate: item.autoRotate ?? true,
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
    await saveCustomTargets(prepared, compiledBuffer);

    targetsState = prepared;
    storageBadge.textContent = 'Tersimpan di Browser (Custom)';
    compileStatus.textContent = 'Selesai! Siap digunakan di Kamera AR.';
    showToast('Berhasil disimpan! Silakan klik "Buka Kamera AR".');
  } catch (err) {
    console.error(err);
    showToast(`Gagal menyimpan: ${err.message}`);
  } finally {
    btnSave.disabled = false;
  }
});

btnReset.addEventListener('click', async () => {
  await clearCustomTargets();
  await initLoad();
  showToast('Dikembalikan ke target bawaan (default).');
});

async function initLoad() {
  const custom = await getAllCustomTargets();
  if (custom.length > 0) {
    targetsState = custom;
    storageBadge.textContent = 'Tersimpan di Browser (Custom)';
  } else {
    storageBadge.textContent = 'Mode Default (assets/targets.json)';
    try {
      const res = await fetch('../assets/targets.json', { cache: 'no-store' });
      const defaults = await res.json();
      targetsState = defaults.map((d) => ({
        id: d.id,
        title: d.title,
        type: d.type || 'video',
        targetUrl: `../${d.image.replace(/^\.\//, '')}`,
        resultUrl: `../${d.video.replace(/^\.\//, '')}`,
        resultFileName: d.video,
      }));
    } catch (_) {
      targetsState = [];
    }
  }
  renderList();
}

initLoad();
