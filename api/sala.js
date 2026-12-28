// Servidor de «Leer juntos»: una sola función de Vercel que atiende las
// peticiones HTTP (crear, subir, descargar, cerrar) y la conexión en vivo.
import { createRoomServer } from "./_salas/nucleo.js";
import { defaultStore, defaultFiles } from "./_salas/almacen.js";

export default createRoomServer({ store: defaultStore(), files: defaultFiles() });
