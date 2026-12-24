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
  if (/bucket not found/i.test(m)) return "Falta un paso en Supabase: ejecuta el archivo supabase/03_modelos.sql en el SQL Editor.";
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
async function leerFoto(ruta, almacen = "fotos") {
  const cache = await window.caches?.open("aparmario-fotos").catch(() => null);
  const clave = "/_fotos/" + ruta;
  const guardada = await cache?.match(clave);
  if (guardada) return guardada.blob();
  const blob = await pedir(sb.storage.from(almacen).download(ruta));
  await cache?.put(clave, new Response(blob)).catch(() => {});
  return blob;
}
async function borrarFoto(ruta) {
  if (!ruta) return;
  // Si falla, solo queda un archivo suelto: no molestamos con un error
  try { await pedir(sb.storage.from("fotos").remove([ruta])); } catch (e) { console.warn("Foto sin borrar", ruta, e); }
  const enlace = enlacesFotos.get(ruta);
  enlacesFotos.delete(ruta);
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
    [categorias, prendas] = await Promise.all([leerCategorias(), leerPrendas(), leerLooks(), leerMuneco()]);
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
  const { capa } = tipoPrenda(p);
  if (capa === 1) marco.dataset.percha = "pinzas";
  else if (capa >= 2 && capa <= 5) marco.dataset.percha = "hombros";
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
  $("#ficha").replaceChildren(
    crear("article", { className: "ficha" }, marcoVisible(p),
      crear("div", { className: "ficha-datos" },
        crear("a", { className: "enlace subrayado", href: "#/c/" + p.categoria_id, textContent: nombreCategoria(p.categoria_id) }),
        crear("h1", { textContent: p.nombre }),
        crear("dl", {}, ...datos.flatMap(([k, v]) => [crear("dt", { textContent: k }), crear("dd", { textContent: v })])),
        crear("div", { className: "ficha-botones" },
          crear("button", { type: "button", className: "boton principal", textContent: "Crear look con esta prenda", hidden: Boolean(errorLooks), onclick: () => abrirLook(null, p) }),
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

let guardando = false;
formPrenda.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (guardando) return;
  guardando = true;
  const error = $(".error", formPrenda), f = formPrenda.elements, original = editando;
  error.textContent = "";
  let subida = null;
  try {
    await ocupado($("[type=submit]", formPrenda), "Guardando…", async () => {
      const datos = { nombre: f.nombre.value.trim(), categoria_id: f.categoria_id.value };
      if (!datos.nombre) throw new Error("ponle un nombre a la prenda.");
      for (const campo of ["color", "temporada", "ubicacion", "notas"]) datos[campo] = f[campo].value.trim() || null;
      if (fotoNueva) {
        const ruta = `${usuario.id}/${crypto.randomUUID()}.${extension(fotoNueva)}`;
        await pedir(sb.storage.from("fotos").upload(ruta, fotoNueva, { contentType: fotoNueva.type }));
        datos.foto = subida = ruta;
      }
      const tabla = sb.from("prendas");
      const fila = await pedir((original ? tabla.update(datos).eq("id", original.id) : tabla.insert(datos)).select().single());
      if (original) prendas = prendas.map((p) => (p.id === fila.id ? fila : p));
      else prendas.unshift(fila);
      if (!coincide(fila)) limpiarFiltros();   // que la prenda recién guardada siempre se vea
    });
    if (subida && original?.foto) borrarFoto(original.foto);
    dlgPrenda.close();
    if (filtro && filtro !== f.categoria_id.value) navegar("#/c/" + f.categoria_id.value); else pintar();
    avisar(original ? "Cambios guardados" : "Prenda añadida");
  } catch (err) {
    if (subida) borrarFoto(subida);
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
    borrarFoto(p.foto);
    prendas = prendas.filter((x) => x.id !== p.id);
    dlgPrenda.close();
    pintar();
    avisar("Prenda borrada");
  } catch (err) { $(".error", formPrenda).textContent = explicar(err); }
  finally { guardando = false; }
});
// No cerrar a mitad de un guardado; al cerrar, descartar la foto pendiente
dlgPrenda.addEventListener("cancel", (e) => { if (guardando && e.target === dlgPrenda) e.preventDefault(); });
dlgPrenda.addEventListener("close", () => { procesoFoto++; cerrarTrabajador(); $("#btn-fondo").disabled = false; fotoNueva = null; $("[type=submit]", formPrenda).disabled = false; });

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
  $("#btn-crear-look").hidden = Boolean(errorLooks);
  if ($("#menu").open) $("#menu").close();
  moverVideo();
  if (seccion !== "looks") escenario?.pausar(true);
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

function colocar(el, z) {
  el.style.left = z.x + "%";
  el.style.top = z.y + "%";
  el.style.width = z.w + "%";
  el.style.height = z.h ? z.h + "%" : "";      // solo tiene alto propio la ropa ajustada al muñeco
  el.classList.toggle("ajustada", Boolean(z.h));
}
function rellenarFoto(el, prenda) {
  el.classList.toggle("recorte", esRecorte(prenda.foto));
  if (prenda.foto) { el.dataset.foto = prenda.foto; observador.observe(el); } else el.textContent = prenda.nombre;
  return el;
}
function pintarLooks() {
  pintarEscenario();
  $("#btn-muneco").textContent = muneco ? "Cambiar mi muñeco" : "Añadir mi muñeco";
  const zona = $("#lista-looks");
  if (errorLooks || !looks.length) {
    zona.replaceChildren(crear("div", { className: "vacio" },
      crear("h2", { textContent: errorLooks ? "No se pueden abrir los looks" : "Aún no tienes looks" }),
      crear("p", { textContent: errorLooks || "Pulsa «Crear look» y combina tus prendas para ver cómo quedan juntas." })));
    return;
  }
  zona.replaceChildren(crear("ul", { className: "lista-looks" }, ...looks.map((l) => {
    const mini = crear("span", { className: "lienzo" });
    if (l.piezas.some((z) => z.muneco)) vestir(mini);
    for (const z of l.piezas) {
      const prenda = buscarPrenda(z.prenda);
      if (!prenda) continue;     // la prenda se borró del armario
      const el = crear("span", { className: "pieza" });
      el.classList.toggle("encima", vaEncima(prenda));
      colocar(el, z);
      mini.append(rellenarFoto(el, prenda));
    }
    return crear("li", {}, crear("button", { type: "button", className: "look", onclick: () => abrirLook(l) }, mini, crear("strong", { textContent: l.nombre })));
  })));
}

// ---------- Muñeco ----------
// Son dos imágenes privadas: la completa y otra solo con la cabeza, que va por delante de la ropa
let muneco = null;
let muneco3d = null;      // { ruta, giro } del modelo .glb
async function leerMuneco() {
  let datos = usuario.user_metadata;
  try { datos = (await pedir(sb.auth.getUser())).user.user_metadata; } catch (e) { console.warn(e); }
  muneco = datos?.muneco || null;
  muneco3d = datos?.muneco3d || null;
}
const guardarMuneco = async (nuevo) => { await pedir(sb.auth.updateUser({ data: { muneco: nuevo } })); muneco = nuevo; };
async function subirFoto(blob) {
  const ruta = `${usuario.id}/${crypto.randomUUID()}.${extension(blob)}`;
  await pedir(sb.storage.from("fotos").upload(ruta, blob, { contentType: blob.type }));
  return ruta;
}
function vestir(donde) {
  if (!muneco) return;
  for (const [ruta, clase] of [[muneco.fondo, "muneco"], [muneco.cabeza, "muneco cabeza"]]) {
    const img = crear("img", { className: clase, alt: "", draggable: false });
    donde.prepend(img);
    enlaceFoto(ruta).then((url) => (img.src = url), () => img.remove());
  }
}
// Medidas del muñeco en % de la imagen (3:4). Si cambias a uno con otra forma, ajústalas aquí
const BARBILLA = 42, HOMBROS = 43.5;
// "abajo" es dónde termina la prenda; su alto se calcula según dónde tenga los hombros
const CAPAS = [
  { capa: 1, si: /pantal|vaquer/, x: 50, y: 75.4, w: 31, h: 22.5 },
  { capa: 2, si: /completo|conjunto|ropa de/, x: 50, w: 45, abajo: 86.5 },
  { capa: 4, si: /sudader|jerse|arriba/, x: 50, w: 46, abajo: 70 },
  { capa: 5, si: /chaquet|abrigo/, x: 50, w: 48, abajo: 72 },
  { capa: 6, si: /gorr|sombrer/, x: 50, y: 13, w: 38, h: 14 },
  { capa: 0, si: /calcet|media|zapat|calzado|bota|bolso|mochila|cintur|reloj|gafas|accesorio/, x: 87, y: 86, w: 18 },
  { capa: 3, si: /./, x: 50, w: 43, abajo: 67.8 },
];
const tipoPrenda = (prenda) => CAPAS.find((t) => t.si.test(normalizar(categorias.find((c) => c.id === prenda.categoria_id)?.nombre) || "-"));
function sitioEnMuneco(prenda) {
  const { x, y, w, h, abajo } = tipoPrenda(prenda);
  if (!abajo) return h ? { x, y, w, h } : { x, y, w };
  const alto = (abajo - HOMBROS) / (1 - (hombros.get(prenda.foto) ?? 0.07));
  return { x, y: abajo - alto / 2, w, h: alto };
}
// Mide a qué altura de la foto están los hombros (0 = arriba). Lo que queda más arriba,
// como una capucha o una percha, irá detrás de la cabeza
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
// Afina la colocación automática, salvo que ya hayas movido la prenda
function afinar(z) {
  const prenda = buscarPrenda(z.prenda);
  z.auto = conMuneco;
  if (conMuneco && tipoPrenda(prenda).abajo) medirHombros(prenda.foto).then(() => {
    if (z.auto && conMuneco && piezas.includes(z)) colocar(z.el, Object.assign(z, sitioEnMuneco(prenda)));
  }, console.warn);
}
const vaEncima = (prenda) => tipoPrenda(prenda).capa === 6;

async function crearMuneco(archivo) {
  const original = await createImageBitmap(await reducirFoto(archivo));
  // Recorta al formato 3:4 del collage, centrado
  const ancho = Math.min(original.width, original.height * 0.75), alto = ancho / 0.75;
  const hacerLienzo = () => crear("canvas", { width: Math.min(900, Math.round(ancho)), height: Math.round(Math.min(900, Math.round(ancho)) / 0.75) });
  const base = hacerLienzo(), b = base.getContext("2d");
  b.drawImage(original, (original.width - ancho) / 2, (original.height - alto) / 2, ancho, alto, 0, 0, base.width, base.height);
  original.close();
  const { mini } = await separarFondo(base);
  const cabeza = hacerLienzo(), c = cabeza.getContext("2d");
  c.imageSmoothingQuality = "high";
  c.drawImage(mini, 0, 0, cabeza.width, cabeza.height);
  c.globalCompositeOperation = "source-in";
  c.drawImage(base, 0, 0);
  c.clearRect(0, cabeza.height * BARBILLA / 100, cabeza.width, cabeza.height);
  const exportar = (lienzo, tipo) => new Promise((ok, mal) => lienzo.toBlob((x) => (x ? ok(x) : mal(new Error("no se ha podido preparar el muñeco."))), tipo, 0.88));
  return { fondo: await exportar(base, "image/jpeg"), cabeza: await exportar(cabeza, "image/webp") };
}
$("#btn-muneco").addEventListener("click", () => $("#campo-muneco").click());
$("#campo-muneco").addEventListener("change", async (e) => {
  const archivo = e.target.files[0], enEditor = dlgLook.open;
  e.target.value = "";
  if (!archivo || guardando) return;
  guardando = true;
  const decir = (texto) => { $("#estado-muneco").textContent = enEditor ? "" : texto; $("#nota-look").textContent = enEditor ? texto : ""; };
  const subidas = [], anterior = muneco;
  $("#btn-muneco").disabled = $("#btn-vestir").disabled = true;
  decir("Preparando tu muñeco… La primera vez tarda más.");
  try {
    const fotos = await crearMuneco(archivo);
    for (const cual of ["fondo", "cabeza"]) subidas.push(await subirFoto(fotos[cual]));
    await guardarMuneco({ fondo: subidas[0], cabeza: subidas[1] });
    if (anterior) { borrarFoto(anterior.fondo); borrarFoto(anterior.cabeza); }
    decir("Muñeco guardado.");
    if (enEditor && dlgLook.open) ponerMuneco(true);
    pintar();
  } catch (err) {
    subidas.forEach(borrarFoto);
    decir(explicar(err));
  } finally {
    guardando = false;
    $("#btn-muneco").disabled = $("#btn-vestir").disabled = false;
    cerrarTrabajador();
  }
});

// ---------- Muñeco en 3D ----------
let escenario = null, rutaEnEscena = null, turno3d = 0;
const MAX_3D = 25 * 1024 * 1024;
async function abrirEscenario() {
  if (!escenario) {
    const { crearEscenario } = await import("./muneco3d.js?v=14");
    try { escenario ??= crearEscenario($("#escenario")); }
    catch (e) { console.error(e); throw new Error("este navegador no puede mostrar gráficos 3D."); }
  }
  return escenario;
}
const decir3d = (texto) => ($("#texto-3d").textContent = texto);
function vestirEscenario(conModelo) {
  $("#escenario").classList.toggle("con-modelo", conModelo);
  $("#vistas-3d").hidden = !conModelo;
}
async function pintarEscenario() {
  const turno = ++turno3d;
  $("#escenario").hidden = !muneco3d && !admin;
  if (!muneco3d) {
    escenario?.pausar(true);
    vestirEscenario(false);
    return decir3d("Aquí irá tu muñeco en 3D, en grande. Sube su modelo en formato GLB, de 25 MB como máximo.");
  }
  vestirEscenario(true);
  try {
    if (rutaEnEscena !== muneco3d.ruta) decir3d("Cargando tu muñeco…");
    const e = await abrirEscenario();
    if (rutaEnEscena !== muneco3d.ruta) {
      const { ruta, giro } = muneco3d;
      if (!await e.cargar(await leerFoto(ruta, "modelos"), giro) || turno !== turno3d) return;
      rutaEnEscena = ruta;
    }
    if (turno !== turno3d) return;
    decir3d("");
    e.pausar(seccion !== "looks");
  } catch (err) { if (turno === turno3d) decir3d(explicar(err)); }
}
const guardar3d = async (nuevo) => { await pedir(sb.auth.updateUser({ data: { muneco3d: nuevo } })); muneco3d = nuevo; };
async function subirModelo(blob) {
  const ruta = `${usuario.id}/${crypto.randomUUID()}.glb`;
  await pedir(sb.storage.from("modelos").upload(ruta, new Blob([blob], { type: "model/gltf-binary" }), { contentType: "model/gltf-binary" }));
  return ruta;
}
async function borrarModelo(ruta) {
  try { await pedir(sb.storage.from("modelos").remove([ruta])); } catch (e) { console.warn("Modelo sin borrar", ruta, e); }
  try { await (await caches.open("aparmario-fotos")).delete("/_fotos/" + ruta); } catch {}
}
for (const id of ["#btn-subir-3d", "#btn-cambiar-3d"]) $(id).addEventListener("click", () => $("#campo-3d").click());
$("#campo-3d").addEventListener("change", async (e) => {
  const archivo = e.target.files[0], anterior = muneco3d;
  e.target.value = "";
  if (!archivo || guardando) return;
  guardando = true;
  const botones = [$("#btn-subir-3d"), $("#btn-cambiar-3d"), $("#btn-girar-3d")];
  for (const b of botones) b.disabled = true;
  let subida = null;
  try {
    if (archivo.size > MAX_3D) throw new Error(`el archivo ocupa ${Math.round(archivo.size / 1048576)} MB y el máximo son 25. Expórtalo con menos polígonos o texturas más pequeñas.`);
    decir3d("Comprobando el modelo…");
    if (new TextDecoder().decode(await archivo.slice(0, 4).arrayBuffer()) !== "glTF") throw new Error("este archivo no es un modelo GLB.");
    ++turno3d;
    const datos = await (await abrirEscenario()).cargar(archivo).catch((err) => {
      console.error(err);
      throw new Error(/draco/i.test(err.message) ? "el modelo usa compresión Draco. Expórtalo sin ella." : "no se puede abrir este modelo 3D.");
    });
    rutaEnEscena = null;
    decir3d("Guardando…");
    subida = await subirModelo(archivo);
    await guardar3d({ ruta: subida, giro: 0 });
    rutaEnEscena = subida;
    if (anterior) borrarModelo(anterior.ruta);
    await pintarEscenario();
    avisar(datos.triangulos > 400000 ? "Muñeco guardado. Es muy detallado y puede ir lento en el móvil" : "Muñeco 3D guardado");
  } catch (err) {
    if (subida && muneco3d?.ruta !== subida) borrarModelo(subida);
    rutaEnEscena = null;
    escenario?.vaciar();
    await pintarEscenario();
    decir3d(explicar(err));
  } finally {
    guardando = false;
    for (const b of botones) b.disabled = false;
  }
});
for (const b of document.querySelectorAll("[data-vista]")) b.addEventListener("click", () => escenario?.ver(b.dataset.vista * Math.PI / 180));
// Algunos programas exportan el modelo mirando a otro lado: cada toque lo gira 90 grados
$("#btn-girar-3d").addEventListener("click", async (e) => {
  const boton = e.currentTarget, giro = (muneco3d.giro + Math.PI / 2) % (Math.PI * 2);
  escenario?.girarModelo(giro);
  boton.disabled = true;
  try { await guardar3d({ ...muneco3d, giro }); } catch (err) { escenario?.girarModelo(muneco3d.giro); avisar(explicar(err)); }
  boton.disabled = false;
});

// ---------- Looks: editor ----------
// Cada pieza guarda su centro (x, y) y su ancho (w) en % del lienzo: así se ve igual en cualquier pantalla
const dlgLook = $("#dlg-look"), formLook = $("#form-look"), lienzo = $("#lienzo");
let lookAbierto = null, piezas = [], elegida = null, hayCambios = false;
let conMuneco = false;
// Pone o quita el muñeco y recoloca la ropa para que encaje
function ponerMuneco(si, recolocar = true) {
  conMuneco = si && Boolean(muneco);
  $("#btn-vestir").setAttribute("aria-pressed", conMuneco);
  for (const img of lienzo.querySelectorAll(".muneco")) img.remove();
  if (conMuneco) vestir(lienzo);
  if (!recolocar) return;
  const actuales = piezas;
  piezas = [];
  for (const z of actuales) {
    const prenda = buscarPrenda(z.prenda);
    delete z.h;
    Object.assign(z, sitioInicial(prenda));
    colocar(z.el, z);
    piezas.push(z);
    afinar(z);
  }
  if (conMuneco) ordenarCapas();
  hayCambios = true;
  elegir(elegida);
}
// De dentro a fuera: pantalón, camiseta, sudadera, chaqueta
function ordenarCapas() {
  const capa = (z) => tipoPrenda(buscarPrenda(z.prenda)).capa;
  piezas.sort((a, b) => capa(a) - capa(b));
  for (const z of piezas) lienzo.append(z.el);
}
$("#btn-vestir").addEventListener("click", () => {
  if (guardando) return;
  if (muneco) ponerMuneco(!conMuneco); else $("#campo-muneco").click();
});
const limitar = (n, min, max) => Math.min(max, Math.max(min, n));

function sitioInicial(prenda) {
  if (conMuneco) return sitioEnMuneco(prenda);
  const c = normalizar(categorias.find((x) => x.id === prenda.categoria_id)?.nombre);
  let sitio = { x: 60, y: 28, w: 46 };                                              // partes de arriba
  if (/completo|conjunto|ropa de/.test(c)) sitio = { x: 50, y: 50, w: 60 };
  else if (/pantal|vaquer/.test(c)) sitio = { x: 50, y: 70, w: 42 };
  else if (/calcet|media/.test(c)) sitio = { x: 84, y: 84, w: 24 };
  else if (/chaquet|abrigo/.test(c)) sitio = { x: 26, y: 32, w: 44 };
  while (piezas.some((z) => Math.abs(z.x - sitio.x) < 3 && Math.abs(z.y - sitio.y) < 3) && sitio.x < 92) { sitio.x += 5; sitio.y += 4; }
  return sitio;
}
function mover(z, cambios) {
  z.auto = false;
  if (z.h && cambios.w && !cambios.h) cambios.h = (z.h * limitar(cambios.w, 12, 120)) / z.w;   // mantiene la proporción
  Object.assign(z, cambios);
  if (z.h) z.h = limitar(z.h, 5, 120);
  z.x = limitar(z.x, 0, 100);
  z.y = limitar(z.y, 0, 100);
  z.w = limitar(z.w, 12, 120);
  colocar(z.el, z);
  hayCambios = true;
}
function elegir(z) {
  elegida = z;
  for (const p of piezas) p.el.classList.toggle("elegida", p === z);
  for (const b of $("#controles").children) b.disabled = !z;
  $("#pista").hidden = piezas.length > 0 || conMuneco;
  const prenda = z && buscarPrenda(z.prenda);
  $("#nota-look").textContent = conMuneco && prenda?.foto && !esRecorte(prenda.foto) ? `Para que se vea puesta, quita el fondo a «${prenda.nombre}» en Prendas.`
    : conMuneco && !piezas.length ? "Toca una prenda para ponérsela." : "";
  for (const b of document.querySelectorAll("#look-prendas button")) b.setAttribute("aria-pressed", piezas.some((p) => p.prenda === b.dataset.prenda));
}
function ponerPieza(prenda, sitio) {
  const z = { prenda: prenda.id, ...sitio };
  // La foto va en un hueco propio para no borrar el tirador al cargarla
  z.el = crear("div", { className: "pieza", tabIndex: 0 });
  z.el.classList.toggle("encima", vaEncima(prenda));
  z.el.setAttribute("role", "button");
  z.el.setAttribute("aria-label", prenda.nombre + ". Flechas para mover, más y menos para el tamaño, Supr para quitar");
  z.el.append(rellenarFoto(crear("span", { style: "display:block;width:100%;height:100%" }), prenda), crear("span", { className: "tirador" }));
  z.el.addEventListener("focus", () => elegir(z));
  piezas.push(z);
  colocar(z.el, z);
  lienzo.append(z.el);
  return z;
}
function accionPieza(accion) {
  const z = elegida;
  if (!z) return;
  if (accion === "mas") mover(z, { w: z.w * 1.12 });
  if (accion === "menos") mover(z, { w: z.w / 1.12 });
  if (accion === "quitar" || accion === "delante" || accion === "detras") {
    piezas = piezas.filter((p) => p !== z);
    hayCambios = true;
  }
  if (accion === "quitar") { z.el.remove(); elegir(null); }
  if (accion === "delante") { piezas.push(z); lienzo.append(z.el); }
  if (accion === "detras") { piezas.unshift(z); lienzo.prepend(z.el); }
}
$("#controles").addEventListener("click", (e) => accionPieza(e.target.dataset.pieza));

// Ratón y dedos: arrastrar mueve, el tirador o dos dedos cambian el tamaño
const dedos = new Map();
let gesto = null;
const distancia = (a, b) => Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
function empezarGesto(tirador) {
  const [a, b] = dedos.values();
  if (!elegida || !a) return (gesto = null);
  const r = lienzo.getBoundingClientRect(), z = elegida;
  const centro = { x: r.left + (z.x / 100) * r.width, y: r.top + (z.y / 100) * r.height };
  gesto = { z, r, a: { ...a }, x: z.x, y: z.y, w: z.w, h: z.h, centro, tirador, largo: b ? distancia(a, b) : distancia(a, centro) };
}
lienzo.addEventListener("pointerdown", (e) => {
  if (e.button || dedos.size >= 2) return;
  if (!dedos.size) elegir(piezas.find((z) => z.el.contains(e.target)) || null);
  dedos.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { lienzo.setPointerCapture(e.pointerId); } catch {}
  empezarGesto(Boolean(e.target.closest(".tirador")));
});
lienzo.addEventListener("pointermove", (e) => {
  if (!dedos.has(e.pointerId) || !gesto) return;
  dedos.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const [a, b] = dedos.values(), g = gesto;
  if (b) mover(g.z, { w: (g.w * distancia(a, b)) / g.largo });
  else if (g.tirador && g.h) mover(g.z, {      // sobre el muñeco se puede estirar a lo ancho y a lo alto
    w: Math.max(12, g.w + (2 * (a.x - g.a.x) / g.r.width) * 100), h: Math.max(5, g.h + (2 * (a.y - g.a.y) / g.r.height) * 100) });
  else if (g.tirador) mover(g.z, { w: (g.w * distancia(a, g.centro)) / g.largo });
  else mover(g.z, { x: g.x + ((a.x - g.a.x) / g.r.width) * 100, y: g.y + ((a.y - g.a.y) / g.r.height) * 100 });
});
for (const tipo of ["pointerup", "pointercancel", "lostpointercapture"]) lienzo.addEventListener(tipo, (e) => { if (dedos.delete(e.pointerId)) empezarGesto(false); });
lienzo.addEventListener("keydown", (e) => {
  const z = elegida, paso = e.shiftKey ? 5 : 1;
  if (!z) return;
  const teclas = {
    ArrowLeft: () => mover(z, { x: z.x - paso }), ArrowRight: () => mover(z, { x: z.x + paso }),
    ArrowUp: () => mover(z, { y: z.y - paso }), ArrowDown: () => mover(z, { y: z.y + paso }),
    "+": () => accionPieza("mas"), "-": () => accionPieza("menos"), Delete: () => accionPieza("quitar"),
  };
  if (teclas[e.key]) { e.preventDefault(); teclas[e.key](); }
});

function pintarSelector() {
  const cual = $("#look-categoria").value;
  $("#look-prendas").replaceChildren(...prendas.filter((p) => !cual || p.categoria_id === cual).map((p) => {
    const b = crear("button", { type: "button", title: p.nombre, onclick: () => {
      let z = piezas.find((x) => x.prenda === p.id);
      if (!z) {
        // En el muñeco, una prenda sustituye a otra del mismo tipo: así se prueban rápido
        const { capa } = tipoPrenda(p), igual = conMuneco && capa && piezas.find((x) => tipoPrenda(buscarPrenda(x.prenda)).capa === capa);
        if (igual) { igual.el.remove(); piezas = piezas.filter((x) => x !== igual); }
        z = ponerPieza(p, sitioInicial(p));
        afinar(z);
        if (conMuneco) ordenarCapas();
        hayCambios = true;
      }
      elegir(z);
    } }, rellenarFoto(crear("span", { className: "marco" }), p));
    b.dataset.prenda = p.id;
    b.setAttribute("aria-label", p.nombre);
    return crear("li", {}, b);
  }));
  elegir(elegida);
}
$("#look-categoria").addEventListener("change", pintarSelector);

function abrirLook(look, conPrenda) {
  if (!prendas.length) return avisar("Añade primero alguna prenda a tu armario");
  lookAbierto = look;
  piezas = [];
  elegida = gesto = null;
  dedos.clear();
  lienzo.replaceChildren();
  formLook.reset();
  formLook.elements.nombre.value = look?.nombre ?? "";
  $(".error", formLook).textContent = "";
  $("#btn-borrar-look").hidden = !look;
  $("#look-categoria").replaceChildren(new Option("Todas las prendas", ""), ...categorias.filter((c) => prendas.some((p) => p.categoria_id === c.id)).map((c) => new Option(c.nombre, c.id)));
  dlgLook.showModal();
  ponerMuneco(look ? look.piezas.some((z) => z.muneco) : true, false);
  for (const { prenda, x, y, w, h } of look?.piezas ?? []) if (buscarPrenda(prenda)) ponerPieza(buscarPrenda(prenda), h ? { x, y, w, h } : { x, y, w });
  pintarSelector();
  elegir(null);
  hayCambios = false;
  if (conPrenda) $(`#look-prendas [data-prenda="${conPrenda.id}"]`)?.click();
}
const puedeCerrarLook = () => !guardando && (!hayCambios || confirm("¿Salir sin guardar los cambios de este look?"));
formLook.elements.nombre.addEventListener("input", () => (hayCambios = true));
$("#btn-cerrar-look").addEventListener("click", () => { if (puedeCerrarLook()) dlgLook.close(); });
dlgLook.addEventListener("cancel", (e) => { if (e.target === dlgLook && !puedeCerrarLook()) e.preventDefault(); });

formLook.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (guardando) return;
  const error = $(".error", formLook), original = lookAbierto;
  error.textContent = piezas.length ? "" : "Pon al menos una prenda en el look.";
  if (!piezas.length) return;
  guardando = true;
  try {
    const redondear = (n) => Math.round(n * 100) / 100;
    const datos = {
      nombre: formLook.elements.nombre.value.trim() || `Look ${looks.length + 1}`,
      piezas: [...(conMuneco ? [{ muneco: true }] : []),
        ...piezas.map((z) => ({ prenda: z.prenda, x: redondear(z.x), y: redondear(z.y), w: redondear(z.w), ...(z.h && { h: redondear(z.h) }) }))],
    };
    const tabla = sb.from("looks");
    const fila = await ocupado($("[type=submit]", formLook), "Guardando…", () =>
      pedir((original ? tabla.update(datos).eq("id", original.id) : tabla.insert(datos)).select().single()));
    looks = original ? looks.map((l) => (l.id === fila.id ? fila : l)) : [fila, ...looks];
    dlgLook.close();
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
    dlgLook.close();
    pintar();
    avisar("Look borrado");
  } catch (err) { $(".error", formLook).textContent = explicar(err); }
  finally { guardando = false; }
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
const nombreModelo = (ruta) => "modelos/" + ruta.split("/").pop();
const nombreFoto = (ruta) => "fotos/" + ruta.split("/").pop();

async function crearCopia(progreso = () => {}) {
  // Lee todo de nuevo, por si has cambiado algo desde otro dispositivo
  [categorias, prendas] = await Promise.all([leerCategorias(), leerPrendas(), leerLooks()]);
  if (errorLooks && !sinTablaLooks) throw new Error(errorLooks);
  const conFoto = prendas.filter((p) => p.foto), fotos = [];
  if (muneco) conFoto.push({ nombre: "muñeco", foto: muneco.fondo }, { nombre: "muñeco", foto: muneco.cabeza });
  let siguiente = 0, hechas = 0, fallidas = 0;
  await Promise.all([1, 2, 3, 4].map(async () => {      // cuatro descargas a la vez
    while (siguiente < conFoto.length) {
      const p = conFoto[siguiente++];
      try { fotos.push({ nombre: nombreFoto(p.foto), bytes: new Uint8Array(await (await leerFoto(p.foto)).arrayBuffer()) }); }
      catch (e) { console.warn("Foto no descargada", p.nombre, e); fallidas++; }
      progreso(++hechas, conFoto.length);
    }
  }));
  const datos = { app: "aparmario", version: 1, fecha: new Date().toISOString(), categorias, prendas, looks, muneco, muneco3d };
  if (muneco3d) {
    try { fotos.push({ nombre: nombreModelo(muneco3d.ruta), bytes: new Uint8Array(await (await leerFoto(muneco3d.ruta, "modelos")).arrayBuffer()) }); }
    catch (e) { console.warn(e); fallidas++; }
  }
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
  const delMuneco = !muneco && datos.muneco && [datos.muneco.fondo, datos.muneco.cabeza].map((ruta) => [ruta, archivos.get(nombreFoto(ruta))]);
  if (delMuneco && delMuneco.every(([, bytes]) => bytes)) {
    const [fondo, cabeza] = await Promise.all(delMuneco.map(([ruta, bytes]) => subirFoto(new Blob([bytes], { type: tipoFoto(ruta) }))));
    await guardarMuneco({ fondo, cabeza });
  }
  const modelo = !muneco3d && datos.muneco3d && archivos.get(nombreModelo(datos.muneco3d.ruta));
  if (modelo) await guardar3d({ ruta: await subirModelo(modelo), giro: datos.muneco3d.giro || 0 });
  const nuevas = datos.prendas.filter((p) => !buscarPrenda(p.id));
  let sinFoto = 0;
  for (const [i, p] of nuevas.entries()) {
    progreso(i + 1, nuevas.length);
    const fila = { ...elegir(p, ["id", "nombre", "color", "temporada", "ubicacion", "notas", "creada"]), categoria_id: idCategoria.get(p.categoria_id) };
    const foto = p.foto && archivos.get(nombreFoto(p.foto));
    if (p.foto && !foto) sinFoto++;
    if (foto) {
      fila.foto = await subirFoto(new Blob([foto], { type: tipoFoto(p.foto) }));
    }
    try { prendas.push(await pedir(sb.from("prendas").insert(fila).select().single())); }
    catch (e) { borrarFoto(fila.foto); throw e; }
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
    const m = (!muneco && copia.datos.muneco) || (!muneco3d && copia.datos.muneco3d);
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
$("#btn-crear-look").addEventListener("click", () => abrirLook(null));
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
