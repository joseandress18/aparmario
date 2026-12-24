"use strict";

// ---------- Listas fijas (puedes cambiarlas a tu gusto) ----------
const CATEGORIAS_INICIALES = [
  "Pantalones de salir", "Pantalones de traje", "Vaqueros", "Pantalones de chándal",
  "Chándal completo", "Conjuntos", "Parte de arriba de chándal", "Sudaderas", "Chaquetas",
  "Jerseys", "Camisetas", "Camisetas de fútbol", "Calcetines", "Medias", "Ropa de fútbol",
];
const COLORES = ["Negro", "Blanco", "Gris", "Azul", "Azul marino", "Celeste", "Verde", "Rojo", "Burdeos",
  "Rosa", "Morado", "Amarillo", "Naranja", "Marrón", "Beige", "Varios colores"];
const TEMPORADAS = ["Todo el año", "Verano", "Entretiempo", "Invierno"];

// ---------- Estado y utilidades ----------
const $ = (selector, dentro = document) => dentro.querySelector(selector);
let sb, usuario;
let categorias = [], prendas = [];
let filtro = null;        // id de la categoría elegida, o null = todas
let busqueda = "";
const filtros = { color: "", temporada: "", ubicacion: "" };
let editando = null;      // prenda abierta en el formulario, o null = nueva
let fotoNueva = null;     // foto ya reducida, pendiente de subir
let procesoFoto = 0;      // para ignorar una foto si después se elige otra

function crear(etiqueta, props = {}, ...hijos) {
  const el = Object.assign(document.createElement(etiqueta), props);
  el.append(...hijos);
  return el;
}
function mostrar(vista) {
  for (const id of ["cargando", "vista-config", "vista-error", "vista-login", "vista-armario"]) $("#" + id).hidden = id !== vista;
}
let relojAviso;
function avisar(texto) {
  $("#aviso").textContent = texto;
  clearTimeout(relojAviso);
  relojAviso = setTimeout(() => ($("#aviso").textContent = ""), 3500);
}
// Las respuestas de Supabase traen { data, error }: si hay error, lo lanzamos
async function pedir(consulta) {
  const { data, error } = await consulta;
  if (error) throw error;
  return data;
}
function explicar(error) {
  console.error(error);
  const m = String(error?.message || error);
  if (/invalid login/i.test(m)) return "El correo o la contraseña no son correctos.";
  if (/email not confirmed/i.test(m)) return "Falta confirmar este usuario en Supabase.";
  if (error?.code === "PGRST204" || error?.code === "42703") return "Falta un paso en Supabase: ejecuta el archivo supabase/04_looks_capas.sql en el SQL Editor y vuelve a guardar.";
  if (/exceeded the maximum/i.test(m)) return "El archivo es demasiado grande.";
  if (/fetch|network/i.test(m)) return "No hay conexión con Supabase. Revisa internet o si el proyecto está en pausa.";
  if (error?.code === "23505") return "Ya tienes una categoría con ese nombre.";
  if (error?.code === "23503") return "Esa categoría tiene prendas o ya no existe. Recarga la página.";
  if (error?.code === "42P01" || error?.code === "PGRST205") return "Faltan las tablas: ejecuta el script SQL en Supabase.";
  return "Algo ha fallado: " + m;
}
// Desactiva el botón mientras se trabaja, para no guardar dos veces
async function ocupado(boton, texto, tarea) {
  const antes = boton.textContent;
  boton.disabled = true;
  boton.textContent = texto;
  try { return await tarea(); } finally { boton.disabled = false; boton.textContent = antes; }
}

// ---------- Fotos ----------
// Reduce la foto a 1200 px como máximo y la convierte a JPEG para ahorrar espacio
async function reducirFoto(archivo) {
  let img;
  try { img = await createImageBitmap(archivo, { imageOrientation: "from-image" }); }
  catch { throw new Error("no se puede leer esta foto. Prueba con una en JPG o PNG."); }
  const escala = Math.min(1, 1200 / Math.max(img.width, img.height));
  const lienzo = crear("canvas", { width: Math.max(1, Math.round(img.width * escala)), height: Math.max(1, Math.round(img.height * escala)) });
  const ctx = lienzo.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, lienzo.width, lienzo.height);
  ctx.drawImage(img, 0, 0, lienzo.width, lienzo.height);
  img.close();
  let foto;
  for (const calidad of [0.82, 0.7, 0.58]) {
    foto = await new Promise((ok) => lienzo.toBlob(ok, "image/jpeg", calidad));
    if (!foto) throw new Error("no se ha podido preparar la foto.");
    if (foto.size <= 220 * 1024) break;
  }
  return foto;
}

// Las fotos sin fondo se guardan en WebP o PNG; las normales, siempre en JPG
const esRecorte = (ruta) => /\.(webp|png)$/.test(ruta || "");
const extension = (blob) => ({ "image/webp": "webp", "image/png": "png" })[blob.type] || "jpg";

let trabajador = null;
function cerrarTrabajador() { trabajador?.terminate(); trabajador = null; }
function pedirMascara(pixeles, lado) {
  return new Promise((ok, mal) => {
    trabajador ??= new Worker("fondo-worker.js");
    const id = crypto.randomUUID(), actual = trabajador;
    const fallo = (texto) => { console.error(texto); if (trabajador === actual) cerrarTrabajador(); mal(new Error("no se ha podido quitar el fondo en este dispositivo. Puedes guardar la foto tal cual.")); };
    actual.onmessage = ({ data }) => { if (data.id === id) data.error ? fallo(data.error) : ok(data.mascara); };
    actual.onerror = (e) => fallo(e.message);
    actual.postMessage({ id, pixeles, lado });
  });
}
const LADO = 320;                         // tamaño con el que trabaja el modelo
async function separarFondo(img) {
  const mini = crear("canvas", { width: LADO, height: LADO }), m = mini.getContext("2d", { willReadFrequently: true });
  m.drawImage(img, 0, 0, LADO, LADO);
  const mascara = await pedirMascara(m.getImageData(0, 0, LADO, LADO).data, LADO);
  let min = Infinity, max = -Infinity;
  for (const v of mascara) { if (v < min) min = v; if (v > max) max = v; }
  // Convierte la máscara en transparencia y busca los bordes de la prenda
  const capa = m.createImageData(LADO, LADO);
  let x0 = LADO, y0 = LADO, x1 = -1, y1 = -1, cubiertos = 0;
  for (let p = 0; p < mascara.length; p++) {
    const a = limitar(((mascara[p] - min) / (max - min || 1) - 0.25) / 0.5, 0, 1);
    capa.data[p * 4 + 3] = a * 255;
    if (a < 0.5) continue;
    const x = p % LADO, y = (p - x) / LADO;
    cubiertos++;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  if (max < 0.3 || cubiertos < mascara.length * 0.01) throw new Error("no se distingue la prenda. Prueba con una foto más clara o con un fondo de otro color.");
  m.putImageData(capa, 0, 0);
  return { mini, x0, y0, x1, y1 };
}
async function quitarFondo(blob) {
  const img = await createImageBitmap(blob);
  const { mini, x0, y0, x1, y1 } = await separarFondo(img);
  return exportarRecorte(img, { x0: x0 - 3, y0: y0 - 3, x1: x1 + 4, y1: y1 + 4 }, mini);
}
// Recorta los márgenes y guarda con transparencia. "caja" va en píxeles de LADO x LADO
async function exportarRecorte(img, caja, mini) {
  const x0 = Math.max(0, caja.x0) / LADO, y0 = Math.max(0, caja.y0) / LADO;
  const ancho = (Math.min(LADO, caja.x1) / LADO - x0) * img.width, alto = (Math.min(LADO, caja.y1) / LADO - y0) * img.height;
  // WebP ocupa poco. Donde no se puede crear (algunos iPhone) se usa PNG más pequeño
  for (const [tipo, lado, limite] of [["image/webp", 1100, Infinity], ["image/png", 800, 700], ["image/png", 600, Infinity]]) {
    const k = Math.min(1, lado / Math.max(ancho, alto));
    const lienzo = crear("canvas", { width: Math.max(1, Math.round(ancho * k)), height: Math.max(1, Math.round(alto * k)) });
    const ctx = lienzo.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    const zona = [-x0 * img.width * k, -y0 * img.height * k, img.width * k, img.height * k];
    if (mini) { ctx.drawImage(mini, ...zona); ctx.globalCompositeOperation = "source-in"; }
    ctx.drawImage(img, ...zona);
    const foto = await new Promise((ok) => lienzo.toBlob(ok, tipo, 0.85));
    if (foto?.type === tipo && foto.size <= limite * 1024) { img.close(); return foto; }
  }
  throw new Error("no se ha podido preparar la foto sin fondo.");
}
// Si la foto ya viene sin fondo (PNG o WebP transparente), lo respeta. Si no, devuelve null
async function prepararTransparente(archivo) {
  if (!/png|webp|avif/.test(archivo.type)) return null;
  const img = await createImageBitmap(archivo).catch(() => null);
  if (!img) return null;
  const ctx = crear("canvas", { width: LADO, height: LADO }).getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, LADO, LADO);
  const { data } = ctx.getImageData(0, 0, LADO, LADO);
  let vacios = 0;
  const caja = { x0: LADO, y0: LADO, x1: 0, y1: 0 };
  for (let p = 0; p < LADO * LADO; p++) {
    const a = data[p * 4 + 3], x = p % LADO, y = (p - x) / LADO;
    if (a < 128) vacios++;
    if (a > 25) { caja.x0 = Math.min(caja.x0, x - 1); caja.x1 = Math.max(caja.x1, x + 2); caja.y0 = Math.min(caja.y0, y - 1); caja.y1 = Math.max(caja.y1, y + 2); }
  }
  if (vacios < LADO * LADO * 0.02 || caja.x1 === 0) { img.close(); return null; }
  return exportarRecorte(img, caja);
}

