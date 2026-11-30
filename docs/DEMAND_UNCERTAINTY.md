# Sensibilidad de demanda y plazo

Evidencia histórica de InventoryOps 1.4.0. Reproduce el estudio desde la raíz con `node --disable-warning=ExperimentalWarning scripts/demand-uncertainty.mjs`.

[Generador reproducible](../scripts/demand-uncertainty.mjs). Ocho semillas y 182 días por serie. La demanda verdadera ocurre cada tercer día con tamaños variables. Las ventas observadas se limitan por stock y una reposición semanal de 18 o 4 unidades. Cada pronóstico usa hasta 90 días anteriores y elige el método con plazo nominal de siete días. Se evalúa demanda verdadera posterior a siete orígenes por serie, separados por 14 días. Los dos plazos y regímenes comparten la demanda. Los historiales de orígenes sucesivos se solapan.

| Historial | Plazo | Orígenes | MAE media | MAE método elegido | Excede saldo de 12 | Excesos omitidos por tasa elegida |
|---|---:|---:|---:|---:|---:|---:|
| Sin censura | 7 | 56 | 2.85 | 2.46 | 6 | 6 |
| Sin censura | 14 | 56 | 4.18 | 3.27 | 49 | 0 |
| Censurado | 7 | 56 | 4.61 | 4.61 | 6 | 6 |
| Censurado | 14 | 56 | 9.48 | 9.48 | 49 | 49 |

MAE en unidades de demanda acumulada. La exposición del experimento usa un saldo fijo contrafactual de 12 y cero recepciones pendientes durante la evaluación. Por eso los excesos reales coinciden entre historiales para cada plazo. La censura ocultó en promedio 60.30 unidades por ventana de entrenamiento. El selector eligió SBA en 46 orígenes sin censura y cinco con censura. Los resultados respaldan mostrar escenarios y explicar la censura. No estiman el nivel de servicio, ahorro ni el efecto de una política real de compras.
