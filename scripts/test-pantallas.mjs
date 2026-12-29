/**
 * Simulación de pantallas con un navegador simulado (jsdom): lo que ve el cliente al escanear,
 * el panel del negocio y el panel del administrador, contra un servidor real con base temporal.
 *
 *   npm install --no-save jsdom     (solo para estas pruebas; no se añade al proyecto)
 *   node scripts/test-pantallas.mjs
 */
import { spawn } from 'child_process';
import { rmSync } from 'fs';
import { fileURLToPath } from 'url';
import { JSDOM, VirtualConsole } from 'jsdom';

const PROY = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const PORT = 3000, BASE = `http://localhost:${PORT}`;
const DB = `/tmp/pantallas-${Date.now()}.sqlite`;
const ENV = { ...process.env, PORT: String(PORT), DB_STORAGE: DB, JWT_SECRET: 'test-secret-local-test-secret-local-1234', PUBLICO_MAX_POR_MINUTO: '1000', PUBLICO_MAX_VISITAS_POR_MINUTO: '5000', NODE_ENV: 'test',
  ADMIN_EMAIL: 'admin@test.es', WHATSAPP_COBRO: '34600123456', COBRO_INSTRUCCIONES: 'Bizum: 600 000 000\\nIBAN: ES00 0000' };
delete ENV.DATABASE_URL; delete ENV.RENDER; delete ENV.PERMITIR_LIMPIEZA; Object.assign(process.env, ENV);
let ok = 0, fallos = 0;
const check = (n, c, x = '') => { c ? (ok++, console.log('  ✅', n)) : (fallos++, console.log('  ❌', n, x)); };
const titulo = t => console.log('\n──', t);
const dormir = ms => new Promise(r => setTimeout(r, ms));
async function esperar(fn, ms = 8000) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = fn(); if (v) return v; } catch {} await dormir(100); } return null; }

