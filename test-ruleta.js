/**
 * Pruebas de: planes Starter/Business/Premium, cobro por WhatsApp, vencimiento sin gracia,
 * escaneos (un móvil = un escaneo al día), ruleta, métricas, pagos de Stripe (opcional) y limpieza.
 *
 *   node scripts/test-ruleta.js          (arranca su propio servidor con una base temporal)
 *   TEST_DATABASE_URL=postgres://…  node scripts/test-ruleta.js    (contra PostgreSQL)
 */
import { spawn } from 'child_process';
import http from 'http';
import { rmSync } from 'fs';

const PORT = 3300;
const BASE = `http://localhost:${PORT}`;
const DB = `/tmp/test-ruleta-${Date.now()}.sqlite`;
const ENV = {
  ...process.env, PORT: String(PORT), DB_STORAGE: DB, JWT_SECRET: 'test-secret-local-test-secret-local-1234',
  PUBLICO_MAX_POR_MINUTO: '1000', PUBLICO_MAX_VISITAS_POR_MINUTO: '5000', NODE_ENV: 'test',
  STRIPE_SECRET_KEY: 'sk_test_dummy_local', STRIPE_WEBHOOK_SECRET: 'whsec_test_local_secret',
  ADMIN_EMAIL: 'admin@test.es', AVISOS_EMAIL: 'avisos@test.es',
  RESEND_API_KEY: 're_test_clave', RESEND_API_URL: 'http://localhost:3398/emails',
  WHATSAPP_COBRO: '34600123456', COBRO_INSTRUCCIONES: 'Bizum: 600 000 000\\nIBAN: ES00 0000',
  CALLMEBOT_URL: 'http://localhost:3399/whatsapp.php', CALLMEBOT_PHONE: '+34600000000', CALLMEBOT_APIKEY: '123456',
  PERMITIR_LIMPIEZA: 'SI'
};
delete ENV.DATABASE_URL; delete ENV.RENDER;
if (process.env.TEST_DATABASE_URL) { ENV.DATABASE_URL = process.env.TEST_DATABASE_URL; ENV.DB_SSL = 'false'; }
Object.assign(process.env, ENV);

let ok = 0, fallos = 0;
function check(nombre, cond, extra = '') {
  if (cond) { ok++; console.log(`  ✅ ${nombre}`); }
  else { fallos++; console.log(`  ❌ ${nombre} ${extra}`); }
}
const titulo = t => console.log(`\n── ${t}`);
const dormir = ms => new Promise(r => setTimeout(r, ms));

async function api(path, { method = 'GET', body, token, manual, headers = {}, base = BASE } = {}) {
  const res = await fetch(base + path, {
    method, redirect: manual ? 'manual' : 'follow',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.clone().json(); } catch { /* html o vacío */ }
  return { status: res.status, json, headers: res.headers };
}

async function registrar(nombre, plan) {
  const email = `${nombre.toLowerCase().replace(/\W/g, '')}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.es`;
  const r = await api('/api/auth/registro', {
    method: 'POST', body: { nombre_empresa: nombre, email, password: 'clave-segura-123', telefono_whatsapp: '34600111222', plan }
  });
  return { token: r.json.token, id: r.json.user.id, email };
}

// Servidor falso de CallMeBot (WhatsApp) y de la API de Resend (email)
const avisos = [];
const mock = http.createServer((req, res) => { avisos.push(new URL(req.url, 'http://x').searchParams.get('text')); res.end('ok'); }).listen(3399);
const correos = [];
const mockBrevo = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => { correos.push({ autorizacion: req.headers['authorization'], metodo: req.method, ...JSON.parse(body || '{}') }); res.statusCode = 200; res.end('{"id":"test-resend"}'); });
}).listen(3398);

