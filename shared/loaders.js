import * as THREE from 'three';

/**
 * Load any browser-supported image (JPG, PNG, WebP, GIF, SVG, AVIF, BMP, etc.)
 * and normalize to a rasterized HTMLImageElement (max 1024px) for reliable MindAR compilation.
 */
export function loadAndNormalizeImage(src, maxDim = 1024) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const w = img.naturalWidth || img.width || 512;
      const h = img.naturalHeight || img.height || 512;
      const scale = Math.min(1, maxDim / Math.max(w, h));
      const targetW = Math.max(1, Math.round(w * scale));
      const targetH = Math.max(1, Math.round(h * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, targetW, targetH);

      const rasterImg = new Image();
      rasterImg.onload = () =>
        resolve({
          image: rasterImg,
          aspect: w / h,
          width: targetW,
          height: targetH,
        });
      rasterImg.onerror = () => resolve({ image: img, aspect: w / h, width: w, height: h });
      rasterImg.src = canvas.toDataURL('image/png');
    };
    img.onerror = () => reject(new Error(`Format gambar tidak dapat dimuat: ${src}`));
    img.src = src;
  });
}

/**
 * Load any Three.js 3D model (.glb, .gltf, .obj, .stl, .fbx),
 * normalize its scale & center so it sits cleanly on the AR photo plane.
 */
export async function load3DModel(url, fileName = '', options = {}) {
  const ext = (fileName || url).split('?')[0].split('.').pop().toLowerCase();
  let object3D;
  let animations = [];

  if (ext === 'glb' || ext === 'gltf') {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url);
    object3D = gltf.scene;
    animations = gltf.animations || [];
  } else if (ext === 'obj') {
    const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
    const loader = new OBJLoader();
    object3D = await loader.loadAsync(url);
  } else if (ext === 'stl') {
    const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
    const loader = new STLLoader();
    const geometry = await loader.loadAsync(url);
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({
      color: 0xd8e2ef,
      roughness: 0.4,
      metalness: 0.25,
    });
    object3D = new THREE.Mesh(geometry, material);
  } else if (ext === 'fbx') {
    const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
    const loader = new FBXLoader();
    object3D = await loader.loadAsync(url);
    animations = object3D.animations || [];
  } else {
    throw new Error(`Format 3D "${ext}" belum didukung. Gunakan .glb, .gltf, .obj, .stl, atau .fbx.`);
  }

  // Normalize bounding box to fit nicely over the photo (target width ~ 0.85)
  const box = new THREE.Box3().setFromObject(object3D);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const maxAxis = Math.max(size.x, size.y, size.z) || 1;
  const userScale = options.scale ?? 1;
  const normScale = (0.85 / maxAxis) * userScale;

  const wrapper = new THREE.Group();
  object3D.position.sub(center);
  object3D.scale.setScalar(normScale);

  // Lift slightly above photo plane so it doesn't clip through the image
  wrapper.add(object3D);
  wrapper.position.z = (size.z * normScale) * 0.5 + 0.02;

  // Apply user rotation (in degrees)
  wrapper.rotation.x = THREE.MathUtils.degToRad(options.rotX ?? 90);
  wrapper.rotation.y = THREE.MathUtils.degToRad(options.rotY ?? 0);
  wrapper.rotation.z = THREE.MathUtils.degToRad(options.rotZ ?? 0);

  let mixer = null;
  if (animations.length > 0) {
    mixer = new THREE.AnimationMixer(object3D);
    animations.forEach((clip) => mixer.clipAction(clip).play());
  }

  return { group: wrapper, mixer };
}
