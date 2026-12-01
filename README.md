# InventoryOps

Aplicación local en español para registrar existencias, conciliar almacenes y planificar compras de una pequeña o mediana empresa. Usa un navegador y una base SQLite persistente. Todas las funciones operativas están disponibles sin conexión a internet.

El servidor y las vistas usan JavaScript con Node.js y el módulo integrado `node:sqlite`. La interfaz combina HTML, CSS y JavaScript nativo.

Versión `1.4.0`. La planificación conserva el esquema SQLite de las entregas anteriores.

## Inicio rápido

1. Usa **Node.js 24 LTS**, versión **24.22.3 o un parche posterior de la rama 24**, y un navegador moderno. Git sirve para obtener el código. Consulta las descargas oficiales si el equipo carece de Node. [Node.js](https://nodejs.org/en/download)
2. Abre una terminal en la raíz del repositorio y ejecuta:

   ```powershell
   node --version
   node --disable-warning=ExperimentalWarning --test
   node --disable-warning=ExperimentalWarning app.mjs
   ```

3. Abre [InventoryOps local](http://127.0.0.1:4310). Crea el primer administrador con una contraseña de al menos 14 caracteres. Marca **Cargar datos sintéticos** para practicar. La configuración inicial se registra una vez por base de datos.

El arranque no requiere npm, compilación, descargas de dependencias, claves de terceros ni cuentas externas. Para detener el servidor, usa Ctrl+C. La ruta predeterminada es `data/inventory.sqlite`. El directorio se crea cuando hace falta.

El mínimo soportado por el proyecto es Node.js 24.22.3. Para instalar en otra máquina, usa el parche mantenido más reciente de Node 24 LTS. Esta entrega se verificó en Windows x64 con 24.22.3 y SQLite 3.54.1. Node distribuye binarios para Linux, cuya ejecución queda pendiente de prueba en este proyecto. [Binarios oficiales de Node 24](https://nodejs.org/en/download/archive/v24)

## Operación

| Tarea | Recorrido |
|---|---|
| Cargar datos propios | Arranca con una base vacía. En **Catálogo**, registra categorías, unidades, proveedores, almacenes y ubicaciones. Crea los productos o importa el CSV. Registra los saldos iniciales como entradas con referencia. |
| Entradas, salidas, ajustes y devoluciones | Abre **Movimientos**. Selecciona tipo, producto y ubicación. Indica cantidad y la referencia de la operación. Las devoluciones de cliente suman. Las devoluciones a proveedor restan. |
| Transferir | Elige **Transferencia**, origen y destino distintos. Los dos cambios se registran juntos. El historial comparte el identificador de operación. |
| Rastrear un saldo | En **Existencias**, selecciona **Ver movimientos** en la fila del producto y ubicación. Puedes acotar por tipo de movimiento o fecha. **Descargar CSV filtrado** exporta todos los movimientos del filtro, incluidas las páginas anteriores. |
| Comprar y recibir | En **Compras**, crea una orden con uno o más productos. La orden no cambia el stock. Selecciona el renglón, la cantidad realmente recibida y la referencia de entrega. Usa una referencia distinta por entrega de ese mismo renglón. Si el proveedor cancela lo que falta, cierra el saldo pendiente con un motivo. |
| Conciliar un conteo | En **Conteos**, abre el saldo de un producto y ubicación antes de contar. Registra la cantidad física, incluso cero. Si otro movimiento cambió el saldo, la aplicación pide volver a contar. Consulta la cantidad anterior, el conteo y la diferencia en el historial. |
| Priorizar compras | En **Análisis**, elige el SKU y, si necesitas abastecer un lugar concreto, filtra por ubicación. Revisa el plazo, la demanda, el saldo y las órdenes esperadas. **Preparar orden** prellena el producto y la cantidad para revisión. |
| Simular abastecimiento | En **Planificación**, selecciona producto y ubicación, ajusta demanda, plazo, cobertura y capacidad, y consulta el calendario y la comparación histórica. |
| Exportar | En **Importar y exportar**, descarga existencias, historial o análisis. Los reportes usan CSV UTF-8 y pueden abrirse en una hoja de cálculo. |
| Administrar accesos | En **Administración**, crea usuarios, cambia contraseñas, activa o desactiva cuentas y revisa las operaciones recientes. Los cambios de estado o contraseña revocan las sesiones de esa cuenta. |

Las cantidades admiten tres decimales, usando punto o coma decimal en los formularios. El costo de referencia admite dos. Configura los costos en una sola moneda. Usa el costo de referencia para análisis operativo. La valoración contable, los impuestos y la facturación quedan fuera del alcance.

**Permisos.** Administrador gestiona catálogos, importaciones y usuarios, consulta auditoría y registra operaciones. Operador consulta y registra movimientos, conteos y compras. Consulta puede leer y exportar. Cada cuenta usa su propia contraseña.

**Datos separados.** Para practicar con una base diferente, detén la aplicación y arráncala así en PowerShell. Puedes volver al archivo normal quitando la configuración con `Remove-Item Env:INVENTORY_DB`.

```powershell
$env:INVENTORY_DB = 'data/practica.sqlite'
node --disable-warning=ExperimentalWarning app.mjs
```

Usa `INVENTORY_PORT` para elegir otro puerto. Abre siempre la dirección `127.0.0.1` y el puerto que imprime la aplicación. Esta versión está diseñada para ejecutarse en una estación local con acceso controlado al usuario del sistema operativo.

### Del escenario a la compra

1. Carga los datos sintéticos desde la configuración inicial. En **Planificación**, elige **PRO-001** y **Almacén central / A-01**.
2. Usa plazo **14 días** y demanda **250 %** para explorar un aumento. Pulsa **Simular escenario**. Lee la fecha de primer faltante, las recepciones programadas y la comparación histórica. La capacidad opcional se expresa en unidades de ese SKU para el ámbito seleccionado.
3. Pulsa **Revisar propuesta de compra**. Confirma proveedor, destino, cantidad y fecha. **Crear orden** registra la orden. El saldo cambia cuando registras una recepción, incluso si es parcial.

Los resultados dependen del historial local y de los pedidos que siguen abiertos. Con menos de 28 días completos desde el primer movimiento del ámbito, el cálculo usa el mínimo manual. Las recepciones vencidas se muestran aparte. Los datos de demostración sirven para practicar, y los errores históricos por SKU sirven para comparar métodos en ese historial.

En **Cómo se calcula la compra** puedes revisar qué activó la recomendación y cuánto se necesita antes de aplicar la capacidad. El stock de seguridad es un margen estimado a partir de salidas registradas. La incertidumbre del proveedor, la demanda perdida por desabasto y la capacidad compartida quedan fuera del cálculo.

Introduce **7** en **Demora adicional de una nueva compra** para comparar el primer faltante y el mayor déficit al cierre antes de la llegada nominal y retrasada. Cambia la demanda relativa para repetir el análisis con otro supuesto de consumo. La fecha y cantidad del formulario de compra siguen siendo las de la propuesta nominal. El [experimento reproducible](docs/DEMAND_UNCERTAINTY.md) documenta la diferencia entre demanda sintética y salidas observadas.

### Comparar compras conjuntas

En **Planificación → Comparar compras conjuntas**, selecciona una ubicación y de 2 a 12 productos. Con los datos sintéticos, elige **B-02**, **EMP-001**, **PRO-001** y **PRO-002**, con presupuestos **0** y **2000**. El segundo escenario incluye dos lotes por **1680** a costo de referencia. En esta ubicación se usan los mínimos manuales para estos SKU por falta de historial.

La comparación reutiliza la propuesta por producto y muestra la selección por fecha frente a la búsqueda exacta bajo el presupuesto. Cada propuesta entra completa o queda fuera. Filas sin costo positivo se excluyen del cálculo monetario, y los resultados sirven para revisar las compras con el proveedor.

### CSV propio

Descarga la plantilla desde la aplicación. Guarda el archivo en CSV UTF-8 separado por comas, con estos encabezados y al menos un registro:

```csv
sku,name,category,unit,supplier,barcode,cost,minimum
CAJA-01,"Caja, mediana",Empaque,pieza,,000019,24.50,12
```

Usa nombres de catálogos registrados. Proveedor y código de barras son opcionales. El tamaño máximo es 175 KB y el límite es 1,000 productos. Valida primero, revisa la categoría, unidad y proveedor de la vista previa y confirma el lote. Si cambia el catálogo y la vista previa deja de coincidir, vuelve a validar el CSV. Una importación solo crea productos y se aplica completa. Para preservar ceros iniciales al editar una hoja de cálculo, configura la columna del código como texto. Los lectores que funcionan como teclado pueden introducir el código en la búsqueda del catálogo.

### Integración local

| GET autenticado | Datos |
|---|---|
| `/api/v1/products` | Identificadores, SKU y atributos de catálogo |
| `/api/v1/stock` | Saldos por producto y ubicación |
| `/api/v1/movements` | Movimientos y saldo resultante |

Una integración local puede obtener la cookie de una cuenta **Consulta** mediante `POST /login`, formato `application/x-www-form-urlencoded`, campos `name` y `password`, y cabecera `Origin` con el origen exacto que imprime el servidor. Conserva la cookie de sesión sin escribirla en logs. Expira a las 12 horas. Las respuestas de lectura usan `{ quantityScale, costScale, next, data }`. Divide cantidades entre 1,000 y costos entre 100. Aceptan `limit` de 1 a 200 y `after` con el cursor entregado en `next`. Para sincronización incremental usa movimientos. La lectura de saldos representa el estado actual y puede cambiar entre páginas.

## Respaldo y recuperación

Desde la raíz, con `INVENTORY_DB` apuntando a la base a respaldar, ejecuta:

```powershell
node --disable-warning=ExperimentalWarning app.mjs backup data/respaldo-01.sqlite
```

Conserva juntos el archivo y su pareja `respaldo-01.sqlite.sha256`, fuera del alcance de usuarios sin permiso. SQLite genera una copia coherente aunque la aplicación esté abierta. La huella detecta cambios accidentales. La copia incluye datos, usuarios y hashes de contraseñas, por lo que requiere la misma protección que la base activa.

Puedes verificar el respaldo antes de necesitarlo. El comando comprueba la huella, la integridad de SQLite, los saldos, las recepciones y las transferencias en una copia temporal. Devuelve código 0 si pasa y código 1 si falla.

```powershell
node --disable-warning=ExperimentalWarning app.mjs verify-backup data/respaldo-01.sqlite
```

Recupera a una ruta nueva. La herramienta verifica huella, integridad y saldos, y revoca todas las sesiones restauradas. Inicia una instancia usando ese archivo y valida las existencias y órdenes antes de utilizarlo como base habitual.

```powershell
node --disable-warning=ExperimentalWarning app.mjs restore data/respaldo-01.sqlite data/recuperado-01.sqlite
$env:INVENTORY_DB = 'data/recuperado-01.sqlite'
node --disable-warning=ExperimentalWarning app.mjs
```

La comprobación de huella presupone un respaldo de procedencia confiable y una huella conservada por el administrador. Configura permisos del sistema operativo en el directorio de trabajo y sus copias. El almacenamiento de esta versión depende de esa protección local.

## Comprobaciones y diseño

`node --disable-warning=ExperimentalWarning --test` ejecuta pruebas unitarias e integración contra una conexión de loopback y una base sintética. Para repetir la prueba de navegador con Chromium o Edge ya instalado, ejecuta `node scripts/browser-smoke.mjs <ruta-al-ejecutable>` desde la raíz. Usa un perfil temporal.

Consulta el [atlas navegable sin conexión](docs/arquitectura.html), las [decisiones de arquitectura](ARCHITECTURE.md) y la [guía de portafolio](PORTFOLIO_GUIDE.md). Las [capturas sintéticas](evidence/screenshots) y el [manifiesto de evidencia](evidence/manifest.json) son material visual histórico de v1.2.0; no representan por sí solos la versión actual.

## Aprendizajes técnicos

- Registrar movimientos en un libro inmutable permite conservar el rastro de cada cambio y conciliarlo con el saldo de cada ubicación.
- Separar planificación, confirmación y recepción permite ensayar decisiones antes de registrar una orden o modificar existencias.
- Evaluar pronósticos con cortes temporales del mismo horizonte permite comparar métodos usando solo datos disponibles en cada fecha de origen.

La guía de portafolio recorre el código y prepara una entrevista técnica. El [estudio reproducible de demanda y demoras](docs/DEMAND_UNCERTAINTY.md) documenta los supuestos y límites de la simulación más reciente.
