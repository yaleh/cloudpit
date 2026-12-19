<!-- cloudpit-translation-banner -->
> **Sincronización de la traducción** — Esta traducción sigue el [README en inglés](../README.md) (`source-commit: 9d70b0b48`, `source-date: 2026-12-16`). Los comandos de instalación, la tabla de agentes y las referencias a capturas de pantalla siguen la versión inglesa.

<div align="center">
  <h1>Cloudpit</h1>
  <p><b>Una interfaz web autoalojada para siete agentes de programación con IA.</b><br>
  Ejecútala en la máquina donde trabajan tus agentes y usa tus proyectos, tus sesiones y la
  configuración de tus agentes desde un navegador de escritorio o un teléfono.</p>
  <p>
    <a href="https://github.com/yaleh/cloudpit/releases">Versiones</a> ·
    <a href="https://github.com/yaleh/cloudpit/issues">Problemas</a> ·
    <a href="./README.md">Documentación</a> ·
    <a href="../CONTRIBUTING.md">Contribuir</a>
  </p>
  <p><sub><a href="../README.md">English</a> · <a href="./README.ru.md">Русский</a> · <a href="./README.de.md">Deutsch</a> · <a href="./README.ko.md">한국어</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.tr.md">Türkçe</a> · <b>Español</b> · <a href="./README.fr.md">Français</a> · <a href="./README.id.md">Bahasa Indonesia</a> · <a href="./README.it.md">Italiano</a></sub></p>
</div>

## Captura de pantalla principal

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./screenshots/chat-dark.png">
    <img src="./screenshots/chat-hero.png" alt="Una conversación de Cloudpit con filas de razonamiento, filas de herramientas y el compositor" width="1200">
  </picture>
</p>

<p align="center">
  <img src="./screenshots/mobile-chat.png" alt="La misma conversación en un teléfono" width="260">
</p>

Todas las imágenes de esta página y de las guías provienen de una instancia de demostración aislada en ejecución. El conjunto completo, con la ruta y el tema con los que se tomó cada captura, está en la [galería de capturas](./user/screenshots.md).

## Por qué Cloudpit

Cloudpit pone una sola interfaz web sobre los agentes de programación que ya usas. Descubre los proyectos y las conversaciones que ya están en la máquina, conserva la configuración y las credenciales propias de cada agente y añade lo que una terminal no te da:

- **Siete agentes, un solo espacio de trabajo.** Claude Code, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek y Antigravity comparten la misma lista de sesiones, el mismo selector de modelos y la misma transcripción.
- **Sesiones residentes.** Mantén vivo un proceso del agente entre turnos en lugar de pagar el arranque en cada mensaje, con una barra de estado, un límite de inactividad y una entrada que llega al proceso.
- **Vistas más allá del chat.** Archivos y control de versiones, sesiones de navegador, tableros de tareas, un grafo de arquitectura y diagnósticos son pestañas de la misma sesión.
- **Úsala desde cualquier lugar.** El diseño se adapta al teléfono y el servidor puede situarse detrás de tu propio proxy inverso y TLS.
- **Autoalojada por diseño.** Los archivos del proyecto, las credenciales de los agentes y las transcripciones se quedan donde los agentes ya los guardan; Cloudpit los indexa en lugar de poseerlos.

## Inicio rápido

Requiere **Node.js 22 o posterior** y al menos una CLI de agente de programación instalada y con la sesión iniciada.

```bash
npx @yalehwang/cloudpit
```

O instálala globalmente para conservarla:

```bash
npm install -g @yalehwang/cloudpit
cloudpit
```

Abre `http://localhost:3001`. El primer arranque crea la cuenta única y luego ejecuta un breve asistente de configuración inicial para tu identidad de git y los inicios de sesión opcionales de los agentes. Los proyectos y sesiones existentes se descubren automáticamente: no hay nada que importar.

