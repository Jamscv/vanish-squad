# Vanish Proxy

Vanish Proxy es un relay local Bedrock con dashboard web para Windows. El repositorio conserva también partes de la aplicación anterior Vanish Squad; ambos componentes usan el mismo proceso y los datos de cuenta siguen siendo locales.

## Instalación local

Se requiere Node.js 26.4 o posterior para la integración FFI de NetherNet. Instala dependencias con `npm install` y ejecuta `npm run dev`. El portal abre en `http://127.0.0.1:3000`. `npm start` inicia el servidor y `npm run build` genera el portal de producción.

El dashboard HTTP se enlaza a `127.0.0.1` por defecto. Puedes cambiar la dirección con `HOST` y el puerto con `PORT`. La API todavía no tiene inicio de sesión ni aislamiento entre usuarios; mantenla en loopback y no la publiques en una red.

Inicia o detén el relay desde la página Proxy. El listener predeterminado usa UDP 19132 para RakNet. NetherNet también necesita su puerto TCP de señalización HTTP y el UDP para WebRTC (por defecto 19132 y 19134). El destino inicial `127.0.0.1:19133` es un marcador local: selecciona en el dashboard el host y puerto de tu mundo Bedrock privado autorizado antes de conectar. El relay impide apuntar al mismo endpoint de escucha.

El inicio de sesión Microsoft/Xbox, la configuración del proxy y la identidad de NetherNet se guardan en `.bot-data/`. El directorio y los archivos de claves, tokens y caché están excluidos de Git. No compartas esos datos. `.env.example` solo contiene marcadores.

## Estado técnico

- Se conserva el relay MITM basado en `bedrock-protocol` y el transporte NetherNet existente; no se agrega otro servidor ni plugin.
- `@jsprismarine/nethernet` y `@jsprismarine/native-network` están fijados en `0.28.0`; `bedrock-protocol`, en `3.61.0`.
- La versión 1.26.65 usa el esquema 1.26.60 porque ambas anuncian el protocolo 2225 y el changelog de protocolo no indica cambios de paquetes.
- AutoMine usa movimiento normal; TP-Mine usa el salto de teletransporte de la arquitectura MITM existente. Ambos comparten selección de vetas, protección del jugador y recogida; la minería en servidor requiere prueba manual.
- El ClickGUI del dashboard tiene atajos para la ventana enfocada. El menú dentro de Minecraft usa formularios Bedrock del relay; no es una superposición visual inyectada.
- El companion opcional de Windows registra atajos globales mediante `RegisterHotKey` y solo los ejecuta cuando Minecraft está enfocado. Consulta [su guía](docs/WINDOWS_COMPANION.md); requiere .NET 8.
- Hay módulos heredados que no son compatibles con un relay respetuoso de las reglas del servidor. Disabler está excluido del cargador y de la interfaz.

## Comprobaciones

`npm test` ejecuta pruebas automatizadas con `node:test`; `npm run lint` comprueba TypeScript y `npm run build` compila el portal. La autenticación Microsoft, la negociación WebRTC/DTLS, la entrada al mundo, el HUD y la minería requieren un cliente Bedrock real y un mundo autorizado.

## Solución de problemas

- Si el portal no inicia, confirma Node.js 26 y que el puerto HTTP esté libre.
- Si el relay no puede enlazarse, elige un puerto UDP/TCP libre y revisa las reglas locales de Windows Firewall.
- Si NetherNet no carga, revisa los logs de la página Proxy. Que RakNet inicie no confirma que NetherNet haya negociado WebRTC.
- Si falla el inicio Xbox, sigue el código de dispositivo que muestra el dashboard. Mantén `.bot-data/` para conservar la sesión.
