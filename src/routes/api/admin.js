/**
 * API Super Admin
 * GET   /api/admin/negocios
 * PATCH /api/admin/negocios/:id/estado
 * GET   /api/admin/pedidos
 * PATCH /api/admin/pedidos/:id/estado
 * GET   /api/admin/metricas
 * GET   /api/admin/pagos                      cobros registrados
 * GET   /api/admin/solicitudes-pago           "Ya he pagado" de los negocios
 * POST  /api/admin/solicitudes-pago/:id/confirmar | /rechazar
 * GET   /api/admin/limpieza  · POST (borrar datos de prueba; protegido)
 */

import { Router } from 'express';
import { requireAuth, requireAdmin } from '../../middleware/auth.js';
import { sequelize, Negocio, PedidoImpresion, ConfiguracionQR, ClienteCapturado, Escaneo, Vendedor, Pago, SolicitudPago, Participacion } from '../../models/index.js';
import { inicioDiaMadrid, TZ, estadoPago, masUnMes, referenciaDe } from '../../services/planes.js';
import { PAIS } from '../../config/pais.js';
import { registrarPago } from '../../services/pagos.js';
import { Op } from 'sequelize';

const router = Router();

router.use(requireAuth, requireAdmin);

/**
 * GET /api/admin/negocios
 */