// Descarga cada foto una sola vez y la guarda en el navegador, para gastar menos datos
const enlacesFotos = new Map();
function enlaceFoto(ruta) {
  if (!enlacesFotos.has(ruta)) {
    const promesa = leerFoto(ruta).then((blob) => URL.createObjectURL(blob));
    promesa.catch(() => enlacesFotos.delete(ruta));
    enlacesFotos.set(ruta, promesa);
  }
  return enlacesFotos.get(ruta);
}
async function leerFoto(ruta) {
  const cache = await window.caches?.open("aparmario-fotos").catch(() => null);
  const clave = "/_fotos/" + ruta;
  const guardada = await cache?.match(clave);
  if (guardada) return guardada.blob();
  const blob = await pedir(sb.storage.from("fotos").download(ruta));
  await cache?.put(clave, new Response(blob)).catch(() => {});
  return blob;
}
async function borrarFoto(ruta) {
  if (!ruta) return;
  // Si falla, solo queda un archivo suelto: no molestamos con un error
  try { await pedir(sb.storage.from("fotos").remove([ruta])); } catch (e) { console.warn("Foto sin borrar", ruta, e); }
  const enlace = enlacesFotos.get(ruta);
  enlacesFotos.delete(ruta);
  imagenes.delete(ruta);
  enlace?.then(URL.revokeObjectURL, () => {});
  try { await (await caches.open("aparmario-fotos")).delete("/_fotos/" + ruta); } catch {}
}
// Las fotos se cargan cuando están a punto de verse
const observador = new IntersectionObserver((entradas) => {
  for (const { isIntersecting, target } of entradas) {
    if (!isIntersecting) continue;
    observador.unobserve(target);
    enlaceFoto(target.dataset.foto).then(
      (url) => {
        target.replaceChildren(crear("img", { src: url, alt: "" }));
        // Si lleva capucha, la percha queda por dentro y solo asoma el gancho
        const { foto, percha } = target.dataset;
        if (percha === "hombros") medirHombros(foto).then(() => { if (hombros.get(foto) > 0.2) target.dataset.percha = "capucha"; }, console.warn);
      },
      () => (target.textContent = "Foto no disponible"));
  }
}, { rootMargin: "300px" });

// ---------- Cargar datos ----------
async function leerPrendas() {
  const todas = [];
  for (let desde = 0; ; desde += 1000) {   // Supabase entrega 1000 filas como máximo
    const tanda = await pedir(sb.from("prendas").select("*").order("creada", { ascending: false }).order("id").range(desde, desde + 999));
    todas.push(...tanda);
    if (tanda.length < 1000) return todas;
  }
}
const leerCategorias = () => pedir(sb.from("categorias").select("*").order("orden").order("creada"));

async function abrirArmario(sesion) {
  usuario = sesion.user;
  mostrar("cargando");
  try {
    [categorias, prendas] = await Promise.all([leerCategorias(), leerPrendas(), leerLooks(), leerAvatar()]);
    if (!categorias.length) {
      await pedir(sb.from("categorias").upsert(
        CATEGORIAS_INICIALES.map((nombre, orden) => ({ nombre, orden, user_id: usuario.id })),
        { onConflict: "user_id,nombre", ignoreDuplicates: true }));
      categorias = await leerCategorias();
    }
    ponerAdmin(sessionStorage.getItem("aparmario-admin") === "1");
    aplicarRuta();
    mostrar("vista-armario");
  } catch (e) {
    $("#texto-error").textContent = explicar(e);
    mostrar("vista-error");
  }
}

// ---------- Buscar y filtrar ----------
const SIN_INDICAR = "\u0000sin";
// "Cajón 2" y "cajon 2" cuentan como lo mismo
const normalizar = (t) => (t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim().replace(/\s+/g, " ");
const hayFiltros = () => Boolean(normalizar(busqueda) || Object.values(filtros).some(Boolean));

function coincide(p) {
  for (const [campo, valor] of Object.entries(filtros)) {
    if (valor && (normalizar(p[campo]) || SIN_INDICAR) !== valor) return false;
  }
  const categoria = categorias.find((c) => c.id === p.categoria_id)?.nombre;
  const texto = normalizar([p.nombre, categoria, p.color, p.temporada, p.ubicacion, p.notas].filter(Boolean).join(" "));
  return normalizar(busqueda).split(" ").every((palabra) => texto.includes(palabra));
}
// En cada desplegable solo salen los valores que usan tus prendas
function pintarFiltros() {
  let activos = 0;
  for (const campo of Object.keys(filtros)) {
    const valores = new Map();
    for (const p of prendas) if (normalizar(p[campo]) && !valores.has(normalizar(p[campo]))) valores.set(normalizar(p[campo]), p[campo]);
    const lista = [...valores].sort((a, b) => a[1].localeCompare(b[1], "es", { numeric: true }));
    if (prendas.some((p) => !normalizar(p[campo]))) lista.push([SIN_INDICAR, "Sin indicar"]);
    if (!lista.some(([valor]) => valor === filtros[campo])) filtros[campo] = "";
    const select = $(`[data-filtro=${campo}]`);
    select.replaceChildren(new Option("Todos", ""), ...lista.map(([valor, texto]) => new Option(texto, valor)));
    if (campo === "temporada") select.options[0].text = "Todas";
    select.value = filtros[campo];
    if (filtros[campo]) activos++;
  }
  $("#btn-filtros").textContent = activos ? `Filtros (${activos})` : "Filtros";
  $("#btn-filtros").classList.toggle("activo", activos > 0);
}
function limpiarFiltros() {
  busqueda = $("#buscar").value = "";
  for (const campo of Object.keys(filtros)) filtros[campo] = "";
}
$("#buscar").addEventListener("input", (e) => { busqueda = e.target.value; pintar(); });
$("#buscar").addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.blur(); });   // esconde el teclado del móvil
$("#btn-filtros").addEventListener("click", (e) => {
  const panel = $("#filtros");
  panel.hidden = !panel.hidden;
  e.currentTarget.setAttribute("aria-expanded", !panel.hidden);
});
for (const s of document.querySelectorAll("[data-filtro]")) s.addEventListener("change", () => { filtros[s.dataset.filtro] = s.value; pintar(); });
$("#btn-limpiar").addEventListener("click", () => { limpiarFiltros(); pintar(); });

// ---------- Pintar el armario ----------
function pintar() {
  observador.disconnect();
  ({ inicio: pintarInicio, prendas: pintarRopa, ficha: pintarFicha, looks: pintarLooks })[seccion]();
}
const nombreCategoria = (id) => categorias.find((c) => c.id === id)?.nombre ?? "";
const deCategoria = (id) => prendas.filter((p) => p.categoria_id === id);
// Cada tipo de prenda cuelga de su percha
function marcoDe(p) {
  const marco = crear("span", { className: "marco", textContent: p.foto ? "" : "Sin foto" });
  if (p.foto) marco.dataset.foto = p.foto;
  marco.classList.toggle("recorte", esRecorte(p.foto));
  const percha = perchaDe(p);
  if (percha) marco.dataset.percha = percha;
  return marco;
}
function marcoVisible(p) {
  const marco = marcoDe(p);
  if (p.foto) observador.observe(marco);
  return marco;
}
const vacio = (titulo, texto, ...mas) => crear("div", { className: "vacio" }, crear("h2", { textContent: titulo }), crear("p", { textContent: texto }), ...mas);
function avisoArmarioVacio() {
  const boton = crear("button", { type: "button", className: "boton principal", textContent: admin ? "Añadir prenda" : "Entrar como administrador", onclick: () => (admin ? abrirPrenda(null) : pedirAdmin()) });
  return vacio("Tu armario está vacío", admin ? "Añade la primera prenda. Si la foto ya viene sin fondo, mejor." : "Entra como administrador para añadir tus prendas.", boton);
}

function pintarInicio() {
  const zona = $("#inicio-cuerpo");
  $("#escena-datos").textContent = `${contar(prendas.length, "prenda", "prendas")} / ${contar(looks.length, "look", "looks")}`;
  if (!prendas.length) return zona.replaceChildren(avisoArmarioVacio());
  // En portada, la última prenda con foto (mejor si está recortada)
  const ultima = prendas.find((p) => esRecorte(p.foto)) || prendas.find((p) => p.foto) || prendas[0];
  const portada = crear("a", { className: "portada", href: "#/p/" + ultima.id },
    crear("span", { className: "nuevo", textContent: "Nuevo", ariaHidden: "true" }),
    ultima.foto ? rellenarFoto(crear("span", { className: "muestra" }), ultima) : "",
    crear("span", { className: "pie", textContent: ultima.nombre }));
  const tiendas = categorias.filter((c) => deCategoria(c.id).length).map((c) => {
    const suyas = deCategoria(c.id);
    return crear("a", { className: "tienda", href: "#/c/" + c.id }, marcoVisible(suyas.find((p) => p.foto) || suyas[0]),
      crear("strong", {}, c.nombre, crear("span", { textContent: suyas.length })));
  });
  zona.replaceChildren(portada, crear("nav", { className: "tiendas", ariaLabel: "Categorías" }, ...tiendas));
}

// El vídeo solo se mueve en la portada. Si el dispositivo pide menos movimiento o ahorrar datos, queda la imagen fija
const video = $("#video-portada");
const videoQuieto = matchMedia("(prefers-reduced-motion: reduce)").matches || Boolean(navigator.connection?.saveData);
function moverVideo() {
  if (seccion === "inicio" && !videoQuieto) video.play().catch(() => {});   // algunos móviles no dejan en modo ahorro
  else video.pause();
}

function pintarRopa() {
  pintarFiltros();
  const filtrando = hayFiltros(), nombre = nombreCategoria(filtro);
  const coinciden = filtrando ? prendas.filter(coincide) : prendas;
  const elegidas = filtro ? coinciden.filter((p) => p.categoria_id === filtro) : coinciden;
  $("#titulo-ropa").textContent = nombre || "Toda la ropa";
  $("#total").textContent = elegidas.length;
  $("#resumen").hidden = !filtrando;
  const armario = $("#armario");
  if (!elegidas.length) {
    armario.replaceChildren(!prendas.length ? avisoArmarioVacio()
      : filtrando ? vacio(nombre ? `Nada coincide en «${nombre}»` : "Ninguna prenda coincide", "Prueba con menos palabras o quita algún filtro.",
          ...(coinciden.length ? [crear("a", { className: "enlace subrayado", href: "#/ropa", textContent: `Ver ${coinciden.length} en toda la ropa` })] : []))
      : vacio(`No hay nada en «${nombre}»`, "Cuando añadas prendas a esta categoría, aparecerán aquí."));
    return;
  }
  const grupos = categorias.map((c) => [c, elegidas.filter((p) => p.categoria_id === c.id)]).filter(([, suyas]) => suyas.length);
  armario.replaceChildren(...grupos.map(([c, suyas]) => crear("section", { className: "barra" },
    ...(filtro ? [] : [crear("h2", { textContent: c.nombre })]),
    crear("ul", { className: "colgadas" }, ...suyas.map(tarjeta)))));
}

