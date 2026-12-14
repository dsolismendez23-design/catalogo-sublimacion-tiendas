// Catálogo Sublimación Tiendas — visor del catálogo de Google Drive y pedidos de cada tienda en PDF/Excel por WhatsApp
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// En Windows las miniaturas pasan por la caché local (miniatura://); en el celular se piden directo a Google
const mini = (id, sz = 400) => window.api.miniatura(id, sz);
const WEB = !!window.api.esMovil;
const angosta = () => matchMedia('(max-width: 760px)').matches;
if (WEB) document.body.classList.add('modo-web');

// Carpetas del Drive que no son diseños para pedir
const TEMAS_OCULTOS = ['MOCKUPS'];
const POR_PAGINA = 120;
const CLAVE_BORRADOR = 'tiendas_pedidoEnCurso'; // prefijo: comparte dirección web con el catálogo original

let disenos = [];          // [{ id, codigo, nombre, archivo, ruta: [], _txt }]
let filtroRuta = [];       // tema seleccionado en el árbol
let resultado = [];
let mostrados = 0;
let envio = { clientes: [{ cliente: '', telefono: '', notas: '', items: [] }], actual: 0 }; // pedido en curso, con uno o varios clientes
let visorIdx = -1;

// ---------- Utilidades de diálogo (no se usan alert/confirm nativos) ----------
function toast(txt) {
  const t = $('#toast');
  t.textContent = txt;
  t.classList.add('ver');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('ver'), 2200);
}
function preguntar(texto, { soloAviso = false, si = 'Aceptar' } = {}) {
  return new Promise((resolve) => {
    $('#avisoTexto').textContent = texto;
    $('#avisoSi').textContent = si;
    $('#avisoNo').classList.toggle('oculto', soloAviso);
    $('#aviso').classList.remove('oculto');
    $('#avisoSi').focus();
    const fin = (v) => { $('#aviso').classList.add('oculto'); $('#avisoSi').onclick = $('#avisoNo').onclick = null; resolve(v); };
    $('#avisoSi').onclick = () => fin(true);
    $('#avisoNo').onclick = () => fin(false);
  });
}
const aviso = (texto) => preguntar(texto, { soloAviso: true });

// ---------- Catálogo ----------
function cargarCatalogo(cat) {
  disenos = (cat?.disenos || [])
    .filter((d) => !TEMAS_OCULTOS.includes(d.ruta[0]))
    .map((d) => ({ ...d, _txt: norm(`${d.codigo} ${d.nombre} ${d.ruta.join(' ')} ${d.archivo || ''}`) }));
  pintarArbol();
  buscar();
  if (cat?.fecha) {
    const f = new Date(cat.fecha);
    $('#estadoCatalogo').textContent = `${disenos.length.toLocaleString('es-CR')} diseños · ${WEB ? 'catálogo del' : 'actualizado'} ${f.toLocaleDateString('es-CR')}${WEB ? '' : ' ' + f.toLocaleTimeString('es-CR', { hour: '2-digit', minute: '2-digit' })}`;
  }
}

// Ícono ⟳ del encabezado: gira mientras se actualiza
function sincronizando(si) {
  $('#btnSync').disabled = si;
  $('#btnSync').classList.toggle('girando', si);
}

async function actualizar(silencioso) {
  const btn = $('#btnActualizar');
  btn.disabled = true;
  btn.textContent = 'Actualizando…';
  sincronizando(true);
  $('#progreso').classList.remove('oculto');
  const r = await window.api.actualizarCatalogo();
  btn.disabled = false;
  btn.textContent = '⟳ Actualizar catálogo';
  sincronizando(false);
  $('#progreso').classList.add('oculto');
  if (r.ok) {
    cargarCatalogo(r.catalogo);
    if (!silencioso) toast(`Catálogo actualizado: ${disenos.length.toLocaleString('es-CR')} diseños`);
    if (r.catalogo.errores?.length) toast(`Atención: ${r.catalogo.errores.length} carpeta(s) no se pudieron leer`);
  } else if (!disenos.length) {
    $('#vacio').classList.remove('oculto');
    $('#vacio').textContent = 'No se pudo leer el catálogo de Google Drive. Revise la conexión a internet y presione "Actualizar catálogo".';
  } else if (!silencioso) {
    aviso('No se pudo actualizar desde Google Drive (¿sin internet?). Se sigue mostrando el catálogo guardado.');
  }
}

