/* interfaz web de la API.
 */
const PARAMETROS = new URLSearchParams(location.search);
const SERVIDA_POR_API = location.pathname.startsWith("/app");
const API = PARAMETROS.get("api")
  || (!location.protocol.startsWith("http") ? "http://localhost:8000"
      : SERVIDA_POR_API ? location.origin : location.origin + "/api");
const DOCS = PARAMETROS.get("api") ? PARAMETROS.get("api") + "/docs"
  : SERVIDA_POR_API ? location.origin + "/docs" : `${location.protocol}//${location.hostname}:8000/docs`;

let CONFIG = null;
let COLORES = {};
// Paleta sobria: tonos apagados para categorías y grupos
const PALETA_CATEGORIAS = ["#86a5a3", "#c8b48e", "#8197b0", "#a99cbd", "#bf9085", "#9aa889", "#b3a37a"];
const COLORES_GRUPO = ["#5f7d99", "#c3965f", "#77966f", "#b06f66", "#8b7ca6",
                       "#8c8c8c", "#b2a06c", "#5f9a9b", "#a07b8f", "#7a7a5a"];
const TEXTO_GRAFICA = { family: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif", size: 11, color: "#666" };

/* ------------------------------------------------------------------ */
/* Utilidades                                                          */
/* ------------------------------------------------------------------ */
const $ = (id) => document.getElementById(id);

async function api(ruta, opciones = {}) {
  const r = await fetch(API + ruta, {
    headers: { "Content-Type": "application/json" },
    ...opciones,
    body: opciones.body ? JSON.stringify(opciones.body) : undefined,
  });
  if (!r.ok) {
    let detalle = r.statusText;
    try { detalle = (await r.json()).detail; } catch (_) { /* sin cuerpo */ }
    const error = new Error(typeof detalle === "string" ? detalle : (detalle?.mensaje || JSON.stringify(detalle)));
    error.detalle = detalle;
    throw error;
  }
  return r.json();
}

function esc(texto) {
  return String(texto ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function chip(categoria) {
  const color = COLORES[categoria] || "#9a9a9a";
  return `<span class="chip"><i style="background:${color}"></i>${esc(categoria)}</span>`;
}

function fechaLegible(fecha) {
  if (!fecha) return "";
  const d = new Date(fecha + "T00:00:00");
  return d.toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric" });
}

function conCarga(boton, fn) {
  return async (...args) => {
    boton.disabled = true;
    try { await fn(...args); } finally { boton.disabled = false; }
  };
}

function mostrarAviso(elemento, mensaje, error = false) {
  elemento.innerHTML = mensaje;
  elemento.classList.toggle("error", error);
  elemento.classList.remove("oculto");
}

/* ------------------------------------------------------------------ */
/* Selector de noticias del corpus (búsqueda por título)               */
/* ------------------------------------------------------------------ */
function crearSelector(contenedor, alElegir, placeholder = "Buscar por título…") {
  contenedor.classList.add("selector");
  contenedor.innerHTML = `<input type="text" placeholder="${placeholder}">
    <div class="selector-lista oculto"></div><div class="selector-elegida oculto"></div>`;
  const entrada = contenedor.querySelector("input");
  const lista = contenedor.querySelector(".selector-lista");
  const elegida = contenedor.querySelector(".selector-elegida");
  let temporizador = null;
  let actual = null;
  let consulta = 0;  // descarta respuestas que llegan después de elegir o de otra búsqueda

  async function buscar() {
    const numero = ++consulta;
    const datos = await api(`/noticias?q=${encodeURIComponent(entrada.value)}&limite=25`);
    if (numero !== consulta || document.activeElement !== entrada) return;
    lista.innerHTML = datos.noticias.length
      ? datos.noticias.map((n) => `<div class="selector-item" data-id="${n.id}">
          <div>${esc(n.titulo)}</div><small>${esc(n.categoria)} · ${fechaLegible(n.fecha)}</small></div>`).join("")
        + (datos.total > 25 ? `<div class="selector-item"><small>${datos.total - 25} resultados más… refina la búsqueda</small></div>` : "")
      : `<div class="selector-item"><small>Sin resultados</small></div>`;
    lista.classList.remove("oculto");
    lista.querySelectorAll("[data-id]").forEach((el) =>
      el.addEventListener("mousedown", (e) => { e.preventDefault(); elegir(el.dataset.id); }));
  }

  async function elegir(id) {
    consulta++;
    clearTimeout(temporizador);
    entrada.blur();
    const noticia = await api(`/noticias/${id}`);
    actual = noticia;
    lista.classList.add("oculto");
    entrada.value = "";
    elegida.innerHTML = `<span>${chip(noticia.categoria)} ${esc(noticia.titulo)}</span><button title="Quitar">×</button>`;
    elegida.classList.remove("oculto");
    elegida.querySelector("button").onclick = () => limpiar(true);
    alElegir(noticia);
  }

  function limpiar(avisar = false) {
    actual = null;
    elegida.classList.add("oculto");
    if (avisar) alElegir(null);
  }

  entrada.addEventListener("input", () => { clearTimeout(temporizador); temporizador = setTimeout(buscar, 220); });
  entrada.addEventListener("focus", buscar);
  entrada.addEventListener("blur", () => setTimeout(() => lista.classList.add("oculto"), 150));
  return { elegir, limpiar, get actual() { return actual; } };
}

/* ------------------------------------------------------------------ */
/* Pestañas y estado de la API                                         */
/* ------------------------------------------------------------------ */
document.querySelectorAll(".pestana").forEach((boton) => boton.addEventListener("click", () => {
  document.querySelectorAll(".pestana").forEach((b) => b.classList.toggle("activa", b === boton));
  document.querySelectorAll(".seccion").forEach((s) => s.classList.toggle("activa", s.id === boton.dataset.seccion));
  if (boton.dataset.seccion === "agrupamientos") cargarAgrupamiento();
  if (boton.dataset.seccion === "red" && cy) setTimeout(() => cy.resize(), 50);
  if (boton.dataset.seccion === "terminos") { cargarTerminos(); if (!$("grafica-palabras").dataset.listo) consultarPalabra(); }
  window.dispatchEvent(new Event("resize"));
}));

async function iniciar() {
  $("enlace-docs").href = DOCS;
  try {
    const [salud, config] = await Promise.all([api("/health"), api("/config")]);
    CONFIG = config;
    COLORES = Object.fromEntries(config.categorias.map((c, i) => [c, PALETA_CATEGORIAS[i % PALETA_CATEGORIAS.length]]));
    const estado = $("estado");
    if (!config.usa_transformer) {
      estado.className = "estado medio";
      estado.textContent = `${salud.noticias} noticias · respaldo Word2Vec`;
    } else if (salud.consultas_con_embeddings) {
      estado.className = "estado ok";
      estado.textContent = `${salud.noticias} noticias · ${config.modelo_embeddings.split("/").pop()}`;
    } else {
      estado.className = "estado medio";
      estado.textContent = `${salud.noticias} noticias · modelo no disponible, respaldo Word2Vec`;
    }
    const umbral = config.umbral_grafo_sugerido || 0.5;
    $("umbral-red").value = umbral;
    $("umbral-valor").textContent = Number(umbral).toFixed(2);
    $("cat-terminos").innerHTML = config.categorias.map((c) => `<option>${esc(c)}</option>`).join("");
    dibujarLeyendaRed();
    buscarSimilares();
  } catch (error) {
    $("estado").className = "estado error";
    $("estado").textContent = "No se pudo conectar con la API";
    console.error(error);
  }
}

/* ------------------------------------------------------------------ */
/* Búsqueda y recuperación de noticias similares                   */
/* ------------------------------------------------------------------ */
const selectorBusqueda = crearSelector($("selector-busqueda"), (noticia) => {
  if (noticia) $("texto-busqueda").value = noticia.titulo;
  buscarSimilares();
});

function tarjetaResultado(r) {
  const valor = r.similitud.toFixed(3);
  const ancho = Math.max(0, Math.min(100, r.porcentaje));
  return `<article class="tarjeta">
    <div class="tarjeta-cabecera"><div class="posicion">${r.posicion}</div>
      <h4><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.titulo)}</a></h4></div>
    <div class="meta">${chip(r.categoria)}<span>${esc(r.fuente)}</span><span>${fechaLegible(r.fecha)}</span><span>${esc(r.id)}</span></div>
    ${r.descripcion ? `<p class="descripcion">${esc(r.descripcion)}</p>` : ""}
    <p class="contenido" data-completo="${esc(r.contenido)}">${esc(r.contenido.slice(0, 260))}${r.contenido.length > 260 ? "…" : ""}</p>
    ${r.contenido.length > 260 ? `<button class="ver-mas">Ver contenido completo</button>` : ""}
    <div class="similitud"><div class="barra-sim"><span style="width:${ancho}%"></span></div>
      <span class="valor-sim">${ancho.toFixed(1)} % · ${valor}</span></div>
  </article>`;
}

function activarVerMas(contenedor) {
  contenedor.querySelectorAll(".ver-mas").forEach((boton) => boton.addEventListener("click", () => {
    const p = boton.previousElementSibling;
    const abierto = p.classList.toggle("completo");
    p.textContent = abierto ? p.dataset.completo : p.dataset.completo.slice(0, 260) + "…";
    boton.textContent = abierto ? "Ver menos" : "Ver contenido completo";
  }));
}

async function buscarSimilares() {
  const n = Number($("n-busqueda").value) || 5;
  const metrica = $("metrica-busqueda").value;
  const representacion = $("repr-busqueda").value;
  const texto = $("texto-busqueda").value.trim();
  const elegida = selectorBusqueda.actual;
  const aviso = $("aviso-busqueda");
  aviso.classList.add("oculto");

  for (const id of ["resultados-titulos", "resultados-contenido"]) $(id).innerHTML = `<div class="cargando">Buscando…</div>`;
  try {
    let titulos, contenidos;
    if (elegida && texto === elegida.titulo) {
      // Noticia del corpus: se usan sus vectores almacenados y se excluye a sí misma
      const q = `n=${n}&metrica=${metrica}&representacion=${representacion}`;
      [titulos, contenidos] = await Promise.all([
        api(`/noticias/${elegida.id}/similares?campo=titulos&${q}`),
        api(`/noticias/${elegida.id}/similares?campo=contenido&${q}`)]);
      $("nota-titulos").textContent = `Vecinos del título de «${elegida.titulo.slice(0, 70)}…» (${representacion}, ${metrica}).`;
      $("nota-contenidos").textContent = `Vecinos del contenido de la noticia seleccionada (${representacion}, ${metrica}).`;
    } else {
      if (texto.length < 3) { mostrarAviso(aviso, "Escribe al menos tres caracteres."); return; }
      const cuerpo = { texto, n, metrica, representacion };
      [titulos, contenidos] = await Promise.all([
        api("/similares/titulos", { method: "POST", body: cuerpo }),
        api("/similares/contenido", { method: "POST", body: cuerpo })]);
      $("nota-titulos").textContent = `Compara la consulta con los títulos almacenados · ${titulos.modelo} · ${metrica}.`;
      $("nota-contenidos").textContent = `Compara la consulta con el contenido completo · ${contenidos.modelo} · ${metrica}.`;
      if (representacion === "embeddings" && titulos.representacion !== "embeddings") {
        mostrarAviso(aviso, "El modelo de embeddings no está cargado en la API; se usó el respaldo Word2Vec.");
      }
    }
    $("resultados-titulos").innerHTML = titulos.resultados.map(tarjetaResultado).join("");
    $("resultados-contenido").innerHTML = contenidos.resultados.map(tarjetaResultado).join("");
    activarVerMas($("busqueda"));
  } catch (error) {
    mostrarAviso(aviso, "Error: " + esc(error.message), true);
    for (const id of ["resultados-titulos", "resultados-contenido"]) $(id).innerHTML = "";
  }
}
$("btn-buscar").addEventListener("click", conCarga($("btn-buscar"), buscarSimilares));
$("texto-busqueda").addEventListener("input", () => {
  if (selectorBusqueda.actual && $("texto-busqueda").value !== selectorBusqueda.actual.titulo) selectorBusqueda.limpiar();
});

/* ------------------------------------------------------------------ */
/* Exploración de agrupamientos                                    */
/* ------------------------------------------------------------------ */
const cacheAgrupamiento = {};
let datosCluster = null;
let ubicacion = null;

const selectorCluster = crearSelector($("selector-cluster"), (noticia) => {
  if (noticia) ubicar({ id: noticia.id });
  else { ubicacion = null; dibujarAgrupamiento(); }
});

async function cargarAgrupamiento() {
  const alg = $("alg-cluster").value;
  const repr = $("repr-cluster").value;
  const clave = `${alg}-${repr}`;
  if (!cacheAgrupamiento[clave]) cacheAgrupamiento[clave] = await api(`/agrupamiento/${alg}?representacion=${repr}`);
  datosCluster = cacheAgrupamiento[clave];
  if (ubicacion) await ubicar(ubicacion.peticion, false);
  dibujarAgrupamiento();
  dibujarMetricas();
  dibujarTablaGrupos();
}

function dibujarMetricas() {
  const m = datosCluster.metricas;
  const v = datosCluster.varianza_explicada_pca;
  $("metricas-cluster").innerHTML = [
    ["Grupos (k)", datosCluster.k],
    ["Silhouette (coseno)", m.silhouette.toFixed(3)],
    ["ARI vs categorías", m.ARI.toFixed(3)],
    ["NMI vs categorías", m.NMI.toFixed(3)],
    ["Varianza PCA (2 comp.)", ((v[0] + v[1]) * 100).toFixed(1) + " %"],
  ].map(([t, val]) => `<div class="metrica"><b>${val}</b><span>${t}</span></div>`).join("");
}

function dibujarTablaGrupos() {
  $("tabla-grupos").innerHTML = `<table><thead><tr><th>Grupo</th><th>Noticias</th><th>Categoría dominante</th>
    <th>Pureza</th><th>Términos característicos</th></tr></thead><tbody>${datosCluster.grupos.map((g) => `
    <tr><td><span class="punto" style="background:${COLORES_GRUPO[g.grupo % 10]}"></span>${g.grupo}</td>
    <td>${g.noticias}</td><td>${chip(g.categoria_dominante)}</td><td>${(g.pureza * 100).toFixed(0)} %</td>
    <td>${esc(g.terminos)}</td></tr>`).join("")}</tbody></table>`;
}

function trazasBase(colorear) {
  const puntos = datosCluster.puntos;
  const claves = colorear === "grupo"
    ? [...new Set(puntos.map((p) => p.grupo))].sort((a, b) => a - b)
    : datosCluster.categorias;
  return claves.map((clave) => {
    const sel = puntos.filter((p) => (colorear === "grupo" ? p.grupo : p.categoria) === clave);
    return {
      type: "scattergl", mode: "markers",
      name: colorear === "grupo" ? `Grupo ${clave}` : clave,
      x: sel.map((p) => p.x), y: sel.map((p) => p.y),
      customdata: sel.map((p) => p.id),
      text: sel.map((p) => `${p.titulo}<br><i>${p.categoria} · grupo ${p.grupo} · ${p.fecha}</i>`),
      hovertemplate: "%{text}<extra></extra>",
      marker: { size: 5, opacity: ubicacion ? 0.45 : 0.8,
                color: colorear === "grupo" ? COLORES_GRUPO[clave % 10] : COLORES[clave] },
    };
  });
}

function trazasUbicacion() {
  if (!ubicacion) return [];
  const u = ubicacion.datos;
  const lineas = { x: [], y: [] };
  u.vecinos.forEach((v) => { lineas.x.push(u.x, v.x, null); lineas.y.push(u.y, v.y, null); });
  return [
    { type: "scatter", mode: "lines", x: lineas.x, y: lineas.y, hoverinfo: "skip", showlegend: false,
      line: { color: "rgba(0,0,0,.2)", width: 1 } },
    { type: "scatter", mode: "markers", name: "Más cercanas", x: u.vecinos.map((v) => v.x), y: u.vecinos.map((v) => v.y),
      customdata: u.vecinos.map((v) => v.id),
      text: u.vecinos.map((v) => `${v.titulo}<br><i>similitud ${v.similitud.toFixed(3)}</i>`),
      hovertemplate: "%{text}<extra></extra>",
      marker: { size: 11, color: "rgba(0,0,0,0)", line: { color: "#1c1c1c", width: 1.2 } } },
    { type: "scatter", mode: "markers", name: "Noticia consultada", x: [u.x], y: [u.y],
      customdata: [u.noticia ? u.noticia.id : null],
      text: [ubicacion.etiqueta], hovertemplate: "<b>%{text}</b><extra></extra>",
      marker: { size: 15, symbol: "star", color: "#1c1c1c", line: { color: "#ffffff", width: 1 } } },
  ];
}

function dibujarAgrupamiento() {
  if (!datosCluster) return;
  const nombreAlg = datosCluster.algoritmo === "kmeans" ? "K-means" : "Jerárquico aglomerativo";
  const layout = (titulo) => ({
    title: { text: titulo, font: { ...TEXTO_GRAFICA, size: 12, color: "#333" }, x: 0.02 },
    font: TEXTO_GRAFICA,
    margin: { l: 44, r: 10, t: 36, b: 20 }, hovermode: "closest", dragmode: "pan",
    legend: { orientation: "h", y: -0.16, font: TEXTO_GRAFICA, itemsizing: "constant" },
    xaxis: { title: { text: "PC 1" }, zeroline: false, gridcolor: "#f2f2f2", linecolor: "#e0e0e0" },
    yaxis: { title: { text: "PC 2" }, zeroline: false, gridcolor: "#f2f2f2", linecolor: "#e0e0e0" },
    hoverlabel: { bgcolor: "#fff", bordercolor: "#d4d4d4", font: { ...TEXTO_GRAFICA, color: "#1c1c1c" } },
    plot_bgcolor: "#fff", paper_bgcolor: "#fff",
  });
  const opciones = { responsive: true, scrollZoom: true, displaylogo: false };
  Plotly.react("grafica-grupos", [...trazasBase("grupo"), ...trazasUbicacion()],
    layout(`${nombreAlg} · grupo asignado${ubicacion ? " (consulta en grupo " + ubicacion.datos.grupo + ")" : ""}`), opciones);
  Plotly.react("grafica-categorias", [...trazasBase("categoria"), ...trazasUbicacion()],
    layout("Mismas coordenadas · categoría original"), opciones);
  for (const id of ["grafica-grupos", "grafica-categorias"]) {
    const div = $(id);
    if (!div.dataset.eventos) {
      div.on("plotly_click", (e) => { const id = e.points[0].customdata; if (id) mostrarDetalleCluster(id); });
      div.dataset.eventos = "1";
    }
  }
}

async function ubicar(peticion, redibujar = true) {
  const cuerpo = { ...peticion, algoritmo: $("alg-cluster").value, representacion: $("repr-cluster").value,
                   n: Number($("n-cluster").value) || 10 };
  try {
    const datos = await api("/agrupamiento/ubicar", { method: "POST", body: cuerpo });
    ubicacion = { peticion, datos, etiqueta: datos.noticia ? datos.noticia.titulo : `Texto: ${peticion.texto.slice(0, 80)}` };
    if (datos.noticia) mostrarDetalleCluster(datos.noticia.id);
    if (redibujar) dibujarAgrupamiento();
  } catch (error) {
    $("detalle-cluster").innerHTML = `<div class="aviso error">${esc(error.message)}</div>`;
  }
}

async function mostrarDetalleCluster(id) {
  const n = await api(`/noticias/${id}`);
  const alg = $("alg-cluster").value;
  const punto = datosCluster.puntos.find((p) => p.id === id);
  const ent = n.entidades;
  $("detalle-cluster").className = "detalle";
  $("detalle-cluster").innerHTML = `<h4>${esc(n.titulo)}</h4>
    <div>${chip(n.categoria)} <span class="punto" style="background:${COLORES_GRUPO[(punto?.grupo ?? 0) % 10]};margin-left:8px"></span>Grupo ${punto?.grupo ?? "–"} (${alg === "kmeans" ? "K-means" : "jerárquico"})</div>
    <dl><dt>Fuente</dt><dd>${esc(n.fuente)}</dd><dt>Fecha</dt><dd>${fechaLegible(n.fecha)}</dd>
      <dt>Categoría original</dt><dd>${esc(n.categoria_original)}</dd><dt>Identificador</dt><dd>${esc(n.id)}</dd>
      <dt>Coordenadas PCA</dt><dd>${punto ? punto.x.toFixed(3) + ", " + punto.y.toFixed(3) : "–"}</dd>
      <dt>Personas</dt><dd>${esc(ent.PER.slice(0, 6).join(", ")) || "–"}</dd>
      <dt>Organizaciones</dt><dd>${esc(ent.ORG.slice(0, 6).join(", ")) || "–"}</dd>
      <dt>Lugares</dt><dd>${esc(ent.LOC.slice(0, 6).join(", ")) || "–"}</dd>
      <dt>Enlace</dt><dd><a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.url)}</a></dd></dl>
    <p class="descripcion" style="margin-left:0">${esc(n.descripcion)}</p>
    <div class="texto">${esc(n.contenido.slice(0, 1500))}${n.contenido.length > 1500 ? "…" : ""}</div>
    <div class="fila" style="margin-top:10px">
      <button id="btn-ubicar-esta">Ubicar esta noticia y sus vecinas</button>
      <button id="btn-red-esta">Explorar en la red</button></div>`;
  $("btn-ubicar-esta").onclick = () => selectorCluster.elegir(id);
  $("btn-red-esta").onclick = () => { document.querySelector('[data-seccion="red"]').click(); selectorRed.elegir(id).then(() => iniciarRed()); };
}

$("btn-ubicar").addEventListener("click", conCarga($("btn-ubicar"), async () => {
  const texto = $("texto-cluster").value.trim();
  if (texto.length < 3) return;
  selectorCluster.limpiar();
  await ubicar({ texto });
}));
$("alg-cluster").addEventListener("change", cargarAgrupamiento);
$("repr-cluster").addEventListener("change", cargarAgrupamiento);
$("n-cluster").addEventListener("change", () => { if (ubicacion) ubicar(ubicacion.peticion); });

/* ------------------------------------------------------------------ */
/* Red de noticias con Cytoscape.js                                */
/* ------------------------------------------------------------------ */
let cy = null;
let idInicial = null;
const expandidos = new Set();
let textoConsulta = null;

const selectorRed = crearSelector($("selector-red"), (noticia) => { if (noticia) $("texto-red").value = ""; });

function crearGrafo() {
  cy = cytoscape({
    container: $("red-lienzo"),
    wheelSensitivity: 0.25,
    minZoom: 0.15, maxZoom: 3,
    style: [
      { selector: "node", style: {
          "background-color": "data(color)", width: "mapData(grado, 0, 12, 16, 32)", height: "mapData(grado, 0, 12, 16, 32)",
          label: "data(etiqueta)", "font-size": 8, "text-wrap": "ellipsis", "text-max-width": 120,
          "text-valign": "bottom", "text-margin-y": 3, color: "#666", "font-family": "system-ui, sans-serif",
          "text-background-color": "#fff", "text-background-opacity": 0.8, "text-background-padding": 1,
          "border-width": 0 } },
      { selector: "node.expandido", style: { "border-color": "#9a9a9a", "border-width": 1, "border-style": "dashed" } },
      { selector: "node.inicial", style: {
          width: 38, height: 38, "border-width": 2.5, "border-color": "#1c1c1c", "border-style": "solid",
          "font-size": 9, color: "#1c1c1c", "z-index": 10 } },
      { selector: "node.consulta", style: { shape: "star", "background-color": "#1c1c1c" } },
      { selector: "node:selected", style: { "overlay-color": "#000", "overlay-opacity": 0.06, "overlay-padding": 6 } },
      { selector: "edge", style: {
          width: "mapData(peso, 0.3, 1, 0.5, 5)", opacity: "mapData(peso, 0.3, 1, 0.3, 0.85)",
          "line-color": "#c4c4c4", "curve-style": "haystack", "haystack-radius": 0.3,
          label: "data(pesoTxt)", "font-size": 7, color: "#9a9a9a",
          "text-background-color": "#fff", "text-background-opacity": 0.9, "text-background-padding": 1 } },
      { selector: "edge.sin-etiqueta", style: { label: "" } },
      { selector: "edge.evento", style: { "line-color": "#b5534a", "line-style": "dashed", "curve-style": "bezier" } },
      { selector: ".atenuado", style: { opacity: 0.12 } },
      { selector: "edge.resaltado", style: { "line-color": "#777", opacity: 0.9, color: "#333" } },
    ],
  });

  cy.on("tap", "node", (e) => seleccionarNodo(e.target, $("auto-expandir").checked));
  cy.on("tap", (e) => { if (e.target === cy) quitarResaltado(); });
  const tooltip = $("red-tooltip");
  cy.on("mouseover", "node", (e) => {
    const d = e.target.data();
    tooltip.innerHTML = `<b>${esc(d.titulo)}</b><br>${esc(d.categoria)}${d.fecha ? " · " + fechaLegible(d.fecha) : ""}`;
    tooltip.classList.remove("oculto");
  });
  cy.on("mouseover", "edge", (e) => {
    const d = e.target.data();
    tooltip.innerHTML = `Similitud semántica <b>${d.peso.toFixed(3)}</b>`
      + (d.similitud_tfidf !== undefined ? `<br>TF-IDF ${d.similitud_tfidf.toFixed(3)} · ${d.dias_diferencia} días` : "")
      + (d.entidades_compartidas?.length ? `<br>Entidades: ${esc(d.entidades_compartidas.slice(0, 5).join(", "))}` : "")
      + (d.posible_mismo_acontecimiento ? `<br><span class="etiqueta-evento">Posible mismo acontecimiento</span>` : "");
    tooltip.classList.remove("oculto");
  });
  cy.on("mousemove", (e) => {
    tooltip.style.left = e.renderedPosition.x + 14 + "px";
    tooltip.style.top = e.renderedPosition.y + 14 + "px";
  });
  cy.on("mouseout", "node, edge", () => tooltip.classList.add("oculto"));
}

function datosNodo(n, inicial = false) {
  return {
    group: "nodes",
    data: { id: n.id, titulo: n.titulo, categoria: n.categoria, fecha: n.fecha, fuente: n.fuente,
            resumen: n.resumen, color: n.tipo === "consulta" ? "#1c1c1c" : (COLORES[n.categoria] || "#9a9a9a"),
            etiqueta: n.titulo.length > 48 ? n.titulo.slice(0, 46) + "…" : n.titulo, grado: 0, tipo: n.tipo },
    classes: [inicial ? "inicial" : "", n.tipo === "consulta" ? "consulta" : ""].join(" ").trim(),
  };
}

function agregarResultado(res, inicial = false) {
  const nuevos = [];
  const existentes = new Set(cy.nodes().map((n) => n.id()));
  if (!existentes.has(res.semilla.id)) nuevos.push(datosNodo(res.semilla, inicial));
  for (const n of res.nodos) if (!existentes.has(n.id)) nuevos.push(datosNodo(n));
  const aristas = [];
  for (const a of res.aristas) {
    const id = [a.source, a.target].sort().join("__");
    if (cy.getElementById(id).length) continue;
    aristas.push({ group: "edges", data: { id, ...a, pesoTxt: a.peso.toFixed(2) },
                   classes: (a.posible_mismo_acontecimiento ? "evento " : "") + ($("mostrar-pesos").checked ? "" : "sin-etiqueta") });
  }
  cy.add([...nuevos, ...aristas]);
  cy.nodes().forEach((n) => n.data("grado", n.degree()));
  return { nodos: nuevos.length, aristas: aristas.length };
}

function ejecutarLayout(animar = true) {
  cy.layout({
    name: "cose", animate: animar, animationDuration: 600, randomize: false, fit: true, padding: 40,
    nodeRepulsion: () => 9000, idealEdgeLength: (e) => 60 + (1 - e.data("peso")) * 260,
    edgeElasticity: (e) => 40 + e.data("peso") * 160, gravity: 0.35, numIter: 1200, nodeDimensionsIncludeLabels: true,
  }).run();
}

function actualizarEstadisticas(extra = "") {
  $("red-estadisticas").innerHTML = `<b>${cy.nodes().length}</b> nodos · <b>${cy.edges().length}</b> aristas`
    + ` · ${cy.edges(".evento").length} posibles acontecimientos comunes${extra ? "<br>" + extra : ""}`;
  $("red-vacia").classList.toggle("oculto", cy.nodes().length > 0);
}

function parametrosRed() {
  return { n: Number($("n-red").value) || 5, umbral: Number($("umbral-red").value),
           representacion: $("repr-red").value };
}

async function expandir(nodoId) {
  const cuerpo = { ...parametrosRed(), existentes: cy.nodes().map((n) => n.id()).filter((i) => i !== "consulta") };
  if (nodoId === "consulta") cuerpo.texto = textoConsulta; else cuerpo.id = nodoId;
  const res = await api("/grafo/expandir", { method: "POST", body: cuerpo });
  const agregado = agregarResultado(res, false);
  expandidos.add(nodoId);
  cy.getElementById(nodoId).addClass("expandido");
  ejecutarLayout();
  actualizarEstadisticas(`Última expansión: +${agregado.nodos} nodos, +${agregado.aristas} aristas`
    + (res.descartados_por_umbral ? ` (${res.descartados_por_umbral} candidatas bajo el umbral)` : ""));
}

async function iniciarRed() {
  if (!cy) crearGrafo();
  const elegida = selectorRed.actual;
  const texto = $("texto-red").value.trim();
  if (!elegida && texto.length < 3) {
    $("red-estadisticas").innerHTML = `<span class="aviso">Elige una noticia o escribe un texto.</span>`;
    return;
  }
  cy.elements().remove();
  expandidos.clear();
  const cuerpo = { ...parametrosRed(), existentes: [] };
  if (elegida && !texto) { cuerpo.id = elegida.id; textoConsulta = null; } else { cuerpo.texto = texto; textoConsulta = texto; }
  try {
    const res = await api("/grafo/expandir", { method: "POST", body: cuerpo });
    idInicial = res.semilla.id;
    agregarResultado(res, true);
    expandidos.add(idInicial);
    cy.getElementById(idInicial).addClass("expandido");
    ejecutarLayout(false);
    actualizarEstadisticas(res.descartados_por_umbral ? `${res.descartados_por_umbral} candidatas quedaron bajo el umbral` : "");
    seleccionarNodo(cy.getElementById(idInicial), false);
    if (!res.nodos.length && res.similitud_maxima !== null) {
      const sugerido = Math.max(0.2, Math.floor((res.similitud_maxima - 0.03) * 100) / 100);
      $("red-estadisticas").innerHTML += `<div class="aviso">Ninguna noticia supera el umbral ${Number($("umbral-red").value).toFixed(2)}
        (la más similar tiene ${res.similitud_maxima.toFixed(3)}). Un texto corto suele tener similitudes más bajas que una noticia completa.
        <br><button id="btn-ajustar-umbral" style="margin-top:6px">Usar umbral ${sugerido.toFixed(2)} y reintentar</button></div>`;
      $("btn-ajustar-umbral").onclick = () => {
        $("umbral-red").value = sugerido;
        $("umbral-valor").textContent = sugerido.toFixed(2);
        iniciarRed();
      };
    }
  } catch (error) {
    $("red-estadisticas").innerHTML = `<span class="aviso error">${esc(error.message)}</span>`;
  }
}

function quitarResaltado() {
  cy.elements().removeClass("atenuado resaltado");
}

async function seleccionarNodo(nodo, expandirNodo) {
  cy.nodes().unselect();
  nodo.select();
  quitarResaltado();
  const vecindad = nodo.closedNeighborhood();
  cy.elements().not(vecindad).addClass("atenuado");
  nodo.connectedEdges().addClass("resaltado");
  await mostrarDetalleNodo(nodo);
  if (expandirNodo && !expandidos.has(nodo.id())) {
    await expandir(nodo.id());
    quitarResaltado();
    nodo.connectedEdges().addClass("resaltado");
    await mostrarDetalleNodo(cy.getElementById(nodo.id()));
  }
}

async function mostrarDetalleNodo(nodo) {
  const d = nodo.data();
  const relacionadas = nodo.connectedEdges().map((e) => {
    const otro = e.source().id() === d.id ? e.target() : e.source();
    return { nodo: otro, arista: e.data() };
  }).sort((a, b) => b.arista.peso - a.arista.peso);

  let cuerpo = "";
  if (d.tipo === "consulta") {
    cuerpo = `<h4>Texto de consulta</h4><div class="texto">${esc(textoConsulta)}</div>`;
  } else {
    const n = await api(`/noticias/${d.id}`);
    cuerpo = `<h4>${esc(n.titulo)}</h4>${chip(n.categoria)}${d.id === idInicial ? ' <b style="margin-left:6px">Noticia inicial</b>' : ""}
      <dl><dt>Fuente</dt><dd>${esc(n.fuente)}</dd><dt>Fecha</dt><dd>${fechaLegible(n.fecha)}</dd>
        <dt>Grupo K-means</dt><dd>${n.grupo_kmeans}</dd>
        <dt>Enlace</dt><dd><a href="${esc(n.url)}" target="_blank" rel="noopener">abrir noticia original</a></dd></dl>
      <p class="descripcion" style="margin-left:0">${esc(n.descripcion)}</p>
      <div class="texto">${esc(n.contenido)}</div>`;
  }
  const lista = relacionadas.map(({ nodo: o, arista: a }) => `<li data-id="${esc(o.id())}">
      <span class="peso">${a.peso.toFixed(3)}</span>${chip(o.data("categoria"))} ${esc(o.data("titulo"))}
      <small>${a.similitud_tfidf !== undefined ? `TF-IDF ${a.similitud_tfidf.toFixed(2)} · ${a.dias_diferencia} días` : ""}
      ${a.entidades_compartidas?.length ? " · " + esc(a.entidades_compartidas.slice(0, 4).join(", ")) : ""}
      ${a.posible_mismo_acontecimiento ? ' · <span class="etiqueta-evento">posible mismo acontecimiento</span>' : ""}</small></li>`).join("");
  $("detalle-red").className = "detalle";
  $("detalle-red").innerHTML = `${cuerpo}
    <h3 style="margin-top:14px">Noticias relacionadas en la red (${relacionadas.length})</h3>
    ${relacionadas.length ? `<ul class="relacionadas">${lista}</ul>` : '<p class="nota">Sin conexiones sobre el umbral.</p>'}
    ${expandidos.has(d.id) ? "" : '<button id="btn-expandir-nodo" class="primario" style="margin-top:10px">Agregar sus noticias similares</button>'}`;
  $("detalle-red").querySelectorAll("li[data-id]").forEach((li) => li.addEventListener("click", () => {
    const destino = cy.getElementById(li.dataset.id);
    cy.animate({ center: { eles: destino }, duration: 300 });
    seleccionarNodo(destino, false);
  }));
  const boton = $("btn-expandir-nodo");
  if (boton) boton.onclick = conCarga(boton, () => seleccionarNodo(nodo, true));
}

function dibujarLeyendaRed() {
  const categorias = (CONFIG?.categorias || []).map((c) =>
    `<div><span class="punto" style="background:${COLORES[c]}"></span>${esc(c)}</div>`).join("");
  $("leyenda-red").innerHTML = `<b>Leyenda</b>${categorias}
    <div><span class="icono-inicial"></span>Noticia inicial</div>
    <div><span class="punto" style="background:#1c1c1c"></span>Texto de consulta (estrella)</div>
    <div><span class="punto" style="background:#fff;border:1px dashed #9a9a9a"></span>Nodo ya expandido</div>
    <div><span class="linea"></span>Relación débil</div>
    <div><span class="linea fuerte"></span>Relación fuerte (más gruesa)</div>
    <div><span class="linea evento"></span>Posible mismo acontecimiento</div>`;
}

$("umbral-red").addEventListener("input", () => { $("umbral-valor").textContent = Number($("umbral-red").value).toFixed(2); });
$("btn-red-iniciar").addEventListener("click", conCarga($("btn-red-iniciar"), iniciarRed));
$("btn-red-layout").addEventListener("click", () => cy && ejecutarLayout());
$("btn-red-ajustar").addEventListener("click", () => cy && cy.fit(undefined, 40));
$("btn-red-limpiar").addEventListener("click", () => {
  if (!cy) return;
  cy.elements().remove(); expandidos.clear(); idInicial = null;
  $("detalle-red").className = "detalle vacio"; $("detalle-red").textContent = "Selecciona un nodo.";
  actualizarEstadisticas();
});
$("mostrar-pesos").addEventListener("change", () => {
  if (cy) cy.edges().toggleClass("sin-etiqueta", !$("mostrar-pesos").checked);
});

/* ------------------------------------------------------------------ */
/* Términos representativos, nubes y Word2Vec                          */
/* ------------------------------------------------------------------ */
async function cargarTerminos() {
  const cat = $("cat-terminos").value;
  const metodo = $("metodo-terminos").value;
  const n = Number($("n-terminos").value) || 20;
  const datos = await api(`/terminos/${encodeURIComponent(cat)}?n=${n}&metodo=${metodo}`);
  const t = datos.terminos.slice().reverse();
  Plotly.react("grafica-terminos", [{
    type: "bar", orientation: "h", x: t.map((d) => d.importancia), y: t.map((d) => d.termino),
    marker: { color: COLORES[datos.categoria] || "#8a8a8a" },
    hovertemplate: "%{y}: %{x}<extra></extra>",
  }], {
    margin: { l: 150, r: 20, t: 30, b: 40 }, title: { text: `${datos.categoria} · ${metodo === "tfidf" ? "TF-IDF promedio" : "frecuencia"}`, font: { ...TEXTO_GRAFICA, size: 12, color: "#333" }, x: 0.02 },
    font: TEXTO_GRAFICA,
    xaxis: { title: { text: metodo === "tfidf" ? "TF-IDF promedio" : "apariciones" }, gridcolor: "#f2f2f2" }, yaxis: { automargin: true },
  }, { responsive: true, displaylogo: false });
  $("nube").src = `${API}/nube/${encodeURIComponent(cat)}?metodo=${metodo}`;
}
["cat-terminos", "metodo-terminos", "n-terminos"].forEach((id) => $(id).addEventListener("change", cargarTerminos));

async function consultarPalabra() {
  const palabra = $("palabra").value.trim();
  const n = Number($("n-palabras").value) || 12;
  const aviso = $("aviso-palabra");
  aviso.classList.add("oculto");
  if (!palabra) return;
  try {
    const [similares, vector] = await Promise.all([
      api(`/palabras/${encodeURIComponent(palabra)}/similares?n=${n}`),
      api(`/palabras/${encodeURIComponent(palabra)}/vector`)]);
    const s = similares.similares.slice().reverse();
    Plotly.react("grafica-palabras", [{
      type: "bar", orientation: "h", x: s.map((d) => d.similitud), y: s.map((d) => d.palabra),
      marker: { color: "#9a9a9a" }, hovertemplate: "%{y}: %{x:.3f}<extra></extra>",
    }], {
      margin: { l: 130, r: 20, t: 30, b: 40 }, xaxis: { title: { text: "similitud coseno" }, range: [0, 1], gridcolor: "#f2f2f2" },
      title: { text: `Palabras más similares a «${similares.palabra_vocabulario}»`, font: { ...TEXTO_GRAFICA, size: 12, color: "#333" }, x: 0.02 },
      font: TEXTO_GRAFICA,
    }, { responsive: true, displaylogo: false });
    Plotly.react("grafica-vector", [{
      type: "heatmap", z: [vector.vector], colorscale: [[0, "#6f8aa6"], [0.5, "#f6f6f6"], [1, "#b98378"]], zmid: 0, showscale: false,
      hovertemplate: "dimensión %{x}: %{z:.4f}<extra></extra>",
    }], { margin: { l: 10, r: 10, t: 24, b: 30 }, yaxis: { visible: false },
          title: { text: `${vector.dimension} dimensiones · aparece ${vector.frecuencia} veces en el corpus`, font: { ...TEXTO_GRAFICA, size: 11 }, x: 0.02 }, font: TEXTO_GRAFICA },
    { responsive: true, displaylogo: false });
    $("vector-texto").textContent = "[" + vector.vector.map((v) => v.toFixed(4)).join(", ") + "]";
    $("grafica-palabras").dataset.listo = "1";
  } catch (error) {
    const sug = error.detalle?.sugerencias?.length ? `<br>Sugerencias: ${error.detalle.sugerencias.map(esc).join(", ")}` : "";
    mostrarAviso(aviso, esc(error.message) + sug, true);
  }
}
$("btn-palabra").addEventListener("click", conCarga($("btn-palabra"), consultarPalabra));
$("palabra").addEventListener("keydown", (e) => { if (e.key === "Enter") consultarPalabra(); });

$("btn-sim-palabras").addEventListener("click", async () => {
  try {
    const r = await api(`/palabras/similitud?palabra1=${encodeURIComponent($("palabra-a").value)}&palabra2=${encodeURIComponent($("palabra-b").value)}`);
    $("sim-palabras").textContent = r.similitud.toFixed(3);
  } catch (error) {
    $("sim-palabras").textContent = error.message;
  }
});

iniciar();