function pintarFicha() {
  const p = buscarPrenda(fichaId);
  if (!p) return navegar("#/ropa", true);
  const datos = [["Color", p.color], ["Temporada", p.temporada], ["Dónde está", p.ubicacion], ["Notas", p.notas]].filter(([, v]) => v);
  const otras = deCategoria(p.categoria_id).filter((x) => x !== p).slice(0, 8);
  let marco = marcoVisible(p), detras = false;
  const girar = crear("button", { type: "button", className: "boton", textContent: "Ver detrás", hidden: !p.foto_detras });
  girar.onclick = () => {
    detras = !detras;
    const otro = marcoVisible(detras ? { ...p, foto: p.foto_detras } : p);
    marco.replaceWith(otro);
    marco = otro;
    girar.textContent = detras ? "Ver delante" : "Ver detrás";
  };
  const fotos = crear("div", { className: "ficha-fotos" }, marco, girar);
  if (p.foto_detras) fotos.addEventListener("click", (e) => { if (e.target !== girar) girar.click(); });
  $("#ficha").replaceChildren(
    crear("article", { className: "ficha" }, fotos,
      crear("div", { className: "ficha-datos" },
        crear("a", { className: "enlace subrayado", href: "#/c/" + p.categoria_id, textContent: nombreCategoria(p.categoria_id) }),
        crear("h1", { textContent: p.nombre }),
        crear("dl", {}, ...datos.flatMap(([k, v]) => [crear("dt", { textContent: k }), crear("dd", { textContent: v })])),
        crear("div", { className: "ficha-botones" },
          crear("button", { type: "button", className: "boton principal", textContent: "Crear look con esta prenda", hidden: !zonaDe(p), onclick: () => { abrirLook(null); ponerPrenda(p); navegar("#/looks"); } }),
          crear("button", { type: "button", className: "boton solo-admin", textContent: "Editar", onclick: () => abrirPrenda(p) })))),
    ...(otras.length ? [crear("section", { className: "barra" }, crear("h2", { textContent: "Más en " + nombreCategoria(p.categoria_id) }), crear("ul", { className: "colgadas" }, ...otras.map(tarjeta)))] : []));
}

// Reutiliza las tarjetas ya creadas para que las fotos no parpadeen al buscar
const tarjetas = new WeakMap();
function tarjeta(p) {
  if (!tarjetas.has(p)) tarjetas.set(p, crearTarjeta(p));
  const li = tarjetas.get(p), marco = $(".marco", li);
  if (p.foto && !$("img", marco)) observador.observe(marco);
  return li;
}
function crearTarjeta(p) {
  // Como administrador se edita; como usuario se ve la ficha
  const boton = crear("button", { type: "button", className: "prenda", onclick: () => (admin ? abrirPrenda(p) : navegar("#/p/" + p.id)) }, marcoDe(p), crear("strong", { textContent: p.nombre }));
  const detalle = [p.color, p.ubicacion].filter(Boolean).join(", ");
  if (detalle) boton.append(crear("small", { textContent: detalle }));
  return crear("li", {}, boton);
}

// ---------- Formulario de prenda ----------
const dlgPrenda = $("#dlg-prenda"), formPrenda = $("#form-prenda");
const opciones = (lista, vacio) => [new Option(vacio, ""), ...lista.map((t) => new Option(t, t))];

let urlPrevia = null;
let fotoBase = null;      // foto con fondo: { blob, nueva }
let recorte = null;       // la misma foto sin fondo, si se ha pedido
let sinFondo = false;     // cuál de las dos se está viendo
function pintarFondo(estado = "") {
  $("#btn-fondo").hidden = !fotoBase;
  $("#btn-fondo").textContent = sinFondo ? "Volver a la original" : "Quitar fondo";
  $("#estado-fondo").textContent = estado;
}
function usarFoto(blob, esSinFondo) {
  sinFondo = esSinFondo;
  fotoNueva = esSinFondo || fotoBase.nueva ? blob : null;
  if (urlPrevia) URL.revokeObjectURL(urlPrevia);
  ponerPrevia((urlPrevia = URL.createObjectURL(blob)), esSinFondo);
  pintarFondo();
}
function ponerPrevia(url, esSinFondo = false) {
  $("#previa").classList.toggle("recorte", esSinFondo);
  $("#previa").hidden = !url;
  if (url) $("#previa").src = url; else $("#previa").removeAttribute("src");
  $("#texto-foto").textContent = url ? "Cambiar foto" : "Elegir o hacer una foto";
}
let fotoDetras = null, urlDetras = null;      // foto real por detrás, pendiente de subir
function ponerDetras(url, esSinFondo) {
  const img = $("#previa-foto-detras");
  img.hidden = !url;
  img.classList.toggle("recorte", Boolean(esSinFondo));
  if (url) img.src = url; else img.removeAttribute("src");
  $("#texto-foto-detras").textContent = url ? "Cambiar foto de detrás" : "Añadir foto de detrás";
}
const prepararFoto = async (archivo) => await prepararTransparente(archivo) || reducirFoto(archivo);
$("#campo-foto-detras").addEventListener("change", async (e) => {
  const archivo = e.target.files[0], turno = procesoFoto, guardar = $("[type=submit]", formPrenda);
  e.target.value = "";
  if (!archivo || guardando) return;
  $(".error", formPrenda).textContent = "";
  guardar.disabled = true;
  try {
    const foto = await prepararFoto(archivo);
    if (turno !== procesoFoto) return;
    fotoDetras = foto;
    if (urlDetras) URL.revokeObjectURL(urlDetras);
    ponerDetras((urlDetras = URL.createObjectURL(foto)), foto.type !== "image/jpeg");
  } catch (err) { if (turno === procesoFoto) $(".error", formPrenda).textContent = explicar(err); }
  finally { if (turno === procesoFoto) guardar.disabled = false; }
});
function abrirPrenda(p) {
  editando = p;
  fotoNueva = null;
  const turno = ++procesoFoto;
  formPrenda.reset();
  $(".error", formPrenda).textContent = "";
  $("#titulo-prenda").textContent = p ? "Editar prenda" : "Añadir prenda";
  $("#btn-borrar").hidden = !p;
  const f = formPrenda.elements;
  f.categoria_id.replaceChildren(new Option("Elige una", ""), ...categorias.map((c) => new Option(c.nombre, c.id)));
  f.color.replaceChildren(...opciones(COLORES, "Sin indicar"));
  f.temporada.replaceChildren(...opciones(TEMPORADAS, "Sin indicar"));
  $("#ubicaciones").replaceChildren(...[...new Set(prendas.map((x) => x.ubicacion).filter(Boolean))].map((u) => new Option(u, u)));
  f.categoria_id.value = p?.categoria_id ?? filtro ?? "";
  for (const campo of ["nombre", "color", "temporada", "ubicacion", "notas"]) f[campo].value = p?.[campo] ?? "";
  f.zona.value = p?.zona ?? (conCapas(p) ? "" : zonaSegunCategoria(f.categoria_id.value));
  zonaTocada = Boolean(p?.zona) || conCapas(p);
  capasNuevas = {};
  $("#estado-capas").textContent = "";
  pintarCapas();
  fotoDetras = null;
  ponerDetras(null);
  if (p?.foto_detras) enlaceFoto(p.foto_detras).then((url) => { if (editando === p && !fotoDetras) ponerDetras(url, esRecorte(p.foto_detras)); }, () => {});
  ponerPrevia(null);
  fotoBase = recorte = null;
  sinFondo = false;
  pintarFondo();
  if (p?.foto) Promise.all([enlaceFoto(p.foto), leerFoto(p.foto)]).then(([url, blob]) => {
    if (turno !== procesoFoto) return;
    ponerPrevia(url, esRecorte(p.foto));
    if (!esRecorte(p.foto)) fotoBase = { blob, nueva: false };
    pintarFondo();
  }, () => {});
  dlgPrenda.showModal();
}

$("#campo-foto").addEventListener("change", async (e) => {
  const archivo = e.target.files[0];
  e.target.value = "";     // permite volver a elegir la misma foto
  if (!archivo) return;
  const turno = ++procesoFoto, guardar = $("[type=submit]", formPrenda), error = $(".error", formPrenda);
  error.textContent = "";
  guardar.disabled = true;
  $("#texto-foto").textContent = "Preparando foto…";
  try {
    const lista = await prepararTransparente(archivo);
    const foto = lista || await reducirFoto(archivo);
    if (turno !== procesoFoto) return;
    fotoBase = lista ? null : { blob: foto, nueva: true };
    recorte = null;
    usarFoto(foto, Boolean(lista));
    if (lista) pintarFondo("Ya viene sin fondo: se guarda así.");
  } catch (err) {
    if (turno !== procesoFoto) return;
    error.textContent = explicar(err);
    $("#texto-foto").textContent = $("#previa").hidden ? "Elegir o hacer una foto" : "Cambiar foto";
  } finally {
    if (turno === procesoFoto) guardar.disabled = false;
  }
});

$("#btn-fondo").addEventListener("click", async () => {
  if (guardando || !fotoBase) return;
  const error = $(".error", formPrenda), guardar = $("[type=submit]", formPrenda), boton = $("#btn-fondo");
  error.textContent = "";
  if (sinFondo) return usarFoto(fotoBase.blob, false);
  if (recorte) return usarFoto(recorte, true);
  const turno = ++procesoFoto;
  guardar.disabled = boton.disabled = true;
  pintarFondo("Quitando el fondo… La primera vez tarda más.");
  try {
    const foto = await quitarFondo(fotoBase.blob);
    if (turno !== procesoFoto) return;
    recorte = foto;
    usarFoto(foto, true);
  } catch (err) {
    if (turno !== procesoFoto) return;
    pintarFondo();
    error.textContent = explicar(err);
  } finally {
    if (turno === procesoFoto) guardar.disabled = false;
    boton.disabled = false;
  }
});

// Imágenes de muñeco de la prenda: se ven ya puestas para comprobar que encajan
let capasNuevas = {}, zonaTocada = false;      // capasNuevas: { delante, detras }, pendientes de subir
function pintarCapas() {
  const zona = formPrenda.elements.zona.value;
  $("#capas-prenda").hidden = !zona;
  for (const lado of ["delante", "detras"]) {
    const capa = capasNuevas[lado]?.lienzo || editando?.["muneco_" + lado];
    componer($("#previa-" + lado), lado, zona && capa ? { [zona]: capa } : {}).catch(console.warn);
    $("#texto-" + lado).textContent = (lado === "delante" ? "Delante" : "Detrás") + (capa ? " ✓" : "");
  }
}
formPrenda.elements.zona.addEventListener("change", () => { zonaTocada = true; pintarCapas(); });
formPrenda.elements.categoria_id.addEventListener("change", (e) => {
  if (zonaTocada) return;
  formPrenda.elements.zona.value = zonaSegunCategoria(e.target.value);
  pintarCapas();
});
for (const lado of ["delante", "detras"]) $("#capa-" + lado).addEventListener("change", async (e) => {
  const archivo = e.target.files[0], turno = procesoFoto, guardar = $("[type=submit]", formPrenda), estado = $("#estado-capas");
  e.target.value = "";
  if (!archivo || guardando) return;
  $(".error", formPrenda).textContent = "";
  estado.textContent = "Preparando imagen…";
  guardar.disabled = true;
  try {
    const capa = await prepararCapa(archivo, formPrenda.elements.zona.value);
    if (turno !== procesoFoto) return;
    capasNuevas[lado] = capa;
    estado.textContent = capa.notas.length ? `Revisa la imagen: ${capa.notas.join(" y ")}. Si aquí se ve bien puesta, puedes guardarla.` : "Encaja bien.";
    pintarCapas();
  } catch (err) {
    if (turno !== procesoFoto) return;
    estado.textContent = "";
    $(".error", formPrenda).textContent = explicar(err);
  } finally { if (turno === procesoFoto) guardar.disabled = false; }
});

