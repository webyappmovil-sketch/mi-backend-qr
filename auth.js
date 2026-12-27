/**
 * Auth API
 * POST /api/auth/registro
 * POST /api/auth/login
 * GET  /api/auth/me
 */

import { Router } from 'express';
import bcrypt from 'bcrypt';
import dotenv from 'dotenv';
import { Negocio, SuperAdmin, ConfiguracionQR, Vendedor, PedidoImpresion } from '../../models/index.js';
import { signToken, requireAuth } from '../../middleware/auth.js';
import { enviarEmailBienvenida } from '../../services/email.js';
import { notificarAdmin } from '../../services/notificaciones.js';
import { PAIS } from '../../config/pais.js';
import { referenciaDe } from '../../services/planes.js';

dotenv.config();

const router = Router();

/**
 * POST /api/auth/registro
 * Crea un negocio en Plan Starter + Pendiente_Impresion
 * Body: { nombre_empresa, email, password, telefono_whatsapp }
 */
router.post('/registro', async (req, res) => {
  try {
    const { nombre_empresa, email, password, telefono_whatsapp } = req.body;

    if (!nombre_empresa || !email || !password || !telefono_whatsapp) {
      return res.status(400).json({
        error: 'Se requieren nombre_empresa, email, password y telefono_whatsapp'
      });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
    }

    // Se guardan limpios: estos textos se muestran en los paneles (sin < > ni caracteres de control)
    const nombreLimpio = String(nombre_empresa).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 100);
    if (nombreLimpio.length < 2) {
      return res.status(400).json({ error: 'Escribe el nombre de tu negocio' });
    }
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(email).trim())) {
      return res.status(400).json({ error: 'Escribe un email válido' });
    }

    const phoneClean = String(telefono_whatsapp).replace(/\D/g, '');
    if (phoneClean.length < 9) {
      return res.status(400).json({ error: 'Teléfono de WhatsApp inválido' });
    }

    // ¿Email ya existe?
    const existe = await Negocio.findOne({ where: { email: email.toLowerCase().trim() } });
    if (existe) {
      return res.status(409).json({ error: 'Este email ya está registrado' });
    }

    // ¿Es el email de admin?
    if (email.toLowerCase().trim() === (process.env.ADMIN_EMAIL || '').toLowerCase()) {
      return res.status(400).json({ error: 'Email reservado' });
    }

        let vendedorId = null;
    const codigo = String(req.body.codigo_vendedor || '').trim().toUpperCase();
    if (codigo && codigo !== 'DIRECTO') {
      const vendedor = await Vendedor.findOne({ where: { codigo } });
      if (!vendedor || vendedor.estado !== 'Activo') {
        return res.status(400).json({ error: 'El enlace del vendedor no está activo' });
      }
      vendedorId = vendedor.id;
    }

    const planElegido = ['Pro', 'Business'].includes(req.body.plan) ? req.body.plan : 'Starter';
    const negocio = await Negocio.create({
      nombre_empresa: nombreLimpio,
      email: email.toLowerCase().trim(),
      password_hash: password, // se hashea en el hook beforeCreate
      telefono_whatsapp: phoneClean,
      vendedor_id: vendedorId,
      plan_actual: planElegido,
      // No hay plan gratuito: la cuenta queda pendiente hasta que se pague (el QR no funciona antes).
      estado_suscripcion: 'Pendiente_Impresion',
      fecha_activacion: null
    });

    // Crear QR por defecto vacío
    const mensajeDefault = encodeURIComponent(
      `¡Hola! 👋 Bienvenido a *${negocio.nombre_empresa}*\n\nElige una opción:\n1️⃣ Ver información\n2️⃣ Contactar`
    );

    const qr = await ConfiguracionQR.create({
      negocio_id: negocio.id,
      tipo: 'Estatico',
      mensaje_opciones_encoded: mensajeDefault,
      mapeo_respuestas: { '1': 'Info', '2': 'humano' },
      nombre_interno: 'QR Principal',
      contador_escaneos: 0
    });

    const token = signToken({
      id: negocio.id,
      role: 'negocio',
      email: negocio.email,
      nombre: negocio.nombre_empresa,
      plan: negocio.plan_actual,
      estado: negocio.estado_suscripcion,
      telefono: negocio.telefono_whatsapp,
      qrId: qr.id
    });

    // Email de bienvenida (no bloquea el registro si falla)
    enviarEmailBienvenida({
      nombreEmpresa: negocio.nombre_empresa,
      email: negocio.email,
      telefonoWhatsapp: negocio.telefono_whatsapp
    }).catch(err => console.error('[Auth] Error email bienvenida:', err.message));

    // Aviso al administrador: nuevo registro (por WhatsApp y/o email si están configurados; no bloquea el registro)
    (async () => {
      let vendedorTxt = 'Directo (sin vendedor)';
      if (vendedorId) {
        const v = await Vendedor.findByPk(vendedorId);
        if (v) vendedorTxt = `${v.nombre} (${v.codigo})`;
      }
      const cfg = PAIS.planes[planElegido];
      const precio = (cfg.precio_centimos / 100).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const fecha = new Date().toLocaleString('es-ES', { timeZone: 'Europe/Madrid', dateStyle: 'short', timeStyle: 'short' });
      await notificarAdmin({
        asunto: `Nuevo registro: ${negocio.nombre_empresa} · ${cfg.nombre}`,
        texto: [
          '🆕 NUEVO REGISTRO',
          `Negocio: ${negocio.nombre_empresa}`,
          `Plan: ${cfg.nombre} · ${precio} €/mes (sin IVA)`,
          `Fecha: ${fecha}`,
          `Email: ${negocio.email}`,
          `WhatsApp: ${negocio.telefono_whatsapp}`,
          `Vendedor: ${vendedorTxt}`,
          `Referencia: ${referenciaDe(negocio)}`,
          'Estado: pendiente de pago'
        ].join('\n')
      });
    })().catch(err => console.error('[Auth] Aviso de registro:', err.message));

    res.status(201).json({
      token,
      user: {
        id: negocio.id,
        role: 'negocio',
        email: negocio.email,
        nombre: negocio.nombre_empresa,
        plan: negocio.plan_actual,
        estado: negocio.estado_suscripcion,
        telefono: negocio.telefono_whatsapp,
        qrId: qr.id
      }
    });
  } catch (error) {
    console.error('[Auth] Registro error:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /api/auth/login
 * Body: { email, password }
 * Si email === ADMIN_EMAIL → rol admin
 * Si no → busca en Negocios
 */
router.post('/registro-vendedor', async (req, res) => {
  try {
    const nombre = String(req.body.nombre || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 100);
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const telefono = String(req.body.telefono || '').replace(/\D/g, '');

    if (!nombre || !email || !password) {
      return res.status(400).json({ error: 'Nombre, email y contraseña son obligatorios' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
    }

    const vendedor = await Vendedor.findOne({ where: { email } });
    if (!vendedor) {
      return res.status(403).json({ error: 'Este correo no está habilitado. Pide al administrador que te registre.' });
    }
    if (vendedor.estado !== 'Activo') {
      return res.status(403).json({ error: 'Tu acceso de vendedor está bloqueado.' });
    }
    if (vendedor.password_hash) {
      return res.status(409).json({ error: 'Ya tienes contraseña. Entra con Iniciar sesión.' });
    }

    await vendedor.update({
      nombre,
      telefono: telefono || vendedor.telefono,
      password_hash: password
    });

    const token = signToken({
      id: vendedor.id,
      role: 'vendedor',
      email: vendedor.email,
      nombre: vendedor.nombre,
      codigo: vendedor.codigo
    });

    res.status(201).json({
      token,
      user: {
        id: vendedor.id,
        role: 'vendedor',
        email: vendedor.email,
        nombre: vendedor.nombre,
        codigo: vendedor.codigo
      }
    });
  } catch (error) {
    console.error('[Auth] Registro vendedor:', error);
    res.status(500).json({ error: error.message });
  }
});

    router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'Email y contraseña requeridos' });
    }

    const emailClean = email.toLowerCase().trim();
    const adminEmail = (process.env.ADMIN_EMAIL || 'admin@qrsas.es').toLowerCase();

    // ── Super Admin ──
    if (emailClean === adminEmail) {
      const admin = await SuperAdmin.findOne({ where: { email: emailClean } });
      if (!admin) {
        return res.status(401).json({ error: 'Credenciales incorrectas' });
      }
      const valid = await bcrypt.compare(password, admin.password_hash);
      if (!valid) {
        return res.status(401).json({ error: 'Credenciales incorrectas' });
      }

      const token = signToken({
        id: admin.id,
        role: 'admin',
        email: admin.email,
        nombre: admin.nombre
      });

      return res.json({
        token,
        user: {
          id: admin.id,
          role: 'admin',
          email: admin.email,
          nombre: admin.nombre
        }
      });
    }

    // ── Negocio ──
        const vendedor = await Vendedor.findOne({ where: { email: emailClean } });
    if (vendedor) {
      if (vendedor.estado !== 'Activo') {
        return res.status(403).json({ error: 'Tu acceso de vendedor está bloqueado.' });
      }
      if (!vendedor.password_hash) {
        return res.status(403).json({ error: 'Primero regístrate con este correo para crear tu contraseña.' });
      }
      const okVend = await bcrypt.compare(password, vendedor.password_hash);
      if (!okVend) {
        return res.status(401).json({ error: 'Credenciales incorrectas' });
      }
      const tokenVend = signToken({
        id: vendedor.id,
        role: 'vendedor',
        email: vendedor.email,
        nombre: vendedor.nombre,
        codigo: vendedor.codigo
      });
      return res.json({
        token: tokenVend,
        user: {
          id: vendedor.id,
          role: 'vendedor',
          email: vendedor.email,
          nombre: vendedor.nombre,
          codigo: vendedor.codigo
        }
      });
    }

    const negocio = await Negocio.findOne({ where: { email: emailClean } });
    if (!negocio) {
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }

    const valid = await bcrypt.compare(password, negocio.password_hash);
        if (!valid) {
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }

    if (negocio.estado_suscripcion === 'Suspendido') {
      return res.status(403).json({
        error: 'Tu cuenta está suspendida. Contacta con soporte para reactivarla.'
      });
    }

    const qr = await ConfiguracionQR.findOne({
      where: { negocio_id: negocio.id, activo: true },
      order: [['created_at', 'ASC']]
    });

    const token = signToken({
      id: negocio.id,
      role: 'negocio',
      email: negocio.email,
      nombre: negocio.nombre_empresa,
      plan: negocio.plan_actual,
      estado: negocio.estado_suscripcion,
      telefono: negocio.telefono_whatsapp,
      qrId: qr?.id || null
    });

    res.json({
      token,
      user: {
        id: negocio.id,
        role: 'negocio',
        email: negocio.email,
        nombre: negocio.nombre_empresa,
        plan: negocio.plan_actual,
        estado: negocio.estado_suscripcion,
        telefono: negocio.telefono_whatsapp,
        qrId: qr?.id || null
      }
    });
  } catch (error) {
    console.error('[Auth] Login error:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/auth/me
 * Devuelve el usuario actual (requiere token)
 */
router.get('/me', requireAuth, async (req, res) => {
  try {
    if (req.user.role === 'admin') {
      return res.json({ user: req.user });
    }
    if (req.user.role === 'vendedor') {
      return res.json({ user: req.user });
    }
    const negocio = await Negocio.findByPk(req.user.id);
    if (!negocio) {
      return res.status(404).json({ error: 'Negocio no encontrado' });
    }

    const qr = await ConfiguracionQR.findOne({
      where: { negocio_id: negocio.id, activo: true },
      order: [['created_at', 'ASC']]
    });

    res.json({
      user: {
        id: negocio.id,
        role: 'negocio',
        email: negocio.email,
        nombre: negocio.nombre_empresa,
        plan: negocio.plan_actual,
        estado: negocio.estado_suscripcion,
        telefono: negocio.telefono_whatsapp,
        qrId: qr?.id || null
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
router.get('/enlace/:codigo', async (req, res) => {
  try {
    const codigo = String(req.params.codigo || '').trim().toUpperCase();
    if (!codigo || codigo === 'DIRECTO') {
      return res.json({ modo: 'negocio' });
    }
    const vendedor = await Vendedor.findOne({ where: { codigo } });
    if (!vendedor || vendedor.estado !== 'Activo') {
      return res.status(404).json({ error: 'Este enlace no está activo' });
    }
    if (!vendedor.password_hash) {
      return res.json({
        modo: 'vendedor',
        email: vendedor.email,
        nombre: vendedor.nombre
      });
    }
    return res.json({ modo: 'negocio' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
router.get('/mis-clientes', requireAuth, async (req, res) => {
  try {
    if (req.user.role !== 'vendedor') {
      return res.status(403).json({ error: 'Solo para vendedores' });
    }
    const vendedor = await Vendedor.findByPk(req.user.id);
    if (!vendedor || vendedor.estado !== 'Activo') {
      return res.status(403).json({ error: 'Tu acceso de vendedor está bloqueado.' });
    }

    const negocios = await Negocio.findAll({
      where: { vendedor_id: vendedor.id },
      attributes: ['id', 'nombre_empresa', 'email', 'telefono_whatsapp', 'plan_actual', 'estado_suscripcion', 'created_at'],
      order: [['created_at', 'DESC']]
    });
    const ids = negocios.map(n => n.id);
    const pedidos = ids.length
      ? await PedidoImpresion.findAll({ where: { negocio_id: ids }, order: [['created_at', 'DESC']] })
      : [];
    const ultimo = new Map();
    for (const p of pedidos) {
      if (!ultimo.has(p.negocio_id)) ultimo.set(p.negocio_id, p);
    }

    const clientes = negocios.map(n => {
      const plain = n.toJSON();
      const ped = ultimo.get(n.id);
      let pagado_eur = null;
      let pagado_detalle = null;
      if (ped) {
        pagado_eur = ped.tipo_material === 'Vinilo' ? 20 : 10;
        pagado_detalle = ped.tipo_material;
      } else if (plain.plan_actual === 'Pro' && plain.estado_suscripcion === 'Activo') {
        pagado_eur = 19.99;
        pagado_detalle = 'mes';
      } else if (plain.plan_actual === 'Business' && plain.estado_suscripcion === 'Activo') {
        pagado_eur = 29.99;
        pagado_detalle = 'mes';
      }
      plain.pagado = pagado_eur != null;
      plain.pagado_eur = pagado_eur;
      plain.pagado_detalle = pagado_detalle;
      return plain;
    });

    const base = process.env.APP_BASE_URL || 'https://plataforma-qr-backend.onrender.com';
    res.json({
      vendedor: { nombre: vendedor.nombre, codigo: vendedor.codigo },
      enlace: `${base}/login.html?v=${vendedor.codigo}`,
      clientes
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
export default router;
