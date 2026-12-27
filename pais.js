/**
 * Configuración por país (ahora solo ESPAÑA).
 *
 * Todo lo que cambia entre países vive aquí: moneda, prefijo y reglas de móvil,
 * planes, precios y datos de cobro. Para una instalación de otro país bastará
 * con una configuración distinta (y su propia base de datos y dominio).
 *
 * Nombres técnicos de plan en la base de datos (no se renombran para no migrar la columna):
 *   Starter → Starter · Pro → Business · Business → Premium
 *
 * Cobro: el cliente te escribe por WhatsApp y tú lo activas desde el panel de administrador.
 *   WHATSAPP_COBRO       tu número con prefijo y sin +, p. ej. 34600111222 (lo verán los negocios)
 *   COBRO_INSTRUCCIONES  texto con tus formas de pago para tus respuestas (Bizum, IBAN…); usa \n para saltos de línea
 */

export const PAIS = {
  codigo: 'ES',
  moneda: 'eur',
  simbolo: '€',
  prefijoTelefono: '34',
  // Móvil español: 9 dígitos que empiezan por 6 o 7 (los fijos 8xx/9xx no valen)
  regexMovil: /^[67]\d{8}$/,
  regexFijo: /^[89]\d{8}$/,

  notaPrecios: 'No incluye la impresión de códigos QR ni IVA.',
  mesesPorPago: 1,

  whatsappCobro: String(process.env.WHATSAPP_COBRO || '').replace(/\D/g, ''),
  instruccionesPago: String(process.env.COBRO_INSTRUCCIONES || '').replace(/\\n/g, '\n').trim(),

  planes: {
    Starter:  { nombre: 'Starter',  precio_centimos: 2999 },
    Pro:      { nombre: 'Business', precio_centimos: 5999 },
    Business: { nombre: 'Premium',  precio_centimos: 9999 }
  }
};