let guardando = false;
const CAMPOS_FOTO = ["foto", "foto_detras", "muneco_delante", "muneco_detras"];
// Sube las imágenes, guarda la prenda y borra las imágenes que se han sustituido. Si algo falla, no deja archivos sueltos
async function guardarPrenda(original, datos, blobs) {
  const subidas = [];
  try {
    for (const [campo, blob] of Object.entries(blobs)) if (blob) subidas.push((datos[campo] = await subirFoto(blob)));
    const tabla = sb.from("prendas");
    const fila = await pedir((original ? tabla.update(datos).eq("id", original.id) : tabla.insert(datos)).select().single());
    if (original) prendas = prendas.map((p) => (p.id === fila.id ? fila : p)); else prendas.unshift(fila);
    if (original) for (const [campo, blob] of Object.entries(blobs)) if (blob) borrarFoto(original[campo]);
    return fila;
  } catch (e) { subidas.forEach(borrarFoto); throw e; }
}
formPrenda.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (guardando) return;
  guardando = true;
  const error = $(".error", formPrenda), f = formPrenda.elements, original = editando;
  error.textContent = "";
  try {
    await ocupado($("[type=submit]", formPrenda), "Guardando…", async () => {
      const datos = { nombre: f.nombre.value.trim(), categoria_id: f.categoria_id.value };
      if (!datos.nombre) throw new Error("ponle un nombre a la prenda.");
      for (const campo of ["color", "temporada", "ubicacion", "notas"]) datos[campo] = f[campo].value.trim() || null;
      const zona = f.zona.value, hayCapas = Boolean(capasNuevas.delante || capasNuevas.detras);
      if (zona && hayCapas && !["delante", "detras"].every((lado) => capasNuevas[lado] || original?.["muneco_" + lado])) throw new Error("para que salga en Looks hacen falta las dos imágenes: delante y detrás.");
      if ((zona && hayCapas) || conCapas(original)) datos.zona = zona || null;
      const capa = (lado) => (zona ? capasNuevas[lado]?.blob : null);
      const fila = await guardarPrenda(original, datos, { foto: fotoNueva, foto_detras: fotoDetras, muneco_delante: capa("delante"), muneco_detras: capa("detras") });
      if (!coincide(fila)) limpiarFiltros();   // que la prenda recién guardada siempre se vea
    });
    dlgPrenda.close();
    if (filtro && filtro !== f.categoria_id.value) navegar("#/c/" + f.categoria_id.value); else pintar();
    avisar(original ? "Cambios guardados" : "Prenda añadida");
  } catch (err) {
    error.textContent = explicar(err);
  } finally { guardando = false; }
});

$("#btn-borrar").addEventListener("click", async () => {
  const p = editando, usos = usosEnLooks(p.id);
  const aviso = usos ? ` También desaparecerá de ${usos === 1 ? "1 look" : usos + " looks"}.` : "";
  if (guardando || !confirm(`¿Borrar «${p.nombre}»?${aviso} No se puede deshacer.`)) return;
  guardando = true;
  try {
    await ocupado($("#btn-borrar"), "Borrando…", () => pedir(sb.from("prendas").delete().eq("id", p.id)));
    CAMPOS_FOTO.forEach((campo) => borrarFoto(p[campo]));
    prendas = prendas.filter((x) => x.id !== p.id);
    dlgPrenda.close();
    pintar();
    avisar("Prenda borrada");
  } catch (err) { $(".error", formPrenda).textContent = explicar(err); }
  finally { guardando = false; }
});
// No cerrar a mitad de un guardado; al cerrar, descartar la foto pendiente
dlgPrenda.addEventListener("cancel", (e) => { if (guardando && e.target === dlgPrenda) e.preventDefault(); });
dlgPrenda.addEventListener("close", () => { procesoFoto++; cerrarTrabajador(); $("#btn-fondo").disabled = false; fotoNueva = null; fotoDetras = null; capasNuevas = {}; $("[type=submit]", formPrenda).disabled = false; });

// ---------- Añadir varias ----------
// Agrupa los archivos por su nombre: "sudadera-gris_real_delante", "sudadera-gris_muneco_detras"…
const dlgVarias = $("#dlg-varias");
let grupos = [];
const LADOS = { delante: "delante", frente: "delante", frontal: "delante", detras: "detras", atras: "detras", espalda: "detras", espaldas: "detras" };
const CLASES = { real: "real", foto: "real", muneco: "muneco", avatar: "muneco", "2d": "muneco", "3d": "muneco" };
// Solo mira las últimas palabras, para no confundirse con "camiseta-real-madrid"
function leerNombre(archivo) {
  const palabras = archivo.name.replace(/\.[^.]+$/, "").replace(/\s*\(\d+\)$/, "").split(/[\s_.-]+/).filter(Boolean);
  let lado, clase;
  while (palabras.length > 1) {
    const ultima = normalizar(palabras.at(-1));
    if (!lado && LADOS[ultima]) lado = LADOS[ultima];
    else if (!clase && CLASES[ultima]) clase = CLASES[ultima];
    else break;
    palabras.pop();
  }
  const nombre = palabras.join(" ").slice(0, 80);
  const campo = (clase || "real") === "real" ? (lado === "detras" ? "foto_detras" : "foto") : lado && "muneco_" + lado;
  return { nombre: nombre.charAt(0).toUpperCase() + nombre.slice(1), campo };
}
// "Sudadera gris" va a "Sudaderas"; "Camiseta fútbol Betis", a "Camisetas de fútbol"
function adivinarCategoria(nombre) {
  const raiz = (t) => normalizar(t).split(" ").filter((x) => x.length > 2).map((x) => x.replace(/e?s$/, ""));
  const suyas = raiz(nombre);
  let mejor = "", puntos = 0;
  for (const c of categorias) {
    const partes = raiz(c.nombre), iguales = partes.filter((x) => suyas.includes(x)).length;
    if (!iguales || !suyas.includes(partes[0])) continue;
    const valor = iguales * 10 - partes.length;
    if (valor > puntos) { mejor = c.id; puntos = valor; }
  }
  return mejor;
}
const TEXTO_CAMPO = { foto: "real delante", foto_detras: "real detrás", muneco_delante: "muñeco delante", muneco_detras: "muñeco detrás" };
function pintarGrupos(notas = []) {
  $("#lista-varias").replaceChildren(...grupos.map((g) => {
    const nombre = crear("input", { value: g.nombre, maxLength: 80, ariaLabel: "Nombre", oninput: (e) => (g.nombre = e.target.value) });
    const cual = crear("select", { ariaLabel: "Categoría de " + g.nombre, onchange: (e) => (g.categoria = e.target.value) }, new Option("Elige categoría", ""), ...categorias.map((c) => new Option(c.nombre, c.id)));
    cual.value = g.categoria;
    const hay = CAMPOS_FOTO.filter((c) => g.blobs[c]).map((c) => TEXTO_CAMPO[c]).join(", ");
    return crear("li", {}, g.url ? crear("img", { src: g.url, alt: "" }) : crear("span"),
      crear("div", {}, nombre, cual, crear("small", { textContent: (g.original ? "Ya la tienes: se actualizará. " : "") + "Imágenes: " + hay }),
        ...g.notas.map((n) => crear("small", { className: "error", textContent: n }))),
      crear("button", { type: "button", className: "cerrar", ariaLabel: "Quitar " + g.nombre, textContent: "×", onclick: () => { if (guardando) return; grupos = grupos.filter((x) => x !== g); URL.revokeObjectURL(g.url); pintarGrupos(); } }));
  }));
  if (notas.length) $("#error-varias").textContent = notas.join(" ");
  $("#btn-guardar-varias").hidden = !grupos.length;
  $("#btn-guardar-varias").textContent = `Guardar ${contar(grupos.length, "prenda", "prendas")}`;
}
function vaciarGrupos() { for (const g of grupos) URL.revokeObjectURL(g.url); grupos = []; }
$("#btn-varias").addEventListener("click", () => {
  vaciarGrupos();
  $("#error-varias").textContent = $("#estado-varias").textContent = "";
  pintarGrupos();
  dlgVarias.showModal();
});
$("#btn-elegir-varias").addEventListener("click", () => $("#campo-varias").click());
$("#campo-varias").addEventListener("change", async (e) => {
  const archivos = [...e.target.files], notas = [];
  e.target.value = "";
  if (!archivos.length || guardando) return;
  guardando = true;
  $("#error-varias").textContent = "";
  try {
    await ocupado($("#btn-elegir-varias"), "Preparando…", async () => {
      for (const [i, archivo] of archivos.entries()) {
        $("#estado-varias").textContent = `Imagen ${i + 1} de ${archivos.length}`;
        const { nombre, campo } = leerNombre(archivo);
        if (!campo) { notas.push(`«${archivo.name}»: falta poner «delante» o «detras» al final del nombre.`); continue; }
        let g = grupos.find((x) => x.clave === normalizar(nombre));
        const nuevo = !g;
        if (nuevo) {
          const original = prendas.find((p) => normalizar(p.nombre) === normalizar(nombre));
          g = { clave: normalizar(nombre), nombre: original?.nombre || nombre, original, categoria: original?.categoria_id || adivinarCategoria(nombre), blobs: {}, notas: [] };
        }
        try {
          if (campo.startsWith("muneco")) {
            const { blob, notas: avisos } = await prepararCapa(archivo, g.original?.zona || (g.categoria && zonaSegunCategoria(g.categoria)));
            g.blobs[campo] = blob;
            if (avisos.length) g.notas.push(`Muñeco ${campo === "muneco_detras" ? "detrás" : "delante"}: ${avisos.join(" y ")}.`);
          } else g.blobs[campo] = await prepararFoto(archivo);
          if (nuevo) grupos.push(g);
        } catch (err) { notas.push(`«${archivo.name}»: ${err.message}`); }
      }
    });
    for (const g of grupos) {
      const portada = g.blobs.foto || g.blobs.muneco_delante || Object.values(g.blobs)[0];
      URL.revokeObjectURL(g.url);
      g.url = URL.createObjectURL(portada);
      const uno = ["delante", "detras"].filter((l) => !g.blobs["muneco_" + l] && !g.original?.["muneco_" + l]);
      g.notas = g.notas.filter((n) => !n.startsWith("Falta"));
      if (uno.length === 1) g.notas.push(`Falta la imagen de muñeco ${uno[0] === "detras" ? "por detrás" : "por delante"}: sin ella no saldrá en Looks.`);
    }
  } finally {
    guardando = false;
    $("#estado-varias").textContent = "";
    pintarGrupos(notas);
  }
});
$("#btn-guardar-varias").addEventListener("click", async () => {
  if (guardando) return;
  const error = $("#error-varias"), mal = grupos.filter((g) => !g.categoria || !g.nombre.trim());
  error.textContent = mal.length ? `Falta el nombre o la categoría en: ${mal.map((g) => g.nombre || "sin nombre").join(", ")}.` : "";
  if (mal.length) return;
  guardando = true;
  let hechas = 0;
  const total = grupos.length;
  try {
    await ocupado($("#btn-guardar-varias"), "Guardando…", async () => {
      while (grupos.length) {
        const g = grupos[0];
        $("#estado-varias").textContent = `Guardando ${hechas + 1} de ${total}`;
        const datos = { nombre: g.nombre.trim(), categoria_id: g.categoria };
        if ((g.blobs.muneco_delante || g.blobs.muneco_detras) && !g.original?.zona) datos.zona = zonaSegunCategoria(g.categoria) || null;
        await guardarPrenda(g.original, datos, g.blobs);
        URL.revokeObjectURL(g.url);
        grupos.shift();
        hechas++;
      }
    });
    dlgVarias.close();
    avisar(`${contar(hechas, "prenda guardada", "prendas guardadas")}`);
  } catch (err) { error.textContent = `${hechas ? `Se han guardado ${hechas}. ` : ""}${explicar(err)}`; }
  finally { guardando = false; $("#estado-varias").textContent = ""; pintarGrupos(); pintar(); }
});
dlgVarias.addEventListener("cancel", (e) => { if (guardando && e.target === dlgVarias) e.preventDefault(); });

