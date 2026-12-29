/**
 * API del dueño del negocio
 * GET/PUT /api/negocio/config-qr
 * GET     /api/negocio/contactos
 * GET     /api/negocio/metricas
 */

import { Router } from 'express';
import { Op } from 'sequelize';
import { requireAuth, requireNegocio } from '../../middleware/auth.js';
import { Negocio, ConfiguracionQR, ClienteCapturado, Escaneo, Participacion } from '../../models/index.js';
import { reglasPlan, tipoPermitido, estadoPago, TIPOS_QR, PLANES, inicioDiaMadrid, TZ, referenciaDe } from '../../services/planes.js';
import { PAIS } from '../../config/pais.js';
import { notificarAdmin } from '../../services/notificaciones.js';
import { SolicitudPago } from '../../models/index.js';
import {
  validarUrlDestino, validarDatosRuleta, validarDatosEnlaces, validarDatosTexto, validarDatosContactos,
  datosRuletaPorDefecto, estadoPremio
} from '../../services/ruleta.js';

const router = Router();

async function bloquearSuspendido(req, res, next) {
  try {
    if (req.user?.role !== 'negocio') return next();
    const negocio = await Negocio.findByPk(req.user.id, {
      attributes: ['estado_suscripcion']
    });
    if (negocio?.estado_suscripcion === 'Suspendido') {
      return res.status(403).json({
        error: 'Tu cuenta está suspendida. Contacta con soporte para reactivarla.'
      });
    }
    next();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
}

router.use(requireAuth, requireNegocio, bloquearSuspendido);

/**
 * GET /api/negocio/config-qr
 */
router.get('/config-qr', async (req, res) => {
  try {
    const qr = await ConfiguracionQR.findOne({
      where: { negocio_id: req.user.id, activo: true },
      order: [['created_at', 'ASC']]
    });

    const negocio = await Negocio.findByPk(req.user.id, {
      attributes: ['id', 'nombre_empresa', 'telefono_whatsapp', 'plan_actual', 'estado_suscripcion']
    });

    if (!qr) {
      return res.json({ qr: null, negocio });
    }

    // Decodificar mensaje para el frontend
    let mensajeDecoded = '';
    try {
      mensajeDecoded = decodeURIComponent(qr.mensaje_opciones_encoded);
    } catch {
      mensajeDecoded = qr.mensaje_opciones_encoded;
    }

    res.json({
      qr: {
        id: qr.id,
        tipo: qr.tipo,
        mensaje: mensajeDecoded,
        mensaje_encoded: qr.mensaje_opciones_encoded,
        mapeo_respuestas: qr.mapeo_respuestas || {},
        contador_escaneos: qr.contador_escaneos,
        nombre_interno: qr.nombre_interno
      },
      negocio
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * PUT /api/negocio/config-qr
 * Body: { telefono_whatsapp?, mensaje, mapeo_respuestas, nombre_interno? }
 */
router.put('/config-qr', async (req, res) => {
  try {
    const { telefono_whatsapp, mensaje, mapeo_respuestas, nombre_interno } = req.body;

    const negocio = await Negocio.findByPk(req.user.id);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    if (telefono_whatsapp) {
      const phoneClean = String(telefono_whatsapp).replace(/\D/g, '');
      await negocio.update({ telefono_whatsapp: phoneClean });
    }

    let qr = await ConfiguracionQR.findOne({
      where: { negocio_id: req.user.id, activo: true },
      order: [['created_at', 'ASC']]
    });

    const mensajeEncoded = mensaje
      ? encodeURIComponent(mensaje)
      : (qr?.mensaje_opciones_encoded || '');

    if (!qr) {
      qr = await ConfiguracionQR.create({
        negocio_id: req.user.id,
        tipo: 'Dinamico',
        mensaje_opciones_encoded: mensajeEncoded,
        mapeo_respuestas: mapeo_respuestas || {},
        nombre_interno: nombre_interno || 'QR Principal'
      });
    } else {
      await qr.update({
        mensaje_opciones_encoded: mensajeEncoded,
        mapeo_respuestas: mapeo_respuestas || qr.mapeo_respuestas,
        nombre_interno: nombre_interno || qr.nombre_interno
      });
    }

    res.json({
      ok: true,
      qr: {
        id: qr.id,
        mensaje_encoded: qr.mensaje_opciones_encoded,
        mapeo_respuestas: qr.mapeo_respuestas,
        contador_escaneos: qr.contador_escaneos
      },
      telefono: negocio.telefono_whatsapp,
      estado: negocio.estado_suscripcion
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/** Fecha/hora en Europe/Madrid (España) a partir de un Date o string ISO */
function madridParts(date) {
  const s = new Date(date).toLocaleString('sv-SE', { timeZone: 'Europe/Madrid' });
  // "2026-10-05 08:15:00"
  const [fecha, time] = s.split(' ');
  const hora = parseInt((time || '00').slice(0, 2), 10);
  return { fecha, hora };
}

function madridHoyFecha() {
  return new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Madrid' }).slice(0, 10);
}

/**
 * GET /api/negocio/contactos  (alias /api/contactos)
 */
router.get('/contactos', async (req, res) => {
  try {
    const contactos = await ClienteCapturado.findAll({
      where: { negocio_id: req.user.id },
      order: [['ultima_interaccion', 'DESC']],
      attributes: ['id', 'telefono_cliente', 'nombre_perfil_whatsapp', 'ultima_interaccion', 'veces_interactuado']
    });
    res.json({ contactos });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /api/negocio/contactos/prueba
 * Crea 1–3 clientes de demostración para ver la pestaña Clientes.
 */
router.post('/contactos/prueba', async (req, res) => {
  try {
    const muestras = [
      { telefono_cliente: '34600111222', nombre_perfil_whatsapp: 'Cliente Demo 1' },
      { telefono_cliente: '34600333444', nombre_perfil_whatsapp: 'María Prueba' },
      { telefono_cliente: '34600555666', nombre_perfil_whatsapp: 'Carlos Test' }
    ];
    const creados = [];
    for (const m of muestras) {
      const [row, created] = await ClienteCapturado.findOrCreate({
        where: { negocio_id: req.user.id, telefono_cliente: m.telefono_cliente },
        defaults: {
          negocio_id: req.user.id,
          telefono_cliente: m.telefono_cliente,
          nombre_perfil_whatsapp: m.nombre_perfil_whatsapp,
          ultima_interaccion: new Date(),
          veces_interactuado: 1
        }
      });
      if (!created) {
        await row.update({
          ultima_interaccion: new Date(),
          veces_interactuado: (row.veces_interactuado || 1) + 1
        });
      }
      creados.push(row);
    }
    res.json({ ok: true, contactos: creados.length, mensaje: 'Clientes de prueba añadidos' });
  } catch (error) {
    console.error('[Contactos prueba]', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/negocio/metricas
 * Horarios en zona Europe/Madrid
 */
router.get('/metricas', async (req, res) => {
  try {
    const negocioId = req.user.id;
    const dias = req.query.periodo === '30d' ? 30 : 7;

    // Escaneos de hoy y del mes en curso (hora de Madrid), contados desde los escaneos realmente registrados
    const ahoraM = new Date();
    const inicioHoy = inicioDiaMadrid(ahoraM);
    const ymdM = ahoraM.toLocaleDateString('sv-SE', { timeZone: TZ });
    const inicioMes = inicioDiaMadrid(new Date(`${ymdM.slice(0, 8)}01T12:00:00Z`));
    const [escaneosHoy, escaneosMes] = await Promise.all([
      Escaneo.count({ where: { negocio_id: negocioId, cuenta_negocio: true, scanned_at: { [Op.gte]: inicioHoy } } }),
      Escaneo.count({ where: { negocio_id: negocioId, cuenta_negocio: true, scanned_at: { [Op.gte]: inicioMes } } })
    ]);

    // Escaneos de toda la vida: suma de los contadores de TODOS los QR del negocio
    const todosQR = await ConfiguracionQR.findAll({ where: { negocio_id: negocioId }, attributes: ['contador_escaneos'], raw: true });
    const totalEscaneos = todosQR.reduce((s, q) => s + (Number(q.contador_escaneos) || 0), 0);

    // Clientes capturados: quien rellena el formulario de la ruleta + contactos del bot de WhatsApp.
    // Se cuenta cada móvil una sola vez aunque aparezca en varios sitios.
    const [deRuleta, deBot] = await Promise.all([
      Participacion.findAll({ where: { negocio_id: negocioId }, attributes: ['telefono'], raw: true }),
      ClienteCapturado.findAll({ where: { negocio_id: negocioId }, attributes: ['telefono_cliente'], raw: true })
    ]);
    const telefonos = new Set([...deRuleta.map(p => p.telefono), ...deBot.map(c => c.telefono_cliente)].filter(Boolean));
    const totalClientes = telefonos.size;

    // Desde medianoche de hace (dias-1) en Madrid → aprox. UTC
    const hoyMadrid = madridHoyFecha();
    const desde = new Date();
    desde.setUTCDate(desde.getUTCDate() - (dias + 1)); // margen amplio; filtramos por clave Madrid

    const escaneos = await Escaneo.findAll({
      where: {
        negocio_id: negocioId,
        cuenta_negocio: true,
        scanned_at: { [Op.gte]: desde }
      },
      attributes: ['scanned_at'],
      raw: true
    });

    // Etiquetas de los últimos N días en Madrid
    const porDiaMap = {};
    const labelsDia = [];
    for (let i = dias - 1; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = d.toLocaleString('sv-SE', { timeZone: 'Europe/Madrid' }).slice(0, 10);
      porDiaMap[key] = 0;
      labelsDia.push(key);
    }
    for (const e of escaneos) {
      const { fecha } = madridParts(e.scanned_at);
      if (porDiaMap[fecha] !== undefined) porDiaMap[fecha]++;
    }

    const diasSemana = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const por_dia = labelsDia.map(fecha => {
      const d = new Date(fecha + 'T12:00:00');
      return {
        fecha,
        label: diasSemana[d.getDay()] + ' ' + fecha.slice(8, 10),
        total: porDiaMap[fecha] || 0
      };
    });

    // Horas 0-23 en horario de España
    const porHoraArr = Array.from({ length: 24 }, (_, h) => ({ hora: h, total: 0 }));
    for (const e of escaneos) {
      const { fecha, hora } = madridParts(e.scanned_at);
      if (labelsDia.includes(fecha) && hora >= 0 && hora < 24) {
        porHoraArr[hora].total++;
      }
    }

    const totalPeriodo = labelsDia.reduce((s, f) => s + (porDiaMap[f] || 0), 0);
    const escaneos_semana = por_dia.slice(-7).map(d => d.total);

    res.json({
      escaneos_hoy: escaneosHoy,
      escaneos_mes: escaneosMes,
      total_escaneos: totalEscaneos,
      total_clientes: totalClientes,
      total_periodo: totalPeriodo,
      periodo_dias: dias,
      zona: 'Europe/Madrid',
      por_dia,
      por_hora: porHoraArr,
      escaneos_semana
    });
  } catch (error) {
    console.error('[Metricas]', error);
    res.status(500).json({ error: error.message });
  }
});


/* ═════════════ Plan, QR y participantes ═════════════ */

function infoPlan(negocio, usados, agentesUsados = 0) {
  const reglas = reglasPlan(negocio.plan_actual);
  const pago = estadoPago(negocio);
  return {
    plan: negocio.plan_actual,
    nombre_plan: reglas.nombre,
    max_qr: reglas.maxQR,
    qr_usados: usados,
    tipos_permitidos: reglas.tipos,
    max_enlaces_ruleta: reglas.maxEnlacesRuleta,
    max_enlaces_pagina: reglas.maxEnlacesPagina,
    max_agentes: reglas.maxAgentes,
    agentes_usados: agentesUsados,
    ruleta: reglas.ruleta,
    metricas_completas: reglas.metricas,
    pago: { estado: pago.estado, vence: pago.vence, dias_restantes: pago.diasRestantes }
  };
}

function qrPublico(q) {
  return {
    id: q.id,
    nombre: q.nombre_interno,
    tipo_destino: q.tipo_destino,
    url_destino: q.url_destino,
    mensaje: (() => { try { return decodeURIComponent(q.mensaje_opciones_encoded || ''); } catch { return q.mensaje_opciones_encoded || ''; } })(),
    datos: q.datos || null,
    escaneos: q.contador_escaneos,
    creado: q.created_at
  };
}

/** Agentes comerciales ya usados en los QR "Contactos" del negocio (se puede excluir uno al editarlo) */
async function agentesEnUso(negocioId, excluirQrId = null) {
  const qrs = await ConfiguracionQR.findAll({
    where: { negocio_id: negocioId, activo: true, tipo_destino: 'Contactos', ...(excluirQrId ? { id: { [Op.ne]: excluirQrId } } : {}) }
  });
  return qrs.reduce((suma, q) => suma + (q.datos?.contactos?.length || 0), 0);
}

/** Lo que cada tipo necesita guardar. Devuelve { campos } o { error } */
function camposSegunTipo(tipo, body, reglas, agentes = { libres: 0 }) {
  if (tipo === 'WhatsApp') {
    const mensaje = String(body.mensaje || '').trim().slice(0, 1000);
    return { campos: { mensaje_opciones_encoded: encodeURIComponent(mensaje), url_destino: null, datos: null } };
  }
  if (tipo === 'Enlace') {
    const url = validarUrlDestino(body.url_destino);
    if (!url) return { error: 'Escribe una dirección web válida que empiece por https://' };
    return { campos: { mensaje_opciones_encoded: '', url_destino: url, datos: null } };
  }
  if (tipo === 'Enlaces') {
    const r = validarDatosEnlaces(body.datos, reglas.maxEnlacesPagina);
    return r.error ? r : { campos: { mensaje_opciones_encoded: '', url_destino: null, datos: r.datos } };
  }
  if (tipo === 'Contactos') {
    const r = validarDatosContactos(body.datos, { maxTotal: reglas.maxAgentes, libres: agentes.libres });
    return r.error ? r : { campos: { mensaje_opciones_encoded: '', url_destino: null, datos: r.datos } };
  }
  if (tipo === 'Texto') {
    const r = validarDatosTexto(body.datos);
    return r.error ? r : { campos: { mensaje_opciones_encoded: '', url_destino: null, datos: r.datos } };
  }
  if (tipo === 'Ruleta') {
    const r = validarDatosRuleta(body.datos || datosRuletaPorDefecto(), { maxEnlaces: reglas.maxEnlacesRuleta });
    return r.error ? r : { campos: { mensaje_opciones_encoded: '', url_destino: null, datos: r.datos } };
  }
  return { error: 'Tipo de QR no válido' };
}

/** Mientras no se pague se puede preparar todo; con el pago vencido o la cuenta suspendida, no */
async function bloquearSiNoPuedeEditar(req, res, next) {
  const negocio = await Negocio.findByPk(req.user.id);
  const { estado } = estadoPago(negocio);
  if (estado === 'vencido') return res.status(403).json({ error: 'Tu plan ha vencido. Realiza el pago para volver a editar tus QR.' });
  if (estado === 'suspendido') return res.status(403).json({ error: 'Tu cuenta está suspendida. Contacta con el administrador.' });
  req.negocio = negocio;
  next();
}

/** GET /api/negocio/qrs → lista de QR + información del plan */
router.get('/qrs', async (req, res) => {
  try {
    const negocio = await Negocio.findByPk(req.user.id);
    const qrs = await ConfiguracionQR.findAll({
      where: { negocio_id: req.user.id, activo: true },
      order: [['created_at', 'ASC']]
    });
    // Dirección que se escribe dentro de los QR. Para fijar el dominio definitivo basta con la variable
    // QR_BASE_URL en Render (p. ej. https://qr.tudominio.es). Si no existe, se usa el dominio desde el que se abre el panel.
    const baseUrl = String(process.env.QR_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    res.json({ qrs: qrs.map(qrPublico), plan: infoPlan(negocio, qrs.length, await agentesEnUso(negocio.id)), estado: negocio.estado_suscripcion, telefono_whatsapp: negocio.telefono_whatsapp, base_url: baseUrl });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/** POST /api/negocio/qrs → crear QR (respeta tipo y límite del plan) */
router.post('/qrs', bloquearSiNoPuedeEditar, async (req, res) => {
  try {
    const negocio = req.negocio;
    const tipo = String(req.body.tipo_destino || '');
    if (!TIPOS_QR.includes(tipo)) return res.status(400).json({ error: 'Tipo de QR no válido' });

    if (!tipoPermitido(negocio.plan_actual, tipo)) {
      return res.status(403).json({ error: `Este tipo de QR está disponible desde el plan ${PAIS.planes.Pro.nombre}.`, codigo: 'plan' });
    }
    const reglas = reglasPlan(negocio.plan_actual);
    const usados = await ConfiguracionQR.count({ where: { negocio_id: negocio.id, activo: true } });
    if (usados >= reglas.maxQR) {
      return res.status(403).json({
        error: `Has llegado al límite de tu plan (${reglas.maxQR} QR). Cambia a un plan superior para crear más.`,
        codigo: 'limite'
      });
    }

    const r = camposSegunTipo(tipo, req.body, reglas, { libres: reglas.maxAgentes - await agentesEnUso(negocio.id) });
    if (r.error) return res.status(400).json({ error: r.error });

    const qr = await ConfiguracionQR.create({
      negocio_id: negocio.id,
      tipo: 'Dinamico',
      tipo_destino: tipo,
      nombre_interno: String(req.body.nombre || '').trim().slice(0, 100) || `QR ${usados + 1}`,
      mapeo_respuestas: {},
      ...r.campos
    });
    res.status(201).json({ ok: true, qr: qrPublico(qr) });
  } catch (error) {
    console.error('[QR crear]', error);
    res.status(500).json({ error: 'No se pudo crear el QR' });
  }
});

/** PUT /api/negocio/qrs/:id → editar (el tipo no cambia) */
router.put('/qrs/:id', bloquearSiNoPuedeEditar, async (req, res) => {
  try {
    const qr = await ConfiguracionQR.findOne({ where: { id: req.params.id, negocio_id: req.user.id, activo: true } });
    if (!qr) return res.status(404).json({ error: 'QR no encontrado' });

    const reglasE = reglasPlan(req.negocio.plan_actual);
    const r = camposSegunTipo(qr.tipo_destino, req.body, reglasE, { libres: reglasE.maxAgentes - await agentesEnUso(req.negocio.id, qr.id) });
    if (r.error) return res.status(400).json({ error: r.error });

    if (qr.tipo_destino === 'WhatsApp' && req.body.telefono_whatsapp) {
      const tel = String(req.body.telefono_whatsapp).replace(/\D/g, '');
      if (tel.length < 9) return res.status(400).json({ error: 'Teléfono de WhatsApp inválido' });
      await req.negocio.update({ telefono_whatsapp: tel });
    }
    await qr.update({
      nombre_interno: String(req.body.nombre || '').trim().slice(0, 100) || qr.nombre_interno,
      ...r.campos
    });
    res.json({ ok: true, qr: qrPublico(qr) });
  } catch (error) {
    console.error('[QR editar]', error);
    res.status(500).json({ error: 'No se pudo guardar' });
  }
});

/** DELETE /api/negocio/qrs/:id → desactiva (no borra datos ni participantes) */
router.delete('/qrs/:id', bloquearSiNoPuedeEditar, async (req, res) => {
  try {
    const qr = await ConfiguracionQR.findOne({ where: { id: req.params.id, negocio_id: req.user.id, activo: true } });
    if (!qr) return res.status(404).json({ error: 'QR no encontrado' });
    await qr.update({ activo: false });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'No se pudo eliminar' });
  }
});

/** GET /api/negocio/participaciones → clientes captados por la ruleta */
router.get('/participaciones', async (req, res) => {
  try {
    const filas = await Participacion.findAll({
      where: { negocio_id: req.user.id },
      order: [['created_at', 'DESC']],
      limit: 1000
    });
    const ahora = new Date();
    res.json({
      participaciones: filas.map(p => ({
        id: p.id, origen: p.origen, nombre: p.nombre, apellido: p.apellido, telefono: p.telefono,
        premio: p.es_premio ? p.premio_texto : (p.origen === 'Ruleta' ? 'Sin premio' : null),
        codigo: p.codigo, estado: estadoPremio(p, ahora), valido_hasta: p.valido_hasta,
        acepta_promos: p.consentimiento, fecha: p.created_at
      }))
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/** PUT /api/negocio/participaciones/:id/canjear → marca el premio como canjeado */
router.put('/participaciones/:id/canjear', async (req, res) => {
  try {
    const p = await Participacion.findOne({ where: { id: req.params.id, negocio_id: req.user.id } });
    if (!p || !p.es_premio) return res.status(404).json({ error: 'Premio no encontrado' });
    const estado = estadoPremio(p);
    if (estado === 'Canjeado') return res.status(409).json({ error: 'Este premio ya estaba canjeado' });
    if (estado === 'Caducado') return res.status(409).json({ error: 'Este premio caducó: solo era válido el día en que se ganó' });
    await p.update({ canjeado_en: new Date() });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'No se pudo canjear' });
  }
});

/* ═════════ Pago del plan: el negocio te escribe por WhatsApp y tú lo activas ═════════ */

const eurosTexto = c => (c / 100).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';

/** Mensaje que se escribe solo en el WhatsApp del negocio al pulsar "Activar por WhatsApp" */
function mensajeActivacion(negocio, planId) {
  const p = PAIS.planes[planId];
  return [
    `¡Hola! Quiero activar el plan *${p.nombre}* (${eurosTexto(p.precio_centimos)}/mes, sin IVA)`,
    `para mi negocio *${negocio.nombre_empresa}*.`,
    `Email: ${negocio.email}`,
    `Referencia: ${referenciaDe(negocio)}`,
    '¿Cómo puedo pagar?'
  ].join('\n');
}

/** GET /api/negocio/pago → todo lo que necesita la pantalla de pago */
router.get('/pago', async (req, res) => {
  try {
    const negocio = await Negocio.findByPk(req.user.id);
    const pago = estadoPago(negocio);
    const pendiente = await SolicitudPago.findOne({ where: { negocio_id: negocio.id, estado: 'Pendiente' }, order: [['created_at', 'DESC']] });
    const ultimaRechazada = pendiente ? null : await SolicitudPago.findOne({ where: { negocio_id: negocio.id, estado: 'Rechazada' }, order: [['resuelta_en', 'DESC']] });
    res.json({
      plan: negocio.plan_actual,
      nombre_plan: reglasPlan(negocio.plan_actual).nombre,
      estado_pago: { estado: pago.estado, vence: pago.vence, dias_restantes: pago.diasRestantes },
      referencia: referenciaDe(negocio),
      nota: PAIS.notaPrecios,
      whatsapp_cobro: PAIS.whatsappCobro || null,
      planes: Object.entries(PAIS.planes).map(([id, p]) => ({
        id, nombre: p.nombre, precio_centimos: p.precio_centimos,
        max_qr: PLANES[id].maxQR, max_agentes: PLANES[id].maxAgentes,
        mensaje: mensajeActivacion(negocio, id)
      })),
      solicitud_pendiente: pendiente ? { id: pendiente.id, plan: pendiente.plan, creada: pendiente.created_at } : null,
      ultima_rechazada: ultimaRechazada && ultimaRechazada.motivo_rechazo ? { motivo: ultimaRechazada.motivo_rechazo, plan: ultimaRechazada.plan } : null
    });
  } catch (error) {
    console.error('[Pago info]', error);
    res.status(500).json({ error: 'No se pudo cargar la información de pago' });
  }
});

/**
 * POST /api/negocio/pago/solicitud { plan }
 * Se llama al pulsar "Activar por WhatsApp": deja la solicitud en tu panel para que no se te pierda.
 * Si ya había una pendiente, no falla: la actualiza si ha cambiado de plan.
 */
router.post('/pago/solicitud', async (req, res) => {
  try {
    const negocio = await Negocio.findByPk(req.user.id);
    if (negocio.estado_suscripcion === 'Suspendido') return res.status(403).json({ error: 'Tu cuenta está suspendida. Contacta con el administrador.' });

    const plan = String(req.body.plan || '');
    if (!PAIS.planes[plan]) return res.status(400).json({ error: 'Elige un plan válido' });
    const limpiar = (v, max) => String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);
    const nombre = limpiar(req.body.pagador_nombre, 160) || negocio.nombre_empresa;
    const comentario = limpiar(req.body.comentario, 300) || null;
    const importe = PAIS.planes[plan].precio_centimos;

    const existente = await SolicitudPago.findOne({ where: { negocio_id: negocio.id, estado: 'Pendiente' } });
    if (existente) {
      if (existente.plan === plan) return res.json({ ok: true, repetido: true, id: existente.id });
      await existente.update({ plan, importe_centimos: importe });
      return res.json({ ok: true, actualizado: true, id: existente.id });
    }

    const sol = await SolicitudPago.create({ negocio_id: negocio.id, plan, importe_centimos: importe, pagador_nombre: nombre, comentario });
    // Aviso al administrador (WhatsApp y/o email si están configurados; si no, aparece igualmente en su panel)
    notificarAdmin({
      asunto: `Activación solicitada: ${negocio.nombre_empresa} · ${PAIS.planes[plan].nombre}`,
      texto: [`🔔 ACTIVACIÓN SOLICITADA`, `Negocio: ${negocio.nombre_empresa}`, `Referencia: ${referenciaDe(negocio)}`,
        `Plan: ${PAIS.planes[plan].nombre} · ${eurosTexto(importe)}/mes (sin IVA)`, `Email: ${negocio.email}`, `WhatsApp: ${negocio.telefono_whatsapp}`,
        'Te escribirá por WhatsApp para pagar.'].join('\n')
    }).catch(() => {});
    res.status(201).json({ ok: true, id: sol.id });
  } catch (error) {
    console.error('[Pago solicitud]', error);
    res.status(500).json({ error: 'No se pudo registrar la solicitud' });
  }
});

export default router;
