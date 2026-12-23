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

// Descarga cada foto una sola vez y la guarda en el navegador, para gastar menos datos
const enlacesFotos = new Map();
function enlaceFoto(ruta) {
  if (!enlacesFotos.has(ruta)) {
    const promesa = (async () => {
      const cache = await window.caches?.open("aparmario-fotos").catch(() => null);
      const clave = "/_fotos/" + ruta;
      const guardada = await cache?.match(clave);
      if (guardada) return URL.createObjectURL(await guardada.blob());
      const blob = await pedir(sb.storage.from("fotos").download(ruta));
      await cache?.put(clave, new Response(blob)).catch(() => {});
      return URL.createObjectURL(blob);
    })();
    promesa.catch(() => enlacesFotos.delete(ruta));
    enlacesFotos.set(ruta, promesa);
  }
  return enlacesFotos.get(ruta);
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
      (url) => target.replaceChildren(crear("img", { src: url, alt: "" })),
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
    [categorias, prendas] = await Promise.all([leerCategorias(), leerPrendas()]);
    if (!categorias.length) {
      await pedir(sb.from("categorias").upsert(
        CATEGORIAS_INICIALES.map((nombre, orden) => ({ nombre, orden, user_id: usuario.id })),
        { onConflict: "user_id,nombre", ignoreDuplicates: true }));
      categorias = await leerCategorias();
    }
    pintar();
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
  if (!categorias.some((c) => c.id === filtro)) filtro = null;
  pintarFiltros();
  const filtrando = hayFiltros();
  const elegidas = filtrando ? prendas.filter(coincide) : prendas;
  const cuantas = (id) => elegidas.filter((p) => p.categoria_id === id).length;
  const total = filtro ? cuantas(filtro) : elegidas.length;
  $("#resumen").hidden = !filtrando;
  $("#total").textContent = filtrando ? (total === 1 ? "1 prenda" : `${total} prendas`) : "";

  const chip = (id, nombre, total) => {
    const b = crear("button", { type: "button", className: "chip", onclick: () => { filtro = id; pintar(); scrollTo(0, 0); } }, nombre + " ", crear("span", { textContent: total }));
    b.setAttribute("aria-pressed", filtro === id);
    return b;
  };
  const chips = $("#chips"), posicion = chips.scrollLeft;
  chips.replaceChildren(chip(null, "Todo", elegidas.length), ...categorias.map((c) => chip(c.id, c.nombre, cuantas(c.id))));
  chips.scrollLeft = posicion;

  observador.disconnect();
  const visibles = categorias.filter((c) => (filtro ? c.id === filtro : cuantas(c.id)));
  const armario = $("#armario");
  armario.className = filtro || filtrando ? "todas" : "";
  if (!visibles.some((c) => cuantas(c.id))) {
    const nombre = categorias.find((c) => c.id === filtro)?.nombre;
    armario.replaceChildren(crear("div", { className: "vacio" },
      crear("h2", { textContent: filtrando ? (nombre ? `Nada coincide en «${nombre}»` : "Ninguna prenda coincide") : nombre ? `No hay nada en «${nombre}»` : "Tu armario está vacío" }),
      crear("p", { textContent: filtrando ? (nombre && elegidas.length ? "Hay resultados en otras categorías: pulsa «Todo» para verlos." : "Prueba con menos palabras o quita algún filtro.") : "Pulsa «Añadir prenda» y cuelga la primera. Una foto sobre la cama o en una percha vale perfectamente." })));
    return;
  }
  armario.replaceChildren(...visibles.map((c) =>
    crear("section", { className: "barra" },
      crear("h2", { textContent: c.nombre }),
      crear("div", { className: "perchero" },
        crear("ul", { className: "colgadas" }, ...elegidas.filter((p) => p.categoria_id === c.id).map(tarjeta))))));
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
  const marco = crear("span", { className: "marco", textContent: p.foto ? "" : "Sin foto" });
  if (p.foto) marco.dataset.foto = p.foto;
  const boton = crear("button", { type: "button", className: "prenda", onclick: () => abrirPrenda(p) }, marco, crear("strong", { textContent: p.nombre }));
  const detalle = [p.color, p.ubicacion].filter(Boolean).join(", ");
  if (detalle) boton.append(crear("small", { textContent: detalle }));
  return crear("li", {}, boton);
}

// ---------- Formulario de prenda ----------
const dlgPrenda = $("#dlg-prenda"), formPrenda = $("#form-prenda");
const opciones = (lista, vacio) => [new Option(vacio, ""), ...lista.map((t) => new Option(t, t))];

let urlPrevia = null;
function ponerPrevia(url) {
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
  if (p?.foto) enlaceFoto(p.foto).then((url) => { if (turno === procesoFoto) ponerPrevia(url); }, () => {});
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
    const foto = await reducirFoto(archivo);
    if (turno !== procesoFoto) return;
    fotoNueva = foto;
    if (urlPrevia) URL.revokeObjectURL(urlPrevia);
    ponerPrevia((urlPrevia = URL.createObjectURL(foto)));
  } catch (err) {
    if (turno !== procesoFoto) return;
    error.textContent = explicar(err);
    $("#texto-foto").textContent = $("#previa").hidden ? "Elegir o hacer una foto" : "Cambiar foto";
  } finally {
    if (turno === procesoFoto) guardar.disabled = false;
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
        const ruta = `${usuario.id}/${crypto.randomUUID()}.jpg`;
        await pedir(sb.storage.from("fotos").upload(ruta, fotoNueva, { contentType: "image/jpeg" }));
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
    if (filtro && filtro !== f.categoria_id.value) filtro = f.categoria_id.value;
    pintar();
    avisar(original ? "Cambios guardados" : "Prenda añadida");
  } catch (err) {
    if (subida) borrarFoto(subida);
    error.textContent = explicar(err);
  } finally { guardando = false; }
});

$("#btn-borrar").addEventListener("click", async () => {
  const p = editando;
  if (guardando || !confirm(`¿Borrar «${p.nombre}»? No se puede deshacer.`)) return;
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
dlgPrenda.addEventListener("close", () => { procesoFoto++; fotoNueva = null; $("[type=submit]", formPrenda).disabled = false; });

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

// ---------- Botones generales y arranque ----------
$("#btn-nueva").addEventListener("click", () => abrirPrenda(null));
$("#btn-categorias").addEventListener("click", () => { $(".error", dlgCategorias).textContent = ""; pintarCategorias(); dlgCategorias.showModal(); });
for (const b of document.querySelectorAll("[data-cerrar]")) b.addEventListener("click", () => { if (!guardando) b.closest("dialog").close(); });
$("#btn-reintentar").addEventListener("click", () => location.reload());
$("#btn-salir").addEventListener("click", async () => {
  await sb.auth.signOut({ scope: "local" });
  try { await caches.delete("aparmario-fotos"); } catch {}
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