// ---------- Categorías ----------
const dlgCategorias = $("#dlg-categorias"), formCategoria = $("#form-categoria");
function pintarCategorias() {
  $("#lista-categorias").replaceChildren(...categorias.map((c) => {
    const total = prendas.filter((p) => p.categoria_id === c.id).length;
    const borrar = total
      ? crear("button", { type: "button", disabled: true, textContent: total === 1 ? "1 prenda" : `${total} prendas` })
      : crear("button", { type: "button", textContent: "Borrar", onclick: () => cambiarCategoria(async () => {
          if (!confirm(`¿Borrar la categoría «${c.nombre}»?`)) return;
          await pedir(sb.from("categorias").delete().eq("id", c.id));
          categorias = categorias.filter((x) => x.id !== c.id);
        }) });
    const renombrar = crear("button", { type: "button", textContent: "Renombrar", onclick: () => cambiarCategoria(async () => {
      const nombre = prompt("Nuevo nombre", c.nombre)?.trim().slice(0, 60);
      if (!nombre || nombre === c.nombre) return;
      await pedir(sb.from("categorias").update({ nombre }).eq("id", c.id));
      c.nombre = nombre;
    }) });
    return crear("li", {}, crear("span", { textContent: c.nombre }), renombrar, borrar);
  }));
}
async function cambiarCategoria(tarea) {
  const error = $(".error", dlgCategorias);
  error.textContent = "";
  try { await tarea(); pintarCategorias(); pintar(); } catch (err) { error.textContent = explicar(err); }
}
formCategoria.addEventListener("submit", (e) => {
  e.preventDefault();
  const campo = formCategoria.elements.nombre, nombre = campo.value.trim();
  if (!nombre) return;
  cambiarCategoria(() => ocupado($("button", formCategoria), "Añadiendo…", async () => {
    const orden = Math.max(-1, ...categorias.map((c) => c.orden)) + 1;
    categorias.push(await pedir(sb.from("categorias").insert({ nombre, orden }).select().single()));
    campo.value = "";
  }));
});

// ---------- Looks: lista ----------
let looks = [], errorLooks = "", sinTablaLooks = false, seccion = "inicio";
const buscarPrenda = (id) => prendas.find((p) => p.id === id);
const usosEnLooks = (id) => looks.filter((l) => l.piezas.some((z) => z.prenda === id)).length;

// Los looks se leen aparte: si fallan, el armario sigue funcionando
async function leerLooks() {
  try {
    looks = await pedir(sb.from("looks").select("*").order("creado", { ascending: false }));
    errorLooks = "";
    sinTablaLooks = false;
  } catch (e) {
    looks = [];
    sinTablaLooks = e?.code === "PGRST205" || e?.code === "42P01";
    errorLooks = sinTablaLooks
      ? "Falta un paso en Supabase: ejecuta el archivo supabase/02_looks.sql en el SQL Editor y recarga la página." : explicar(e);
  }
}
// ---------- Navegación ----------
// Cada pantalla tiene su dirección (#/ropa, #/c/…, #/p/…, #/looks), así funciona el botón Atrás
let fichaId = null;
const alturas = new Map();
history.scrollRestoration = "manual";
function navegar(hash, reemplazar = false) {
  if (hash !== (location.hash || "#/")) {
    alturas.set(location.hash || "#/", scrollY);
    history[reemplazar ? "replaceState" : "pushState"](null, "", hash);
  }
  aplicarRuta();
  scrollTo(0, 0);
}
function aplicarRuta() {
  const [, tipo, id] = (location.hash || "#/").split("/");
  filtro = tipo === "c" && nombreCategoria(id) ? id : null;
  fichaId = tipo === "p" ? id : null;
  seccion = { ropa: "prendas", c: "prendas", p: "ficha", looks: "looks" }[tipo] || "inicio";
  for (const [zona, suya] of [["inicio", "inicio"], ["ropa", "prendas"], ["ficha", "ficha"], ["looks", "looks"]]) $("#" + zona).hidden = seccion !== suya;
  for (const a of document.querySelectorAll("[data-seccion]")) a.dataset.seccion === seccion ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  if ($("#menu").open) $("#menu").close();
  moverVideo();
  pintar();
}
window.addEventListener("popstate", () => {
  if (!usuario) return;
  aplicarRuta();
  scrollTo(0, alturas.get(location.hash || "#/") || 0);
});
document.addEventListener("click", (e) => {
  const a = e.target.closest?.('a[href^="#/"]');
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
  e.preventDefault();
  navegar(a.getAttribute("href"));
});

function pintarMenu() {
  const previa = (p) => $("#menu-previa").replaceChildren(...(p ? [marcoVisible(p)] : []));
  const entrada = (href, texto, total, prenda, clase = "") => {
    const a = crear("a", { href, className: clase }, texto, crear("span", { textContent: total }));
    if (href === (location.hash || "#/")) a.setAttribute("aria-current", "page");
    if (prenda) a.addEventListener("pointerenter", () => previa(prenda));
    return a;
  };
  const conFoto = (lista) => lista.find((p) => esRecorte(p.foto)) || lista.find((p) => p.foto);
  $("#menu-lista").replaceChildren(
    entrada("#/ropa", "Toda la ropa", prendas.length, conFoto(prendas)),
    ...categorias.filter((c) => admin || deCategoria(c.id).length).map((c) => entrada("#/c/" + c.id, c.nombre, deCategoria(c.id).length, conFoto(deCategoria(c.id)))),
    entrada("#/looks", "Looks", looks.length, null, "aparte"));
  $("#btn-admin").hidden = admin;
  previa(conFoto(prendas));
}
$("#btn-menu").addEventListener("click", () => { pintarMenu(); $("#menu").showModal(); });
$("#btn-buscar").addEventListener("click", () => { if (seccion !== "prendas") navegar("#/ropa"); $("#buscar").focus(); });

// ---------- Administrador ----------
// Evita cambios por accidente. Lo que protege los datos de otras personas es la contraseña y las reglas de Supabase
let admin = false;
function ponerAdmin(si) {
  admin = si;
  document.body.classList.toggle("admin", si);
  si ? sessionStorage.setItem("aparmario-admin", "1") : sessionStorage.removeItem("aparmario-admin");
}
function pedirAdmin() {
  const form = $("#form-admin");
  form.reset();
  form.elements.correo.value = usuario.email;
  $(".error", form).textContent = "";
  $("#dlg-admin").showModal();
  form.elements.clave.focus();
}
$("#btn-admin").addEventListener("click", () => { $("#menu").close(); pedirAdmin(); });
$("#btn-fin-admin").addEventListener("click", () => { ponerAdmin(false); pintar(); avisar("Modo administrador cerrado"); });
$("#form-admin").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target, error = $(".error", form);
  error.textContent = "";
  try {
    await ocupado($("[type=submit]", form), "Comprobando…", () => pedir(sb.auth.signInWithPassword({ email: usuario.email, password: form.elements.clave.value })));
    form.reset();
    $("#dlg-admin").close();
    ponerAdmin(true);
    pintar();
  } catch (err) { error.textContent = /invalid login/i.test(err?.message) ? "La contraseña no es correcta." : explicar(err); }
});

function rellenarFoto(el, prenda) {
  el.classList.toggle("recorte", esRecorte(prenda.foto));
  if (prenda.foto) { el.dataset.foto = prenda.foto; observador.observe(el); } else el.textContent = prenda.nombre;
  return el;
}
const limitar = (n, min, max) => Math.min(max, Math.max(min, n));
async function subirFoto(blob) {
  const ruta = `${usuario.id}/${crypto.randomUUID()}.${extension(blob)}`;
  await pedir(sb.storage.from("fotos").upload(ruta, blob, { contentType: blob.type }));
  return ruta;
}

// ---------- Percha de cada prenda ----------
function perchaDe(prenda) {
  const c = normalizar(nombreCategoria(prenda.categoria_id));
  if (/pantal|vaquer/.test(c)) return "pinzas";
  return /gorr|sombrer|calcet|media|zapat|calzado|bota|bolso|mochila|cintur|reloj|gafas|accesorio/.test(c) ? "" : "hombros";
}
// Mide a qué altura de la foto están los hombros (0 = arriba), para saber si lleva capucha
const hombros = new Map();
async function medirHombros(ruta) {
  if (hombros.has(ruta) || !esRecorte(ruta)) return;
  const LADO_MINI = 100, img = await createImageBitmap(await leerFoto(ruta));
  const ctx = crear("canvas", { width: LADO_MINI, height: LADO_MINI }).getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, LADO_MINI, LADO_MINI);
  img.close();
  const { data } = ctx.getImageData(0, 0, LADO_MINI, LADO_MINI);
  const anchos = Array.from({ length: LADO_MINI }, (_, y) => {
    let a = -1, b = -1;
    for (let x = 0; x < LADO_MINI; x++) if (data[(y * LADO_MINI + x) * 4 + 3] > 128) { if (a < 0) a = x; b = x; }
    return a < 0 ? 0 : b - a + 1;
  });
  const mitad = Math.max(...anchos) / 2;
  hombros.set(ruta, limitar(anchos.findIndex((n) => n >= mitad) / LADO_MINI, 0, 0.4));
}