const api = async (p, { method = 'GET', body, token } = {}) => {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
async function abrir(ruta, sesion) {
  const errores = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Could not load script|tailwind is not defined|Not implemented|net::|ENOTFOUND|EAI_AGAIN|getContext/.test(e.message)) errores.push(e.message); });
  const dom = await JSDOM.fromURL(BASE + ruta, {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.fetch = (u, o) => fetch(new URL(u, w.location.href), o);
      w.matchMedia = () => ({ matches: false });
      w.confirm = () => true;
      if (sesion) { w.sessionStorage.setItem('qr_saas_token', sesion.token); w.sessionStorage.setItem('qr_saas_user', JSON.stringify(sesion.user)); }
    }
  });
  dom.errores = errores; return dom;
}
async function registrar(nombre, plan) {
  const email = `${nombre.replace(/\W/g, '').toLowerCase()}-${Date.now()}@t.es`;
  const r = await api('/api/auth/registro', { method: 'POST', body: { nombre_empresa: nombre, email, password: 'clave-segura-123', telefono_whatsapp: '34600111222', plan } });
  return { token: r.json.token, user: r.json.user };
}
const server = spawn('node', ['src/app.js'], { cwd: PROY, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
let salida = ''; server.stdout.on('data', d => salida += d); server.stderr.on('data', d => salida += d);

try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/health')).ok) break; } catch {} await dormir(250); }
  const { Negocio, SuperAdmin, Pago, SolicitudPago } = await import(PROY + '/src/models/index.js');
  const mes = () => new Date(Date.now() + 30 * 86400000);
  const textoDe = href => decodeURIComponent(String(href).split('?text=')[1] || '');

  /* ═════════ A) Lo que ve el CLIENTE ═════════ */
  titulo('Cliente: ruleta en la página pública');
  const pro = await registrar('Bar Prueba', 'Pro');
  await Negocio.update({ estado_suscripcion: 'Activo', nombre_empresa: 'Bar <b>Prueba</b>', fecha_proximo_pago: mes() }, { where: { id: pro.user.id } });
  const premios = [{ texto: 'Postre gratis', probabilidad: 100, es_premio: true, tope_dia: 100 }, ...Array.from({ length: 5 }, (_, i) => ({ texto: `Sigue ${i}`, probabilidad: 0, es_premio: false }))];
  let r = await api('/api/negocio/qrs', { method: 'POST', token: pro.token, body: { tipo_destino: 'Ruleta', nombre: 'Ventana', datos: { premios, enlaces: [{ etiqueta: 'Carta', url: 'https://carta.test', icono: 'pdf' }] } } });
  const idRuleta = r.json.qr.id;

  let dom = await abrir(`/r/${idRuleta}`);
  let d = dom.window.document;
  check('Carga la página y dibuja la ruleta', await esperar(() => d.querySelectorAll('#rueda path').length === 6));
  check('Nombre del negocio mostrado como texto (sin ejecutar HTML)', d.getElementById('negocio').textContent === 'Bar <b>Prueba</b>' && !d.querySelector('#negocio b'));
  check('Fondo NEGRO detrás de la ruleta', /rgb\(0, 0, 0\)|#000|black/.test(d.getElementById('panel-rueda').getAttribute('style')), d.getElementById('panel-rueda').getAttribute('style'));
  check('Colores vivos en las casillas (morado → #8B5CF6)', [...d.querySelectorAll('#rueda path')].some(p => p.getAttribute('fill') === '#8B5CF6'));
  check('Las 6 casillas llevan sus textos', [...d.querySelectorAll('#rueda text')].some(t => t.textContent === 'Postre gratis'));
  const btnJugar = [...d.querySelectorAll('button')].find(b => b.textContent === 'Quiero jugar');
  check('Hay botón "Quiero jugar" y aún no pide datos', !!btnJugar && !d.getElementById('f-tel'));
  btnJugar.click();
  check('Formulario con nombre, apellido y móvil', !!(d.getElementById('f-nombre') && d.getElementById('f-apellido') && d.getElementById('f-tel')));
  check('La casilla de consentimiento NO viene marcada', d.getElementById('f-ok').checked === false);
  check('Muestra el texto de consentimiento del negocio', /Acepto que Bar <b>Prueba<\/b> guarde mis datos/.test(d.querySelector('label span').textContent));
  check('El campo se llama "WhatsApp" y muestra el prefijo +34', /Tu WhatsApp/.test(d.querySelector('label[for=f-tel]').textContent) && d.getElementById('f-tel').previousElementSibling.textContent === '+34' && !/Móvil/.test(d.getElementById('contenido').textContent));
  const tel = d.getElementById('f-tel'), ayuda = () => d.getElementById('f-tel-ayuda');
  const escribir = v => { tel.value = v; tel.dispatchEvent(new dom.window.Event('input')); };
  escribir('912345678');
  check('Un fijo (91…) se avisa al momento en rojo', /fijos/.test(ayuda().textContent) && ayuda().className.includes('text-red-600'));
  escribir('6123');
  check('Mientras escribe indica cuántos dígitos faltan', /Faltan 5 dígitos/.test(ayuda().textContent));
  escribir('612 345 678');
  check('Un móvil válido se confirma en verde', /Número válido/.test(ayuda().textContent) && ayuda().className.includes('text-green-700'));
  escribir('+34 612 345 678');
  check('Con +34 también vale y avisa de que no hace falta', /Número válido/.test(ayuda().textContent) && /No hace falta/.test(ayuda().textContent));
  escribir('');
  const enviar = () => [...d.querySelectorAll('button')].find(b => /Girar la ruleta|Girando/.test(b.textContent));
  const rellenar = (n, a, t) => { d.getElementById('f-nombre').value = n; d.getElementById('f-apellido').value = a; d.getElementById('f-tel').value = t; };
  rellenar('Ana', 'López', '612345678'); enviar().click();
  check('Sin marcar la casilla → no deja jugar', /casilla/.test(d.getElementById('f-err').textContent));
  d.getElementById('f-ok').checked = true; rellenar('Ana', 'López', '912345678'); enviar().click();
  check('Intentar enviar un fijo → error claro y no se juega', /fijos/.test(d.getElementById('f-err').textContent) && !!d.getElementById('f-tel'));
  rellenar('Ana', 'López', '612 345 678'); enviar().click();
  check('La ruleta gira (se aplica la rotación)', await esperar(() => /rotate\(/.test(d.getElementById('rueda').style.transform)));
  const res = await esperar(() => /Has ganado/.test(d.getElementById('contenido').textContent) && d.getElementById('contenido').textContent, 9000);
  check('Muestra "Has ganado" y el premio', !!res && /Postre gratis/.test(res));
  check('Muestra el código del cupón', /[A-Z]{2,4}-[A-Z0-9]{4}/.test(d.getElementById('contenido').textContent));
  check('Avisa de que está sujeto a disponibilidad, horario y aforo', /sujeta a disponibilidad, horario y aforo/.test(d.getElementById('contenido').textContent));
  check('Aclara que solo vale hoy hasta las 23:59', /solo hoy, hasta las 23:59/.test(d.getElementById('contenido').textContent));
  check('Tras jugar aparece el menú (Carta)', [...d.querySelectorAll('a')].some(a => a.textContent.includes('Carta') && a.href === 'https://carta.test/' && a.rel.includes('noopener')));
  check('El formulario desaparece tras jugar', !d.getElementById('f-tel'));
  check('Sin errores de JavaScript en la página', dom.errores.length === 0, dom.errores.join(' | '));
  dom.window.close();

  dom = await abrir(`/r/${idRuleta}`); d = dom.window.document;
  await esperar(() => [...d.querySelectorAll('button')].find(b => b.textContent === 'Quiero jugar')); [...d.querySelectorAll('button')].find(b => b.textContent === 'Quiero jugar').click();
  d.getElementById('f-nombre').value = 'Ana'; d.getElementById('f-apellido').value = 'López'; d.getElementById('f-tel').value = '612345678'; d.getElementById('f-ok').checked = true;
  [...d.querySelectorAll('button')].find(b => b.textContent === 'Girar la ruleta').click();
  check('Mismo móvil, mismo día → "Ya has jugado hoy" (y el menú sigue visible)', await esperar(() => /Ya has jugado hoy/.test(d.getElementById('contenido').textContent)) && [...d.querySelectorAll('a')].some(a => a.textContent.includes('Carta')));
  dom.window.close();

  titulo('Cliente: premios agotados (aviso desde el principio)');
  const p1 = [{ texto: 'Café gratis', probabilidad: 100, es_premio: true, tope_dia: 1 }, ...Array.from({ length: 5 }, (_, i) => ({ texto: `Nada ${i}`, probabilidad: 0, es_premio: false }))];
  await api('/api/negocio/qrs/' + idRuleta, { method: 'DELETE', token: pro.token });
  r = await api('/api/negocio/qrs', { method: 'POST', token: pro.token, body: { tipo_destino: 'Ruleta', nombre: 'Tope 1', datos: { premios: p1, enlaces: [{ etiqueta: 'Web', url: 'https://web.test', icono: 'web' }] } } });
  const idTope = r.json.qr.id;
  await api(`/api/publico/qr/${idTope}/jugar`, { method: 'POST', body: { nombre: 'Luis', apellido: 'Gil', telefono: '699000111', consentimiento: true } });
  dom = await abrir(`/r/${idTope}`); d = dom.window.document;
  check('Avisa "Hoy ya no quedan premios" SIN pedir datos de juego', await esperar(() => /Hoy ya no quedan premios/.test(d.getElementById('contenido').textContent)) && !d.getElementById('f-apellido'));
  check('Ofrece "Avísame" y muestra el menú', [...d.querySelectorAll('button')].some(b => /Avísame/.test(b.textContent)) && [...d.querySelectorAll('a')].some(a => a.textContent.includes('Web')));
  [...d.querySelectorAll('button')].find(b => /Avísame/.test(b.textContent)).click();
  d.getElementById('f-nombre').value = 'Marta'; d.getElementById('f-tel').value = '655443322'; d.getElementById('f-ok').checked = true;
  [...d.querySelectorAll('button')].find(b => b.textContent === 'Avisarme').click();
  check('Guarda el aviso y confirma al cliente', await esperar(() => /Te avisaremos/.test(d.getElementById('contenido').textContent)));
  dom.window.close();

  titulo('Cliente: página de texto/clave');
  r = await api('/api/negocio/qrs', { method: 'POST', token: pro.token, body: { tipo_destino: 'Texto', nombre: 'Wifi', datos: { titulo: 'Wifi del local', items: [{ etiqueta: 'Red', valor: 'BARU' }, { etiqueta: 'Clave', valor: 'abc12345' }] } } });
  dom = await abrir(`/r/${r.json.qr.id}`); d = dom.window.document;
  check('Texto: muestra título, datos y botones Copiar', await esperar(() => /Wifi del local/.test(d.getElementById('contenido').textContent)) && d.body.textContent.includes('abc12345') && [...d.querySelectorAll('button')].filter(b => b.textContent === 'Copiar').length === 2);
  dom.window.close();

  titulo('Cliente: agentes comerciales (elige con quién hablar por WhatsApp)');
  r = await api('/api/negocio/qrs', { method: 'POST', token: pro.token, body: { tipo_destino: 'Contactos', nombre: 'Equipo', datos: { titulo: 'Habla con nuestro equipo', contactos: [{ nombre: 'Ana <b>Gil</b>', cargo: 'Ventas', telefono: '612 345 671', mensaje: 'Hola Ana, vengo del QR' }, { nombre: 'Luis Pérez', cargo: 'Reservas', telefono: '+34 622 345 678', mensaje: '' }] } } });
  const idContactos = r.json.qr.id;
  dom = await abrir(`/r/${idContactos}`); d = dom.window.document;
  check('Muestra el título y una tarjeta por agente (nombre y cargo como texto)', await esperar(() => /Habla con nuestro equipo/.test(d.getElementById('contenido').textContent)) && /Ana iGil\/i|Ana/.test(d.getElementById('contenido').textContent) && /Ventas/.test(d.getElementById('contenido').textContent) && /Reservas/.test(d.getElementById('contenido').textContent) && !d.querySelector('#contenido b'));
  const botonesWa = [...d.querySelectorAll('#contenido a')].filter(a => /Escribir por WhatsApp/.test(a.textContent));
  check('Cada agente tiene su botón verde que abre SU WhatsApp con el mensaje ya escrito', botonesWa.length === 2 && botonesWa[0].href.startsWith('https://wa.me/34612345671?text=') && textoDe(botonesWa[0].href) === 'Hola Ana, vengo del QR' && botonesWa[1].href.startsWith('https://wa.me/34622345678?text=') && /código QR/.test(textoDe(botonesWa[1].href)) && botonesWa[0].rel.includes('noopener'));
  check('Sin errores de JavaScript en la página de agentes', dom.errores.length === 0, dom.errores.join(' | '));
  dom.window.close();
  await api('/api/negocio/qrs/' + idContactos, { method: 'DELETE', token: pro.token });

  titulo('Cliente: premio canjeable en una hora');
  const ph = [{ texto: 'Café gratis', probabilidad: 100, es_premio: true, tope_dia: 50 }, ...Array.from({ length: 5 }, (_, i) => ({ texto: `Nada ${i}`, probabilidad: 0, es_premio: false }))];
  r = await api('/api/negocio/qrs', { method: 'POST', token: pro.token, body: { tipo_destino: 'Ruleta', nombre: 'Una hora', datos: { premios: ph, validez: 'hora' } } });
  dom = await abrir(`/r/${r.json.qr.id}`); d = dom.window.document;
  await esperar(() => [...d.querySelectorAll('button')].find(b => b.textContent === 'Quiero jugar')); [...d.querySelectorAll('button')].find(b => b.textContent === 'Quiero jugar').click();
  d.getElementById('f-nombre').value = 'Rosa'; d.getElementById('f-apellido').value = 'Gil'; d.getElementById('f-tel').value = '622333444'; d.getElementById('f-ok').checked = true;
  [...d.querySelectorAll('button')].find(b => b.textContent === 'Girar la ruleta').click();
  const txtH = await esperar(() => /Has ganado/.test(d.getElementById('contenido').textContent) && d.getElementById('contenido').textContent, 9000);
  check('Con canje en una hora dice "Canjéalo ahora mismo: tienes hasta las HH:MM (1 hora)"', /Canjéalo ahora mismo: tienes hasta las \d{2}:\d{2} \(1 hora\)/.test(txtH || ''), txtH);
  check('…y NO dice "solo hoy hasta las 23:59" y mantiene el aviso de aforo', !/hasta las 23:59/.test(txtH || '') && /aforo del local/.test(txtH || ''));
  dom.window.close();

  /* ═════════ B) Lo que ve el DUEÑO ═════════ */
  await SuperAdmin.create({ email: 'admin@test.es', password_hash: 'clave-admin-123456', nombre: 'Admin' });
  const adm = await api('/api/auth/login', { method: 'POST', body: { email: 'admin@test.es', password: 'clave-admin-123456' } });

  titulo('Dueño Starter: pendiente de pago → "Activar por WhatsApp" → confirmación');
  const basico = await registrar('Bar Starter', 'Starter');
  dom = await abrir('/dashboard.html', basico); d = dom.window.document;
  const panel = await esperar(() => /Plan Starter/.test(d.getElementById('qr-panel')?.textContent || '') && d.getElementById('qr-panel').textContent, 9000);
  check('Muestra "Plan Starter" con 1 QR permitido', !!panel && /1 de 1 QR usados/.test(panel));
  check('Dice que está pendiente de pago (insignia y aviso)', d.getElementById('badge-estado').textContent === 'Pendiente de pago' && !d.getElementById('banner-pendiente').classList.contains('hidden') && /Tu QR aún no está activo/.test(d.getElementById('banner-pendiente').textContent));
  check('La insignia del plan dice "Starter"', d.getElementById('badge-plan').textContent === 'Starter');
  check('Ya no hay rastro del plan gratuito, de la prueba ni de Revolut', !/gratuit|prueba|60 días|Revolut|Ya he pagado/i.test(d.body.textContent));
  dom.window.abrirPago();
  await esperar(() => d.querySelectorAll('input[name="plan-pago"]').length === 3);
  const tarjetas = d.getElementById('pago-contenido').textContent;
  check('El cuadro de pago ofrece Starter 29,99 €, Business 59,99 € y Premium 99,99 €', /Starter/.test(tarjetas) && /Business/.test(tarjetas) && /Premium/.test(tarjetas) && /29,99 €/.test(tarjetas) && /59,99 €/.test(tarjetas) && /99,99 €/.test(tarjetas));
  check('Muestra los agentes comerciales de cada plan (5 y 20)', /5 agentes comerciales/.test(tarjetas) && /20 agentes comerciales/.test(tarjetas));
  check('Dice que no incluye la impresión de los QR ni IVA', /No incluye la impresión de códigos QR ni IVA/.test(tarjetas));
  check('NO quedan las opciones de Papel y Vinilo', !/Papel|Vinilo/.test(d.getElementById('modal-pago').textContent));
  const botonWa = () => d.getElementById('btn-whatsapp');
  check('El botón "Activar por WhatsApp" abre TU chat con el mensaje del plan ya escrito', botonWa().href.startsWith('https://wa.me/34600123456?text=') && /\*Starter\*/.test(textoDe(botonWa().href)) && /29,99 €\/mes, sin IVA/.test(textoDe(botonWa().href)) && /Bar Starter/.test(textoDe(botonWa().href)) && /REF-[0-9A-F]{6}/.test(textoDe(botonWa().href)) && /29,99 €/.test(botonWa().textContent) && botonWa().rel.includes('noopener'));
  dom.window.elegirPlanPago('Pro');
  check('Al elegir Business cambia el mensaje y el importe', /\*Business\*/.test(textoDe(botonWa().href)) && /59,99 €\/mes, sin IVA/.test(textoDe(botonWa().href)) && /59,99 €/.test(botonWa().textContent));
  dom.window.elegirPlanPago('Business');
  check('Con Premium, 99,99 €', /\*Premium\*/.test(textoDe(botonWa().href)) && /99,99 €/.test(botonWa().textContent));
  dom.window.elegirPlanPago('Pro');
  check('Muestra la referencia del negocio', /REF-[0-9A-F]{6}/.test(d.getElementById('pago-contenido').textContent));
  botonWa().click();
  check('Al pulsar el botón se deja la solicitud abierta en el panel del administrador', await esperar(() => /Solicitud abierta del plan Business/.test(d.getElementById('pago-contenido').textContent)));
  const solB = await SolicitudPago.findOne({ where: { negocio_id: basico.user.id } });
  check('Se guarda la solicitud del plan Business (59,99 €)', solB && solB.plan === 'Pro' && solB.importe_centimos === 5999 && solB.estado === 'Pendiente');
  check('Sin errores de JavaScript en el panel', dom.errores.length === 0, dom.errores.join(' | '));
  dom.window.close();

  let rc = await api(`/api/admin/solicitudes-pago/${solB.id}/confirmar`, { method: 'POST', token: adm.json.token });
  dom = await abrir('/dashboard.html', basico); d = dom.window.document;
  await esperar(() => /Plan Business/.test(d.getElementById('qr-panel')?.textContent || ''), 9000);
  check('Tras confirmar el administrador: Activo, plan Business y vencimiento visible', rc.status === 200 && d.getElementById('badge-estado').textContent === 'Activo' && d.getElementById('badge-plan').textContent === 'Business' && /Activo hasta el/.test(d.getElementById('qr-panel').textContent) && d.getElementById('banner-pendiente').classList.contains('hidden'));
  check('Ahora tiene hasta 5 QR y 5 agentes comerciales', /de 5 QR usados/.test(d.getElementById('qr-panel').textContent) && /0 de 5 agentes/.test(d.getElementById('qr-panel').textContent));
  dom.window.close();

  titulo('Dueño con plan Business: crear QR y configurar la ruleta desde el panel');
  await api('/api/negocio/qrs/' + idTope, { method: 'DELETE', token: pro.token });
  dom = await abrir('/dashboard.html', pro); d = dom.window.document; const W = dom.window;
  await esperar(() => /Plan Business/.test(d.getElementById('qr-panel')?.textContent || ''), 9000);
  const QRS = W.eval('QRS');
  QRS.nuevo();
  check('El selector muestra los 6 tipos de QR (incluye agentes comerciales)', !!(await esperar(() => d.querySelectorAll('#qr-modal button[onclick^="QRS.elegirTipo"]').length === 6 && true)) && /Agentes comerciales/.test(d.getElementById('qr-modal').textContent));
  QRS.elegirTipo('Ruleta');
  check('Formulario de ruleta con 6 casillas y valores por defecto', d.querySelectorAll('.fila-premio').length === 6 && d.querySelector('.fila-premio [data-k=texto]').value === '10 % dto.');
  d.getElementById('f-nombre').value = 'Ruleta ventana';
  d.querySelectorAll('.fila-premio [data-k=probabilidad]')[0].value = '50';
  d.getElementById('btn-guardar-qr').click();
  check('Probabilidades que no suman 100 → error claro en el modal', await esperar(() => /100/.test(d.getElementById('modal-error').textContent)));
  d.querySelectorAll('.fila-premio [data-k=probabilidad]')[0].value = '15';
  d.getElementById('btn-guardar-qr').click();
  check('Corrigiendo la suma, se crea la ruleta', await esperar(() => !d.getElementById('qr-modal')?.firstChild || !d.getElementById('modal-error')));
  await dormir(500);
  const lista = await api('/api/negocio/qrs', { token: pro.token });
  check('La ruleta existe en el servidor con 6 casillas', lista.json.qrs.some(q => q.tipo_destino === 'Ruleta' && q.nombre === 'Ruleta ventana' && q.datos.premios.length === 6));
  check('El panel muestra el contador "n de 5 QR usados"', /de 5 QR usados/.test(d.getElementById('qr-panel').textContent));
  check('Los QR llevan la dirección que da el servidor (no una fija)', lista.json.base_url === BASE);

  titulo('Dueño: agentes comerciales desde el panel');
  await api('/api/negocio/qrs/' + lista.json.qrs.find(q => q.nombre === 'Una hora').id, { method: 'DELETE', token: pro.token });
  await QRS.cargar();
  QRS.nuevo();
  QRS.elegirTipo('Contactos');
  check('El formulario de agentes tiene título, una fila y el cupo que queda (4 de 5 con una fila en pantalla)', !!d.getElementById('f-titulo') && d.querySelectorAll('.fila-contacto').length === 1 && /Te quedan 4 de 5 agentes/.test(d.getElementById('qr-modal').textContent));
  d.getElementById('f-nombre').value = 'Equipo ventas';
  const fila = () => d.querySelectorAll('.fila-contacto');
  fila()[0].querySelector('[data-k=nombre]').value = 'Ana';
  fila()[0].querySelector('[data-k=telefono]').value = '912345678';
  d.getElementById('btn-guardar-qr').click();
  check('Un teléfono fijo se rechaza con un aviso claro', await esperar(() => /Ana/.test(d.getElementById('modal-error').textContent) && /móvil/.test(d.getElementById('modal-error').textContent)), d.getElementById('modal-error')?.textContent);
  fila()[0].querySelector('[data-k=telefono]').value = '612 345 671';
  QRS.anadir('contactos');
  check('Al añadir un agente se conserva lo escrito', fila().length === 2 && fila()[0].querySelector('[data-k=nombre]').value === 'Ana' && fila()[0].querySelector('[data-k=telefono]').value === '612 345 671');
  fila()[1].querySelector('[data-k=nombre]').value = 'Luis'; fila()[1].querySelector('[data-k=telefono]').value = '622345678'; fila()[1].querySelector('[data-k=cargo]').value = 'Reservas';
  d.getElementById('btn-guardar-qr').click();
  await esperar(() => !d.getElementById('qr-modal')?.firstChild || !d.getElementById('modal-error'));
  await dormir(500);
  const trasC = await api('/api/negocio/qrs', { token: pro.token });
  const qc = trasC.json.qrs.find(q => q.tipo_destino === 'Contactos');
  check('Se guarda el QR de agentes con los móviles normalizados', qc && qc.datos.contactos.length === 2 && qc.datos.contactos[0].telefono === '34612345671' && qc.datos.contactos[1].cargo === 'Reservas', JSON.stringify(qc?.datos));
  check('La barra del plan cuenta los agentes usados (2 de 5)', await esperar(() => /2 de 5 agentes/.test(d.getElementById('qr-panel').textContent)));

  titulo('Dueño: canje en una hora y guardar sin enlaces');
  const rId = lista.json.qrs.find(q => q.tipo_destino === 'Ruleta' && q.nombre === 'Ruleta ventana').id;
  await QRS.cargar();
  const idxR = trasC.json.qrs.findIndex(q => q.id === rId);
  QRS.editar(idxR);
  const opciones = [...d.querySelectorAll('#f-validez option')].map(o => o.textContent);
  check('El selector de canje ofrece las dos opciones', opciones.length === 2 && opciones.some(o => /Solo el día en que se gana/.test(o)) && opciones.some(o => /Canjear ahora mismo: tienes hasta una hora/.test(o)), JSON.stringify(opciones));
  d.getElementById('f-validez').value = 'hora';
  QRS.anadir('enlaces');
  check('Al añadir un enlace el selector conserva lo elegido', d.getElementById('f-validez').value === 'hora' && d.querySelectorAll('.fila-enlace').length >= 1);
  d.getElementById('btn-guardar-qr').click();
  check('Con la fila de enlace vacía se puede guardar igual (sin error)', await esperar(() => !d.getElementById('modal-error')));
  await dormir(400);
  const tras = await api('/api/negocio/qrs', { token: pro.token });
  const rq = tras.json.qrs.find(q => q.id === rId);
  check('Quedó guardado "una hora" y sin enlaces', rq.datos.validez === 'hora' && rq.datos.enlaces.length === 0, JSON.stringify(rq.datos));

  titulo('Dueño: participantes, canje y métricas');
  await api('/api/negocio/qrs/' + rId, { method: 'PUT', token: pro.token, body: { nombre: 'Ruleta ventana', datos: { premios, enlaces: [] } } });
  await api(`/api/publico/qr/${rId}/jugar`, { method: 'POST', body: { nombre: 'Eva', apellido: 'Ruiz', telefono: '677889900', consentimiento: true } });
  W.cambiarTab('clientes');
  check('La pestaña Clientes lista a la participante con nombre y móvil', await esperar(() => /Eva Ruiz/.test(d.getElementById('tabla-part')?.textContent || '') && /677889900/.test(d.getElementById('tabla-part').textContent)));
  check('La tabla del panel usa la cabecera "WhatsApp" (ya no "Móvil")', /WhatsApp/.test(d.querySelector('#panel-participantes thead').textContent) && !/Móvil/.test(d.querySelector('#panel-participantes thead').textContent));
  check('Muestra el premio, el código y el estado Pendiente', /Postre gratis/.test(d.getElementById('tabla-part').textContent) && /Pendiente/.test(d.getElementById('tabla-part').textContent));
  d.querySelector('#tabla-part button').click();
  check('Al pulsar Canjear pasa a "Canjeado"', await esperar(() => /Canjeado/.test(d.getElementById('tabla-part').textContent)));
  d.getElementById('buscar-part').value = 'zzz'; QRS.pintarParticipantes();
  check('El buscador filtra', /Sin resultados/.test(d.getElementById('tabla-part').textContent));
  W.cambiarTab('metricas');
  const mApi = await api('/api/negocio/metricas', { token: pro.token });
  await esperar(() => d.getElementById('metric-clientes').textContent === String(mApi.json.total_clientes));
  const etiquetas = [...d.querySelectorAll('#tab-metricas p.text-sm')].map(x => x.textContent);
  check('Las tarjetas se llaman Escaneos hoy / Escaneos este mes / Clientes capturados', etiquetas.includes('Escaneos hoy') && etiquetas.includes('Escaneos este mes') && etiquetas.includes('Clientes capturados'), JSON.stringify(etiquetas));
  check('"Escaneos hoy" y "este mes" salen de los escaneos del día y del mes', d.getElementById('metric-escaneos').textContent === String(mApi.json.escaneos_hoy) && d.getElementById('metric-periodo').textContent === String(mApi.json.escaneos_mes));
  check('"Clientes capturados" cuenta a quien rellenó el formulario', d.getElementById('metric-clientes').textContent === String(mApi.json.total_clientes) && mApi.json.total_clientes >= 3, String(mApi.json.total_clientes));
  check('Sin errores de JavaScript', dom.errores.length === 0, dom.errores.join(' | '));
  dom.window.close();

  /* ═════════ C) ADMINISTRADOR ═════════ */
  titulo('Admin: pestaña Pagos');
  await registrar('Bar Pendiente', 'Pro');
  const raro = await registrar('Bar Negrita', 'Starter');
  await Negocio.update({ nombre_empresa: 'Bar <b>Negrita</b> & Cía' }, { where: { id: raro.user.id } });
  await api('/api/negocio/pago/solicitud', { method: 'POST', token: raro.token, body: { plan: 'Pro', pagador_nombre: 'Marta Soler' } });
  await Pago.create({ negocio_id: raro.user.id, tipo: 'Suscripcion', plan: 'Pro', importe_centimos: 1999, referencia: 'in_ui_1', pagador_nombre: '=HYPERLINK("http://x")', pagador_email: 'x@y.es' });
  await Pago.create({ negocio_id: raro.user.id, tipo: 'Impresion', material: 'Papel', importe_centimos: 1000, referencia: 'cs_ui_2', pagador_nombre: 'Marta Soler', pagador_telefono: '611000111' });
  dom = await abrir('/admin.html', { token: adm.json.token, user: adm.json.user }); d = dom.window.document;
  await esperar(() => typeof dom.window.cambiarTab === 'function');
  dom.window.cambiarTab('pagos');
  check('La pestaña Pagos existe en el menú', [...d.querySelectorAll('.tab-btn')].some(b => /Pagos/.test(b.textContent)));
  check('Muestra el total cobrado (89,98 €) y los 3 pagos', await esperar(() => /89,98/.test(d.getElementById('p-total').textContent) && d.getElementById('p-num').textContent === '3'), d.getElementById('p-total').textContent + ' / ' + d.getElementById('p-num').textContent);
  check('Muestra lo cobrado este mes y el desglose', /89,98/.test(d.getElementById('p-mes').textContent) && /Suscripciones 79,98/.test(d.getElementById('p-desglose').textContent) && /Impresiones 10,00/.test(d.getElementById('p-desglose').textContent));
  check('Lista los tres pagos con su concepto', d.querySelectorAll('#tabla-pagos tr').length === 3 && /Suscripción plan Pro/.test(d.getElementById('tabla-pagos').textContent) && /Impresión Papel/.test(d.getElementById('tabla-pagos').textContent));
  check('El nombre del negocio se muestra como texto (sin ejecutar HTML)', !d.querySelector('#tabla-pagos b') && /Bar <b>Negrita<\/b> & Cía/.test(d.getElementById('tabla-pagos').textContent));
  d.getElementById('buscar-pagos').value = 'marta'; dom.window.pintarPagos();
  check('El buscador filtra por contacto', d.querySelectorAll('#tabla-pagos tr').length === 1 && /Impresión Papel/.test(d.getElementById('tabla-pagos').textContent));
  check('El CSV neutraliza fórmulas peligrosas (=HYPERLINK…)', dom.window.celdaCsv('=HYPERLINK("x")').startsWith('"\'=') && dom.window.celdaCsv('a"b') === '"a""b"');
  d.getElementById('buscar-pagos').value = ''; dom.window.pintarPagos();

  titulo('Admin: activaciones solicitadas, mensajes de WhatsApp y limpieza');
  check('Aparece "Pagos por confirmar (1)"', await esperar(() => /Pagos por confirmar \(1\)/.test(d.getElementById('panel-solicitudes').textContent)));
  const pS = d.getElementById('panel-solicitudes').textContent;
  check('Muestra negocio, plan e importe como texto (sin ejecutar HTML)', /Business/.test(pS) && /59,99/.test(pS) && /Bar <b>Negrita<\/b>/.test(pS) && !d.querySelector('#panel-solicitudes b'));
  check('El resumen superior marca 1 pago por confirmar', d.getElementById('m-porconfirmar').textContent === '1');
  const waInstr = [...d.querySelectorAll('#panel-solicitudes a')].find(a => /Enviar instrucciones/.test(a.textContent));
  const tInstr = textoDe(waInstr.href);
  check('«Enviar instrucciones» abre el WhatsApp del negocio con plan, importe, TUS formas de pago y la referencia', waInstr.href.startsWith('https://wa.me/34600111222?text=') && /\*Business\*/.test(tInstr) && /59,99 € al mes \(no incluye IVA\)/.test(tInstr) && /Bizum: 600 000 000\nIBAN: ES00 0000/.test(tInstr) && /Referencia: REF-[0-9A-F]{6}/.test(tInstr), tInstr);
  [...d.querySelectorAll('#panel-solicitudes button')].find(b => b.textContent === 'Confirmar').click();
  check('Al confirmar desaparece de la lista', await esperar(() => /No hay pagos por confirmar/.test(d.getElementById('panel-solicitudes').textContent)));
  check('…y el cobro de 59,99 € se suma a los pagos (149,97 €)', await esperar(() => /149,97/.test(d.getElementById('p-total').textContent) && d.getElementById('p-num').textContent === '4'), d.getElementById('p-total').textContent);
  dom.window.cambiarTab('negocios');
  await esperar(() => d.querySelectorAll('#tabla-negocios tr').length >= 4);
  const filasN = d.getElementById('tabla-negocios').textContent;
  check('La lista de negocios muestra los nombres como texto (sin ejecutar HTML)', !d.querySelector('#tabla-negocios b') && /Bar <b>Negrita<\/b> & Cía/.test(filasN) && /Bar <b>Prueba<\/b>/.test(filasN));
  check('Muestra el plan por su nombre y el estado de pago real', /Business/.test(filasN) && /Activo · hasta/.test(filasN) && /Pendiente de pago/.test(filasN));
  const enlacesWa = [...d.querySelectorAll('#tabla-negocios a')];
  const waConf = enlacesWa.find(a => /Confirmación/.test(a.textContent) && /Negrita/.test(a.closest('tr').textContent));
  check('Junto a cada negocio activo hay «Confirmación»: su plan, hasta cuándo y el enlace del panel', !!waConf && /✅ ¡Listo! Tu plan \*Business\* está activo hasta el/.test(textoDe(waConf.href)) && /\/dashboard\.html/.test(textoDe(waConf.href)), textoDe(waConf?.href));
  const waPend = enlacesWa.find(a => /Instrucciones de pago/.test(a.textContent) && /Pendiente/.test(a.closest('tr').textContent));
  check('Y en los pendientes «Instrucciones de pago» con tu número de cobro y su precio', !!waPend && /\*Business\*/.test(textoDe(waPend.href)) && /59,99 €/.test(textoDe(waPend.href)) && /Bizum: 600 000 000/.test(textoDe(waPend.href)));
  check('Ya no existe la pestaña de pedidos de impresión', ![...d.querySelectorAll('.tab-btn')].some(b => /impresi/i.test(b.textContent)) && !d.getElementById('tab-pedidos'));
  check('El resumen: pagos por confirmar a 0', !!(await esperar(() => d.getElementById('m-porconfirmar').textContent === '0' || (dom.window.cargarMetricas(), false))));
  await dom.window.cargarLimpieza();
  check('La limpieza avisa de que está desactivada y de qué variable activar', /desactivada/.test(d.getElementById('limpieza-contenido').textContent) && /PERMITIR_LIMPIEZA/.test(d.getElementById('limpieza-contenido').textContent));
  check('Sin errores de JavaScript en el panel admin', dom.errores.length === 0, dom.errores.join(' | '));
  dom.window.close();

  console.log(`\n══════════════════════════════════\n  ${ok} correctas · ${fallos} fallos\n══════════════════════════════════`);
} catch (e) { fallos++; console.error('💥', e, '\n', salida.slice(-1500)); }
finally { server.kill(); try { rmSync(DB, { force: true }); } catch {} process.exit(fallos ? 1 : 0); }
