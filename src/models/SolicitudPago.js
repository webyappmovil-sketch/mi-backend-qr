import { DataTypes } from 'sequelize';
import sequelize from '../config/database.js';

/**
 * "Ya he pagado" de un negocio (cobro manual con enlace de Revolut).
 * El administrador la confirma (activa el plan un mes) o la rechaza.
 */
const SolicitudPago = sequelize.define('SolicitudPago', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  negocio_id: { type: DataTypes.UUID, allowNull: false },
  plan: { type: DataTypes.STRING(20), allowNull: false },
  importe_centimos: { type: DataTypes.INTEGER, allowNull: false },
  pagador_nombre: { type: DataTypes.STRING(160), allowNull: false },
  comentario: { type: DataTypes.STRING(300), allowNull: true },
  estado: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'Pendiente' }, // Pendiente | Confirmada | Rechazada
  motivo_rechazo: { type: DataTypes.STRING(200), allowNull: true },
  resuelta_en: { type: DataTypes.DATE, allowNull: true }
}, {
  tableName: 'solicitudes_pago',
  indexes: [{ fields: ['negocio_id'] }, { fields: ['estado'] }]
});

export default SolicitudPago;
