# Changelog

All notable changes to Ellmgate are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Every artefact of a release carries the same product version and the release is tagged `ellmgate-v<version>` ([the Ellmgate documentation](https://docs.ellmgate.ai)). Operator steps for an upgrade, when a release needs any, are in [MIGRATION.md](MIGRATION.md).

## 1.2.1

- Configure the context window for native Ollama chat models in the Admin Console.
- Use a private CA certificate for an authenticated Ollama endpoint while keeping HTTPS hostname verification enabled. Test the saved connection from Gateway.
- Follow clearer Community setup, source-client enrolment and certificate trust instructions.

[Read the full 1.2.1 release notes](release/notes/1.2.1.md).

## 1.2.0

- Desktop groups chats by project, searches message text, and adds a dedicated Changes view shared with VS Code.
- Administrators can discover available releases and get packages for managed deployment from the Admin Console.
- Integration Access Keys have dedicated setup pages, reusable service accounts, and per-key controls for tools declared by client applications.
- Deployments require trusted TLS certificates and HTTPS service URLs. Review the upgrade requirements before updating.

[Read the full 1.2.0 release notes](release/notes/1.2.0.md).

## Initial release notes

The first public release of Ellmgate, the self-hosted, single-tenant enterprise AI agent platform from VINDCOM. Ellmgate is fair-code, licensed under the Ellmgate Fair-Code License ([licence.md](licence.md)). Community Edition is the baseline; Enterprise Edition capabilities need an activated Enterprise licence.

This release is a clean break from every earlier development build: there is no upgrade path, no data migration and no compatibility layer for those builds. See [MIGRATION.md](MIGRATION.md).

### Added

- **Admin console.** The single source of configuration for the deployment: users, roles, departments and projects, identity provider, models and providers, personas, policies, MCP servers, plugins, instructions, usage limits and budgets, device enrolment and the audit trail. First-run setup needs the one-time setup code printed to the console log, or `ADMIN_SETUP_TOKEN`.
- **Gateway.** Every model request goes through the gateway, which holds the provider credentials and enforces sign-in, device policy, quota and budgets. Custom applications call it with admin-console Integration Keys through OpenAI-compatible routes.
- **One engine for every desktop interface.** The TUI (`ellmgate-tui`), Desktop and the VS Code extension all run the installed `ellmgate-engine`. The engine applies only the configuration the console signs (Ed25519, key pinned at enrolment) and reads no local configuration files in release builds.
- **Device enrolment.** Devices enrol with a one-time token, an enrolment link or MDM machine policy, and bind a device key held in the OS keystore. Require enrolled device can run in report or enforce mode at the console and gateway.
- **Sign-in.** Community Edition signs users in at the admin console. Enterprise Edition adds single sign-on with Microsoft Entra ID, Google Workspace, Okta, Auth0, Keycloak and other OIDC providers, using Authorization Code with PKCE over a loopback redirect and Device Code as the fallback.
- **WebUI.** A browser chat interface served from the deployment.
- **Enterprise Edition.** HiveMind (the organisation wiki), the security policies page (secret scanning, prompt injection detection, PII and PCI protection and related controls), Shadow AI discovery, the gateway request log, SIEM export and observability, evaluations, and bot hosts for Microsoft Teams, Slack and Discord.
- **Release artefacts.** A per-machine Windows MSI and a macOS pkg, each carrying Desktop, the engine, the TUI and the network proxy. On Linux, the `ellmgate` package (engine, TUI and network proxy) as a deb and an rpm, and the Desktop as the `ellmgate-desktop` deb for Debian 12 and Ubuntu 22.04 and 24.04. The VS Code extension ships as a VSIX without binaries and uses the installed engine. Server components ship as container images at the same version. Silent install, upgrade, uninstall and detection rules for Intune, Configuration Manager, MDM and SaltStack are in [the Ellmgate documentation](https://docs.ellmgate.ai).

### Security

- The engine requires a credential on every TCP `serve`; without one it writes a generated credential to `serve-credential.json` in its state folder. It rejects cross-site browser requests and requires `Content-Type: application/json` on every request with a body.
- Remote images in model output render as a link placeholder that shows the image's domain instead of loading automatically.
- The Desktop app opens only paths inside the workspace, after a confirmation.
- Security reports and all enquiries go to support@vindcom.com.au. Supported versions are listed in [SECURITY.md](SECURITY.md).

### Known limitations

- Installers, the VSIX and the binaries are not code-signed or notarised. Distribute them through your device management tool and check each file against the release `SHA256SUMS`. On macOS, release builds refuse the unsigned keychain helper until release signing is in place.
- The VS Code extension is installed from the VSIX attached to the release; it is not yet on the Visual Studio Marketplace.
- There is no Desktop app for RHEL 8, 9 or 10 (or AlmaLinux and Rocky Linux): RHEL hosts install the headless `ellmgate` rpm, which needs no EPEL, and use the TUI or the VS Code extension.