const server = spawn('node', ['src/app.js'], { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
let salida = '';
server.stdout.on('data', d => { salida += d; });
server.stderr.on('data', d => { salida += d; });

async function esperarServidor(base = BASE) {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/health')).ok) return; } catch { /* aún no */ }
    await dormir(250);
  }
  throw new Error('El servidor no arrancó:\n' + salida);
}

let server2 = null;
try {
  await esperarServidor();
  const { sequelize, Negocio, ConfiguracionQR, Participacion, Escaneo, Pago, SolicitudPago, SuperAdmin, Vendedor } = await import('../src/models/index.js');
  const { normalizarMovil, validarDatosEnlaces, datosRuletaPorDefecto } = await import('../src/services/ruleta.js');
  const { procesarSesionSuscripcion } = await import('../src/services/pagos.js');
  const { Op } = await import('sequelize');
  const DIA = 86400000;

  const fechaSql = d => new Date(d).toISOString().replace('T', ' ').replace('Z', ' +00:00');
  const retrasar = (id, ms) => sequelize.query('UPDATE participaciones SET created_at = ? WHERE id = ?', { replacements: [fechaSql(Date.now() - ms), id] });
  const activar = (id, plan, dias = 30) => Negocio.update({ estado_suscripcion: 'Activo', plan_actual: plan, fecha_activacion: new Date(), fecha_proximo_pago: new Date(Date.now() + dias * DIA) }, { where: { id } });
  // "Móvil n": cada uno con su navegador y su IP
  const movil = n => ({ 'User-Agent': `Mozilla/5.0 (iPhone) movil-${n}`, 'X-Forwarded-For': `80.0.${Math.floor(n / 250)}.${n % 250 + 1}` });
  const escanear = (qrId, n) => api(`/r/${qrId}`, { manual: true, headers: movil(n) });
  const metricas = async (token) => (await api('/api/negocio/metricas', { token })).json;
  const contador = async (qrId) => (await ConfiguracionQR.findByPk(qrId)).contador_escaneos;
  const premiosSeguro = (tope = 50, texto = 'Café gratis') => [{ texto, probabilidad: 100, es_premio: true, tope_dia: tope }, ...Array.from({ length: 5 }, (_, i) => ({ texto: `Nada ${i}`, probabilidad: 0, es_premio: false }))];
  const qrsDe = async (token) => (await api('/api/negocio/qrs', { token })).json;

  await SuperAdmin.create({ email: 'admin@test.es', password_hash: 'clave-admin-123456', nombre: 'Admin' });
  let r = await api('/api/auth/login', { method: 'POST', body: { email: 'admin@test.es', password: 'clave-admin-123456' } });
  const adminToken = r.json?.token;
  check('El administrador entra con su correo de login', !!adminToken && r.json.user.role === 'admin');

  // Servidor aparte SIN la variable PERMITIR_LIMPIEZA: la limpieza debe negarse (se prueba aquí, antes de crear datos)
  server2 = spawn('node', ['src/app.js'], { env: { ...ENV, PORT: '3301', PERMITIR_LIMPIEZA: '' }, stdio: 'ignore' });
  await esperarServidor('http://localhost:3301');
  r = await api('/api/admin/limpieza', { method: 'POST', token: adminToken, base: 'http://localhost:3301', body: { confirmacion: 'BORRAR TODO' } });
  check('Sin la variable PERMITIR_LIMPIEZA en el servidor la limpieza se niega (403)', r.status === 403 && /PERMITIR_LIMPIEZA/.test(r.json.error), JSON.stringify(r.json));
  server2.kill(); server2 = null;
  await dormir(500);

  /* ═══════════ Plan Starter ═══════════ */
  titulo('Plan Starter: sin plan gratuito, pago pendiente y límites');
  const A = await registrar('Bar Basico', 'Starter');
  let nA = await Negocio.findByPk(A.id);
  check('Sin plan gratuito: la cuenta nueva queda PENDIENTE de pago', nA.estado_suscripcion === 'Pendiente_Impresion' && nA.fecha_proximo_pago === null && nA.plan_actual === 'Starter');
  await dormir(500);
  check('Al registrarse el administrador recibe un aviso por WhatsApp con nombre, plan, valor, fecha y referencia', avisos.some(a => /NUEVO REGISTRO/.test(a) && /Bar Basico/.test(a) && /Starter/.test(a) && /29,99/.test(a) && /Fecha:/.test(a) && /REF-[0-9A-F]{6}/.test(a)), JSON.stringify(avisos));
  const cReg = correos.find(c => /Nuevo registro: Bar Basico/.test(c.subject || ''));
  check('…y un email a AVISOS_EMAIL por Resend (no al correo de login del admin)', cReg && cReg.to.join() === 'avisos@test.es' && cReg.from === 'onboarding@resend.dev' && cReg.autorizacion === 'Bearer re_test_clave' && /Bar Basico/.test(cReg.text) && /29,99/.test(cReg.text) && /Starter/.test(cReg.text) && /Estado: pendiente de pago/.test(cReg.text), JSON.stringify(cReg));
  r = await api('/api/negocio/pago', { token: A.token });
  check('La pantalla de pago ofrece 3 planes: Starter 29,99 €, Business 59,99 € y Premium 99,99 €', r.json.planes.map(p => p.nombre).join() === 'Starter,Business,Premium' && r.json.planes.map(p => p.precio_centimos).join() === '2999,5999,9999', JSON.stringify(r.json.planes));
  check('Ya no hay enlaces de Revolut: el cobro es por tu WhatsApp', r.json.whatsapp_cobro === '34600123456' && r.json.planes.every(p => !('link' in p)));
  check('Cada plan trae el mensaje de WhatsApp ya escrito (plan, precio, negocio, email y referencia)', r.json.planes.every(p => p.mensaje.includes(`*${p.nombre}*`) && /\d+,\d{2} €\/mes, sin IVA/.test(p.mensaje) && p.mensaje.includes('Bar Basico') && /REF-[0-9A-F]{6}/.test(p.mensaje) && p.mensaje.includes('@test.es')) && /29,99 €\/mes, sin IVA/.test(r.json.planes[0].mensaje), r.json.planes[0].mensaje);
  check('Incluye la nota "No incluye la impresión de códigos QR ni IVA"', /impresión/.test(r.json.nota) && /IVA/.test(r.json.nota));
  check('Da una referencia para identificar el pago', /^REF-[0-9A-F]{6}$/.test(r.json.referencia));
  const qrDefA = (await qrsDe(A.token)).qrs[0];
  r = await escanear(qrDefA.id, 1);
  check('Sin pagar, el QR NO funciona (403)', r.status === 403);
  check('…y no se cuenta ningún escaneo', (await Escaneo.count({ where: { negocio_id: A.id } })) === 0);

  await activar(A.id, 'Starter');
  let q = await qrsDe(A.token);
  check('El panel recibe la dirección base de los QR (QR_BASE_URL o el dominio del panel)', q.base_url === BASE, q.base_url);
  check('Starter: 1 QR y 1 enlace después de la ruleta', q.plan.max_qr === 1 && q.plan.max_enlaces_ruleta === 1 && q.plan.nombre_plan === 'Starter' && q.plan.max_agentes === 0);
  check('Starter: 1 destino de cualquier tipo, salvo agentes comerciales', q.plan.tipos_permitidos.sort().join() === 'Enlace,Enlaces,Ruleta,Texto,WhatsApp');
  r = await api('/api/negocio/qrs', { method: 'POST', token: A.token, body: { tipo_destino: 'Enlace', url_destino: 'https://x.test' } });
  check('Starter: no puede crear un 2º QR', r.status === 403 && r.json.codigo === 'limite');
  r = await api('/api/negocio/qrs', { method: 'POST', token: A.token, body: { tipo_destino: 'Contactos', datos: { titulo: 'Equipo', contactos: [{ nombre: 'Ana', telefono: '612345678' }] } } });
  check('Starter: los agentes comerciales (Contactos) solo desde el plan Business', r.status === 403 && r.json.codigo === 'plan' && /Business/.test(r.json.error), r.json?.error);
  await api(`/api/negocio/qrs/${qrDefA.id}`, { method: 'DELETE', token: A.token });
  r = await api('/api/negocio/qrs', { method: 'POST', token: A.token, body: { tipo_destino: 'Enlaces', nombre: 'Enlaces', datos: { titulo: 'Todo', enlaces: Array.from({ length: 6 }, (_, i) => ({ etiqueta: `E${i}`, url: `https://e${i}.test` })) } } });
  check('Starter: su destino puede ser una página de enlaces (máximo 5 enlaces)', r.status === 400 && /como máximo 5 enlaces/.test(r.json.error), r.json?.error);
  r = await api('/api/negocio/qrs', { method: 'POST', token: A.token, body: { tipo_destino: 'Enlaces', nombre: 'Enlaces', datos: { titulo: 'Todo', enlaces: [{ etiqueta: 'Carta', url: 'https://carta.test' }] } } });
  check('Starter: crea su página de enlaces', r.status === 201);
  await api(`/api/negocio/qrs/${r.json.qr.id}`, { method: 'DELETE', token: A.token });
  r = await api('/api/negocio/qrs', { method: 'POST', token: A.token, body: { tipo_destino: 'Texto', nombre: 'Wifi', datos: { titulo: 'Wifi', items: [{ etiqueta: 'Clave', valor: 'abc' }] } } });
  check('Starter: su destino puede ser un texto o clave', r.status === 201);
  await api(`/api/negocio/qrs/${r.json.qr.id}`, { method: 'DELETE', token: A.token });
  const dosEnlaces = [{ etiqueta: 'Carta', url: 'https://carta.test' }, { etiqueta: 'Web', url: 'https://web.test' }];
  r = await api('/api/negocio/qrs', { method: 'POST', token: A.token, body: { tipo_destino: 'Ruleta', nombre: 'Ruleta', datos: { premios: datosRuletaPorDefecto().premios, enlaces: dosEnlaces } } });
  check('Starter: la ruleta solo admite 1 enlace después de jugar', r.status === 400 && /como máximo 1 enlace/.test(r.json.error), r.json?.error);
  r = await api('/api/negocio/qrs', { method: 'POST', token: A.token, body: { tipo_destino: 'Ruleta', nombre: 'Ruleta', datos: { premios: datosRuletaPorDefecto().premios, enlaces: [dosEnlaces[0]] } } });
  check('Starter: ruleta con 1 enlace → se crea', r.status === 201, JSON.stringify(r.json));

  /* ═══════════ Enlace directo ═══════════ */
  titulo('Enlace directo: 302 y cambio de destino');
  const D = await registrar('Bar Enlace', 'Starter'); await activar(D.id, 'Starter');
  await api(`/api/negocio/qrs/${(await qrsDe(D.token)).qrs[0].id}`, { method: 'DELETE', token: D.token });
  r = await api('/api/negocio/qrs', { method: 'POST', token: D.token, body: { tipo_destino: 'Enlace', url_destino: 'javascript:alert(1)' } });
  check('Rechaza una dirección peligrosa (javascript:)', r.status === 400);
  r = await api('/api/negocio/qrs', { method: 'POST', token: D.token, body: { tipo_destino: 'Enlace', nombre: 'Carta', url_destino: 'https://carta.test/v1' } });
  check('Crea el QR de enlace directo', r.status === 201);
  const qrEnlace = r.json.qr.id;
  r = await escanear(qrEnlace, 2);
  check('Escanear → redirección 302 (no 301)', r.status === 302 && r.headers.get('location') === 'https://carta.test/v1');
  check('Sin caché en el navegador', (r.headers.get('cache-control') || '').includes('no-store'));
  await api(`/api/negocio/qrs/${qrEnlace}`, { method: 'PUT', token: D.token, body: { nombre: 'Carta', url_destino: 'https://carta.test/v2' } });
  r = await escanear(qrEnlace, 3);
  check('El cambio de dirección se aplica al instante', r.headers.get('location') === 'https://carta.test/v2');

  /* ═══════════ Escaneos ═══════════ */
  titulo('Escaneos: un móvil cuenta UNA vez al día en todo el negocio');
  const E = await registrar('Hotel Escaneos', 'Pro'); await activar(E.id, 'Pro');
  const qrW = (await qrsDe(E.token)).qrs[0].id;
  const crearE = async (body) => (await api('/api/negocio/qrs', { method: 'POST', token: E.token, body })).json.qr.id;
  const qrE1 = await crearE({ tipo_destino: 'Enlace', nombre: 'Carta', url_destino: 'https://carta.test' });
  const qrE2 = await crearE({ tipo_destino: 'Enlace', nombre: 'Spa', url_destino: 'https://spa.test' });
  const qrR = await crearE({ tipo_destino: 'Ruleta', nombre: 'Recepción' });

  for (const id of [qrE1, qrE2, qrW]) await escanear(id, 1);
  let m = await metricas(E.token);
  check('Un móvil que escanea 3 QR distintos cuenta como 1 escaneo', m.escaneos_hoy === 1 && m.escaneos_mes === 1, JSON.stringify(m));
  check('…pero cada QR registra su propia visita (3 filas, solo 1 cuenta para el negocio)', (await Escaneo.count({ where: { negocio_id: E.id } })) === 3 && (await Escaneo.count({ where: { negocio_id: E.id, cuenta_negocio: true } })) === 1);
  await escanear(qrE1, 1);
  check('Volver a escanear el mismo QR con el mismo móvil no suma', (await metricas(E.token)).escaneos_hoy === 1 && (await Escaneo.count({ where: { negocio_id: E.id } })) === 3);
  await escanear(qrE1, 2); await escanear(qrE2, 2);
  check('Un segundo móvil suma 1 (aunque escanee 2 QR)', (await metricas(E.token)).escaneos_hoy === 2);
  await api(`/r/${qrE1}`, { manual: true, headers: { 'User-Agent': movil(2)['User-Agent'], 'X-Forwarded-For': '81.9.9.9' } });
  check('Mismo modelo de móvil pero desde otra red cuenta como otro dispositivo', (await metricas(E.token)).escaneos_hoy === 3);
  r = await api(`/r/${qrE2}`, { manual: true, headers: { 'User-Agent': 'WhatsApp/2.23.20 A', 'X-Forwarded-For': '82.0.0.1' } });
  check('La vista previa de WhatsApp redirige pero NO cuenta', r.status === 302 && (await metricas(E.token)).escaneos_hoy === 3);
  await api(`/r/${qrE2}`, { manual: true, headers: { ...movil(77), 'Sec-Purpose': 'prefetch' } });
  check('Una precarga del navegador NO cuenta', (await metricas(E.token)).escaneos_hoy === 3);
  check('Cada QR cuenta a sus móviles: carta 3, spa 2, WhatsApp 1', (await contador(qrE1)) === 3 && (await contador(qrE2)) === 2 && (await contador(qrW)) === 1, `(${await contador(qrE1)}, ${await contador(qrE2)}, ${await contador(qrW)})`);

  r = await api(`/r/${qrR}`, { manual: true, headers: movil(4) });
  check('Abrir la ruleta sirve la página pero todavía NO cuenta', r.status === 200 && (await metricas(E.token)).escaneos_hoy === 3);
  await api(`/api/publico/qr/${qrR}/visita`, { method: 'POST', headers: movil(4) });
  check('Cuenta cuando la página se abre de verdad en un navegador', (await metricas(E.token)).escaneos_hoy === 4);
  await api(`/api/publico/qr/${qrR}/visita`, { method: 'POST', headers: movil(4) });
  await api(`/api/publico/qr/${qrR}/visita`, { method: 'POST', headers: { 'User-Agent': 'Googlebot/2.1 bot', 'X-Forwarded-For': '83.0.0.1' } });
  check('Recargar o un robot que avisa de la visita no suman', (await metricas(E.token)).escaneos_hoy === 4);

  for (let n = 100; n < 110; n++) for (const id of [qrE1, qrE2, qrW, qrR]) await (id === qrR ? api(`/api/publico/qr/${id}/visita`, { method: 'POST', headers: movil(n) }) : escanear(id, n));
  m = await metricas(E.token);
  check('10 personas × 4 QR cada una = solo 10 escaneos más (uno por móvil)', m.escaneos_hoy === 14 && m.escaneos_mes === 14, JSON.stringify(m));
  await Escaneo.create({ qr_id: qrE1, negocio_id: E.id, user_agent: 'x', scanned_at: new Date(Date.now() - 40 * DIA), huella: 'antiguo-1', huella_negocio: 'antiguo-n', cuenta_negocio: true });
  m = await metricas(E.token);
  check('Un escaneo de hace 40 días no cuenta ni hoy ni este mes', m.escaneos_hoy === 14 && m.escaneos_mes === 14);
  check('Las métricas incluyen a todos los planes (Starter también)', (await api('/api/negocio/metricas', { token: A.token })).status === 200);

  /* ═══════════ Vencimiento sin gracia ═══════════ */
  titulo('Vencimiento: se bloquea al instante, sin periodo de gracia');
  await Negocio.update({ fecha_proximo_pago: new Date(Date.now() - 60 * 1000) }, { where: { id: E.id } });
  r = await escanear(qrE1, 200);
  check('Un minuto después de vencer, el QR ya está bloqueado (503)', r.status === 503);
  r = await api(`/api/publico/qr/${qrR}`);
  check('La página pública de la ruleta también se bloquea', r.json.estado === 'vencido');
  r = await api('/api/negocio/qrs', { method: 'POST', token: E.token, body: { tipo_destino: 'Enlace', url_destino: 'https://x.test' } });
  check('Con el plan vencido no se pueden crear ni editar QR', r.status === 403 && /vencido/.test(r.json.error));
  q = await qrsDe(E.token);
  check('El panel sigue accesible y muestra "vencido"', q.plan.pago.estado === 'vencido');
  await Negocio.update({ fecha_proximo_pago: new Date(Date.now() + 5 * DIA) }, { where: { id: E.id } });
  check('Al pagar (nuevo vencimiento) el QR vuelve a funcionar', (await escanear(qrE2, 201)).status === 302);

  /* ═══════════ Cobro por WhatsApp ═══════════ */
  titulo('Cobro por WhatsApp: "Activar por WhatsApp" → el administrador confirma');
  const P = await registrar('Bar Pagador', 'Starter');
  r = await api('/api/negocio/pago/solicitud', { method: 'POST', token: P.token, body: { plan: 'Oro', pagador_nombre: 'Ana Gómez' } });
  check('Un plan inventado se rechaza', r.status === 400);
  r = await api('/api/negocio/pago/solicitud', { method: 'POST', token: P.token, body: { plan: 'Pro' } });
  check('Pulsar "Activar por WhatsApp" crea la solicitud (el nombre por defecto es el del negocio)', r.status === 201 && (await SolicitudPago.findOne({ where: { negocio_id: P.id } })).pagador_nombre === 'Bar Pagador');
  r = await api('/api/negocio/pago/solicitud', { method: 'POST', token: P.token, body: { plan: 'Pro' } });
  check('Pulsarlo otra vez NO falla ni duplica la solicitud', r.status === 200 && r.json.repetido === true && (await SolicitudPago.count({ where: { negocio_id: P.id } })) === 1);
  r = await api('/api/negocio/pago/solicitud', { method: 'POST', token: P.token, body: { plan: 'Business' } });
  check('Si elige otro plan, la solicitud se actualiza (Premium 99,99 €)', r.status === 200 && r.json.actualizado === true && (await SolicitudPago.findOne({ where: { negocio_id: P.id } })).importe_centimos === 9999);
  r = await api('/api/negocio/pago/solicitud', { method: 'POST', token: P.token, body: { plan: 'Pro' } });
  check('…y puede volver a Business (59,99 €) sin crear otra', r.status === 200 && (await SolicitudPago.count({ where: { negocio_id: P.id } })) === 1 && (await SolicitudPago.findOne({ where: { negocio_id: P.id } })).importe_centimos === 5999);
  r = await api('/api/negocio/pago', { token: P.token });
  check('La pantalla de pago muestra la solicitud pendiente', r.json.solicitud_pendiente?.plan === 'Pro');
  await dormir(500);
  check('El administrador recibe aviso por WhatsApp de la activación solicitada (solo la primera vez)', avisos.filter(a => /ACTIVACIÓN SOLICITADA/.test(a)).length === 1 && avisos.some(a => /ACTIVACIÓN SOLICITADA/.test(a) && /Bar Pagador/.test(a) && /Business · 59,99/.test(a)), JSON.stringify(avisos.slice(-2)));

  r = await api('/api/admin/solicitudes-pago', { token: P.token });
  check('Un negocio NO puede ver las solicitudes (403)', r.status === 403);
  r = await api('/api/admin/solicitudes-pago', { token: adminToken });
  const sol1 = r.json.solicitudes.find(x => x.negocio === 'Bar Pagador');
  check('El admin ve la solicitud con negocio, plan, importe y referencia', sol1 && sol1.nombre_plan === 'Business' && sol1.importe_centimos === 5999 && sol1.pagador_nombre === 'Bar Pagador' && /^REF-/.test(sol1.referencia) && sol1.estado_pago === 'pendiente', JSON.stringify(sol1));
  r = await api(`/api/admin/solicitudes-pago/${sol1.id}/confirmar`, { method: 'POST', token: adminToken });
  const nP = await Negocio.findByPk(P.id);
  const dias1 = (new Date(nP.fecha_proximo_pago) - Date.now()) / DIA;
  check('Al confirmar: plan Business, activo y con vencimiento a un mes', r.status === 200 && nP.plan_actual === 'Pro' && nP.estado_suscripcion === 'Activo' && dias1 > 27 && dias1 < 32, `(${nP.plan_actual}/${nP.estado_suscripcion}/${dias1.toFixed(1)} días)`);
  const pg1 = await Pago.findOne({ where: { referencia: `manual-${sol1.id}` } });
  check('Se registra el cobro de 59,99 € como suscripción', pg1 && pg1.importe_centimos === 5999 && pg1.tipo === 'Suscripcion' && pg1.plan === 'Pro');
  r = await api(`/api/admin/solicitudes-pago/${sol1.id}/confirmar`, { method: 'POST', token: adminToken });
  check('Confirmar dos veces no cobra ni suma dos veces', r.status === 409 && (await Pago.count({ where: { negocio_id: P.id } })) === 1);
  check('Con el plan activo ya puede crear sus 5 QR (plan Business)', (await qrsDe(P.token)).plan.max_qr === 5);

  await api('/api/negocio/pago/solicitud', { method: 'POST', token: P.token, body: { plan: 'Pro', pagador_nombre: 'Ana Gómez' } });
  const sol2 = (await api('/api/admin/solicitudes-pago', { token: adminToken })).json.solicitudes.find(x => x.negocio === 'Bar Pagador');
  await api(`/api/admin/solicitudes-pago/${sol2.id}/confirmar`, { method: 'POST', token: adminToken });
  const dias2 = (new Date((await Negocio.findByPk(P.id)).fecha_proximo_pago) - Date.now()) / DIA;
  check('Renovar ANTES de vencer suma un mes al vencimiento (no pierde días)', dias2 > 57 && dias2 < 63, `(${dias2.toFixed(1)} días)`);
  check('…y queda registrado como renovación', (await Pago.findOne({ where: { referencia: `manual-${sol2.id}` } })).tipo === 'Renovacion');

  await Negocio.update({ fecha_proximo_pago: new Date(Date.now() - 3 * DIA) }, { where: { id: P.id } });
  check('Con 3 días de retraso el QR sigue bloqueado (sin gracia)', (await qrsDe(P.token)).plan.pago.estado === 'vencido');
  await api('/api/negocio/pago/solicitud', { method: 'POST', token: P.token, body: { plan: 'Business', pagador_nombre: 'Ana Gómez' } });
  const sol3 = (await api('/api/admin/solicitudes-pago', { token: adminToken })).json.solicitudes.find(x => x.negocio === 'Bar Pagador');
  await api(`/api/admin/solicitudes-pago/${sol3.id}/confirmar`, { method: 'POST', token: adminToken });
  const nP3 = await Negocio.findByPk(P.id), dias3 = (new Date(nP3.fecha_proximo_pago) - Date.now()) / DIA;
  check('Pagar tarde da un mes desde HOY, cambia al plan Premium y reactiva', nP3.plan_actual === 'Business' && dias3 > 27 && dias3 < 32 && (await qrsDe(P.token)).plan.pago.estado === 'activo' && (await qrsDe(P.token)).plan.max_qr === 20 && (await qrsDe(P.token)).plan.max_agentes === 20);

  await api('/api/negocio/pago/solicitud', { method: 'POST', token: P.token, body: { plan: 'Starter', pagador_nombre: 'Pedro Gil' } });
  const sol4 = (await api('/api/admin/solicitudes-pago', { token: adminToken })).json.solicitudes.find(x => x.negocio === 'Bar Pagador');
  r = await api(`/api/admin/solicitudes-pago/${sol4.id}/rechazar`, { method: 'POST', token: adminToken, body: { motivo: 'No encuentro el pago de 15 €' } });
  check('El admin puede rechazar con un motivo', r.status === 200 && (await SolicitudPago.findByPk(sol4.id)).estado === 'Rechazada');
  r = await api('/api/negocio/pago', { token: P.token });
  check('El negocio ve el motivo del rechazo y puede volver a intentarlo', r.json.ultima_rechazada?.motivo === 'No encuentro el pago de 15 €' && r.json.solicitud_pendiente === null);
  check('Un rechazo no cambia el plan ni registra un cobro', (await Negocio.findByPk(P.id)).plan_actual === 'Business' && (await Pago.count({ where: { negocio_id: P.id } })) === 3);

  const Z = await registrar('Bar Activar Manual', 'Pro');
  await api(`/api/admin/negocios/${Z.id}/estado`, { method: 'PATCH', token: adminToken, body: { estado: 'Activo' } });
  const diasZ = (new Date((await Negocio.findByPk(Z.id)).fecha_proximo_pago) - Date.now()) / DIA;
  check('"Activar" a mano da un mes desde hoy', diasZ > 27 && diasZ < 32);
  r = await api('/api/admin/negocios', { token: adminToken });
  const filaP = r.json.negocios.find(x => x.id === P.id);
  check('La lista del admin muestra plan, precio, estado de pago y vencimiento', filaP.nombre_plan === 'Premium' && filaP.pagado_eur === 99.99 && filaP.estado_pago === 'activo' && !!filaP.vence, JSON.stringify(filaP));
  r = await api('/api/admin/metricas', { token: adminToken });
  check('El MRR usa los precios nuevos (suma de los planes vigentes)', r.json.mrr > 0 && Number.isFinite(r.json.por_confirmar), JSON.stringify(r.json));

  /* ═══════════ Ruleta ═══════════ */
  titulo('Plan Business: tipos, límite de 5 QR y enlaces');
  const B = await registrar('Restaurante Pro', 'Pro'); await activar(B.id, 'Pro');
  const crear = async body => api('/api/negocio/qrs', { method: 'POST', token: B.token, body });
  r = await crear({ tipo_destino: 'Ruleta', datos: { premios: undefined } });
  check('Ruleta sin 6 casillas → error', r.status === 400);
  r = await crear({ tipo_destino: 'Ruleta', datos: { premios: Array.from({ length: 6 }, (_, i) => ({ texto: `P${i}`, probabilidad: 10, es_premio: true, tope_dia: 5 })) } });
  check('Probabilidades que no suman 100 → error claro', r.status === 400 && /100/.test(r.json.error), r.json?.error);
  r = await crear({ tipo_destino: 'Ruleta', datos: { premios: Array.from({ length: 6 }, (_, i) => ({ texto: `P${i}`, probabilidad: i === 0 ? 100 : 0, es_premio: true, tope_dia: 5 })) } });
  check('Un premio con probabilidad 0 se rechaza (sería engañoso)', r.status === 400);
  const seisEnlaces = Array.from({ length: 6 }, (_, i) => ({ etiqueta: `E${i}`, url: `https://e${i}.test` }));
  r = await crear({ tipo_destino: 'Ruleta', datos: { premios: premiosSeguro(3), enlaces: seisEnlaces } });
  check('Business: máximo 5 enlaces después de la ruleta', r.status === 400 && /como máximo 5 enlaces/.test(r.json.error), r.json?.error);
  r = await crear({ tipo_destino: 'Ruleta', nombre: 'Ventana', datos: { premios: premiosSeguro(3), periodo_dias: 7, enlaces: seisEnlaces.slice(0, 5) } });
  check('Business: ruleta con 5 enlaces → se crea', r.status === 201, JSON.stringify(r.json));
  const qrRuleta = r.json.qr.id;
  r = await crear({ tipo_destino: 'Enlaces', datos: { titulo: 'Todo', enlaces: seisEnlaces } });
  check('La página de enlaces admite como máximo 5 (antes 12)', r.status === 400 && /como máximo 5 enlaces/.test(r.json.error), r.json?.error);
  r = await crear({ tipo_destino: 'Enlaces', nombre: 'Todo', datos: { titulo: 'Todo sobre el local', enlaces: [{ etiqueta: 'Carta', url: 'https://carta.test', icono: 'pdf' }] } });
  check('Crea la página de enlaces', r.status === 201);
  const qrEnlaces = r.json.qr.id;
  r = await crear({ tipo_destino: 'Texto', nombre: 'Wifi', datos: { titulo: 'Wifi', items: [{ etiqueta: 'Red', valor: 'BARU' }, { etiqueta: 'Clave', valor: 'abc12345' }] } });
  check('Crea el QR de texto/clave', r.status === 201);
  const qrTexto = r.json.qr.id;
  r = await crear({ tipo_destino: 'Enlace', url_destino: 'https://web.test' });
  check('Crea el 5º QR', r.status === 201);
  r = await crear({ tipo_destino: 'Enlace', url_destino: 'https://otro.test' });
  check('El 6º QR se rechaza (límite Business)', r.status === 403 && r.json.codigo === 'limite');

  titulo('Páginas públicas');
  r = await api(`/api/publico/qr/${qrRuleta}`);
  check('Ruleta pública: 6 casillas, sin probabilidades ni topes', r.json.estado === 'ok' && r.json.ruleta.casillas.length === 6 && !JSON.stringify(r.json).includes('probabilidad') && !JSON.stringify(r.json).includes('tope'));
  check('Incluye el texto de consentimiento del negocio', /Restaurante Pro/.test(r.json.texto_consentimiento));
  check('Texto/clave y página de enlaces públicas', (await api(`/api/publico/qr/${qrTexto}`)).json.items?.length === 2 && (await api(`/api/publico/qr/${qrEnlaces}`)).json.enlaces?.length === 1);

  titulo('Ruleta: formulario, periodo y canje');
  const jugar = (tel, extra = {}) => api(`/api/publico/qr/${qrRuleta}/jugar`, { method: 'POST', body: { nombre: 'Ana', apellido: 'López', telefono: tel, consentimiento: true, ...extra } });
  check('Sin aceptar la casilla no juega', (await jugar('612345678', { consentimiento: false })).status === 400);
  check('Teléfono inválido, fijo y sin nombre → error', (await jugar('123')).status === 400 && (await jugar('912345678')).status === 400 && (await jugar('612345678', { nombre: '' })).status === 400);
  check('Normaliza +34 y espacios; rechaza fijos y extranjeros', normalizarMovil('+34 612 34 56 78') === '34612345678' && normalizarMovil('0034612345678') === '34612345678' && normalizarMovil('912345678') === null && normalizarMovil('+44 7911 123456') === null);
  r = await jugar('612345678');
  check('Gana (100 %) con código y plazo hasta fin de día', r.json.resultado === 'gana' && /^REST-[A-Z0-9]{4}$/.test(r.json.codigo || '') && new Date(r.json.valido_hasta) - Date.now() <= 25 * 3600 * 1000, JSON.stringify(r.json));
  const codigo1 = r.json.codigo;
  check('Mismo móvil el mismo día → "ya jugó hoy"', (await jugar('612345678')).json.resultado === 'ya_jugo_hoy');
  const p1 = await Participacion.findOne({ where: { qr_id: qrRuleta, telefono: '34612345678' } });
  check('Guarda consentimiento con fecha y texto', p1.consentimiento && p1.fecha_consentimiento && /Restaurante Pro/.test(p1.texto_consentimiento));
  await retrasar(p1.id, 1 * DIA);
  check('Ganó ayer → no puede ganar hasta pasar la semana', (await jugar('612345678')).json.resultado === 'ya_gano');
  await retrasar(p1.id, 8 * DIA);
  check('Pasada la semana vuelve a jugar y ganar', (await jugar('612345678')).json.resultado === 'gana');
  r = await api('/api/negocio/participaciones', { token: B.token });
  const filaG = r.json.participaciones.find(p => p.codigo === codigo1);
  check('El panel lista nombre, WhatsApp y premio', filaG && filaG.nombre === 'Ana' && filaG.telefono === '34612345678' && filaG.premio === 'Café gratis');
  check('El dueño canjea el premio una sola vez', (await api(`/api/negocio/participaciones/${filaG.id}/canjear`, { method: 'PUT', token: B.token })).status === 200 && (await api(`/api/negocio/participaciones/${filaG.id}/canjear`, { method: 'PUT', token: B.token })).status === 409);

  titulo('Ruleta: 10 jugadores a la vez, tope de 3 premios al día');
  const resultados = await Promise.all(Array.from({ length: 10 }, (_, i) => jugar(`6000000${String(i).padStart(2, '0')}`)));
  const entregadosHoy = await Participacion.count({ where: { qr_id: qrRuleta, es_premio: true, created_at: { [Op.gte]: (await import('../src/services/planes.js')).inicioDiaMadrid() } } });
  check('Se entregan exactamente 3 premios hoy (nunca más)', entregadosHoy === 3, `(${entregadosHoy})`);
  check('Quien llega tarde recibe "agotado"', resultados.filter(x => x.json.resultado === 'agotado').length >= 7);
  r = await api(`/api/publico/qr/${qrRuleta}`);
  check('La página avisa desde el principio y la casilla pasa a "Sigue probando"', r.json.ruleta.premios_agotados === true && r.json.ruleta.casillas[0].texto === 'Sigue probando');
  const avisar = (tel, extra = {}) => api(`/api/publico/qr/${qrRuleta}/avisame`, { method: 'POST', body: { nombre: 'Luis', telefono: tel, consentimiento: true, ...extra } });
  check('"Avísame": exige consentimiento, guarda y no duplica', (await avisar('699111222', { consentimiento: false })).status === 400 && (await avisar('699111222')).json.ok && (await avisar('699111222')).json.repetido === true);

  titulo('Canje en una hora y enlaces vacíos');
  await api(`/api/negocio/qrs/${qrEnlaces}`, { method: 'DELETE', token: B.token });
  r = await api('/api/negocio/qrs', { method: 'POST', token: B.token, body: { tipo_destino: 'Ruleta', nombre: 'Canje hora', datos: { premios: premiosSeguro(50), validez: 'hora', enlaces: [{ etiqueta: '', url: '', icono: 'web' }] } } });
  check('Se guarda la ruleta con una fila de enlace vacía y la opción "una hora"', r.status === 201 && r.json.qr.datos.enlaces.length === 0 && r.json.qr.datos.validez === 'hora');
  const qrHora = r.json.qr.id;
  r = await api(`/api/negocio/qrs/${qrHora}`, { method: 'PUT', token: B.token, body: { nombre: 'x', datos: { premios: premiosSeguro(50), validez: 'hora', enlaces: [{ etiqueta: 'Carta', url: '' }] } } });
  check('Una fila a medias (nombre sin dirección) sí avisa', r.status === 400 && /dirección válida/.test(r.json.error));
  r = await api(`/api/publico/qr/${qrHora}/jugar`, { method: 'POST', body: { nombre: 'Rosa', apellido: 'Gil', telefono: '622333444', consentimiento: true } });
  const minutos = (new Date(r.json.valido_hasta) - Date.now()) / 60000;
  check('Con "una hora" el premio vale 60 minutos desde que se gana', r.json.resultado === 'gana' && r.json.validez === 'hora' && minutos > 58 && minutos <= 60.5, `(${minutos.toFixed(1)})`);
  const filaH = (await api('/api/negocio/participaciones', { token: B.token })).json.participaciones.find(x => x.telefono === '34622333444');
  await sequelize.query('UPDATE participaciones SET valido_hasta = ? WHERE id = ?', { replacements: [fechaSql(Date.now() - 60000), filaH.id] });
  check('Pasada la hora figura como Caducado y no se puede canjear', (await api('/api/negocio/participaciones', { token: B.token })).json.participaciones.find(x => x.id === filaH.id).estado === 'Caducado' && (await api(`/api/negocio/participaciones/${filaH.id}/canjear`, { method: 'PUT', token: B.token })).status === 409);
  check('La página de enlaces exige al menos un enlace', /al menos un enlace/.test(validarDatosEnlaces({ titulo: 'x', enlaces: [{ etiqueta: '', url: '' }] }).error || ''));

  titulo('Métricas del negocio: clientes capturados');
  m = await metricas(B.token);
  const telsB = new Set((await Participacion.findAll({ where: { negocio_id: B.id }, attributes: ['telefono'], raw: true })).map(x => x.telefono));
  check('"Clientes capturados" = móviles distintos que rellenaron el formulario', m.total_clientes === telsB.size && telsB.size >= 3, `(${m.total_clientes} vs ${telsB.size})`);
  r = await api('/api/negocio/participaciones', { token: A.token });
  check('Aislamiento: otro negocio no ve estos participantes ni los puede canjear/editar', r.json.participaciones.length === 0 && (await api(`/api/negocio/participaciones/${filaG.id}/canjear`, { method: 'PUT', token: A.token })).status === 404 && (await api(`/api/negocio/qrs/${qrRuleta}`, { method: 'PUT', token: A.token, body: { nombre: 'hack' } })).status === 404);

  /* ═══════════ Agentes comerciales ═══════════ */
  titulo('Contactos de WhatsApp (agentes comerciales): el cliente elige con quién hablar');
  const C = await registrar('Equipo Ventas', 'Pro'); await activar(C.id, 'Pro');
  const crearC = (datos, nombre = 'Equipo') => api('/api/negocio/qrs', { method: 'POST', token: C.token, body: { tipo_destino: 'Contactos', nombre, datos } });
  const ag = (n, extra = {}) => ({ nombre: `Agente ${n}`, cargo: 'Ventas', telefono: `61234567${n}`, mensaje: `Hola ${n}`, ...extra });
  r = await crearC({ titulo: 'Habla con nosotros', contactos: [ag(1), ag(2, { telefono: '912345678' })] });
  check('Un agente con teléfono fijo se rechaza con su nombre en el aviso', r.status === 400 && /Agente 2/.test(r.json.error) && /móvil/.test(r.json.error), r.json?.error);
  r = await crearC({ titulo: '', contactos: [ag(1)] });
  check('Sin título → error', r.status === 400);
  r = await crearC({ titulo: 'Habla con nosotros', contactos: [] });
  check('Sin ningún agente → error', r.status === 400 && /al menos un agente/.test(r.json.error));
  r = await crearC({ titulo: 'Habla con nosotros', contactos: [ag(1), ag(2, { telefono: '+34 622 345 678' }), ag(3, { mensaje: '' })] });
  check('Crea el QR de contactos con 3 agentes', r.status === 201 && r.json.qr.tipo_destino === 'Contactos', JSON.stringify(r.json));
  const qrC1 = r.json.qr.id;
  check('Guarda los móviles normalizados con prefijo y un mensaje por defecto', r.json.qr.datos.contactos[1].telefono === '34622345678' && r.json.qr.datos.contactos[0].telefono === '34612345671' && /código QR/.test(r.json.qr.datos.contactos[2].mensaje));
  q = await qrsDe(C.token);
  check('El panel indica 3 de 5 agentes usados', q.plan.max_agentes === 5 && q.plan.agentes_usados === 3, JSON.stringify([q.plan.max_agentes, q.plan.agentes_usados]));
  r = await crearC({ titulo: 'Otro equipo', contactos: [ag(4), ag(5), ag(6)] }, 'Otro');
  check('El límite de agentes es TOTAL entre todos los QR: solo quedan 2', r.status === 400 && /Solo te quedan 2 agentes/.test(r.json.error) && /máximo 5/.test(r.json.error), r.json?.error);
  r = await crearC({ titulo: 'Otro equipo', contactos: [ag(4), ag(5)] }, 'Otro');
  check('Con 2 agentes sí cabe (llega al máximo de 5)', r.status === 201);
  const qrC2 = r.json.qr.id;
  r = await api(`/api/negocio/qrs/${qrC1}`, { method: 'PUT', token: C.token, body: { nombre: 'Equipo', datos: { titulo: 'Habla con nosotros', contactos: [ag(1), ag(2), ag(3), ag(7)] } } });
  check('Editar un QR para pasar de agentes también respeta el límite total', r.status === 400 && /Solo te quedan 3/.test(r.json.error), r.json?.error);
  r = await api(`/api/negocio/qrs/${qrC1}`, { method: 'PUT', token: C.token, body: { nombre: 'Equipo', datos: { titulo: 'Habla con nosotros', contactos: [ag(1), ag(2)] } } });
  check('Quitar agentes de un QR libera cupo', r.status === 200 && (await qrsDe(C.token)).plan.agentes_usados === 4);
  r = await api(`/api/publico/qr/${qrC1}`);
  check('La página pública trae título y los agentes (nombre, cargo, móvil y mensaje)', r.json.estado === 'ok' && r.json.tipo === 'Contactos' && r.json.titulo === 'Habla con nosotros' && r.json.contactos.length === 2 && r.json.contactos[0].nombre === 'Agente 1' && r.json.contactos[0].cargo === 'Ventas' && r.json.contactos[0].telefono === '34612345671' && r.json.contactos[0].mensaje === 'Hola 1', JSON.stringify(r.json));
  m = await metricas(C.token);
  r = await api(`/r/${qrC1}`, { manual: true, headers: movil(300) });
  check('Escanear el QR de contactos sirve la página (200) y todavía no cuenta', r.status === 200 && (await metricas(C.token)).escaneos_hoy === m.escaneos_hoy);
  await api(`/api/publico/qr/${qrC1}/visita`, { method: 'POST', headers: movil(300) });
  check('Cuenta cuando la página se abre de verdad', (await metricas(C.token)).escaneos_hoy === m.escaneos_hoy + 1);
  await api(`/api/negocio/qrs/${qrC2}`, { method: 'DELETE', token: C.token });
  check('Eliminar un QR de contactos libera también sus agentes', (await qrsDe(C.token)).plan.agentes_usados === 2);

  titulo('Datos de cobro del administrador');
  r = await api('/api/admin/config-cobro', { token: C.token });
  check('Un negocio NO puede ver los datos de cobro (403)', r.status === 403);
  r = await api('/api/admin/config-cobro', { token: adminToken });
  check('El administrador recibe su WhatsApp de cobro, sus instrucciones de pago y el enlace del panel', r.json.whatsapp_cobro === '34600123456' && /Bizum: 600 000 000\nIBAN/.test(r.json.instrucciones_pago) && /\/dashboard\.html$/.test(r.json.panel_url), JSON.stringify(r.json));

  /* ═══════════ Registro seguro ═══════════ */
  titulo('Registro: se limpian los datos que luego se muestran en los paneles');
  r = await api('/api/auth/registro', { method: 'POST', body: { nombre_empresa: 'Bar <img src=x onerror=alert(1)>', email: `xss-${Date.now()}@test.es`, password: 'clave-segura-123', telefono_whatsapp: '34600111222', plan: 'Starter' } });
  const nXss = await Negocio.findByPk(r.json.user.id);
  check('El nombre se guarda sin < ni > (no se puede inyectar HTML en los paneles)', r.status === 201 && !/[<>]/.test(nXss.nombre_empresa), nXss?.nombre_empresa);
  r = await api('/api/auth/registro', { method: 'POST', body: { nombre_empresa: 'Bar', email: 'no-es-un-email', password: 'clave-segura-123', telefono_whatsapp: '34600111222' } });
  check('Un email inválido se rechaza', r.status === 400);
  r = await api('/api/auth/registro', { method: 'POST', body: { nombre_empresa: '<>', email: `corto-${Date.now()}@test.es`, password: 'clave-segura-123', telefono_whatsapp: '34600111222' } });
  check('Un nombre que queda vacío tras limpiarlo se rechaza', r.status === 400);

  /* ═══════════ Stripe (opcional, ya construido) ═══════════ */
  titulo('Stripe (opcional): webhook firmado, registro y aviso');
  await dormir(500); avisos.length = 0; correos.length = 0;
  const soloPagos = () => avisos.filter(a => /PAGO RECIBIDO/.test(a));
  const Stripe = (await import('stripe')).default;
  const U = await registrar('Bar Mejora', 'Starter');
  const aleat = () => Math.random().toString(36).slice(2);
  const sesion = (extra = {}) => ({ id: 'cs_test_' + aleat(), object: 'checkout.session', mode: 'subscription', status: 'complete', payment_status: 'paid',
    amount_total: 2500, currency: 'eur', invoice: 'in_test_1', customer_email: U.email,
    customer_details: { name: 'Juan Pérez', email: U.email, phone: null }, metadata: { negocio_id: U.id, plan: 'Pro', tipo: 'suscripcion' }, ...extra });
  const evento = (type, obj) => JSON.stringify({ id: 'evt_' + aleat(), object: 'event', type, data: { object: obj } });
  const enviar = (payload, secret = ENV.STRIPE_WEBHOOK_SECRET) => fetch(BASE + '/webhooks/stripe', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': Stripe.webhooks.generateTestHeaderString({ payload, secret }) }, body: payload });
  const evPago = evento('checkout.session.completed', sesion());
  check('Firma falsa → rechazado y sin cambios', (await enviar(evPago, 'whsec_falso')).status === 400 && (await Negocio.findByPk(U.id)).estado_suscripcion === 'Pendiente_Impresion' && soloPagos().length === 0);
  check('Firma correcta → aceptado', (await enviar(evPago)).status === 200);
  const nU = await Negocio.findByPk(U.id);
  check('Tras pagar pasa a Business, activo y con fecha de próximo pago', nU.plan_actual === 'Pro' && nU.estado_suscripcion === 'Activo' && !!nU.fecha_proximo_pago);
  check('Se registra el pago y llega UN aviso con negocio, plan, importe y contacto', (await Pago.count({ where: { negocio_id: U.id } })) === 1 && soloPagos().length === 1 && /Bar Mejora/.test(soloPagos()[0]) && /25,00/.test(soloPagos()[0]) && /Juan Pérez/.test(soloPagos()[0]), JSON.stringify(soloPagos()));
  const cPago = correos.find(c => /Pago recibido/.test(c.subject || ''));
  check('El email de aviso sale por Resend hacia AVISOS_EMAIL (no al correo de login del admin)', cPago?.to?.[0] === 'avisos@test.es' && cPago.from === 'onboarding@resend.dev' && !correos.some(c => c.to?.includes('admin@test.es')));
  await enviar(evPago);
  await enviar(evento('invoice.payment_succeeded', { id: 'in_test_1', amount_paid: 2500, currency: 'eur', billing_reason: 'subscription_create', customer_email: U.email, subscription_details: { metadata: { negocio_id: U.id, plan: 'Pro', tipo: 'suscripcion' } } }));
  check('Reenvíos y la factura del mismo cobro no duplican nada', soloPagos().length === 1 && (await Pago.count({ where: { negocio_id: U.id } })) === 1);
  await enviar(evento('invoice.payment_succeeded', { id: 'in_test_2', amount_paid: 2500, currency: 'eur', billing_reason: 'subscription_cycle', customer_email: U.email, subscription_details: { metadata: { negocio_id: U.id, plan: 'Pro', tipo: 'suscripcion' } } }));
  check('Una renovación genera un aviso nuevo, marcado como renovación', soloPagos().length === 2 && /Renovación/.test(soloPagos()[1]));
  const U2 = await registrar('Bar Fallback', 'Starter');
  const s2 = sesion({ id: 'cs_test_fb1', invoice: 'in_test_9', amount_total: 3500, customer_email: U2.email, metadata: { negocio_id: U2.id, plan: 'Business', tipo: 'suscripcion' } });
  const antesAv = soloPagos().length;
  check('Desde la página de pago correcto se activa el plan sin depender del webhook', (await procesarSesionSuscripcion(s2)).ok && (await Negocio.findByPk(U2.id)).plan_actual === 'Business');
  await procesarSesionSuscripcion(s2);
  check('Repetirlo no duplica el aviso', soloPagos().length === antesAv + 1 && /35,00/.test(soloPagos()[antesAv]));
  const U3 = await registrar('Bar Sin Pagar', 'Starter');
  check('Una sesión NO pagada no cambia nada', !(await procesarSesionSuscripcion(sesion({ id: 'cs_np', invoice: null, payment_status: 'unpaid', metadata: { negocio_id: U3.id, plan: 'Pro', tipo: 'suscripcion' } }))).ok && (await Negocio.findByPk(U3.id)).estado_suscripcion === 'Pendiente_Impresion');

  titulo('Panel admin: pestaña Pagos');
  r = await api('/api/admin/pagos');
  check('Sin sesión no se ven los pagos (401)', r.status === 401);
  check('Un negocio NO puede ver los pagos (403)', (await api('/api/admin/pagos', { token: B.token })).status === 403);
  r = await api('/api/admin/pagos', { token: adminToken });
  check('El total cobrado es la suma real de todos los pagos', r.status === 200 && r.json.resumen.total_centimos === (await Pago.sum('importe_centimos')) && r.json.resumen.num_pagos === (await Pago.count()), JSON.stringify(r.json.resumen));
  check('Los cobros confirmados desde el panel aparecen en la lista', r.json.pagos.some(p => p.negocio === 'Bar Pagador' && p.tipo === 'Suscripcion' && p.importe_centimos === 5999));
  r = await api('/health');
  check('/health informa de la versión', /^\d+\.\d+\.\d+$/.test(r.json.version), JSON.stringify(r.json));

  /* ═══════════ Limpieza ═══════════ */
  titulo('Limpieza de datos de prueba (solo queda el administrador)');
  await Vendedor.create({ nombre: 'Vendedor Prueba', email: 'v@test.es', telefono: '34600999888', codigo: 'VEND1', estado: 'Activo', password_hash: 'clave-vendedor-123' });
  check('Un negocio no puede usar la limpieza (403)', (await api('/api/admin/limpieza', { method: 'POST', token: B.token, body: { confirmacion: 'BORRAR TODO' } })).status === 403);
  r = await api('/api/admin/limpieza', { token: adminToken });
  check('La consulta previa dice qué se borraría, sin borrar', r.json.permitida === true && r.json.conteos.negocios > 5 && r.json.conteos.pagos > 3 && r.json.conteos.vendedores === 1 && r.json.conteos.qrs > 5 && r.json.conteos.escaneos > 10 && r.json.conteos.participaciones > 5 && (await Negocio.count()) === r.json.conteos.negocios, JSON.stringify(r.json.conteos));
  r = await api('/api/admin/limpieza', { method: 'POST', token: adminToken, body: { confirmacion: 'borrar' } });
  check('Sin escribir exactamente BORRAR TODO no se borra (400)', r.status === 400 && (await Negocio.count()) > 5);
  r = await api('/api/admin/limpieza', { method: 'POST', token: adminToken, body: { confirmacion: 'BORRAR TODO' } });
  const d = r.json?.despues || {};
  check('Tras la limpieza no queda ningún dato de prueba', r.status === 200 && Object.values(d).every(v => v === 0), JSON.stringify(r.json));
  check('La cuenta de administrador se conserva y sigue entrando', (await SuperAdmin.count()) === 1 && (await api('/api/auth/login', { method: 'POST', body: { email: 'admin@test.es', password: 'clave-admin-123456' } })).status === 200);

  console.log(`\n══════════════════════════════════\n  ${ok} correctas · ${fallos} fallos\n══════════════════════════════════`);
  await sequelize.close();
} catch (e) {
  fallos++;
  console.error('\n💥 Error en las pruebas:', e);
} finally {
  server.kill();
  if (server2) server2.kill();
  mock.close();
  mockBrevo.close();
  try { rmSync(DB, { force: true }); } catch { /* nada */ }
  process.exit(fallos ? 1 : 0);
}
