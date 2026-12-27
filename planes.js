/**
 * Reglas de planes, vencimiento de pago y fechas (hora de Madrid).
 *
 * Nombres técnicos (columna plan_actual): Starter = Starter · Pro = Business · Business = Premium.
 * Precios, nombres y enlaces de cobro: ver src/config/pais.js.
 *
 * No hay plan gratuito ni prueba. Cada pago cubre un mes; si pasa el vencimiento
 * el QR se bloquea de inmediato (SIN periodo de gracia).
 */

import { PAIS } from '../config/pais.js';

export const TZ = 'Europe/Madrid';
const DIA_MS = 24 * 60 * 60 * 1000;

export const TIPOS_QR = ['WhatsApp', 'Enlace', 'Enlaces', 'Texto', 'Ruleta', 'Contactos'];

// Starter: 1 QR de cualquier tipo salvo "Contactos" (agentes comerciales)
// Business y Premium: todos los tipos; los agentes comerciales se cuentan en total entre todos los QR
export const PLANES = {
  Starter: {
    nombre: PAIS.planes.Starter.nombre, maxQR: 1, tipos: ['Ruleta', 'Enlace', 'Enlaces', 'Texto', 'WhatsApp'],
    maxEnlacesRuleta: 1, maxEnlacesPagina: 5, maxAgentes: 0, ruleta: true, metricas: true
  },
  Pro: {
    nombre: PAIS.planes.Pro.nombre, maxQR: 5, tipos: TIPOS_QR,
    maxEnlacesRuleta: 5, maxEnlacesPagina: 5, maxAgentes: 5, ruleta: true, metricas: true
  },
  Business: {
    nombre: PAIS.planes.Business.nombre, maxQR: 20, tipos: TIPOS_QR,
    maxEnlacesRuleta: 5, maxEnlacesPagina: 5, maxAgentes: 20, ruleta: true, metricas: true
  }
};

/** Referencia corta del negocio para identificar sus pagos: REF-XXXXXX */
export const referenciaDe = negocio => 'REF-' + String(negocio.id).replace(/-/g, '').slice(0, 6).toUpperCase();

export function reglasPlan(plan) {
  return PLANES[plan] || PLANES.Starter;
}

export function tipoPermitido(plan, tipo) {
  return reglasPlan(plan).tipos.includes(tipo);
}

/** Un mes después (mismo día del mes siguiente) */
export function masUnMes(fecha) {
  const d = new Date(fecha);
  d.setMonth(d.getMonth() + PAIS.mesesPorPago);
  return d;
}

/**
 * Estado del pago de un negocio:
 *  - pendiente:  aún no ha pagado (QR bloqueado)
 *  - activo:     pagado y dentro de su mes
 *  - vencido:    pasó el vencimiento (QR bloqueado, sin gracia)
 *  - suspendido: bloqueado a mano por el administrador
 */
export function estadoPago(negocio, ahora = new Date()) {
  if (!negocio) return { estado: 'pendiente', vence: null, diasRestantes: null };
  if (negocio.estado_suscripcion === 'Suspendido') return { estado: 'suspendido', vence: null, diasRestantes: null };
  if (negocio.estado_suscripcion !== 'Activo') return { estado: 'pendiente', vence: null, diasRestantes: null };

  const vence = negocio.fecha_proximo_pago ? new Date(negocio.fecha_proximo_pago) : null;
  if (!vence) return { estado: 'activo', vence: null, diasRestantes: null };
  if (ahora.getTime() > vence.getTime()) return { estado: 'vencido', vence, diasRestantes: 0 };
  return { estado: 'activo', vence, diasRestantes: Math.ceil((vence.getTime() - ahora.getTime()) / DIA_MS) };
}

/* ───────── Fechas en hora de Madrid ───────── */

function offsetMin(date) {
  const local = new Date(date.toLocaleString('en-US', { timeZone: TZ }));
  const utc = new Date(date.toLocaleString('en-US', { timeZone: 'UTC' }));
  return Math.round((local - utc) / 60000);
}

/** Instante (UTC) en que empezó el día de Madrid que contiene `ahora` */
export function inicioDiaMadrid(ahora = new Date()) {
  const ymd = ahora.toLocaleDateString('sv-SE', { timeZone: TZ });
  const guess = new Date(`${ymd}T00:00:00Z`);
  return new Date(guess.getTime() - offsetMin(guess) * 60000);
}

/** Instante en que empieza el día siguiente (el premio caduca ahí, o sea a las 23:59:59) */
export function inicioDiaSiguienteMadrid(ahora = new Date()) {
  return inicioDiaMadrid(new Date(inicioDiaMadrid(ahora).getTime() + 30 * 60 * 60 * 1000));
}

export function fechaCorta(date) {
  return new Date(date).toLocaleDateString('es-ES', {
    timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long'
  });
}
