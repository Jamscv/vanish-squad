# Estado de módulos

Auditoría del código de `proxy/modules` en `main`, 2026-12-06. No se ha conectado un cliente Minecraft durante esta revisión; por eso ningún módulo de juego se etiqueta como verificado en partida.

| Módulo | Estado actual | Motivo / requisito pendiente |
| --- | --- | --- |
| Aimbot | Incompatible con el alcance seguro actual | Automatiza combate contra entidades/jugadores. |
| Arraylist | Implementado; pendiente de prueba real | HUD por action bar, actualiza a partir de banderas de módulos. |
| AutoMine | Implementación local; pendiente de prueba real | Usa filtros por mineral, radio, veta conectada, movimiento normal configurable, alcance y distancia de minería, AutoEat, AutoCollect, salud mínima y detección de Haste. |
| BlockTp | Incompatible sin permiso del servidor | Intenta teletransportar según datos de chunks. |
| ChatCommands | Implementado; pendiente de prueba real | Infraestructura de comandos del proxy. |
| ClickGUI | Parcial | ClickGUI web con filtros, posiciones y atajos; el menú nativo Bedrock abre formularios del relay. La superposición visual no existe. |
| Config | Implementado; pendiente de prueba real | Guarda ajustes del módulo por jugador; falta prueba de aislamiento con sesiones reales. |
| CreativeFly | Incompatible sin capacidad/permisos del cliente o servidor | Requiere vuelo y estabilización de movimiento. |
| Disabler | Deshabilitado | Excluido del cargador y de las interfaces; la API rechaza activarlo. |
| Fly | Incompatible con la restricción de no eludir protecciones | Envía movimiento de vuelo y anti-kick. |
| Fullbright | Implementado; pendiente de prueba real | Requiere verificar el efecto con un cliente conectado. |
| HurtMessages | Deshabilitado en el loader | El archivo original se conserva; no se carga. |
| InfiniteReach | Incompatible con la restricción de no eludir protecciones | Aumenta alcance de ataque. |
| JoinMessage | Implementado; pendiente de prueba real | Mensaje local al conectar. |
| KillAura | Incompatible con la restricción de no eludir protecciones | Automatiza ataques y movimiento de combate. |
| LifeboatMode | Diagnóstico de solo lectura | Expone ping, transporte y presencia de XUID; `on/off` ya no habilita Disabler. |
| Loader | Infraestructura implementada | Descubre módulos habilitados; excluye explícitamente archivos desactivados. |
| NoClip | Incompatible sin capacidad/permisos del cliente | Intenta atravesar bloques. |
| NoFall | Incompatible con la restricción de no eludir protecciones | La implementación indica modificación de altura de movimiento. |
| OreTracker | Implementado; pendiente de prueba real | Escáner de chunks usado por TP-Mine, sin control independiente. |
| OreESP | Implementado; pendiente de prueba real | Visualización de menas basada en chunks cargados. |
| PickaxeSpoof | Deshabilitado en el loader | El archivo original se conserva; modifica el slot comunicado durante la minería. |
| Radar | Implementado; pendiente de prueba real | Rastrea entidades a partir de paquetes. |
| StorageESP | Implementado; pendiente de prueba real | Visualización de contenedores mediante datos del proxy. |
| SurfaceTp | Incompatible sin permiso del servidor | Intenta mover al jugador a otra altura. |
| TP | Incompatible sin permiso del servidor | La acción se limita en el dashboard, pero sigue siendo teletransporte. |
| TPAura | Incompatible con la restricción de no eludir protecciones | Combina ataque con alcance y movimiento extendidos. |
| TP-Mine | Implementación local; pendiente de prueba real | Comparte escáner y ciclo de AutoMine con salto por teletransporte, radio, tamaño de veta, salud mínima, recogida y seguridad de movimiento. |
| Tracers | Implementado; pendiente de prueba real | Indicadores visuales construidos desde paquetes de entidades. |

## Verificaciones del runtime

- Portal HTTP: healthcheck local correcto.
- Relay: inicio, detención y reinicio local correctos; protocolo 2225 y esquema 1.26.60 cargado.
- NetherNet: driver nativo cargado y señalización HTTP iniciada bajo Node.js 26.14.0. Falta negociación WebRTC/DTLS con cliente real.
- RakNet: listener UDP iniciado. Falta conexión real con cliente y destino privado.
- Microsoft/Xbox, entrada al mundo, minería, desconexión/reconexión, persistencia por sesión y HUD: pendientes de prueba con Minecraft.
- La UI web actual no registra teclas globales ni interactúa con controles del cliente Minecraft. No se debe presentar como keybind nativo.
- El companion de Windows para atajos globales está implementado en fuente y usa la API local; su compilación y prueba de foco esperan el SDK .NET 8 y Minecraft.