Este repositorio ofrece dos formas opcionales de empaquetado: el ejecutor experimental de sandbox Docker (`npx @yalehwang/cloudpit sandbox ~/my-project`, consulta [docker/](../docker/)) y la aplicación de escritorio para Windows con bandeja del sistema desde [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

Para una instalación persistente, sigue [Despliegue](./admin/deployment.md), [Configuración](./reference/configuration.md) y [Datos y copias de seguridad](./admin/data-and-backup.md).

## Agentes compatibles

Cloudpit incluye siete runtimes de proveedores. Una sesión pertenece al agente que la inició, y la CLI de cada agente mantiene sus propias credenciales, su configuración y su directorio de transcripciones.

| Agente | Id del runtime | Ciclo de vida | Notas |
| --- | --- | --- | --- |
| Claude | `claude` | por ejecución o residente | CLI de Claude Code; el agente predeterminado |
| Codex | `codex` | por ejecución o residente | CLI de OpenAI Codex |
| Cursor | `cursor` | solo por ejecución | CLI de Cursor |
| OpenCode | `opencode` | solo por ejecución | CLI de OpenCode |
| CodeBuddy | `codebuddy` | solo residente | superficie de solo lectura más un host ACP residente |
| DeepSeek | `dsh` | solo residente | un único host DSH compartido |
| Antigravity | `agy` | solo residente | catálogo de la CLI de Antigravity |

Los niveles de razonamiento, los modos de permisos, los catálogos de modelos y el flujo de inicio de sesión de cada agente difieren; la [guía de proveedores y modelos](./user/providers-and-models.md) tiene la matriz completa de capacidades y la [referencia de proveedores](./reference/providers.md) mantiene la copia estable.

## Recorrido por las funciones

| Área | Qué obtienes | Guía |
| --- | --- | --- |
| Chat y compositor | Transcripciones en streaming con filas de razonamiento y de herramientas, archivos adjuntos, sugerencias de respuesta y un compositor que respeta los permisos | [Chat y compositor](./user/chat-and-composer.md) |
| Sesiones residentes | Un proceso de agente de larga duración por sesión, con barra de estado y límite de inactividad | [Sesiones residentes](./user/resident-sessions.md) |
| Voz | Dictado mediante un reconocedor configurable, incluida la ruta de captura en tiempo real | [Voz](./user/voice.md) |
| Archivos y control de versiones | Árbol del proyecto, editor de código, estado de git, ramas, historial y worktrees | [Pestañas del espacio de trabajo](./user/workspace-tabs.md) |
| Navegador | Sesiones de navegador dirigidas por los agentes, con vista en vivo y controles | [Pestañas del espacio de trabajo](./user/workspace-tabs.md) |
| Tareas | La integración opcional con TaskMaster | [Pestañas del espacio de trabajo](./user/workspace-tabs.md) |
| Plugins | Pestañas, servicios de backend e integraciones de terceros | [Ajustes y diagnósticos](./user/settings-and-diagnostics.md) |
| Inferencia | Un endpoint compartido y dos perfiles fijos para las funciones basadas en LLM que no son sesiones de programación | [Proveedores y modelos](./user/providers-and-models.md) |
| Cockpit | La vista de atención a nivel de flota para el trabajo en ejecución | [Cockpit](./user/cockpit.md) |
| Quay | El tablero de tareas de un proyecto y los estados por los que pasa el trabajo | [Quay](./user/quay.md) |
| Arquitectura | Un grafo de archivos y entidades para la sesión | [Arquitectura](./user/architecture.md) |
| Diagnósticos | Estado de las funciones, registros y fallos recientes | [Ajustes y diagnósticos](./user/settings-and-diagnostics.md) |

## Superficies del espacio de trabajo

Dentro de una sesión, la tira de pestañas muestra estas vistas:

| Superficie | Qué muestra | Aparece cuando |
| --- | --- | --- |
| Chat | La conversación; siempre en primer lugar | Siempre |
| Quay | El tablero de tareas del proyecto | El proyecto tiene `.quay/config.yml` |
| Arquitectura | El grafo de archivos y entidades | El proyecto tiene un índice de análisis de ArchGuard |
| Archivos | El árbol del proyecto y el editor de código | Siempre |
| Control de versiones | Estado de git, ramas, historial y worktrees | Siempre |
| Navegador | Sesiones de navegador abiertas por los agentes | El navegador está habilitado en los ajustes |
| Tareas | Tareas de TaskMaster | TaskMaster está habilitado en los ajustes |
| Shell | Una terminal en el directorio del proyecto | Siempre; deshabilitada para sesiones residentes |
| Pestañas de plugins | La vista propia de cada plugin habilitado | El plugin está instalado y habilitado |

Los ajustes tienen 14 secciones: Agentes, Apariencia, Este dispositivo, Git, API y tokens, Voz, Tareas, Inferencia, Cockpit, Navegador, Plugins, Notificaciones, Acerca de y Diagnósticos. [Ajustes y diagnósticos](./user/settings-and-diagnostics.md) cubre cada una de ellas.

## Configuración y datos

El servidor lee `SERVER_PORT` (por defecto `3001`), `HOST` (por defecto `0.0.0.0`; usa `127.0.0.1` para quedarte en local), `DATABASE_PATH`, `CLOUDPIT_HOME` y los directorios home específicos de cada proveedor. La [referencia de configuración](./reference/configuration.md) enumera el conjunto completo, sus valores predeterminados y las reglas de precedencia.

El estado duradero vive en `~/.cloudpit`, o en `$CLOUDPIT_HOME` cuando está definido. `auth.db` contiene la cuenta, el índice de proyectos y sesiones, los ajustes, los tokens OAuth y el estado de observación, junto a los archivos adjuntos y los datos de voz. La política del servidor es un archivo aparte en `~/.config/cloudpit/server.settings.json`.

Los archivos del proyecto y las transcripciones de los agentes **no** son propiedad de Cloudpit: permanecen en los directorios propios de los agentes, y el índice de sesiones solo apunta a ellos. Consulta [Datos y copias de seguridad](./admin/data-and-backup.md) para ver la estructura completa, qué hay que copiar y cómo funciona una restauración.

## Seguridad

Cloudpit es una aplicación **de un solo usuario y autoalojada**. El primer registro crea la única cuenta; todas las peticiones posteriores se limitan al token de esa cuenta.

- **Escucha y autentica.** `HOST=0.0.0.0` es el valor predeterminado para que un teléfono de tu red pueda conectarse. Usa `HOST=127.0.0.1` cuando no lo necesites y coloca delante un proxy inverso con TLS antes de exponer el puerto. Consulta [Autenticación y acceso](./admin/auth-and-access.md) y [Despliegue](./admin/deployment.md).
- **Las credenciales de los agentes se quedan con los agentes.** Los inicios de sesión se escriben en el almacén de credenciales propio de cada proveedor; Cloudpit no actúa como proxy de la cuenta. Las claves de API y los tokens de acceso personal de Cloudpit viven en **Ajustes → API y tokens**.
- **Las sesiones residentes comparten el límite de confianza del servidor.** Un proceso de agente residente se ejecuta con el usuario del sistema operativo del servidor. Habilita el modo residente solo para proyectos y máquinas de confianza.
- **Mantén privada la raíz de datos.** `auth.db` contiene la cuenta, las claves de API y los tokens OAuth; haz copias de seguridad y restringe el acceso igual que con cualquier otro almacén de credenciales.

Consulta [Datos y copias de seguridad](./admin/data-and-backup.md) para la estructura del estado y [Despliegue](./admin/deployment.md) para una instalación reforzada.

## Desarrollo

```bash
npm install
npm run dev        # servidor en :3001 más el servidor de desarrollo de Vite
npm run build      # bundle del cliente y compilación del servidor
npm test           # suites de pruebas del servidor y de los scripts
npm run typecheck  # proyectos TypeScript raíz, servidor y scripts
```

El servidor y los scripts son TypeScript (o JavaScript con comprobación estricta dentro de `scripts/`) con un cliente React/Vite. El trabajo de desarrollo se registra como tareas, objetivos y decisiones en `tasks/`, `goals/` y `adr/`. Empieza por [CONTRIBUTING.md](../CONTRIBUTING.md), después el [índice de documentación](./README.md) y la [arquitectura del runtime de chat](./architecture/README.md).

Las comprobaciones de documentación son scripts Node sin dependencias, por ejemplo `node scripts/docs-check.mjs --scope readme` y `node scripts/docs-check.mjs --scope screenshots`.

## Publicación de versiones

Las versiones se publican desde `develop` mediante dos flujos de trabajo de activación manual en `.github/workflows/`:

1. **Release** — incrementa la versión con release-it, actualiza [CHANGELOG.md](../CHANGELOG.md), etiqueta `vX.Y.Z`, crea la Release de GitHub y publica `@yalehwang/cloudpit` en npm.
2. **Desktop Release** — compila la aplicación de escritorio para Windows con bandeja del sistema y el runtime de servidor local de esa etiqueta, y los adjunta a la release.

El historial de versiones vive en [CHANGELOG.md](../CHANGELOG.md) y en [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

## Preguntas frecuentes

<details>
<summary>¿También necesito una suscripción de IA?</summary>

Sí. Cloudpit es la interfaz, no el modelo. Tú aportas tu propia cuenta de agente o tu acceso a la API de Claude, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek o Antigravity.

</details>

<details>
<summary>¿Puedo usarla en mi teléfono?</summary>

Sí. Ejecuta el servidor en tu máquina y abre `http://<tu-ip>:3001` desde el teléfono. El diseño cambia a una cabecera compacta, un selector de vistas en la parte inferior y un compositor del tamaño de un teléfono.

</details>

<details>
<summary>¿Cloudpit guarda su propia copia de mis conversaciones?</summary>

Mantiene un índice, no una segunda transcripción. Los proyectos y las sesiones se descubren en los directorios propios de los agentes; borrar la base de datos de Cloudpit no borra esas transcripciones.

</details>

<details>
<summary>¿Los cambios que hago en la interfaz afectan a la configuración de mis agentes?</summary>

Sí. Los servidores MCP, los permisos y los ajustes de proveedores que cambias en la interfaz se escriben en la misma configuración que los agentes leen de forma nativa, y lo contrario también es cierto.

</details>

<details>
<summary>¿Dónde informo de un error?</summary>

Abre una incidencia en [github.com/yaleh/cloudpit/issues](https://github.com/yaleh/cloudpit/issues). Incluye la versión de la release, el proveedor implicado y las líneas relevantes del registro del servidor.

</details>

## Relación con el proyecto original

Cloudpit es un fork de [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui), publicado en npm como [`@yalehwang/cloudpit`](https://www.npmjs.com/package/@yalehwang/cloudpit). El fork se separó del proyecto original en `v1.37.3` y desde entonces ha desarrollado sus propios proveedores, su runtime de sesiones y sus superficies de espacio de trabajo. El trabajo posterior del proyecto original no se fusiona automáticamente, y el ámbito de npm `@cloudcli-ai` y las imágenes Docker construidas a partir de él son del proyecto original, no de este repositorio. El historial propio del fork vive en [CHANGELOG.md](../CHANGELOG.md) y en [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

---

GNU Affero General Public License v3.0 o posterior (AGPL-3.0-or-later): consulta [LICENSE](../LICENSE) para el texto completo, incluidas las condiciones adicionales de la Sección 7.

- [Shared Instance security model](./security/shared-instance.md) · [operations runbook](./operations/shared-instance.md)