// ---------- Muñeco por capas ----------
// Todas las imágenes comparten lienzo (1728 x 2304, o cualquier tamaño 3:4), así encajan sin mover nada.
// "alto" es el espacio de cada zona en ese lienzo
const ZONAS = [
  { id: "torso", titulo: "Tronco", falta: "la parte de arriba", nada: "Básica", alto: [840, 1860] },
  { id: "piernas", titulo: "Parte de abajo", falta: "la parte de abajo", nada: "Básico", alto: [1400, 2010] },
  { id: "pies", titulo: "Zapatillas", falta: "las zapatillas", nada: "Descalzo", alto: [1880, 2140] },
  { id: "cabeza", titulo: "Gorra", nada: "Sin gorra", alto: [120, 960] },
];
const ANCHO_CAPA = 1080, ALTO_CAPA = 1440, CENTRO = 865 / 1728;
// El avatar es una sola imagen privada con 4 x 2 casillas: cuerpo, pantalón, pies y cabeza; delante y detrás
let avatar = null;
async function leerAvatar() {
  let datos = usuario.user_metadata;
  try { datos = (await pedir(sb.auth.getUser())).user.user_metadata; } catch (e) { console.warn(e); }
  avatar = datos?.avatar || null;
}
const guardarAvatar = async (ruta) => { await pedir(sb.auth.updateUser({ data: { avatar: ruta } })); avatar = ruta; };

const conCapas = (p) => Boolean(p?.muneco_delante && p.muneco_detras);
const zonaDe = (p) => (conCapas(p) ? p.zona : null);
function zonaSegunCategoria(id) {
  const c = normalizar(nombreCategoria(id));
  if (/gorr|sombrer/.test(c)) return "cabeza";
  if (/zapat|calzado|\bbotas?\b|deportivas|tenis|sandal/.test(c)) return "pies";
  if (/pantal|vaquer|bermuda|falda/.test(c)) return "piernas";
  return /completo|conjunto|ropa de|calcet|media/.test(c) ? "" : "torso";
}

const imagenes = new Map();
function imagenDe(ruta) {
  if (!imagenes.has(ruta)) {
    const promesa = enlaceFoto(ruta).then(async (url) => { const i = new Image(); i.src = url; await i.decode(); return i; });
    promesa.catch(() => imagenes.delete(ruta));
    imagenes.set(ruta, promesa);
  }
  return imagenes.get(ruta);
}
const largos = new WeakMap();
function llegaAbajo(imagen) {
  if (!largos.has(imagen)) {
    const ctx = crear("canvas", { width: 108, height: 144 }).getContext("2d", { willReadFrequently: true });
    ctx.drawImage(imagen, 0, 0, 108, 144);
    const { data } = ctx.getImageData(0, 115, 108, 5);      // la altura de los tobillos
    let llenos = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 128) llenos++;
    largos.set(imagen, llenos > 30);
  }
  return largos.get(imagen);
}
// Dibuja el muñeco vestido. "capas" es { zona: ruta o imagen }; lo que falte se ve con la ropa básica
async function componer(lienzo, vista, capas) {
  const turno = (lienzo.turno = (lienzo.turno || 0) + 1);
  const cargar = async (c) => (typeof c === "string" ? imagenDe(c) : c);
  const [hoja, ...ropa] = await Promise.all([avatar && imagenDe(avatar), ...ZONAS.map((z) => cargar(capas[z.id]))]);
  if (turno !== lienzo.turno) return;
  const ctx = lienzo.getContext("2d"), { width: w, height: h } = lienzo;
  const puesta = Object.fromEntries(ZONAS.map((z, i) => [z.id, ropa[i]]));
  const base = (casilla) => {
    if (!hoja) return;
    const cw = hoja.naturalWidth / 4, ch = hoja.naturalHeight / 2;
    ctx.drawImage(hoja, casilla * cw, vista === "detras" ? ch : 0, cw, ch, 0, 0, w, h);
  };
  const prenda = (zona, casilla) => { if (puesta[zona]) ctx.drawImage(puesta[zona], 0, 0, w, h); else if (casilla) base(casilla); };
  ctx.clearRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  // De atrás hacia delante: el pantalón tapa la zapatilla, la parte de arriba la cintura y la barbilla el cuello
  base(0);
  // Un pantalón largo sustituye la pierna entera, de la cintura al tobillo
  if (puesta.piernas && llegaAbajo(puesta.piernas)) ctx.clearRect((633 / 1728) * w, (1560 / 2304) * h, (464 / 1728) * w, (440 / 2304) * h);
  prenda("pies", 2); prenda("piernas", 1); prenda("torso"); base(3); prenda("cabeza");
}

// Prepara la imagen de una prenda: quita el fondo magenta o verde y avisa si no está en su sitio
async function prepararCapa(archivo, zona) {
  const img = await createImageBitmap(archivo).catch(() => { throw new Error("no se puede leer esta imagen. Usa PNG o JPG."); });
  if (Math.abs(img.width / img.height - 0.75) > 0.012) throw new Error(`la imagen mide ${img.width} × ${img.height}. Tiene que ser vertical, en proporción 3:4, como la plantilla.`);
  const lienzo = crear("canvas", { width: ANCHO_CAPA, height: ALTO_CAPA }), ctx = lienzo.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, ANCHO_CAPA, ALTO_CAPA);
  img.close();
  const pixeles = ctx.getImageData(0, 0, ANCHO_CAPA, ALTO_CAPA), d = pixeles.data;
  const mediana = (canal) => {
    const v = [];
    for (const y of [4, 9, 14, ALTO_CAPA - 15, ALTO_CAPA - 10, ALTO_CAPA - 5]) for (const x of [4, 9, 14, ANCHO_CAPA - 15, ANCHO_CAPA - 10, ANCHO_CAPA - 5]) v.push(d[(y * ANCHO_CAPA + x) * 4 + canal]);
    return v.sort((a, b) => a - b)[v.length >> 1];
  };
  const [fr, fg, fb, fa] = [0, 1, 2, 3].map(mediana);
  if (fa > 20) {
    const magenta = Math.min(fr, fb) - fg, verde = fg - Math.max(fr, fb), tope = Math.max(magenta, verde);
    if (tope < 120) throw new Error("el fondo tiene que ser transparente, o magenta o verde liso.");
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const clave = magenta > verde ? Math.min(r, b) - g : g - Math.max(r, b);
      const a = 1 - limitar((clave - 12) / (tope * 0.86 - 12), 0, 1);
      if (a < 0.04) { d[i + 3] = 0; continue; }
      if (a < 1) { d[i] = (r - (1 - a) * fr) / a; d[i + 1] = (g - (1 - a) * fg) / a; d[i + 2] = (b - (1 - a) * fb) / a; d[i + 3] *= a; }
    }
    ctx.putImageData(pixeles, 0, 0);
  }
  // Busca los bordes de la prenda sin contar motas sueltas
  const filas = new Uint32Array(ALTO_CAPA), columnas = new Uint32Array(ANCHO_CAPA);
  let total = 0;
  for (let i = 3, p = 0; i < d.length; i += 4, p++) if (d[i] > 60) { filas[(p / ANCHO_CAPA) | 0]++; columnas[p % ANCHO_CAPA]++; total++; }
  if (total < 1500) throw new Error("no se ve ninguna prenda en la imagen.");
  if (total > ANCHO_CAPA * ALTO_CAPA * 0.6) throw new Error("no se ha podido separar la prenda del fondo.");
  const bordes = (lista) => [lista.findIndex((n) => n > 5), lista.findLastIndex((n) => n > 5)];
  const [y0, y1] = bordes(filas).map((y) => (y / ALTO_CAPA) * 2304), [x0, x1] = bordes(columnas).map((x) => x / ANCHO_CAPA);
  const { alto } = ZONAS.find((z) => z.id === zona) || { alto: [0, 2304] };
  const notas = [];
  if (y0 < alto[0] - 15 || y1 > alto[1] + 15) notas.push("está más arriba, más abajo o es más grande de lo esperado");
  if (Math.abs((x0 + x1) / 2 - CENTRO) > 0.025) notas.push("no está centrada");
  for (const [tipo, calidad] of [["image/webp", 0.9], ["image/png"]]) {
    const blob = await new Promise((ok) => lienzo.toBlob(ok, tipo, calidad));
    if (blob?.type === tipo) return { blob, lienzo, notas };
  }
  throw new Error("no se ha podido preparar la imagen.");
}