router.get('/negocios', async (req, res) => {
  try {
    const negocios = await Negocio.findAll({
      attributes: [
        'id', 'nombre_empresa', 'email', 'telefono_whatsapp',
        'plan_actual', 'estado_suscripcion', 'fecha_activacion',
        'fecha_proximo_pago', 'created_at', 'vendedor_id'
      ],
      order: [['created_at', 'DESC']]
    });

    const vids = [...new Set(negocios.map(n => n.vendedor_id).filter(Boolean))];
    const vendedores = vids.length
      ? await Vendedor.findAll({ where: { id: vids }, attributes: ['id', 'nombre'] })
      : [];
    const nombresVend = new Map(vendedores.map(v => [v.id, v.nombre]));
    const pendientes = await SolicitudPago.findAll({ where: { estado: 'Pendiente' }, attributes: ['negocio_id'], raw: true });
    const conSolicitud = new Set(pendientes.map(x => x.negocio_id));

    const lista = negocios.map(n => {
      const plain = n.toJSON();
      const pago = estadoPago(n);
      const cfg = PAIS.planes[plain.plan_actual];
      plain.vendedor_nombre = plain.vendedor_id ? (nombresVend.get(plain.vendedor_id) || 'Vendedor') : 'Directo';
      plain.nombre_plan = cfg ? cfg.nombre : plain.plan_actual;
      plain.pagado_eur = cfg ? cfg.precio_centimos / 100 : null;
      plain.pagado_detalle = 'al mes';
      plain.estado_pago = pago.estado;
      plain.referencia = referenciaDe(n);
      plain.vence = pago.vence;
      plain.solicitud_pendiente = conSolicitud.has(n.id);
      return plain;
    });

    res.json({ negocios: lista });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * PATCH /api/admin/negocios/:id/estado
 * Body: { estado: 'Activo' | 'Suspendido' | 'Pendiente_Impresion' }
 */
router.patch('/negocios/:id/estado', async (req, res) => {
  try {
    const { estado } = req.body;
    const validos = ['Activo', 'Suspendido', 'Pendiente_Impresion'];
    if (!validos.includes(estado)) {
      return res.status(400).json({ error: 'Estado inválido' });
    }

    const negocio = await Negocio.findByPk(req.params.id);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    const updates = { estado_suscripcion: estado };
    if (estado === 'Activo' && !negocio.fecha_activacion) {
      updates.fecha_activacion = new Date();
    }
    // Activar a mano da un mes desde hoy, salvo que ya tenga un vencimiento vigente
    if (estado === 'Activo' && !(negocio.fecha_proximo_pago && new Date(negocio.fecha_proximo_pago) > new Date())) {
      updates.fecha_proximo_pago = masUnMes(new Date());
    }
    await negocio.update(updates);

    res.json({
      ok: true,
      negocio: {
        id: negocio.id,
        nombre_empresa: negocio.nombre_empresa,
        estado_suscripcion: negocio.estado_suscripcion
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/admin/pedidos
 * Query: ?estado=Pendiente (default)
 */
router.delete('/negocios/:id', async (req, res) => {
  try {
    const negocio = await Negocio.findByPk(req.params.id);
    if (!negocio) return res.status(404).json({ error: 'Negocio no encontrado' });

    await Escaneo.destroy({ where: { negocio_id: negocio.id } });
    await Participacion.destroy({ where: { negocio_id: negocio.id } });
    await Pago.destroy({ where: { negocio_id: negocio.id } });
    await SolicitudPago.destroy({ where: { negocio_id: negocio.id } });
    await ClienteCapturado.destroy({ where: { negocio_id: negocio.id } });
    await PedidoImpresion.destroy({ where: { negocio_id: negocio.id } });
    await ConfiguracionQR.destroy({ where: { negocio_id: negocio.id } });
    await negocio.destroy();

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
router.get('/pedidos', async (req, res) => {
  try {
    const estado = req.query.estado || 'Pendiente';
    const where = estado === 'todos' ? {} : { estado };

    const pedidos = await PedidoImpresion.findAll({
      where,
      include: [{
        model: Negocio,
        as: 'negocio',
        attributes: ['id', 'nombre_empresa', 'email', 'telefono_whatsapp']
      }],
      order: [['created_at', 'DESC']]
    });

    // Enriquecer con qr_id si falta
    const result = await Promise.all(pedidos.map(async (p) => {
      const plain = p.toJSON();
      if (!plain.archivo_qr_url && plain.negocio_id) {
        const qr = await ConfiguracionQR.findOne({
          where: { negocio_id: plain.negocio_id, activo: true }
        });
        if (qr) {
          plain.qr_id = qr.id;
          plain.archivo_qr_url = `${process.env.APP_BASE_URL || ''}/r/${qr.id}`;
        }
      } else if (plain.archivo_qr_url) {
        const match = plain.archivo_qr_url.match(/\/r\/([a-f0-9-]+)/i);
        plain.qr_id = match ? match[1] : null;
      }
      return plain;
    }));

    res.json({ pedidos: result });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * PATCH /api/admin/pedidos/:id/estado
 * Body: { estado: 'Enviado' | 'Entregado' | 'Pendiente' }
 */
router.patch('/pedidos/:id/estado', async (req, res) => {
  try {
    const { estado } = req.body;
    const validos = ['Pendiente', 'Enviado', 'Entregado'];
    if (!validos.includes(estado)) {
      return res.status(400).json({ error: 'Estado inválido' });
    }

    const pedido = await PedidoImpresion.findByPk(req.params.id);
    if (!pedido) return res.status(404).json({ error: 'Pedido no encontrado' });

    await pedido.update({ estado });
    res.json({ ok: true, pedido: { id: pedido.id, estado: pedido.estado } });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/admin/metricas
 */
router.get('/metricas', async (req, res) => {
  try {
    const totalNegocios = await Negocio.count();
    const todos = await Negocio.findAll({ attributes: ['plan_actual', 'estado_suscripcion', 'fecha_proximo_pago'] });
    const vigentes = todos.filter(n => estadoPago(n).estado === 'activo');
    const mrr = vigentes.reduce((suma, n) => suma + ((PAIS.planes[n.plan_actual]?.precio_centimos || 0) / 100), 0);
    const porConfirmar = await SolicitudPago.count({ where: { estado: 'Pendiente' } });

    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);
    const registrosHoy = await Negocio.count({ where: { created_at: { [Op.gte]: hoy } } });

    res.json({
      total_negocios: totalNegocios,
      activos: vigentes.length,
      por_confirmar: porConfirmar,
      mrr: Math.round(mrr * 100) / 100,
      registros_hoy: registrosHoy
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/admin/pagos
 * Cobros reales (suscripciones, renovaciones e impresiones) con quién pagó y su vendedor.
 */
router.get('/pagos', async (req, res) => {
  try {
    const filas = await Pago.findAll({
      order: [['created_at', 'DESC']],
      limit: 2000,
      include: [{ model: Negocio, as: 'negocio', attributes: ['id', 'nombre_empresa', 'email', 'telefono_whatsapp', 'plan_actual'],
        include: [{ model: Vendedor, as: 'vendedor', attributes: ['nombre', 'codigo'], required: false }] }]
    });

    // Inicio del mes actual en hora de Madrid
    const ahora = new Date();
    const ymd = ahora.toLocaleDateString('sv-SE', { timeZone: TZ });
    const inicioMes = inicioDiaMadrid(new Date(`${ymd.slice(0, 8)}01T12:00:00Z`));

    const resumen = { total_centimos: 0, mes_centimos: 0, num_pagos: filas.length, por_tipo: { Suscripcion: 0, Renovacion: 0, Impresion: 0 } };
    const pagos = filas.map(p => {
      const c = Number(p.importe_centimos) || 0;
      resumen.total_centimos += c;
      if (new Date(p.created_at) >= inicioMes) resumen.mes_centimos += c;
      resumen.por_tipo[p.tipo] = (resumen.por_tipo[p.tipo] || 0) + c;
      const v = p.negocio?.vendedor;
      return {
        id: p.id, fecha: p.created_at, tipo: p.tipo, plan: p.plan, material: p.material,
        importe_centimos: c, moneda: p.moneda,
        negocio: p.negocio?.nombre_empresa || '(negocio eliminado)', negocio_email: p.negocio?.email || null,
        pagador_nombre: p.pagador_nombre, pagador_email: p.pagador_email, pagador_telefono: p.pagador_telefono,
        vendedor: v ? `${v.nombre} (${v.codigo})` : null
      };
    });
    res.json({ resumen, pagos });
  } catch (error) {
    console.error('[Admin pagos]', error);
    res.status(500).json({ error: 'No se pudieron cargar los pagos' });
  }
});

/* ═════════ Cobro por WhatsApp: datos para tus mensajes ═════════ */

/** GET /api/admin/config-cobro → lo que usa el panel para escribir los mensajes de WhatsApp a los negocios */
router.get('/config-cobro', (req, res) => {
  const base = String(process.env.QR_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  res.json({
    instrucciones_pago: PAIS.instruccionesPago || 'Te indico ahora cómo puedes pagar.',
    panel_url: `${base}/dashboard.html`,
    whatsapp_cobro: PAIS.whatsappCobro || null
  });
});

/* ═════════ Solicitudes de activación ("Activar por WhatsApp") ═════════ */

router.get('/solicitudes-pago', async (req, res) => {
  try {
    const estado = ['Pendiente', 'Confirmada', 'Rechazada'].includes(req.query.estado) ? req.query.estado : 'Pendiente';
    const filas = await SolicitudPago.findAll({
      where: { estado }, order: [['created_at', 'DESC']], limit: 500,
      include: [{ model: Negocio, as: 'negocio', attributes: ['id', 'nombre_empresa', 'email', 'telefono_whatsapp', 'plan_actual', 'estado_suscripcion', 'fecha_proximo_pago'] }]
    });
    res.json({
      solicitudes: filas.map(f => ({
        id: f.id, estado: f.estado, creada: f.created_at, plan: f.plan,
        nombre_plan: PAIS.planes[f.plan]?.nombre || f.plan, importe_centimos: f.importe_centimos,
        pagador_nombre: f.pagador_nombre, comentario: f.comentario,
        negocio: f.negocio?.nombre_empresa || '(eliminado)', negocio_email: f.negocio?.email || null,
        negocio_whatsapp: f.negocio?.telefono_whatsapp || null,
        referencia: f.negocio ? referenciaDe(f.negocio) : null,
        estado_pago: f.negocio ? estadoPago(f.negocio).estado : null
      }))
    });
  } catch (error) {
    console.error('[Admin solicitudes]', error);
    res.status(500).json({ error: 'No se pudieron cargar los pagos por confirmar' });
  }
});

/** Confirmar: activa el plan elegido un mes y registra el cobro */
router.post('/solicitudes-pago/:id/confirmar', async (req, res) => {
  try {
    const sol = await SolicitudPago.findByPk(req.params.id);
    if (!sol) return res.status(404).json({ error: 'Solicitud no encontrada' });
    if (sol.estado !== 'Pendiente') return res.status(409).json({ error: `Esta solicitud ya estaba ${sol.estado.toLowerCase()}` });
    const negocio = await Negocio.findByPk(sol.negocio_id);
    if (!negocio) return res.status(404).json({ error: 'El negocio ya no existe' });

    const ahora = new Date();
    const antes = estadoPago(negocio, ahora);
    // Si pagó antes de vencer, el mes se suma al vencimiento actual (no pierde días)
    const base = antes.estado === 'activo' && antes.vence && antes.vence > ahora ? antes.vence : ahora;
    const nuevoVence = masUnMes(base);

    await negocio.update({
      plan_actual: sol.plan,
      estado_suscripcion: 'Activo',
      fecha_activacion: negocio.fecha_activacion || ahora,
      fecha_proximo_pago: nuevoVence
    });
    await registrarPago({
      negocio_id: negocio.id,
      tipo: antes.estado === 'activo' || antes.estado === 'vencido' ? 'Renovacion' : 'Suscripcion',
      plan: sol.plan, importe_centimos: sol.importe_centimos, moneda: PAIS.moneda,
      referencia: `manual-${sol.id}`,
      pagador_nombre: sol.pagador_nombre, pagador_email: negocio.email
    });
    await sol.update({ estado: 'Confirmada', resuelta_en: ahora });
    res.json({ ok: true, vence: nuevoVence });
  } catch (error) {
    console.error('[Admin confirmar pago]', error);
    res.status(500).json({ error: 'No se pudo confirmar el pago' });
  }
});

router.post('/solicitudes-pago/:id/rechazar', async (req, res) => {
  try {
    const sol = await SolicitudPago.findByPk(req.params.id);
    if (!sol) return res.status(404).json({ error: 'Solicitud no encontrada' });
    if (sol.estado !== 'Pendiente') return res.status(409).json({ error: `Esta solicitud ya estaba ${sol.estado.toLowerCase()}` });
    const motivo = String(req.body?.motivo || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 200) || 'No hemos encontrado el pago. Revisa los datos e inténtalo de nuevo.';
    await sol.update({ estado: 'Rechazada', motivo_rechazo: motivo, resuelta_en: new Date() });
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'No se pudo rechazar' });
  }
});

/* ═════════ Limpieza de datos de prueba (protegida) ═════════ */

const limpiezaPermitida = () => process.env.PERMITIR_LIMPIEZA === 'SI';

async function contarTodo() {
  const [negocios, vendedores, qrs, escaneos, participaciones, pagos, solicitudes_pago, pedidos_impresion, clientes_whatsapp] = await Promise.all([
    Negocio.count(), Vendedor.count(), ConfiguracionQR.count(), Escaneo.count(), Participacion.count(),
    Pago.count(), SolicitudPago.count(), PedidoImpresion.count(), ClienteCapturado.count()
  ]);
  return { negocios, vendedores, qrs, escaneos, participaciones, pagos, solicitudes_pago, pedidos_impresion, clientes_whatsapp };
}

/** Qué se borraría (no borra nada) */
router.get('/limpieza', async (req, res) => {
  try {
    res.json({ permitida: limpiezaPermitida(), conteos: await contarTodo(), se_conserva: 'Solo tu cuenta de administrador' });
  } catch (error) {
    res.status(500).json({ error: 'No se pudo calcular' });
  }
});

/**
 * Borra TODO salvo las cuentas de administrador.
 * Exige: variable PERMITIR_LIMPIEZA=SI en el servidor + escribir "BORRAR TODO".
 */
router.post('/limpieza', async (req, res) => {
  try {
    if (!limpiezaPermitida()) {
      return res.status(403).json({ error: 'La limpieza está desactivada. Añade en Render la variable PERMITIR_LIMPIEZA=SI y vuelve a desplegar.' });
    }
    if (req.body?.confirmacion !== 'BORRAR TODO') {
      return res.status(400).json({ error: 'Escribe exactamente BORRAR TODO para confirmar' });
    }
    const antes = await contarTodo();
    await sequelize.transaction(async (t) => {
      for (const M of [Escaneo, Participacion, Pago, SolicitudPago, ClienteCapturado, PedidoImpresion, ConfiguracionQR, Negocio, Vendedor]) {
        await M.destroy({ where: {}, transaction: t });
      }
    });
    console.warn('[Admin] LIMPIEZA ejecutada:', JSON.stringify(antes));
    res.json({ ok: true, borrado: antes, despues: await contarTodo() });
  } catch (error) {
    console.error('[Admin limpieza]', error);
    res.status(500).json({ error: 'No se pudo completar la limpieza (no se ha borrado nada)' });
  }
});

export default router;