// Celular / enlace publicado: el navegador no puede leer el Drive (Google lo bloquea sin una clave), así que se
// busca la última versión que GitHub armó desde el Drive (version.json, lo escribe movil.js) y, si es más nueva, se carga.
const fechaEmbebida = () => window.CATALOGO_EMBEBIDO?.fecha || '';
async function versionPublicada() {
  const r = await fetch(`version.json?nc=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
// modo: false = el usuario tocó ⟳ · true = al abrir o volver a la app (recarga sola) · 'aviso' = mientras se usa (solo marca ⟳)
async function buscarVersionNueva(silencioso) {
  if (!window.CATALOGO_PUBLICADO) {
    if (!silencioso) aviso('Este es el archivo para celular: no se actualiza solo. Para ver diseños nuevos, genere un archivo nuevo en la app de la computadora (Configuración → Generar archivo para celular).');
    return;
  }
  if (!silencioso) sincronizando(true);
  try {
    const v = await versionPublicada();
    const appNueva = !!(v.app && window.APP_VERSION && v.app !== window.APP_VERSION);
    // Hay algo nuevo si cambió la app o los diseños (firma); la fecha sola cambia en cada publicación aunque no haya cambios
    const catNuevo = v.firma && window.CATALOGO_FIRMA ? v.firma !== window.CATALOGO_FIRMA : (v.fecha && v.fecha > fechaEmbebida());
    const nueva = !!catNuevo || appNueva;
    $('#btnSync .punto').classList.toggle('oculto', !nueva);
    if (silencioso) {
      // Al abrir: si hay una versión más nueva se carga sola (una vez por sesión, para no quedar en un ciclo)
      const marca = `${v.app}|${v.firma || v.fecha}`;
      let ya = '';
      try { ya = sessionStorage.getItem('tiendas_recargado') || ''; } catch { /* sin almacenamiento */ }
      if (nueva && ya !== marca && silencioso !== 'aviso') {
        try { sessionStorage.setItem('tiendas_recargado', marca); } catch { /* sin almacenamiento */ }
        location.replace(`${location.pathname}?v=${Date.now()}`);
      } else if (nueva && silencioso === 'aviso') toast('Hay diseños o cambios nuevos: toque ⟳ para cargarlos');
      return;
    }
    if (nueva) {
      toast('Cargando el catálogo nuevo…');
      // Se agrega ?v= para que el navegador no use la copia guardada; el pedido en curso queda guardado
      location.replace(`${location.pathname}?v=${Date.now()}`);
      return;
    }
    const f = new Date(fechaEmbebida());
    aviso(`Ya tiene el catálogo más reciente: ${disenos.length.toLocaleString('es-CR')} diseños, revisado en el Drive el ${f.toLocaleDateString('es-CR')} a las ${f.toLocaleTimeString('es-CR', { hour: '2-digit', minute: '2-digit' })}\n\nLos cambios del Drive se publican solos varias veces al día. Si acaba de subir diseños, pueden tardar alrededor de media hora en aparecer aquí; en la app de Windows se ven de inmediato.`);
  } catch {
    if (!silencioso) aviso('No se pudo revisar si hay catálogo nuevo (¿sin internet?). Se sigue mostrando el catálogo guardado.');
  } finally {
    if (!silencioso) sincronizando(false);
  }
}
$('#btnSync').onclick = () => (WEB ? buscarVersionNueva(false) : actualizar(false));

window.api.alProgreso((p) => {
  const total = p.carpetas + p.pendientes;
  $('#progreso i').style.width = `${Math.round((p.carpetas / Math.max(total, 1)) * 100)}%`;
  $('#progreso span').textContent = `Leyendo Google Drive… ${p.carpetas} carpetas, ${p.disenos.toLocaleString('es-CR')} diseños`;
});

// ---------- Árbol de temas ----------
function construirArbol() {
  const raiz = { hijos: new Map(), total: 0, propios: 0 };
  for (const d of disenos) {
    let n = raiz;
    n.total++;
    for (const parte of d.ruta) {
      if (!n.hijos.has(parte)) n.hijos.set(parte, { hijos: new Map(), total: 0, propios: 0 });
      n = n.hijos.get(parte);
      n.total++;
    }
    n.propios++;
  }
  return raiz;
}

const abiertos = new Set();
let arbolRaiz = null;
const ordenNombre = (a, b) => a[0].localeCompare(b[0], 'es', { numeric: true });
function nodoDe(ruta) {
  let n = arbolRaiz;
  for (const p of ruta) { n = n?.hijos.get(p); if (!n) return null; }
  return n;
}
function pintarArbol() {
  const raiz = arbolRaiz = construirArbol();
  const pinta = (nodo, ruta) => [...nodo.hijos.entries()]
    .sort(ordenNombre)
    .map(([nombre, hijo]) => {
      const r = [...ruta, nombre];
      const clave = r.join('\u0001');
      const tieneHijos = hijo.hijos.size > 0;
      const abierto = abiertos.has(clave);
      const sel = clave === filtroRuta.join('\u0001');
      return `<div class="nodo${sel ? ' sel' : ''}" data-ruta="${esc(clave)}">
          <span class="flecha" data-flecha>${tieneHijos ? (abierto ? '▾' : '▸') : ''}</span>
          <span class="nom" title="${esc(nombre)}">${esc(nombre)}</span><span class="cnt">${hijo.total}</span>
        </div>${tieneHijos && abierto ? `<div class="hijos">${pinta(hijo, r)}</div>` : ''}`;
    }).join('');
  $('#arbol').innerHTML = `<div class="nodo${filtroRuta.length ? '' : ' sel'}" data-ruta="">
      <span class="flecha"></span><span class="nom">Todos los temas</span><span class="cnt">${raiz.total}</span></div>${pinta(raiz, [])}`;
}

$('#arbol').addEventListener('click', (e) => {
  const nodo = e.target.closest('.nodo');
  if (!nodo) return;
  const clave = nodo.dataset.ruta;
  const ruta = clave ? clave.split('\u0001') : [];
  if (e.target.closest('[data-flecha]') && clave) {
    abiertos.has(clave) ? abiertos.delete(clave) : abiertos.add(clave);
  } else {
    filtroRuta = ruta;
    if (clave) abiertos.add(clave);
    buscar();
    if (angosta()) cerrarPaneles();
  }
  pintarArbol();
});

// Celular: los temas y el pedido se abren como paneles encima del catálogo
function cerrarPaneles() { document.body.classList.remove('ver-temas', 'ver-pedido'); }
$('#btnTemas').onclick = () => document.body.classList.add('ver-temas');
$('#btnVerPedido').onclick = () => document.body.classList.add('ver-pedido');
document.querySelectorAll('[data-cerrar-panel]').forEach((b) => b.addEventListener('click', cerrarPaneles));

function elegirTema(ruta) {
  filtroRuta = ruta;
  for (let i = 1; i <= ruta.length; i++) abiertos.add(ruta.slice(0, i).join('\u0001'));
  pintarArbol();
  buscar();
}

// ---------- Búsqueda ----------
function buscar() {
  const q = $('#buscar').value.trim();
  let lista = disenos;
  if (filtroRuta.length) lista = lista.filter((d) => filtroRuta.every((p, i) => d.ruta[i] === p));
  // Sin texto buscado, un tema con categorías muestra las categorías arriba y debajo solo sus diseños propios
  const nodo = q || !arbolRaiz ? null : nodoDe(filtroRuta);
  const subcats = nodo ? [...nodo.hijos.entries()].sort(ordenNombre) : [];
  if (subcats.length) lista = lista.filter((d) => d.ruta.length === filtroRuta.length);
  pintarCategorias(subcats);

  if (q) {
    const codigos = q.split(/[\s,;]+/).filter(Boolean);
    if (codigos.every((c) => /^\d+$/.test(c))) {
      // Búsqueda por código: varios códigos = coincidencia exacta; uno solo = exactos primero y luego los que empiezan igual
      if (codigos.length > 1) {
        const set = new Set(codigos.map((c) => c.replace(/^0+(?=\d)/, '')));
        lista = lista.filter((d) => set.has(d.codigo.replace(/^0+(?=\d)/, '')));
      } else {
        const c = codigos[0].replace(/^0+(?=\d)/, '');
        const cod = (d) => d.codigo.replace(/^0+(?=\d)/, '');
        lista = [...lista.filter((d) => cod(d) === c), ...lista.filter((d) => cod(d) !== c && cod(d).startsWith(c))];
      }
    } else {
      const palabras = norm(q).split(/\s+/).filter(Boolean);
      lista = lista.filter((d) => palabras.every((p) => d._txt.includes(p)));
    }
  }
  resultado = lista;
  mostrados = 0;
  $('#grilla').innerHTML = '';
  $('.resultados').scrollTop = 0;
  pintarMigas(q);
  $('#vacio').classList.toggle('oculto', resultado.length > 0 || subcats.length > 0 || !disenos.length);
  $('#vacio').innerHTML = q
    ? `No hay diseños que coincidan con "${esc(q)}"${filtroRuta.length ? ' en este tema.<br><br><button class="sec" data-todos>Buscar en todos los temas</button>' : '.'}`
    : 'Este tema no tiene diseños.';
  masResultados();
}
$('#vacio').addEventListener('click', (e) => { if (e.target.closest('[data-todos]')) elegirTema([]); });

function pintarMigas(q) {
  const partes = ['Todos', ...filtroRuta];
  $('#migas').innerHTML = partes.map((p, i) => `<span data-nivel="${i}">${esc(p)}</span>`).join('<i>›</i>');
  const nCat = $('#categorias').children.length;
  const txtCat = `${nCat} categoría${nCat === 1 ? '' : 's'}`;
  const txtDis = `${resultado.length.toLocaleString('es-CR')} diseño${resultado.length === 1 ? '' : 's'}${q ? ' encontrados' : ''}`;
  $('#conteo').textContent = nCat ? (resultado.length ? `${txtCat} · ${txtDis}` : txtCat) : txtDis;
}

// Cuadros de categorías (subcarpetas del tema elegido)
function pintarCategorias(subcats) {
  $('#categorias').classList.toggle('oculto', !subcats.length);
  // Solo el nombre de la categoría o tema (sin imagen ni cantidades)
  $('#categorias').innerHTML = subcats.map(([nombre]) => `<button class="categoria" data-cat="${esc(nombre)}">${esc(nombre)}</button>`).join('');
}
$('#categorias').addEventListener('click', (e) => {
  const c = e.target.closest('[data-cat]');
  if (c) elegirTema([...filtroRuta, c.dataset.cat]);
});
$('#migas').addEventListener('click', (e) => {
  const s = e.target.closest('[data-nivel]');
  if (s) elegirTema(filtroRuta.slice(0, +s.dataset.nivel));
});

// "En el pedido" se refiere al cliente que se está armando
const enPedido = (id) => cli().items.some((i) => i.id === id);

function htmlTarjeta(d, idx) {
  const dentro = enPedido(d.id);
  return `<div class="tarjeta${dentro ? ' en-pedido' : ''}" data-idx="${idx}" data-id="${d.id}">
    <div class="img" data-ver><img loading="lazy" src="${mini(d.id)}" alt="${esc(d.codigo)}"></div>
    <div class="info">
      <div class="cod">${esc(d.codigo)}</div>
      ${d.nombre ? `<div class="nom">${esc(d.nombre)}</div>` : ''}
      <div class="ruta" title="${esc(d.ruta.join(' › '))}">${esc(d.ruta.join(' › '))}</div>
      <button class="sec" data-agregar>${dentro ? '✓ En el pedido' : '+ Agregar'}</button>
    </div></div>`;
}

function masResultados() {
  if (mostrados >= resultado.length) return;
  const trozo = resultado.slice(mostrados, mostrados + POR_PAGINA);
  $('#grilla').insertAdjacentHTML('beforeend', trozo.map((d, i) => htmlTarjeta(d, mostrados + i)).join(''));
  mostrados += trozo.length;
}
new IntersectionObserver((ent) => { if (ent[0].isIntersecting) masResultados(); }, { root: $('.resultados'), rootMargin: '600px' })
  .observe($('#centinela'));

$('#grilla').addEventListener('error', (e) => {
  if (e.target.tagName === 'IMG') { e.target.parentElement.classList.add('error'); e.target.remove(); }
}, true);

$('#grilla').addEventListener('click', (e) => {
  const t = e.target.closest('.tarjeta');
  if (!t) return;
  const d = resultado[+t.dataset.idx];
  if (e.target.closest('[data-agregar]')) alternar(d);
  else if (e.target.closest('[data-ver]')) abrirVisor(+t.dataset.idx);
});

let tBuscar;
$('#buscar').addEventListener('input', () => { clearTimeout(tBuscar); tBuscar = setTimeout(buscar, 180); });
$('#buscar').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { clearTimeout(tBuscar); buscar(); }
  if (e.key === 'Escape') { $('#buscar').value = ''; buscar(); }
});

// ---------- Visor ----------
function abrirVisor(idx) {
  visorIdx = idx;
  const d = resultado[idx];
  if (!d) return;
  $('#visorImg').src = mini(d.id, 400);
  const grande = new Image();
  grande.onload = () => { if (resultado[visorIdx] === d) $('#visorImg').src = grande.src; };
  grande.src = mini(d.id, 1200);
  $('#visorCodigo').textContent = `Código ${d.codigo}${d.nombre ? ' · ' + d.nombre : ''}`;
  $('#visorRuta').textContent = d.ruta.join(' › ');
  $('#visorAgregar').textContent = enPedido(d.id) ? '✓ En el pedido (quitar)' : 'Agregar al pedido';
  $('#visorAnt').disabled = idx <= 0;
  $('#visorSig').disabled = idx >= resultado.length - 1;
  $('#visor').classList.remove('oculto');
}
$('#visorAnt').onclick = () => abrirVisor(visorIdx - 1);
$('#visorSig').onclick = () => abrirVisor(visorIdx + 1);
$('#visorAgregar').onclick = () => { alternar(resultado[visorIdx]); abrirVisor(visorIdx); };
document.addEventListener('keydown', (e) => {
  if ($('#visor').classList.contains('oculto')) return;
  if (e.key === 'Escape') $('#visor').classList.add('oculto');
  if (e.key === 'ArrowLeft' && visorIdx > 0) abrirVisor(visorIdx - 1);
  if (e.key === 'ArrowRight' && visorIdx < resultado.length - 1) abrirVisor(visorIdx + 1);
});

document.querySelectorAll('.modal').forEach((m) => m.addEventListener('click', (e) => {
  if (e.target === m && m.id !== 'espera' && m.id !== 'aviso') m.classList.add('oculto');
  if (e.target.closest('[data-cerrar]')) m.classList.add('oculto');
}));

// ---------- Pedido (uno o varios clientes) ----------
const clienteVacio = () => ({ cliente: '', telefono: '', notas: '', items: [] });
const cli = () => envio.clientes[envio.actual];
const unid = (items) => window.Documentos.unidades(items);
const cant = (n) => window.Documentos.cant(n);
// Lee una cantidad escrita como 1.25 o 1,25; devuelve null si no es un número mayor que 0
function leerCantidad(v) {
  const n = window.Documentos.red2(String(v ?? '').trim().replace(',', '.'));
  return /^\d*[.,]?\d+$/.test(String(v ?? '').trim()) && n > 0 ? n : null;
}
const vacio = (c) => !c.cliente.trim() && !c.items.length && !c.telefono.trim() && !c.notas.trim();

function guardarBorrador() {
  try { localStorage.setItem(CLAVE_BORRADOR, JSON.stringify(envio)); } catch { /* sin almacenamiento */ }
}

function alternar(d) {
  const c = cli();
  const i = c.items.findIndex((x) => x.id === d.id);
  if (i >= 0) c.items.splice(i, 1);
  else c.items.push({ id: d.id, codigo: d.codigo, nombre: d.nombre, ruta: d.ruta, cantidad: 1 });
  if (i < 0) toast(`Código ${d.codigo} agregado${c.cliente.trim() ? ` a ${c.cliente.trim()}` : ' al pedido'}`);
  refrescarTarjeta(d.id);
  pintarPedido();
}

function refrescarTarjeta(id) {
  document.querySelectorAll(`.tarjeta[data-id="${CSS.escape(id)}"]`).forEach((t) => {
    const dentro = enPedido(id);
    t.classList.toggle('en-pedido', dentro);
    t.querySelector('[data-agregar]').textContent = dentro ? '✓ En el pedido' : '+ Agregar';
  });
}
// Al cambiar de cliente cambian las marcas "En el pedido" de todas las tarjetas visibles
const refrescarTarjetas = () => document.querySelectorAll('.tarjeta').forEach((t) => refrescarTarjeta(t.dataset.id));

function pintarClientes() {
  const varios = envio.clientes.length > 1;
  $('#clientesTabs').innerHTML = !varios ? '' : envio.clientes.map((c, k) => `
    <span class="cli-tab${k === envio.actual ? ' activo' : ''}" data-k="${k}" role="button" title="${esc(c.cliente || 'Sin nombre')}">
      <span class="t">${k + 1}. ${esc(c.cliente.trim() || 'Sin nombre')}</span><span class="n">(${c.items.length})</span>
      <button class="x" data-quitar-cli title="Quitar este cliente">×</button>
    </span>`).join('');
  const total = envio.clientes.reduce((s, c) => s + c.items.length, 0);
  $('#pedResumen').textContent = varios
    ? `Pedido con ${envio.clientes.length} clientes · ${total} diseños · ${cant(envio.clientes.reduce((s, c) => s + unid(c.items), 0))} unid.` : '';
  $('#btnVerPedido').textContent = varios ? `Pedido (${envio.clientes.length} cl. · ${total})` : `Pedido (${total})`;
}

function pintarPedido() {
  const c = cli();
  $('#pedLista').innerHTML = c.items.map((it, n) => `
    <li class="ped-item" data-n="${n}">
      <img src="${mini(it.id, 200)}" alt="">
      <div class="d"><b>${esc(it.codigo)}</b><small title="${esc(it.ruta.join(' › '))}">${esc(it.ruta.join(' › '))}</small></div>
      <div class="cant"><button data-menos>−</button><input data-cant type="text" inputmode="decimal" value="${cant(it.cantidad)}" title="Puede usar decimales, ej. 1.25"><button data-mas>+</button></div>
      <button class="quitar" data-quitar title="Quitar">×</button>
    </li>`).join('');
  $('#pedConteo').textContent = c.items.length
    ? `${c.items.length} diseño${c.items.length === 1 ? '' : 's'} · ${cant(unid(c.items))} unid.` : 'Sin diseños';
  pintarClientes();
  guardarBorrador();
}

// Pasa a otro cliente del pedido (el panel muestra sus datos y sus diseños)
function elegirCliente(k) {
  envio.actual = k;
  const c = cli();
  $('#pedCliente').value = c.cliente;
  $('#pedTelefono').value = c.telefono;
  $('#pedNotas').value = c.notas;
  pintarPedido();
  refrescarTarjetas();
}

$('#clientesTabs').addEventListener('click', async (e) => {
  const tab = e.target.closest('.cli-tab');
  if (!tab) return;
  const k = +tab.dataset.k;
  if (e.target.closest('[data-quitar-cli]')) {
    const c = envio.clientes[k];
    if (!vacio(c) && !(await preguntar(`¿Quitar a "${c.cliente.trim() || 'Sin nombre'}" y sus ${c.items.length} diseños del pedido?`, { si: 'Quitar' }))) return;
    envio.clientes.splice(k, 1);
    elegirCliente(Math.min(envio.actual > k ? envio.actual - 1 : envio.actual, envio.clientes.length - 1));
    return;
  }
  elegirCliente(k);
});

$('#btnOtroCliente').onclick = async () => {
  const c = cli();
  if (!c.items.length) { await aviso(`Agregue al menos un diseño para ${c.cliente.trim() || 'este cliente'} antes de pasar al siguiente cliente.`); return; }
  envio.clientes.push(clienteVacio());
  elegirCliente(envio.clientes.length - 1);
  toast(`Cliente ${envio.clientes.length}: elija sus diseños (el nombre es opcional)`);
  $('#pedCliente').focus();
};

$('#pedLista').addEventListener('click', (e) => {
  const li = e.target.closest('.ped-item');
  if (!li) return;
  const c = cli();
  const it = c.items[+li.dataset.n];
  if (e.target.closest('[data-quitar]')) { c.items.splice(+li.dataset.n, 1); refrescarTarjeta(it.id); }
  else if (e.target.closest('[data-mas]')) it.cantidad = window.Documentos.red2(it.cantidad + 1);
  else if (e.target.closest('[data-menos]')) { if (it.cantidad - 1 > 0) it.cantidad = window.Documentos.red2(it.cantidad - 1); }
  else return;
  pintarPedido();
});
$('#pedLista').addEventListener('change', (e) => {
  if (!e.target.matches('[data-cant]')) return;
  const it = cli().items[+e.target.closest('.ped-item').dataset.n];
  const n = leerCantidad(e.target.value);
  if (n === null) toast('Cantidad no válida: use un número mayor que 0, por ejemplo 2 o 1.25');
  else it.cantidad = n;
  pintarPedido();
});
for (const [sel, campo] of [['#pedCliente', 'cliente'], ['#pedTelefono', 'telefono'], ['#pedNotas', 'notas']]) {
  $(sel).addEventListener('input', () => { cli()[campo] = $(sel).value; pintarClientes(); guardarBorrador(); });
}
$('#pedVaciar').onclick = async () => {
  const c = cli();
  if (!c.items.length) return;
  if (!(await preguntar(`¿Quitar todos los diseños${c.cliente.trim() ? ` de ${c.cliente.trim()}` : ''}?`, { si: 'Vaciar' }))) return;
  const ids = c.items.map((i) => i.id);
  c.items = [];
  ids.forEach(refrescarTarjeta);
  pintarPedido();
};

// ---------- Tienda que hace el pedido ----------
const TIENDAS = ['Cartago', 'Heredia', 'Guápiles', 'San Ramón', 'Desamparados', 'Tibás'];
const CLAVE_TIENDA = 'tiendas_tiendaPedido';
// El pedido guarda el nombre en mayúsculas (como los pedidos anteriores); la última tienda usada queda elegida
$('#pedTienda').insertAdjacentHTML('beforeend', TIENDAS.map((t) => `<option value="${esc(t.toLocaleUpperCase('es'))}">${esc(t)}</option>`).join(''));
try {
  const previa = localStorage.getItem(CLAVE_TIENDA) || '';
  if ([...$('#pedTienda').options].some((o) => o.value && o.value === previa)) $('#pedTienda').value = previa;
} catch { /* sin almacenamiento */ }
$('#pedTienda').addEventListener('change', () => {
  $('#pedTienda').classList.remove('falta');
  try { localStorage.setItem(CLAVE_TIENDA, $('#pedTienda').value); } catch { /* sin almacenamiento */ }
});

// ---------- Archivo del pedido: PDF o Excel ----------
const CLAVE_FORMATO = 'tiendas_formatoPedido';
const NOMBRE_FORMATO = { pdf: 'PDF', xlsx: 'Excel' };

// Pregunta el formato; devuelve 'pdf', 'xlsx' o null si se cancela
function elegirFormato(resumen) {
  return new Promise((resolve) => {
    let previo = 'pdf';
    try { previo = localStorage.getItem(CLAVE_FORMATO) || 'pdf'; } catch { /* sin almacenamiento */ }
    $('#formatoResumen').textContent = resumen;
    document.querySelectorAll('[data-formato]').forEach((b) => b.classList.toggle('sugerido', b.dataset.formato === previo));
    $('#formato').classList.remove('oculto');
    const fin = (f) => {
      $('#formato').classList.add('oculto');
      $('#formato').onclick = null;
      if (f) try { localStorage.setItem(CLAVE_FORMATO, f); } catch { /* sin almacenamiento */ }
      resolve(f);
    };
    $('#formato').onclick = (e) => {
      const b = e.target.closest('[data-formato]');
      if (b) fin(b.dataset.formato);
      else if (e.target.closest('[data-cancelar]') || e.target === $('#formato')) fin(null);
    };
  });
}

// Arma el archivo en esta pantalla y lo entrega a Windows o al celular (enviar=false: solo guardarlo y abrirlo)
async function generarArchivo(p, formato, enviar = true) {
  const cfg = await window.api.leerConfig();
  const archivo = await window.Documentos.generar(p, formato, mini, cfg.negocio || 'MODATEX Sublimado');
  return window.api.guardarDocumento({
    numero: p.numero, formato, nombre: archivo.name, bytes: await archivo.arrayBuffer(),
    // Excel: el mensaje lleva solo el nombre del archivo (sin el detalle del pedido); PDF lleva el resumen
    texto: formato === 'xlsx' ? archivo.name : window.Documentos.textoWhatsApp(p), enviar,
  });
}

function limpiarError(err) {
  return String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

let ultimo = null; // { pedido, formato } del diálogo "Pedido listo"
$('#btnHacerPedido').onclick = async () => {
  // Los clientes que quedaron vacíos no cuentan; los demás necesitan al menos un diseño (nombre y teléfono son opcionales)
  const clientes = envio.clientes.filter((c) => !vacio(c));
  if (!clientes.length) { await aviso('Agregue al menos un diseño al pedido.'); return; }
  for (const c of clientes) {
    const k = envio.clientes.indexOf(c);
    if (!c.items.length) { await aviso(`${c.cliente.trim() || `El cliente ${k + 1}`} no tiene diseños. Agréguele diseños o quítelo del pedido.`); elegirCliente(k); return; }
  }
  // Sin nombre: "Sin nombre" si es un solo cliente, o "Cliente 2", "Cliente 3"… para distinguirlos en el PDF y el control
  const nombreDe = (c, k) => c.cliente.trim() || (clientes.length === 1 ? 'Sin nombre' : `Cliente ${k + 1}`);
  const datos = clientes.map((c, k) => ({
    cliente: nombreDe(c, k), telefono: c.telefono.trim(), notas: c.notas.trim(),
    items: c.items.map((i) => ({ id: i.id, codigo: i.codigo, nombre: i.nombre || '', ruta: i.ruta, cantidad: leerCantidad(i.cantidad) ?? 1 })),
  }));
  const t = { d: datos.reduce((s, c) => s + c.items.length, 0), u: datos.reduce((s, c) => s + unid(c.items), 0) };
  const resumen = `${datos.length} cliente${datos.length === 1 ? '' : 's'} · ${t.d} diseños · ${cant(t.u)} unidades`;
  const tienda = $('#pedTienda').value;
  if (!tienda) {
    cerrarPaneles();
    mostrarVista('catalogo');
    $('#pedTienda').classList.add('falta');
    $('#pedTienda').scrollIntoView({ block: 'center' });
    await aviso('Seleccione la tienda que hace el pedido.');
    $('#pedTienda').focus();
    return;
  }
  const formato = await elegirFormato(`${tienda} · ${resumen}`);
  if (!formato) return;

  $('#esperaTexto').textContent = `Generando el ${NOMBRE_FORMATO[formato]} del pedido…`;
  $('#espera').classList.remove('oculto');
  try {
    const p = await window.api.registrarPedido({ tienda, clientes: datos });
    const r = await generarArchivo(p, formato);
    const ids = envio.clientes.flatMap((c) => c.items.map((i) => i.id));
    envio = { clientes: [clienteVacio()], actual: 0 };
    elegirCliente(0);
    ids.forEach(refrescarTarjeta);
    cerrarPaneles();
    mostrarListo(p, formato, r);
  } catch (err) {
    aviso('No se pudo hacer el pedido: ' + limpiarError(err));
  } finally {
    $('#espera').classList.add('oculto');
  }
};

function mostrarListo(p, formato, r) {
  ultimo = { pedido: p, formato };
  const nombre = NOMBRE_FORMATO[formato];
  $('#listoNum').textContent = '#' + String(p.numero).padStart(4, '0');
  $('#listoArchivo').textContent = r.archivo;
  $('#listoIco').className = `doc-ico ${formato}`;
  $('#listoIco').textContent = formato === 'xlsx' ? 'XLS' : 'PDF';
  $('#listoTienda').textContent = p.tienda ? `Tienda: ${p.tienda}` : '';
  $('#listoClientes').textContent = `Clientes: ${window.Documentos.nombresClientes(p)}`;
  if (WEB && window.api.puedeCompartir(p.numero, formato)) {
    $('#listoTexto').textContent = `El ${nombre} está listo. Presione "Enviar por WhatsApp", elija WhatsApp en el menú de compartir y luego el chat.`;
    $('#listoPasos').classList.add('oculto');
    $('#listoCompartir').textContent = 'Enviar por WhatsApp';
  } else if (WEB) {
    // Chrome en Android no deja compartir archivos Excel (solo PDF, imágenes, audio, video y texto):
    // se descarga el archivo y se abre WhatsApp para adjuntarlo desde Descargas
    $('#listoTexto').textContent = `Este celular no deja pasar el ${nombre} directo a WhatsApp, pero se envía en dos toques:`;
    $('#listoPasos').innerHTML = `
      <li>Presione <b>Descargar y abrir WhatsApp</b>: el archivo queda en <b>Descargas</b> y se abre WhatsApp con el resumen.</li>
      <li>Elija el chat. Toque el clip <b>📎</b> → <b>Documento</b> y escoja <b>${esc(r.archivo)}</b> (sale de primero en Recientes).</li>
      <li>Presione <b>Enviar</b>.</li>`;
    $('#listoPasos').classList.remove('oculto');
    $('#listoCompartir').textContent = 'Descargar y abrir WhatsApp';
  } else if (r.via) {
    $('#listoTexto').textContent = (r.via === 'web'
      ? 'Se abrió WhatsApp Web en el navegador con el resumen del pedido. '
      : 'Se abrió WhatsApp con el resumen del pedido. ')
      + (r.copiado ? `El ${nombre} ya está copiado: solo péguelo en el chat.` : `Arrastre el ${nombre} de abajo al chat.`);
  }
  $('#listo').classList.remove('oculto');
}
if (!WEB) $('#listoPDF').draggable = true;
$('#listoPDF').addEventListener('dragstart', (e) => { e.preventDefault(); window.api.arrastrarArchivo(ultimo.pedido.numero, ultimo.formato); });
// Celular: compartir necesita un toque directo, por eso se hace con este botón y no automáticamente
$('#listoCompartir').onclick = async () => {
  const r = await window.api.compartir(ultimo.pedido.numero, ultimo.formato);
  if (r.via === 'compartido') { $('#listo').classList.add('oculto'); toast('Pedido compartido'); }
  if (r.via === 'pendiente') toast('Toque "Enviar por WhatsApp" otra vez');
  if (r.via === 'descargado') toast('Archivo en Descargas: adjúntelo en WhatsApp con 📎 → Documento');
};
$('#listoDescargar').onclick = () => window.api.descargarArchivo(ultimo.pedido.numero, ultimo.formato);
$('#listoAbrir').onclick = () => window.api.abrirArchivo(ultimo.pedido.numero, ultimo.formato);
$('#listoCopiar').onclick = async () => toast((await window.api.copiarArchivo(ultimo.pedido.numero, ultimo.formato)) ? 'Archivo copiado: péguelo con Ctrl + V' : 'No se pudo copiar el archivo');
$('#listoWhats').onclick = () => window.api.reenviar(ultimo.pedido.numero, ultimo.formato);

// ---------- Pedidos hechos ----------
let pedidosHechos = [];
async function pintarPedidos() {
  pedidosHechos = (await window.api.leerPedidos()).map(window.Documentos.normalizar);
  const q = norm($('#buscarPedido').value.trim());
  const lista = pedidosHechos.filter((p) => !q
    || norm(p.tienda).includes(q)
    || p.clientes.some((c) => norm(c.cliente).includes(q) || c.items.some((i) => norm(i.codigo) === q))
    || String(p.numero) === q.replace(/^0+/, ''));
  $('#tablaPedidos').innerHTML = lista.map((p) => {
    const t = window.Documentos.totales(p);
    const codigos = p.clientes.flatMap((c) => c.items.map((i) => i.codigo));
    return `
    <tr data-num="${p.numero}">
      <td><b>${String(p.numero).padStart(4, '0')}</b></td>
      <td>${new Date(p.fecha).toLocaleString('es-CR', { dateStyle: 'short', timeStyle: 'short' })}</td>
      <td>${p.tienda ? `<span class="tag-tienda">${esc(p.tienda)}</span>` : '—'}</td>
      <td>${p.clientes.map((c) => `${esc(c.cliente)}${c.telefono ? ` <small>${esc(c.telefono)}</small>` : ''}`).join('<br>')}</td>
      <td title="${esc(codigos.join(', '))}">${t.disenos}: ${esc(codigos.slice(0, 6).join(', '))}${codigos.length > 6 ? '…' : ''}</td>
      <td>${cant(t.unidades)}</td>
      <td class="acc">
        <button class="sec" data-acc="abrir">Abrir</button>
        <button class="sec solo-escritorio" data-acc="carpeta">Carpeta</button>
        <button class="pri" data-acc="enviar">Enviar por WhatsApp</button>
      </td>
    </tr>`;
  }).join('');
  $('#sinPedidos').classList.toggle('oculto', lista.length > 0);
}
$('#buscarPedido').addEventListener('input', pintarPedidos);
$('#tablaPedidos').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-acc]');
  if (!b) return;
  const p = pedidosHechos.find((x) => x.numero === +b.closest('tr').dataset.num);
  if (b.dataset.acc === 'carpeta') { window.api.mostrarCarpeta(p.numero); return; }
  // Abrir y Enviar vuelven a armar el archivo en el formato que se elija
  const t = window.Documentos.totales(p);
  const formato = await elegirFormato(`Pedido ${String(p.numero).padStart(4, '0')}${p.tienda ? ' · ' + p.tienda : ''} · ${t.clientes} cliente${t.clientes === 1 ? '' : 's'} · ${t.disenos} diseños`);
  if (!formato) return;
  const enviar = b.dataset.acc === 'enviar';
  $('#esperaTexto').textContent = `Generando el ${NOMBRE_FORMATO[formato]}…`;
  $('#espera').classList.remove('oculto');
  try {
    // En el celular el envío lo hace el botón del diálogo (exige un toque reciente)
    const r = await generarArchivo(p, formato, enviar && !WEB);
    if (enviar || WEB) mostrarListo(p, formato, r);
  } catch (err) {
    aviso('No se pudo generar el archivo: ' + limpiarError(err));
  } finally {
    $('#espera').classList.add('oculto');
  }
});

// ---------- Control de pedidos ----------
// Cada cliente de un pedido se controla por separado: se marca lo recibido y se cierra solo, Completado o Pendiente.
// p.control = { clientes: { "<n.º de cliente>": { recibidos: { "<n.º de ítem>": fecha }, estado: 'pendiente' | 'completado', cerrado: fecha } } }
// Sin estado = ese cliente todavía no se ha cerrado. Las marcas se guardan al tocarlas.
const ESTADOS = { abierto: 'Sin cerrar', pendiente: 'Pendiente', completado: 'Completado' };
const fechaCorta = (f) => new Date(f).toLocaleString('es-CR', { dateStyle: 'short', timeStyle: 'short' });
const num4 = (n) => String(n).padStart(4, '0');

// Control de un cliente. Convierte el formato anterior (todo el pedido junto: recibidos "cliente-ítem")
function controlCliente(p, k) {
  const ctl = p.control;
  if (!ctl) return { recibidos: {} };
  if (ctl.clientes) return { recibidos: {}, ...(ctl.clientes[k] || {}) };
  const recibidos = {};
  for (const [clave, f] of Object.entries(ctl.recibidos || {})) {
    const [kk, n] = clave.split('-');
    if (+kk === k) recibidos[n] = f;
  }
  const c = { recibidos };
  if (ctl.estado) {
    c.estado = p.clientes[k].items.every((_, n) => recibidos[n]) ? 'completado' : 'pendiente';
    c.cerrado = ctl.cerrado;
  }
  return c;
}

function avance(p, k) {
  const rec = controlCliente(p, k).recibidos;
  const items = p.clientes[k].items;
  const listos = items.filter((_, n) => rec[n]).length;
  return { total: items.length, listos, completo: items.length > 0 && listos === items.length };
}
const estadoDe = (p, k) => controlCliente(p, k).estado || 'abierto';

let pedidosControl = [];
let filtroEstado = '';
async function pintarControl() {
  pedidosControl = (await window.api.leerPedidos()).map(window.Documentos.normalizar);
  const q = norm($('#buscarControl').value.trim());
  // Una fila por cliente de cada pedido
  const filas = pedidosControl.flatMap((p) => p.clientes.map((c, k) => ({ p, c, k })))
    .filter(({ p, c }) => !q
      || norm(p.tienda).includes(q)
      || norm(c.cliente).includes(q)
      || c.items.some((i) => norm(i.codigo) === q)
      || String(p.numero) === q.replace(/^0+/, ''));
  document.querySelectorAll('#filtrosControl [data-estado]').forEach((b) => {
    const e = b.dataset.estado;
    b.classList.toggle('activo', e === filtroEstado);
    b.querySelector('span').textContent = `(${filas.filter(({ p, k }) => !e || estadoDe(p, k) === e).length})`;
  });
  const lista = filas.filter(({ p, k }) => !filtroEstado || estadoDe(p, k) === filtroEstado);
  $('#tablaControl').innerHTML = lista.map(({ p, c, k }) => {
    const a = avance(p, k);
    const ctl = controlCliente(p, k);
    const est = estadoDe(p, k);
    return `
    <tr data-num="${p.numero}" data-k="${k}">
      <td><b>${num4(p.numero)}</b>${p.clientes.length > 1 ? `<br><small class="suave">cliente ${k + 1} de ${p.clientes.length}</small>` : ''}</td>
      <td>${fechaCorta(p.fecha)}</td>
      <td>${p.tienda ? `<span class="tag-tienda">${esc(p.tienda)}</span>` : '—'}</td>
      <td><b>${esc(c.cliente)}</b>${c.telefono ? `<br><small class="suave">${esc(c.telefono)}</small>` : ''}</td>
      <td><span class="mini-barra"><i style="width:${a.total ? Math.round((a.listos / a.total) * 100) : 0}%"></i></span>${a.listos} de ${a.total}</td>
      <td><span class="estado ${est}">${ESTADOS[est]}</span>${ctl.cerrado ? `<br><small class="suave">${fechaCorta(ctl.cerrado)}</small>` : ''}</td>
      <td class="acc"><button class="pri" data-revisar>Abrir</button></td>
    </tr>`;
  }).join('');
  $('#sinControl').classList.toggle('oculto', lista.length > 0);
  $('#sinControl').textContent = pedidosControl.length ? 'No hay clientes con ese filtro.' : 'Todavía no hay pedidos.';
}
$('#buscarControl').addEventListener('input', pintarControl);
$('#filtrosControl').addEventListener('click', (e) => {
  const b = e.target.closest('[data-estado]');
  if (b) { filtroEstado = b.dataset.estado; pintarControl(); }
});
$('#tablaControl').addEventListener('click', (e) => {
  if (!e.target.closest('[data-revisar]')) return;
  const tr = e.target.closest('tr');
  abrirRevision(+tr.dataset.num, +tr.dataset.k);
});

let revPedido = null;
let revK = 0;
function abrirRevision(numero, k) {
  revPedido = pedidosControl.find((p) => p.numero === numero);
  if (!revPedido || !revPedido.clientes[k]) return;
  revK = k;
  const p = revPedido;
  const c = p.clientes[k];
  const rec = controlCliente(p, k).recibidos;
  $('#revNum').textContent = '#' + num4(p.numero);
  $('#revTienda').textContent = p.tienda || '';
  $('#revTienda').classList.toggle('oculto', !p.tienda);
  $('#revFecha').textContent = `Hecho el ${new Date(p.fecha).toLocaleString('es-CR', { dateStyle: 'long', timeStyle: 'short' })}`;
  $('#revLista').innerHTML = `
    <div class="rev-cli">${esc(c.cliente)}${p.clientes.length > 1 ? ` · cliente ${k + 1} de ${p.clientes.length}` : ''}<small>${c.items.length} diseño${c.items.length === 1 ? '' : 's'} · ${cant(unid(c.items))} unid.${c.telefono ? ' · Tel. ' + esc(c.telefono) : ''}</small></div>
    ${c.items.map((it, n) => {
      const f = rec[n];
      return `<label class="rev-item${f ? ' ok' : ''}">
        <input type="checkbox" data-item="${n}"${f ? ' checked' : ''}>
        <img src="${mini(it.id, 200)}" alt="" loading="lazy">
        <div class="d"><b>Código ${esc(it.codigo)}${it.nombre ? ' · ' + esc(it.nombre) : ''}</b><small>${esc(it.ruta.join(' › '))}</small></div>
        <span class="c">× ${cant(it.cantidad)}</span>
        <span class="r">${f ? 'Recibido<br>' + fechaCorta(f) : ''}</span>
      </label>`;
    }).join('')}
    ${c.notas ? `<div class="rev-notas">Notas: ${esc(c.notas)}</div>` : ''}`;
  pintarRevision();
  $('#revision').classList.remove('oculto');
}

// Actualiza el avance, el estado y el texto del botón según lo marcado
function pintarRevision() {
  const a = avance(revPedido, revK);
  const est = estadoDe(revPedido, revK);
  const nombre = revPedido.clientes[revK].cliente;
  $('#revProgreso').textContent = `${a.listos} de ${a.total} ítems recibidos`;
  $('#revEstado').className = `estado ${est}`;
  $('#revEstado').textContent = ESTADOS[est];
  $('#revTodos').classList.toggle('oculto', a.completo);
  $('#revCerrar').textContent = a.completo ? '✔ Cerrar como Completado' : 'Cerrar como Pendiente';
  $('#revAviso').textContent = a.completo
    ? `Todos los ítems de ${nombre} están recibidos: al cerrar, queda Completado.`
    : `Faltan ${a.total - a.listos} ítem${a.total - a.listos === 1 ? '' : 's'} de ${nombre}: al cerrar, queda Pendiente. Puede abrirlo después para marcar lo que llegue.`;
}

// Guarda el control de este cliente; los demás clientes del pedido quedan como estaban
async function guardarCliente(cambio) {
  const p = revPedido;
  const clientes = {};
  p.clientes.forEach((_, k) => { clientes[k] = controlCliente(p, k); });
  clientes[revK] = cambio;
  try {
    const r = await window.api.guardarControl(p.numero, { clientes });
    p.control = r.control;
    return true;
  } catch (err) {
    aviso('No se pudo guardar: ' + limpiarError(err));
    return false;
  }
}
const copiaCliente = () => { const c = controlCliente(revPedido, revK); return { ...c, recibidos: { ...c.recibidos } }; };

$('#revLista').addEventListener('change', async (e) => {
  const chk = e.target.closest('[data-item]');
  if (!chk) return;
  const c = copiaCliente();
  if (chk.checked) c.recibidos[chk.dataset.item] = new Date().toISOString();
  else delete c.recibidos[chk.dataset.item];
  // Un cliente Completado al que se le quita una marca vuelve a quedar Pendiente
  if (c.estado === 'completado' && !chk.checked) c.estado = 'pendiente';
  if (!(await guardarCliente(c))) { chk.checked = !chk.checked; return; }
  const fila = chk.closest('.rev-item');
  fila.classList.toggle('ok', chk.checked);
  fila.querySelector('.r').innerHTML = chk.checked ? 'Recibido<br>' + fechaCorta(c.recibidos[chk.dataset.item]) : '';
  pintarRevision();
  pintarControl();
});

$('#revTodos').onclick = async () => {
  const c = copiaCliente();
  const ahora = new Date().toISOString();
  revPedido.clientes[revK].items.forEach((_, n) => { c.recibidos[n] ||= ahora; });
  if (await guardarCliente(c)) { abrirRevision(revPedido.numero, revK); pintarControl(); }
};

$('#revCerrar').onclick = async () => {
  const a = avance(revPedido, revK);
  const estado = a.completo ? 'completado' : 'pendiente';
  if (!(await guardarCliente({ ...copiaCliente(), estado, cerrado: new Date().toISOString() }))) return;
  $('#revision').classList.add('oculto');
  pintarControl();
  toast(`${revPedido.clientes[revK].cliente} (pedido ${num4(revPedido.numero)}) cerrado como ${ESTADOS[estado]}`);
};

// ---------- Configuración ----------
async function pintarConfig() {
  const c = await window.api.leerConfig();
  $('#cfgNegocio').value = c.negocio;
  $('#cfgWhatsapp').value = c.whatsapp;
}
$('#cfgGuardar').onclick = async () => {
  const antes = await window.api.leerConfig();
  try {
    const c = await window.api.guardarConfig({
      negocio: $('#cfgNegocio').value.trim(),
      whatsapp: $('#cfgWhatsapp').value.trim(),
      enlaceDrive: antes.enlaceDrive, // la carpeta del Drive no se muestra ni se cambia desde la app
    });
    toast('Configuración guardada');
  } catch {
    aviso('No se pudo guardar la configuración.');
  }
};
$('#cfgCarpetaPDF').onclick = () => window.api.mostrarCarpeta(0);
// Versión publicada en GitHub Pages (la actualiza todos los días .github/workflows/publicar.yml)
const ENLACE_WEB = 'https://dsolismendez23-design.github.io/catalogo-sublimacion-tiendas/';
$('#cfgEnlaceWeb').textContent = ENLACE_WEB;
$('#cfgCopiarEnlace').onclick = async () => {
  try { await navigator.clipboard.writeText(ENLACE_WEB); toast('Enlace copiado'); } catch { toast('No se pudo copiar'); }
};
$('#cfgAbrirEnlace').onclick = () => window.open(ENLACE_WEB, '_blank');
$('#cfgMovil').onclick = async () => {
  $('#esperaTexto').textContent = 'Generando el archivo para celular…';
  $('#espera').classList.remove('oculto');
  try {
    const r = await window.api.generarMovil();
    aviso(`Listo: se creó "${r.archivo}" con ${r.disenos.toLocaleString('es-CR')} diseños (se abrió la carpeta). Páselo al celular y ábralo con Chrome.`);
  } catch (err) {
    aviso('No se pudo generar el archivo: ' + String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  } finally {
    $('#espera').classList.add('oculto');
  }
};
if (WEB) {
  $('#cfgInfoMovil').textContent = window.CATALOGO_PUBLICADO
    ? 'El catálogo se actualiza solo una vez al día con los diseños nuevos del Google Drive. Para tenerlo como app: en iPhone, Safari → Compartir → Agregar a pantalla de inicio; en Android, Chrome → menú ⋮ → Agregar a pantalla principal. Los pedidos quedan guardados en este celular.'
    : 'Esta es la versión para celular: el catálogo viene dentro del archivo. Para ver diseños nuevos, genere un archivo nuevo desde la app de la computadora (Configuración → Generar archivo para celular). Los pedidos quedan guardados en este navegador.';
}

// ---------- Pestañas ----------
function mostrarVista(v) {
  document.querySelectorAll('.pestanas button').forEach((b) => b.classList.toggle('activa', b.dataset.vista === v));
  document.querySelectorAll('.vista').forEach((s) => s.classList.toggle('activa', s.id === `vista-${v}`));
  $('.buscador').style.visibility = v === 'catalogo' ? '' : 'hidden';
  if (v === 'pedidos') pintarPedidos();
  if (v === 'control') pintarControl();
  if (v === 'config') pintarConfig();
}
document.querySelectorAll('.pestanas button').forEach((b) => b.addEventListener('click', () => mostrarVista(b.dataset.vista)));
$('#btnActualizar').onclick = () => actualizar(false);

// ---------- Inicio ----------
(async function iniciar() {
  try {
    const b = JSON.parse(localStorage.getItem(CLAVE_BORRADOR) || 'null');
    if (b?.clientes?.length) envio = { clientes: b.clientes.map((c) => ({ ...clienteVacio(), ...c })), actual: Math.min(b.actual || 0, b.clientes.length - 1) };
    else if (b?.items) envio = { clientes: [{ ...clienteVacio(), ...b }], actual: 0 }; // borrador de la versión de un solo cliente
  } catch { /* borrador dañado: se ignora */ }
  elegirCliente(envio.actual);

  const cat = await window.api.leerCatalogo();
  if (cat) cargarCatalogo(cat);
  else $('#estadoCatalogo').textContent = 'Primera carga desde Google Drive…';
  // Siempre se refresca al abrir para traer los diseños nuevos; mientras tanto se usa la copia guardada.
  // En el celular el catálogo viene dentro del archivo y no se puede leer el Drive directamente.
  if (!WEB) actualizar(!!cat);
  else {
    buscarVersionNueva(true); // si ya hay una versión más nueva publicada, se carga sola
    // El celular no vuelve a abrir la app desde cero: la retoma como estaba. Por eso se revisa también
    // cada vez que la app vuelve a la pantalla y cada 30 minutos mientras está abierta.
    let ultimaRevision = Date.now();
    const revisar = () => {
      if (document.visibilityState !== 'visible' || Date.now() - ultimaRevision < 60 * 1000) return;
      ultimaRevision = Date.now();
      buscarVersionNueva(true);
    };
    document.addEventListener('visibilitychange', revisar);
    window.addEventListener('pageshow', revisar);
    window.addEventListener('focus', revisar);
    setInterval(() => { if (document.visibilityState === 'visible') buscarVersionNueva('aviso'); }, 30 * 60 * 1000);
  }
  if (!angosta()) $('#buscar').focus();
})();
