// Escenario 3D: enseña un modelo .glb sobre una peana y deja girarlo.
import * as THREE from "./vendor/three/three.js";
import { GLTFLoader } from "./vendor/three/GLTFLoader.js";
import { OrbitControls } from "./vendor/three/OrbitControls.js";
import { RoomEnvironment } from "./vendor/three/RoomEnvironment.js";
import { MeshoptDecoder } from "./vendor/three/meshopt_decoder.js";

const ALTO = 2;               // el muñeco siempre mide 2 unidades, venga como venga el archivo
const CENTRO = new THREE.Vector3(0, ALTO * 0.46, 0);

export function crearEscenario(contenedor) {
  const render = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  render.setPixelRatio(Math.min(devicePixelRatio, 2));
  render.toneMapping = THREE.NeutralToneMapping;
  render.shadowMap.enabled = true;
  const lienzo = render.domElement;
  lienzo.tabIndex = 0;
  lienzo.setAttribute("role", "img");
  lienzo.setAttribute("aria-label", "Muñeco en 3D. Usa las flechas izquierda y derecha para girarlo");
  contenedor.prepend(lienzo);

  const escena = new THREE.Scene();
  const entorno = new THREE.PMREMGenerator(render);
  escena.environment = entorno.fromScene(new RoomEnvironment(), 0.04).texture;
  escena.environmentIntensity = 0.55;
  entorno.dispose();
  const luz = new THREE.DirectionalLight("#fff6ea", 2);
  luz.position.set(2.2, 4.5, 3.5);
  luz.castShadow = true;
  luz.shadow.mapSize.set(1024, 1024);
  luz.shadow.radius = 6;
  luz.shadow.bias = -0.0005;
  luz.shadow.normalBias = 0.02;
  Object.assign(luz.shadow.camera, { left: -2, right: 2, top: 2.6, bottom: -1.5 });
  const contraluz = new THREE.DirectionalLight("#dfeaff", 0.9);
  contraluz.position.set(-3, 3, -3);
  const peana = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.83, 0.06, 96), new THREE.MeshStandardMaterial({ color: "#dcdcd6", roughness: 0.75 }));
  peana.position.y = -0.03;
  const suelo = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), new THREE.ShadowMaterial({ opacity: 0.16 }));
  suelo.rotation.x = -Math.PI / 2;
  suelo.position.y = -0.06;
  peana.receiveShadow = suelo.receiveShadow = true;
  escena.add(luz, contraluz, peana, suelo);

  const camara = new THREE.PerspectiveCamera(26, 1, 0.1, 60);
  // La rueda del ratón sigue desplazando la página; con Ctrl o con dos dedos se acerca
  lienzo.addEventListener("wheel", (e) => { if (!e.ctrlKey) e.stopImmediatePropagation(); }, { capture: true });
  const control = new OrbitControls(camara, lienzo);
  lienzo.style.touchAction = "pan-y";
  control.enablePan = false;
  control.enableDamping = true;
  control.dampingFactor = 0.07;
  control.minPolarAngle = 1.05;
  control.maxPolarAngle = 1.6;
  control.target.copy(CENTRO);

  let distancia = 6;
  function medir() {
    const { clientWidth: w, clientHeight: h } = contenedor;
    if (!w || !h) return;
    render.setSize(w, h);
    camara.aspect = w / h;
    camara.updateProjectionMatrix();
    // Encaja el alto del muñeco y, en pantallas estrechas, el ancho de la peana
    const t = Math.tan(THREE.MathUtils.degToRad(camara.fov / 2));
    const nueva = Math.max((ALTO * 1.42) / 2 / t, 1.95 / 2 / t / camara.aspect);
    const lejos = camara.position.distanceTo(control.target) || nueva;
    const escala = camara.position.lengthSq() ? lejos / distancia : 1;
    distancia = nueva;
    control.minDistance = nueva * 0.45;
    control.maxDistance = nueva * 1.15;
    if (!camara.position.lengthSq()) camara.position.set(0, ALTO * 0.62, nueva);
    else camara.position.sub(control.target).setLength(nueva * escala).add(control.target);
  }
  const vigia = new ResizeObserver(medir);
  vigia.observe(contenedor);
  medir();

  // ---- Giro suave hacia una vista
  let destino = null;
  const angulo = () => Math.atan2(camara.position.x - control.target.x, camara.position.z - control.target.z);
  function ponerAngulo(a) {
    const d = camara.position.clone().sub(control.target), radio = Math.hypot(d.x, d.z);
    camara.position.set(control.target.x + Math.sin(a) * radio, camara.position.y, control.target.z + Math.cos(a) * radio);
  }
  control.addEventListener("start", () => (destino = null));
  lienzo.addEventListener("keydown", (e) => {
    const paso = { ArrowLeft: -0.35, ArrowRight: 0.35 }[e.key];
    if (paso) { e.preventDefault(); destino = (destino ?? angulo()) + paso; }
  });

  // ---- Modelo
  const pie = new THREE.Group();        // se mueve al respirar
  escena.add(pie);
  let modelo = null, mezclador = null, cargas = 0;
  const lector = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  function soltar(objeto) {
    objeto?.traverse((o) => {
      o.geometry?.dispose();
      for (const m of [o.material].flat().filter(Boolean)) {
        for (const v of Object.values(m)) if (v?.isTexture) v.dispose();
        m.dispose();
      }
    });
  }
  async function cargar(blob, giro = 0) {
    const turno = ++cargas;
    const gltf = await lector.parseAsync(await blob.arrayBuffer(), "");
    if (turno !== cargas) return soltar(gltf.scene), null;
    const nuevo = gltf.scene;
    let triangulos = 0;
    nuevo.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = o.receiveShadow = true;
      triangulos += (o.geometry.index?.count ?? o.geometry.attributes.position?.count ?? 0) / 3;
    });
    const caja = new THREE.Box3().setFromObject(nuevo), medida = caja.getSize(new THREE.Vector3());
    if (!triangulos || !(medida.y > 0)) { soltar(nuevo); throw new Error("el archivo no contiene ningún modelo visible."); }
    const k = ALTO / medida.y, centro = caja.getCenter(new THREE.Vector3());
    nuevo.position.sub(new THREE.Vector3(centro.x, caja.min.y, centro.z));
    const soporte = new THREE.Group();
    soporte.add(nuevo);
    soporte.scale.setScalar(k);
    soporte.rotation.y = giro;
    if (modelo) { pie.remove(modelo); soltar(modelo); }
    modelo = soporte;
    pie.add(soporte);
    mezclador = gltf.animations.length ? new THREE.AnimationMixer(nuevo) : null;
    mezclador?.clipAction(gltf.animations[0]).play();
    return { triangulos: Math.round(triangulos) };
  }

  // ---- Bucle: solo trabaja cuando se ve
  const quieto = matchMedia("(prefers-reduced-motion: reduce)");
  let antes = 0, tiempo = 0, parado = true, visible = true, cuadro = 0;
  function pintar(ahora) {
    const dt = Math.min(0.05, (ahora - antes) / 1000 || 0);
    antes = ahora;
    if (destino !== null) {
      const falta = Math.atan2(Math.sin(destino - angulo()), Math.cos(destino - angulo()));
      ponerAngulo(angulo() + falta * (1 - Math.exp(-dt * 7)));
      if (Math.abs(falta) < 0.003) destino = null;
    }
    if (!quieto.matches) {
      tiempo += dt;
      if (mezclador) mezclador.update(dt);
      else { pie.scale.set(1, 1 + Math.sin(tiempo * 1.9) * 0.005, 1); pie.rotation.y = Math.sin(tiempo * 0.7) * 0.03; }
    }
    control.update();
    render.render(escena, camara);
    cuadro = requestAnimationFrame(pintar);
  }
  function decidir() {
    cancelAnimationFrame(cuadro);
    if (!parado && visible) { antes = performance.now(); cuadro = requestAnimationFrame(pintar); }
  }
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; decidir(); }).observe(contenedor);

  return {
    cargar,
    pausar(si) { parado = si; if (!si) medir(); decidir(); },
    ver(a) { destino = a; },
    girarModelo(a) { if (modelo) modelo.rotation.y = a; },
    vaciar() { cargas++; if (modelo) { pie.remove(modelo); soltar(modelo); modelo = mezclador = null; } },
    get angulo() { return angulo(); },
    get tieneModelo() { return Boolean(modelo); },
  };
}