// ---------- Looks: probador ----------
const formLook = $("#form-look"), probador = $("#probador");
const VACIO = { torso: null, piernas: null, pies: null, cabeza: null };
let puesto = { ...VACIO }, vista = "delante", lookAbierto = null;   // puesto: { zona: id de la prenda }
const capasDe = (ids, lado) => Object.fromEntries(Object.entries(ids).map(([zona, id]) => [zona, buscarPrenda(id)?.["muneco_" + lado]]));
// Un look guarda solo qué prendas lleva; su zona la dice cada prenda
function puestoDe(look) {
  const ids = { ...VACIO };
  for (const { prenda } of look.piezas) { const zona = zonaDe(buscarPrenda(prenda)); if (zona) ids[zona] = prenda; }
  return ids;
}
function pintarProbador() {
  for (const z of ZONAS) if (zonaDe(buscarPrenda(puesto[z.id])) !== z.id) puesto[z.id] = null;   // borrada o cambiada de zona
  for (const b of document.querySelectorAll("#zonas-look button[data-zona]")) b.setAttribute("aria-pressed", (puesto[b.dataset.zona] || "") === b.dataset.prenda);
  const lleva = ZONAS.map((z) => buscarPrenda(puesto[z.id])?.nombre).filter(Boolean).join(", ") || "ropa básica gris";
  probador.setAttribute("aria-label", `Tu muñeco visto por ${vista === "delante" ? "delante" : "detrás"}. Lleva: ${lleva}`);
  $("#btn-girar").textContent = vista === "delante" ? "Ver detrás" : "Ver delante";
  $("#probador-aviso").textContent = "";
  componer(probador, vista, capasDe(puesto, vista)).catch((e) => ($("#probador-aviso").textContent = explicar(e)));
}
function ponerPrenda(p) { puesto[zonaDe(p)] = p.id; }
let tipoZona = {};      // { zona: categoría que se está mirando }
// En cada zona se elige primero el tipo (tus categorías) y solo salen sus prendas
function tipoVisible(zona, tipos) {
  const suyo = buscarPrenda(puesto[zona])?.categoria_id;
  return tipos.find((c) => c.id === tipoZona[zona]) || tipos.find((c) => c.id === suyo) || tipos[0];
}
function pintarZonas() {
  $("#zonas-look").replaceChildren(...ZONAS.map((z) => {
    const opcion = (id, hueco, nombre) => {
      const b = crear("button", { type: "button", title: nombre, onclick: () => { puesto[z.id] = id || null; pintarProbador(); } }, hueco, crear("span", { textContent: nombre }));
      b.dataset.zona = z.id;
      b.dataset.prenda = id;
      return crear("li", {}, b);
    };
    const todas = prendas.filter((p) => zonaDe(p) === z.id), tipos = categorias.filter((c) => todas.some((p) => p.categoria_id === c.id));
    const tipo = tipoVisible(z.id, tipos), suyas = todas.filter((p) => p.categoria_id === tipo?.id);
    const elegirTipo = tipos.map((c) => {
      const b = crear("button", { type: "button", textContent: c.nombre, onclick: () => { tipoZona[z.id] = c.id; pintarZonas(); pintarProbador(); $(`#zonas-look [data-tipo="${z.id}${c.id}"]`).focus(); } });
      b.dataset.tipo = z.id + c.id;
      b.setAttribute("aria-pressed", c === tipo);
      return b;
    });
    return crear("section", {}, crear("h2", { textContent: z.titulo }),
      ...(tipos.length ? [crear("div", { className: "tipos" }, ...elegirTipo)] : []),
      crear("ul", { className: "opciones" }, opcion("", crear("span", { className: "marco nada" }), z.nada),
        ...suyas.map((p) => opcion(p.id, rellenarFoto(crear("span", { className: "marco" }), p), p.nombre))),
      ...(suyas.length ? [] : [crear("p", { className: "nota", textContent: admin ? "Edita una prenda y añade sus dos imágenes de muñeco para que salga aquí." : "Aún no hay prendas preparadas." })]));
  }));
}
function pintarLooks() {
  $("#sin-avatar").hidden = Boolean(avatar);
  $("#btn-girar").hidden = !avatar;
  $("#btn-avatar").textContent = avatar ? "Cambiar muñeco" : "Subir mi muñeco";
  $("#btn-avatar-admin").hidden = admin;
  pintarZonas();
  pintarProbador();
  pintarLookAbierto();
  $("#campos-look").disabled = Boolean(errorLooks);
  const zona = $("#lista-looks");
  if (errorLooks || !looks.length) return zona.replaceChildren(crear("p", { className: "nota", textContent: errorLooks || "Todavía no has guardado ninguno." }));
  zona.replaceChildren(crear("ul", { className: "lista-looks" }, ...looks.map((l) => {
    const mini = crear("canvas", { width: 360, height: 480 });
    componer(mini, "delante", capasDe(puestoDe(l), "delante")).catch(console.warn);
    return crear("li", {}, crear("button", { type: "button", className: "look", onclick: () => abrirLook(l) }, mini, crear("strong", { textContent: l.nombre })));
  })));
}
function pintarLookAbierto() {
  $("#btn-guardar-look").textContent = lookAbierto ? "Guardar cambios" : "Guardar look";
  $("#btn-nuevo-look").hidden = $("#btn-borrar-look").hidden = !lookAbierto;
}
function abrirLook(look) {
  lookAbierto = look;
  puesto = look ? puestoDe(look) : { ...VACIO };
  vista = "delante";
  formLook.elements.nombre.value = look?.nombre ?? "";
  $(".error", formLook).textContent = "";
  tipoZona = {};
  pintarLookAbierto();
  pintarZonas();
  pintarProbador();
  scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
$("#btn-girar").addEventListener("click", () => { vista = vista === "delante" ? "detras" : "delante"; pintarProbador(); });
$("#btn-nuevo-look").addEventListener("click", () => abrirLook(null));
formLook.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (guardando) return;
  const error = $(".error", formLook), original = lookAbierto;
  const faltan = ZONAS.filter((z) => z.falta && !puesto[z.id]).map((z) => z.falta);
  error.textContent = faltan.length ? `Te falta elegir ${new Intl.ListFormat("es").format(faltan)}.` : "";
  if (faltan.length) return;
  guardando = true;
  try {
    const datos = {
      nombre: formLook.elements.nombre.value.trim() || `Look ${looks.length + 1}`,
      piezas: ZONAS.filter((z) => puesto[z.id]).map((z) => ({ prenda: puesto[z.id] })),
    };
    const tabla = sb.from("looks");
    const fila = await ocupado($("#btn-guardar-look"), "Guardando…", () =>
      pedir((original ? tabla.update(datos).eq("id", original.id) : tabla.insert(datos)).select().single()));
    looks = original ? looks.map((l) => (l.id === fila.id ? fila : l)) : [fila, ...looks];
    lookAbierto = fila;
    formLook.elements.nombre.value = fila.nombre;
    pintar();
    avisar("Look guardado");
  } catch (err) { error.textContent = explicar(err); }
  finally { guardando = false; }
});
$("#btn-borrar-look").addEventListener("click", async () => {
  const look = lookAbierto;
  if (guardando || !confirm(`¿Borrar el look «${look.nombre}»? Tus prendas no se borran.`)) return;
  guardando = true;
  try {
    await ocupado($("#btn-borrar-look"), "Borrando…", () => pedir(sb.from("looks").delete().eq("id", look.id)));
    looks = looks.filter((l) => l.id !== look.id);
    abrirLook(null);
    pintar();
    avisar("Look borrado");
  } catch (err) { $(".error", formLook).textContent = explicar(err); }
  finally { guardando = false; }
});
$("#btn-avatar-admin").addEventListener("click", pedirAdmin);
$("#btn-avatar").addEventListener("click", () => $("#campo-avatar").click());
$("#campo-avatar").addEventListener("change", async (e) => {
  const archivo = e.target.files[0], anterior = avatar, aviso = $("#probador-aviso");
  e.target.value = "";
  if (!archivo || guardando) return;
  guardando = true;
  aviso.textContent = "";
  let subida = null;
  try {
    await ocupado($("#btn-avatar"), "Subiendo…", async () => {
      const img = await createImageBitmap(archivo).catch(() => null);
      if (!img || img.width !== ANCHO_CAPA * 4 || img.height !== ALTO_CAPA * 2 || archivo.type !== "image/webp") throw new Error("este no es el archivo del muñeco. Elige «muneco-para-la-web.webp».");
      img.close();
      subida = await subirFoto(archivo);
      await guardarAvatar(subida);
    });
    if (anterior) borrarFoto(anterior);
    pintar();
    avisar("Muñeco guardado");
  } catch (err) {
    if (subida && avatar !== subida) borrarFoto(subida);
    aviso.textContent = explicar(err);
  } finally { guardando = false; }
});

// ---------- Copia de seguridad ----------
// Un ZIP sencillo, sin comprimir (las fotos JPEG ya vienen comprimidas)
const TABLA_CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = TABLA_CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function hacerZip(archivos) {
  const ahora = new Date(), partes = [], indice = [];
  const hora = (ahora.getHours() << 11) | (ahora.getMinutes() << 5) | (ahora.getSeconds() >> 1);
  const dia = ((ahora.getFullYear() - 1980) << 9) | ((ahora.getMonth() + 1) << 5) | ahora.getDate();
  let posicion = 0, largoIndice = 0;
  for (const { nombre, bytes } of archivos) {
    const n = new TextEncoder().encode(nombre), crc = crc32(bytes);
    const cab = new DataView(new ArrayBuffer(30)), fin = new DataView(new ArrayBuffer(46));
    cab.setUint32(0, 0x04034b50, true);
    fin.setUint32(0, 0x02014b50, true);
    fin.setUint16(4, 20, true);
    for (const [v, d] of [[cab, 4], [fin, 6]]) {      // campos comunes a las dos cabeceras
      v.setUint16(d, 20, true); v.setUint16(d + 2, 0x0800, true); v.setUint16(d + 6, hora, true); v.setUint16(d + 8, dia, true);
      v.setUint32(d + 10, crc, true); v.setUint32(d + 14, bytes.length, true); v.setUint32(d + 18, bytes.length, true); v.setUint16(d + 22, n.length, true);
    }
    fin.setUint32(42, posicion, true);
    partes.push(cab.buffer, n, bytes);
    indice.push(fin.buffer, n);
    posicion += 30 + n.length + bytes.length;
    largoIndice += 46 + n.length;
  }
  const cierre = new DataView(new ArrayBuffer(22));
  cierre.setUint32(0, 0x06054b50, true);
  cierre.setUint16(8, archivos.length, true); cierre.setUint16(10, archivos.length, true);
  cierre.setUint32(12, largoIndice, true); cierre.setUint32(16, posicion, true);
  return new Blob([...partes, ...indice, cierre.buffer], { type: "application/zip" });
}
async function leerZip(archivo) {
  const malo = () => new Error("este archivo no es una copia de este armario o está dañado. Usa el ZIP original, sin descomprimir ni volver a comprimir.");
  try {
    const bytes = new Uint8Array(await archivo.arrayBuffer()), v = new DataView(bytes.buffer), archivos = new Map();
    let f = bytes.length - 22;
    while (f >= 0 && v.getUint32(f, true) !== 0x06054b50) f--;
    let p = v.getUint32(f + 16, true);
    for (let quedan = v.getUint16(f + 10, true); quedan > 0; quedan--) {
      if (v.getUint32(p, true) !== 0x02014b50 || v.getUint16(p + 10, true) !== 0) throw malo();
      const largo = v.getUint32(p + 24, true), n = v.getUint16(p + 28, true), inicio = v.getUint32(p + 42, true);
      const datos = inicio + 30 + v.getUint16(inicio + 26, true) + v.getUint16(inicio + 28, true);
      const contenido = bytes.subarray(datos, datos + largo);
      if (contenido.length !== largo || crc32(contenido) !== v.getUint32(p + 16, true)) throw malo();
      archivos.set(new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + n)), contenido);
      p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
    const datos = JSON.parse(new TextDecoder().decode(archivos.get("datos.json")));
    if (datos.app !== "aparmario" || ![datos.categorias, datos.prendas, datos.looks].every(Array.isArray)) throw malo();
    return { datos, archivos };
  } catch (e) { console.error(e); throw malo(); }
}
const nombreFoto = (ruta) => "fotos/" + ruta.split("/").pop();

