/**
 * Configuración por país (ahora solo ESPAÑA).
 *
 * Todo lo que cambia entre países vive aquí: moneda, prefijo y reglas de móvil,
 * planes, precios y enlaces de cobro. Para una instalación de otro país bastará
 * con una configuración distinta (y su propia base de datos y dominio).
 *
 * Los enlaces de pago de Revolut se pueden cambiar sin tocar código con las variables
 * REVOLUT_LINK_BASICO, REVOLUT_LINK_COMERCIAL y REVOLUT_LINK_PREMIUM.
 *
 * Nombres técnicos de plan en la base de datos (no se renombran para no migrar la columna):
 *   Starter → Básico · Pro → Comercial · Business → Premium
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

  planes: {
    Starter: {
      nombre: 'Básico', precio_centimos: 1500,
      link: process.env.REVOLUT_LINK_BASICO || 'https://checkout.revolut.com/pay/425481f9-f278-4433-98c6-34979e3e0d73'
    },
    Pro: {
      nombre: 'Comercial', precio_centimos: 2500,
      link: process.env.REVOLUT_LINK_COMERCIAL || 'https://checkout.revolut.com/pay/b97e1466-f6ae-4dbf-90d2-193769cd45eb'
    },
    Business: {
      nombre: 'Premium', precio_centimos: 3500,
      link: process.env.REVOLUT_LINK_PREMIUM || 'https://checkout.revolut.com/pay/5e5af707-085f-4652-b46c-7d9f1522ced7'
    }
  }
};
