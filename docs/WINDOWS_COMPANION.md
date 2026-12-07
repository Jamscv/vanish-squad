# Companion de teclas de Windows

El companion usa `RegisterHotKey` de Windows y consulta la API local ya existente. No abre un puerto, no inicia otro servidor y no inyecta código en Minecraft. Solo ejecuta atajos mientras Minecraft está en primer plano; el dashboard guarda las asignaciones en `.bot-data/proxy-keybinds.json`.

## Inicio

1. Inicia Vanish Proxy y comprueba que el portal esté en `http://127.0.0.1:3000`.
2. Instala el SDK de .NET 8 en Windows si aún no está instalado.
3. Ejecuta `dotnet run --project windows-companion/VanishProxy.Companion.csproj`.
4. En el ClickGUI del dashboard, usa el botón `KEY` de un módulo para asignar una combinación. `Insert` abre el formulario nativo del ClickGUI en Minecraft.
5. Entra manualmente a Minecraft y verifica las asignaciones en tu mundo autorizado.

La ventana de consola del companion muestra si cada combinación pudo registrarse. Windows reserva las combinaciones registradas mientras el companion está activo; el companion solo envía acciones cuando Minecraft está enfocado. Windows no permite que dos aplicaciones registren la misma combinación global; si una ya está ocupada, escoge otra desde el dashboard. Se admiten Ctrl, Alt y Shift junto con letras, números, F1–F12 y algunas teclas de navegación.

Compila la aplicación con el SDK de .NET 8 usando `dotnet build windows-companion/VanishProxy.Companion.csproj --configuration Release`. Para ejecutarla, usa `dotnet run --no-build --project windows-companion/VanishProxy.Companion.csproj --configuration Release`.