async function crearCopia(progreso = () => {}) {
  // Lee todo de nuevo, por si has cambiado algo desde otro dispositivo
  [categorias, prendas] = await Promise.all([leerCategorias(), leerPrendas(), leerLooks()]);
  if (errorLooks && !sinTablaLooks) throw new Error(errorLooks);
  const conFoto = prendas.flatMap((p) => CAMPOS_FOTO.filter((c) => p[c]).map((c) => ({ nombre: p.nombre, foto: p[c] }))), fotos = [];
  if (avatar) conFoto.push({ nombre: "muñeco", foto: avatar });
  let siguiente = 0, hechas = 0, fallidas = 0;
  await Promise.all([1, 2, 3, 4].map(async () => {      // cuatro descargas a la vez
    while (siguiente < conFoto.length) {
      const p = conFoto[siguiente++];
      try { fotos.push({ nombre: nombreFoto(p.foto), bytes: new Uint8Array(await (await leerFoto(p.foto)).arrayBuffer()) }); }
      catch (e) { console.warn("Foto no descargada", p.nombre, e); fallidas++; }
      progreso(++hechas, conFoto.length);
    }
  }));
  const datos = { app: "aparmario", version: 1, fecha: new Date().toISOString(), categorias, prendas, looks, avatar };
  const zip = hacerZip([{ nombre: "datos.json", bytes: new TextEncoder().encode(JSON.stringify(datos, null, 2)) }, ...fotos]);
  return { zip, fallidas };
}

async function restaurarCopia({ datos, archivos }, progreso = () => {}) {
  const elegir = (fila, campos) => Object.fromEntries(campos.filter((c) => fila[c] != null).map((c) => [c, fila[c]]));
  // Si ya hay una categoría con el mismo nombre, se usa esa
  const idCategoria = new Map();
  for (const c of datos.categorias) {
    let actual = categorias.find((x) => x.id === c.id) || categorias.find((x) => x.nombre === c.nombre);
    if (!actual) {
      actual = await pedir(sb.from("categorias").insert(elegir(c, ["id", "nombre", "orden", "creada"])).select().single());
      categorias.push(actual);
    }
    idCategoria.set(c.id, actual.id);
  }
  const tipoFoto = (ruta) => ({ webp: "image/webp", png: "image/png" })[ruta.split(".").pop()] || "image/jpeg";
  const delAvatar = !avatar && datos.avatar && archivos.get(nombreFoto(datos.avatar));
  if (delAvatar) await guardarAvatar(await subirFoto(new Blob([delAvatar], { type: tipoFoto(datos.avatar) })));
  const nuevas = datos.prendas.filter((p) => !buscarPrenda(p.id));
  let sinFoto = 0;
  for (const [i, p] of nuevas.entries()) {
    progreso(i + 1, nuevas.length);
    const fila = { ...elegir(p, ["id", "nombre", "color", "temporada", "ubicacion", "notas", "creada"]), categoria_id: idCategoria.get(p.categoria_id) };
    try {
      for (const campo of CAMPOS_FOTO) {
        if (!p[campo]) continue;
        const foto = archivos.get(nombreFoto(p[campo]));
        if (foto) fila[campo] = await subirFoto(new Blob([foto], { type: tipoFoto(p[campo]) }));
        else if (campo === "foto") sinFoto++;
      }
      if (p.zona) fila.zona = p.zona;
      prendas.push(await pedir(sb.from("prendas").insert(fila).select().single()));
    } catch (e) { CAMPOS_FOTO.forEach((campo) => borrarFoto(fila[campo])); throw e; }
  }
  const looksNuevos = datos.looks.filter((l) => !looks.some((x) => x.id === l.id));
  if (looksNuevos.length) looks.push(...await pedir(sb.from("looks").insert(looksNuevos.map((l) => elegir(l, ["id", "nombre", "piezas", "creado"]))).select()));
  prendas.sort((a, b) => Date.parse(b.creada) - Date.parse(a.creada));
  looks.sort((a, b) => Date.parse(b.creado) - Date.parse(a.creado));
  return { prendas: nuevas.length, looks: looksNuevos.length, sinFoto };
}

const dlgCopia = $("#dlg-copia"), estadoCopia = $("#estado-copia");
const contar = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
let copiaLista = null;
function pintarUltimaCopia() {
  const fecha = localStorage.getItem("aparmario-ultima-copia");
  $("#ultima-copia").textContent = fecha ? "Última copia desde este dispositivo: " + new Date(fecha).toLocaleDateString("es", { dateStyle: "long" }) + "." : "";
}
function ponerCopia(archivo) {
  copiaLista = archivo;
  $("#btn-guardar-copia").hidden = !archivo;
  $("#btn-preparar").hidden = Boolean(archivo);
}
// Bloquea la ventana mientras trabaja y muestra los errores dentro de ella
async function tareaCopia(boton, texto, tarea) {
  if (guardando) return;
  guardando = true;
  $(".error", dlgCopia).textContent = estadoCopia.textContent = "";
  try { await ocupado(boton, texto, tarea); }
  catch (e) { estadoCopia.textContent = ""; $(".error", dlgCopia).textContent = explicar(e); }
  finally { guardando = false; }
}
$("#btn-copia").addEventListener("click", () => {
  ponerCopia(null);
  $(".error", dlgCopia).textContent = estadoCopia.textContent = "";
  pintarUltimaCopia();
  dlgCopia.showModal();
});
dlgCopia.addEventListener("cancel", (e) => { if (guardando && e.target === dlgCopia) e.preventDefault(); });
$("#btn-preparar").addEventListener("click", (e) => tareaCopia(e.currentTarget, "Preparando…", async () => {
  const { zip, fallidas } = await crearCopia((n, total) => (estadoCopia.textContent = `Foto ${n} de ${total}`));
  const f = new Date(), dos = (n) => String(n).padStart(2, "0");
  ponerCopia(new File([zip], `aparmario-${f.getFullYear()}-${dos(f.getMonth() + 1)}-${dos(f.getDate())}.zip`, { type: "application/zip" }));
  estadoCopia.textContent = `Copia lista: ${contar(prendas.length, "prenda", "prendas")}, ${contar(looks.length, "look", "looks")} (${(zip.size / 1048576).toLocaleString("es", { maximumFractionDigits: 1 })} MB).`;
  if (fallidas) $(".error", dlgCopia).textContent = `Atención: ${contar(fallidas, "foto no se ha podido incluir", "fotos no se han podido incluir")}. Revisa la conexión y vuelve a prepararla.`;
  pintar();
}));
$("#btn-guardar-copia").addEventListener("click", async () => {
  // En iPhone se guarda desde el menú Compartir; en el resto, como una descarga normal
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [copiaLista] })) {
    try { await navigator.share({ files: [copiaLista] }); }
    catch (e) { if (e.name !== "AbortError") $(".error", dlgCopia).textContent = explicar(e); return; }
  } else {
    const url = URL.createObjectURL(copiaLista);
    crear("a", { href: url, download: copiaLista.name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  localStorage.setItem("aparmario-ultima-copia", new Date().toISOString());
  pintarUltimaCopia();
});
$("#btn-restaurar").addEventListener("click", () => $("#campo-copia").click());
$("#campo-copia").addEventListener("change", (e) => {
  const archivo = e.target.files[0];
  e.target.value = "";
  if (!archivo) return;
  tareaCopia($("#btn-restaurar"), "Restaurando…", async () => {
    const copia = await leerZip(archivo);
    [categorias, prendas] = await Promise.all([leerCategorias(), leerPrendas(), leerLooks()]);
    if (errorLooks && (copia.datos.looks.length || !sinTablaLooks)) throw new Error(errorLooks);
    const p = copia.datos.prendas.filter((x) => !buscarPrenda(x.id)).length;
    const l = copia.datos.looks.filter((x) => !looks.some((y) => y.id === x.id)).length;
    const c = copia.datos.categorias.filter((x) => !categorias.some((y) => y.id === x.id || y.nombre === x.nombre)).length;
    const m = !avatar && copia.datos.avatar;
    if (!p && !l && !c && !m) { estadoCopia.textContent = "No falta nada: ya tienes todo lo de esta copia."; return; }
    if (!confirm(`Se añadirán ${contar(p, "prenda", "prendas")}, ${contar(l, "look", "looks")} y ${contar(c, "categoría", "categorías")}${m ? ", además de tu muñeco" : ""}, incluido lo que hayas borrado después de hacer la copia. ¿Continuar?`)) return;
    try {
      const r = await restaurarCopia(copia, (n, total) => (estadoCopia.textContent = `Prenda ${n} de ${total}`));
      estadoCopia.textContent = `Restauradas ${contar(r.prendas, "prenda", "prendas")} y ${contar(r.looks, "look", "looks")}.`;
      if (r.sinFoto) $(".error", dlgCopia).textContent = `${contar(r.sinFoto, "prenda no tenía", "prendas no tenían")} su foto dentro de la copia.`;
    } finally { pintar(); }
  });
});

// ---------- Botones generales y arranque ----------
$("#btn-nueva").addEventListener("click", () => abrirPrenda(null));
$("#btn-categorias").addEventListener("click", () => { $(".error", dlgCategorias).textContent = ""; pintarCategorias(); dlgCategorias.showModal(); });
for (const b of document.querySelectorAll("[data-cerrar]")) b.addEventListener("click", () => { if (!guardando) b.closest("dialog").close(); });
$("#btn-reintentar").addEventListener("click", () => location.reload());
$("#btn-salir").addEventListener("click", async () => {
  await sb.auth.signOut({ scope: "local" });
  try { await caches.delete("aparmario-fotos"); } catch {}
  sessionStorage.removeItem("aparmario-admin");
  history.replaceState(null, "", "#/");
  location.reload();
});
$("#form-login").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target, error = $(".error", form);
  error.textContent = "";
  try {
    const { session } = await ocupado($("button", form), "Entrando…", () =>
      pedir(sb.auth.signInWithPassword({ email: form.elements.correo.value.trim(), password: form.elements.clave.value })));
    form.reset();
    await abrirArmario(session);
  } catch (err) { error.textContent = explicar(err); }
});

(async function arrancar() {
  const { url, clave } = window.APARMARIO_CONFIG || {};
  if (!url || !clave) return mostrar("vista-config");
  try {
    sb = window.supabase.createClient(url, clave);
    sb.auth.onAuthStateChange((evento) => { if (evento === "SIGNED_OUT") { usuario = null; for (const d of document.querySelectorAll("dialog[open]")) d.close(); mostrar("vista-login"); } });
    const { session } = await pedir(sb.auth.getSession());
    if (session) await abrirArmario(session); else mostrar("vista-login");
  } catch (e) {
    $("#texto-error").textContent = explicar(e);
    mostrar("vista-error");
  }
})();
