/**
 * Decide y registra los escaneos de un QR.
 *
 * Reglas de las métricas:
 *  - Un MÓVIL cuenta como UN escaneo por día en todo el negocio, aunque escanee varios QR
 *    (cuenta_negocio = true solo la primera vez que ese móvil aparece ese día).
 *  - En cada QR también se cuenta una vez por móvil y día (contador del QR).
 *  - No cuentan robots, vistas previas ni precargas del navegador.
 *  - "El mismo móvil" se reconoce SIN cookies, con una huella anónima: HMAC de IP + navegador + día
 *    (la IP no se guarda). Limitación: varios móviles idénticos detrás de la misma IP (Wi-Fi de un
 *    hotel) pueden contar como uno.
 */
import crypto from 'crypto';
import { UniqueConstraintError } from 'sequelize';
import { ConfiguracionQR, Escaneo } from '../models/index.js';
import { TZ } from './planes.js';

const ROBOTS = /bot\b|bot\/|crawler|spider|facebookexternalhit|facebot|WhatsApp\/|Slackbot|TelegramBot|Discordbot|LinkedInBot|Twitterbot|curl\/|wget\/|python-requests|HeadlessChrome/i;

export function esRobot(userAgent) {
  return ROBOTS.test(userAgent || '');
}

export function esPrecarga(headers) {
  const proposito = `${headers['sec-purpose'] || ''} ${headers['purpose'] || ''}`;
  return /prefetch|prerender/i.test(proposito) || headers['x-moz'] === 'prefetch';
}

const sal = () => process.env.ESCANEO_SALT || process.env.JWT_SECRET || 'qr-escaneos-dev';
const hmac = (texto) => crypto.createHmac('sha256', sal()).update(texto).digest('hex');

/** Clave del día en hora de Madrid, p. ej. 2026-11-04 */
export function claveDia(ahora = new Date()) {
  return ahora.toLocaleDateString('sv-SE', { timeZone: TZ });
}

export function huellas({ ip, userAgent, negocioId, qrId, ahora = new Date() }) {
  const negocio = hmac(`${negocioId}|${ip || ''}|${userAgent || ''}|${claveDia(ahora)}`);
  return { negocio, qr: hmac(`${negocio}|${qrId}`) };
}

/**
 * Registra el escaneo si procede. Devuelve { contado, cuentaNegocio }.
 * No lanza errores: contar nunca debe romper la redirección.
 */
export async function registrarEscaneo({ req, qr, negocio, ahora = new Date() }) {
  try {
    const ua = req.headers['user-agent'] || '';
    if (esRobot(ua) || esPrecarga(req.headers)) return { contado: false, motivo: 'robot' };

    const h = huellas({ ip: req.ip, userAgent: ua, negocioId: negocio.id, qrId: qr.id, ahora });
    if (await Escaneo.findOne({ where: { huella: h.qr }, attributes: ['id'] })) return { contado: false, motivo: 'repetido' };

    const yaCuentaNegocio = await Escaneo.findOne({ where: { huella_negocio: h.negocio, cuenta_negocio: true }, attributes: ['id'] });
    try {
      await Escaneo.create({
        qr_id: qr.id, negocio_id: negocio.id, user_agent: ua.slice(0, 255),
        scanned_at: ahora, huella: h.qr, huella_negocio: h.negocio, cuenta_negocio: !yaCuentaNegocio
      });
    } catch (e) {
      if (e instanceof UniqueConstraintError) return { contado: false, motivo: 'repetido' };
      throw e;
    }
    await ConfiguracionQR.increment('contador_escaneos', { by: 1, where: { id: qr.id } });

    if (negocio.plan_actual === 'Pro' || negocio.plan_actual === 'Business') {
      import('./alertasEscaneo.js').then(m => m.evaluarPicoEscaneos(negocio.id, negocio.plan_actual)).catch(() => {});
    }
    return { contado: true, cuentaNegocio: !yaCuentaNegocio };
  } catch (e) {
    console.error('[Escaneo] Error registrando:', e.message);
    return { contado: false, motivo: 'error' };
  }
}
