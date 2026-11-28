import sequelize from '../config/database.js';
import SuperAdmin from './SuperAdmin.js';
import Negocio from './Negocio.js';
import ConfiguracionQR from './ConfiguracionQR.js';
import PedidoImpresion from './PedidoImpresion.js';
import ClienteCapturado from './ClienteCapturado.js';
import Escaneo from './Escaneo.js';
import Vendedor from './Vendedor.js';
import Participacion from './Participacion.js';
import Pago from './Pago.js';
import SolicitudPago from './SolicitudPago.js';
// Relaciones
Negocio.hasMany(ConfiguracionQR, { foreignKey: 'negocio_id', as: 'qrs' });
ConfiguracionQR.belongsTo(Negocio, { foreignKey: 'negocio_id', as: 'negocio' });

Negocio.hasMany(PedidoImpresion, { foreignKey: 'negocio_id', as: 'pedidos' });
PedidoImpresion.belongsTo(Negocio, { foreignKey: 'negocio_id', as: 'negocio' });

Negocio.hasMany(ClienteCapturado, { foreignKey: 'negocio_id', as: 'clientes' });
ClienteCapturado.belongsTo(Negocio, { foreignKey: 'negocio_id', as: 'negocio' });

Negocio.hasMany(Escaneo, { foreignKey: 'negocio_id', as: 'escaneos' });
Escaneo.belongsTo(Negocio, { foreignKey: 'negocio_id', as: 'negocio' });
ConfiguracionQR.hasMany(Escaneo, { foreignKey: 'qr_id', as: 'escaneos' });
Escaneo.belongsTo(ConfiguracionQR, { foreignKey: 'qr_id', as: 'qr' });
Negocio.hasMany(SolicitudPago, { foreignKey: 'negocio_id', as: 'solicitudes_pago' });
SolicitudPago.belongsTo(Negocio, { foreignKey: 'negocio_id', as: 'negocio' });
Negocio.hasMany(Pago, { foreignKey: 'negocio_id', as: 'pagos' });
Pago.belongsTo(Negocio, { foreignKey: 'negocio_id', as: 'negocio' });
Negocio.hasMany(Participacion, { foreignKey: 'negocio_id', as: 'participaciones' });
Participacion.belongsTo(Negocio, { foreignKey: 'negocio_id', as: 'negocio' });
ConfiguracionQR.hasMany(Participacion, { foreignKey: 'qr_id', as: 'participaciones' });
Participacion.belongsTo(ConfiguracionQR, { foreignKey: 'qr_id', as: 'qr' });
Vendedor.hasMany(Negocio, { foreignKey: 'vendedor_id', as: 'negocios' });
Negocio.belongsTo(Vendedor, { foreignKey: 'vendedor_id', as: 'vendedor' });
export {
  sequelize,
  SuperAdmin,
  Negocio,
  ConfiguracionQR,
  PedidoImpresion,
  ClienteCapturado,
    Escaneo,
  Vendedor,
  Participacion,
  Pago,
  SolicitudPago
};
