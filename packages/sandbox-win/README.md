# ellmgate-sandbox-win

Native Windows sandbox helper for Ellmgate.

Win32 sandboxing primitives (restricted tokens, Job Objects, WFP filters) are
not exposed to Bun/Node through any stable API. Rather than maintain an N-API
binding, we ship a tiny standalone Rust helper binary. The Rust engine
(`packages/ellmgate-engine/crates/ellmgate-engine/src/sandbox/windows.rs`) invokes
this binary with argv flags describing the sandbox spec; the helper performs
the actual Win32 calls and forwards the child's exit code.

## Why a separate binary

- **Clean security boundary**: restricted tokens and Job Object lifetimes are
  tied to the process that created them. A helper process gives a
  deterministic owner for these handles.
- **Plain argv contract**: the Rust engine (`ellmgate-engine`) invokes the
  helper on Windows and only builds argv, so the invocation is testable on
  Linux/macOS CI and the engine never has to link against `windows.h`.

## Sandbox mechanisms

Every command runs in a Job Object under a write-restricted token, and the
helper picks one of two launch paths from the mode, the network the command
may use and whether an administrator has installed the sandbox accounts
(`launch_plan.rs` `launch`, from `Args::network` in `args.rs` and
`account_launch.rs` `accounts`):

| Mode      | Network                  | Flags the engine sends                       | Sandbox accounts installed                                                                                                                                    | Sandbox accounts absent                                                                                               |
| --------- | ------------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| workspace | Open                     | `--allow-net`                                | online sandbox account, cmd.exe or PowerShell                                                                                                                 | AppContainer with `internetClient`, `privateNetworkClientServer` and a port-agnostic loopback exemption, cmd.exe only |
| workspace | Denied                   | neither                                      | offline sandbox account, cmd.exe or PowerShell                                                                                                                | AppContainer with no network, cmd.exe only                                                                            |
| strict    | Open                     | `--allow-net` (and `--allow-local-services`) | AppContainer with `internetClient` only; with `--allow-local-services` also `privateNetworkClientServer` and a port-agnostic loopback exemption, cmd.exe only | same                                                                                                                  |
| either    | Through the egress proxy | `--proxy-http-port` and `--proxy-socks-port` | AppContainer with a loopback exemption                                                                                                                        | same                                                                                                                  |
| strict    | Denied                   | neither                                      | AppContainer with no loopback exemption                                                                                                                       | same                                                                                                                  |

No launch runs a command as the user outside an AppContainer. The engine sends
`--allow-net` when **Allow network access** is on, in either mode, the proxy
ports for allowed hosts and a confining web access policy, and neither when
network access is off (`ellmgate-engine` `sandbox/windows.rs` `opens_network`).
It sends `--allow-local-services` only for a strict-mode command with the
network open whose web access policy sets `allowLocalServices` to true
(`sandbox/windows.rs` `strict_reaches_local_services`). It picks cmd.exe for
every command the helper runs in an AppContainer and PowerShell only when the
sandbox accounts are installed (`sandbox/windows.rs` `runs_in_app_container`
and `sandbox_accounts`, which asks `ellmgate-sandbox.exe account-status` once
per engine process; restart the engine after installing the accounts).

### Write confinement (both paths)

A command may write only to the workspace, the engine's sandbox state folder
(which is also the command's `TEMP` and `TMP` outside an AppContainer) and the
`--allow-path` folders (`write_scope.rs` `writable_roots`). The home folder is
never granted write access. The engine gives every workspace its own state
folder, `<provisioned>-sandbox\<first 16 hex digits of the SHA-256 of the
lower-cased workspace path>` (`ellmgate-engine` `sandbox/mod.rs`
`sandbox_scratch_dir`), so two workspaces never share scratch space. In an
AppContainer the command can also write to the AppContainer profile's own
folders, which Windows makes its `TEMP`, `TMP` and `LOCALAPPDATA` and which
are deleted with the profile when the command ends.

Before anything is granted the helper refuses writable folders that would let
a command reach what the sandbox protects (`protected_roots.rs`): a whole
drive or share, and any folder that is or contains `%USERPROFILE%`,
`%APPDATA%`, `%LOCALAPPDATA%`, a Program Files folder, the Windows folder, the
folder holding this helper, the parent of the sandbox state folder, or a
`--protected-path` the engine passes (the provisioned and machine managed
folders and the folder holding the engine). Junctions and symbolic links are
resolved and both forms are checked. The engine runs the same check first
(`sandbox/windows_roots.rs`), so the command is refused before the helper
starts. The engine names its own folder from its process image
(`windows::programs` in `sandbox/windows.rs`, through `ellmgate-process-self`)
and the helper's folder from where it found the helper, so in a debug build
whose helper comes from `ELLMGATE_SANDBOX_BIN` or `PATH` both folders are
protected. Parent folders are read as Windows paths on every platform
(`windows_parent`), so the same checks and their unit tests behave alike on
Linux, where CI runs them. Without it a workspace at a drive root or at `%USERPROFILE%` would let
a sandboxed command replace the managed configuration, or, for a per-user
install, the engine and this helper.

For each of those folders the helper derives two SIDs from the folder's
lower-cased path (`write_grant.rs`):

- a capability SID from `DeriveCapabilitySidsFromName("ellmgate.sandbox.write:<path>")`,
  which the AppContainer path passes as a capability, and
- a domain-style SID `S-1-5-21-<last four sub-authorities of that capability>`,
  which the restricted token lists as a restricting SID (Windows refuses
  capability SIDs as restricting SIDs).

Before the command starts the helper makes sure the folder's DACL grants both
SIDs read, write, execute and delete, inherited by everything below it. It
reads the existing DACL, merges the two entries into it with
`SetEntriesInAclW`, keeps the protected or inherited state of the DACL, and
writes nothing when the entries are already there. This needs only
`WRITE_DAC`, which the owner of a folder always has, so it works on folders
the user may modify but not relabel (for example a folder on a second drive
that inherits Modify). If the DACL cannot be changed the command is refused.
The helper never sets an integrity label.

The entries stay on the folder after the command ends. They grant access only
to a sandboxed command whose own policy names that same folder: a SID is
derived from the path, so a command confined to another workspace carries
other SIDs and cannot use them, and an unsandboxed process ignores
restricting SIDs and capabilities altogether. The helper records every folder
it granted in a per-user list, `%LOCALAPPDATA%\Ellmgate\sandbox\write-grants.txt`
(`grant_record.rs`). `ellmgate-sandbox.exe cleanup` lists the recorded folders
it would clean (a dry run); `cleanup --keep <folder> ... --apply` removes the
helper's entries (both folder SIDs and the sandbox account group) from every
recorded folder not named by `--keep`, and keeps a folder in the list when its
permissions cannot be changed (`spawn.rs` `run_cleanup`).

The token is `CreateRestrictedToken` with `WRITE_RESTRICTED`,
`BUILTIN\Administrators` deny-only, and the restricting SIDs
Everyone, the logon SID, a per-launch SID and the folder SIDs (`token.rs`). Reads use the
user's normal access check; every write is checked a second time against the
restricting SIDs, so a write succeeds only in a granted folder, or in an
object that already lets Everyone write (such as `NUL`). Strict mode also
drops every privilege (`DISABLE_MAX_PRIVILEGE`) and caps the job's memory at
1 GiB. The token's default DACL gives the user, SYSTEM and the per-launch SID full
access, so objects the command creates for itself (pipes, events, processes)
stay usable under the second check, and gives the logon SID only read and
execute (`token.rs` `LOGON_SID_DEFAULT_ACCESS`). The per-launch SID is a
random `S-1-5-21-<four random 32-bit values>` made for each command, so two
sandboxed commands running at the same time share the logon SID but not the
per-launch SID and cannot open each other's objects for writing. The command runs at Medium integrity level: a Low integrity level would need
the writable folders relabelled, which changes them for every Low integrity
process on the machine. On the sandbox account path the Medium integrity
token belongs to the sandbox account, not the user.
The token does not carry `SANDBOX_INERT`, so AppLocker, App Control for
Business (WDAC) and Software Restriction Policies check the command and every
program it starts like any other process on the machine; a program the
organisation's application control blocks is blocked inside the sandbox too.

### Sandbox account path (workspace mode, accounts installed)

Used for every workspace-mode command whose network is open or off (not
proxied) when an administrator has run `install-account`. The helper (running
as the user):

1. grants the writable folders as above, and grants the `Ellmgate Sandbox
Users` group the same write access to them and read and execute access to
   `--home`, inherited by everything below (the first command after
   installing the accounts can take a while on a large profile), and read
   and execute access, never write, to each `--read-path` folder and to
   every entry already in it, at most 3 levels and 256 entries deep,
   without following junctions or symbolic links (`read_grant.rs`). The
   entries are granted one by one because the engine makes each staged
   folder and file private with a protected DACL that inherits nothing.
   The engine passes `<data root>\harness-checks`, so a harness check
   script staged there can run. A read grant that fails prints a warning
   and the command still runs;
2. writes the full request to a random `.account-request-<hex>` file in the
   state folder (`CreateProcessWithLogonW` limits the command line to 1,024
   characters);
3. reads the account password (below) and starts itself as
   `EllmgateSbxOnline` (network open) or `EllmgateSbxOffline` (network off)
   with `CreateProcessWithLogonW`, `LOGON_WITH_PROFILE`, suspended, hidden and
   with its own standard handles, assigns that process to its Job Object and
   resumes it (`account_launch.rs` `run_as_account`).

The second helper, now running as the sandbox account, reads and deletes the
request, checks it again (including the protected folders), and runs the
shell under a write-restricted token made from its own token in a nested Job
Object, exactly as described above (`account_launch.rs` `run_request`,
`spawn.rs` `run_restricted_token`). The command reads what the sandbox
account can read (system folders, Program Files, the granted folders and the
home folder) and writes only where both the sandbox account and the folder
SIDs are granted. It cannot open the user's processes or windows, because it
is a different user. Network: the offline account's traffic is blocked by
persistent Windows Filtering Platform filters in the Ellmgate sublayer,
matched on the account's SID with `FWPM_CONDITION_ALE_USER_ID` at the IPv4
and IPv6 connect and receive-accept layers (loopback included); the online
account has no filter. A request file changed by another command in the same
state folder gains nothing: the second helper cannot grant folders, and it
runs as the account the first helper chose. PowerShell runs in full language
mode and starts in the command's working folder (`shell_command.rs`
`powershell_script` prefixes `Set-Location -LiteralPath`).

### AppContainer path (strict mode, or network confined)

Used for every strict-mode command, every proxied command, and every
workspace-mode command when the sandbox accounts are not installed. The child runs inside a fresh AppContainer profile.
Its reads are limited to what the AppContainer may read: system folders and
Program Files (which grant `ALL APPLICATION PACKAGES` read access) and the
granted folders. The helper grants the AppContainer access to exactly the
workspace, the sandbox state folder and the `--allow-path` folders, through the folder capability SIDs
described above, and to nothing else; the home folder and every other folder
in the user profile stay unreadable. The grant uses the folder capability
rather than the per-command AppContainer SID, so repeated commands reuse one
access entry per folder instead of leaving a new one behind each time.

Without `--allow-net` the folder capability SIDs are its only capabilities
(no `internetClient`, no `privateNetworkClientServer`), so Windows drops every
packet it sends at the kernel level. In strict mode with `--allow-net` the
helper adds only the `internetClient` capability, so the command reaches the
internet and nothing on this machine or the local network; with
`--allow-local-services` it also adds `privateNetworkClientServer` and a
port-agnostic loopback exemption. A workspace-mode command with the network
open that runs here (sandbox accounts absent) keeps workspace mode's full
network: `internetClient`, `privateNetworkClientServer` and the loopback
exemption. The same restricted token is passed to
`CreateProcessAsUserW`. The environment block carries `LOCALAPPDATA`,
`APPDATA` and the other variables Windows needs to build an AppContainer
environment; without them `CreateProcessAsUserW` fails with `0x800700CB`.

PowerShell cannot work inside an AppContainer: it resolves its location by
reading every parent folder of the working folder, which an AppContainer may
not read, and it starts in constrained language mode. The helper therefore
refuses `--shell powershell.exe` and `--shell pwsh.exe` on this path before
anything runs, and the engine runs these commands through cmd.exe and tells
the model so (`ellmgate-engine` `sandbox/mod.rs` `windows_sandbox_shell`,
`tools/bash.rs` `CMD_NOTE`). The engine chooses the shell once per tool call
and hands the same choice to the permission check and to the execution
(`prompt/dispatch.rs` `dispatch_bash_tool`, `run_bash`, `authorise_bash_command`;
a command template block is checked with the shell it runs in,
`prompt_template.rs` `run_block`), so a policy change between the two cannot
make the check parse one shell's syntax while another shell runs the command.

When the network is open with local services allowed, the port-agnostic
loopback exemption is registered for the AppContainer SID, with the same
hygiene as below. With
proxy ports a targeted loopback exemption is registered for the
AppContainer SID so the child can reach the engine's egress proxy, and
`HTTP_PROXY` / `HTTPS_PROXY` point at it, so the allow-hosts list and the web
access policy are enforced before a packet leaves the host. Without proxy
ports no exemption is registered and the command has no network at all,
loopback included.

The loopback exemption on its own is port-agnostic: it lets the child reach
any listener on this machine. With `--loopback-proxy-only` (sent by the
engine when Web Access `allowLocalServices` is off, and always in the
`allowHosts` tier) the helper first installs Windows Filtering Platform
filters in a dynamic session keyed on the AppContainer package SID
(`wfp.rs`, filter set from `loopback_scope.rs`): permit `127.0.0.1` on the
two proxy ports at `ALE_AUTH_CONNECT_V4`, block everything else for that SID
at `ALE_AUTH_CONNECT_V4` and `ALE_AUTH_CONNECT_V6`. The filters go into the
persistent Ellmgate sublayer created once by `install-firewall` (see
[Deployment for administrators](#deployment-for-administrators)), so a
standard user needs no administrative rights. The exemption is added only
after the filters are in place. Windows removes the filters when the
helper's dynamic session closes, including on a crash. When the install
marker or the sublayer is missing, or a filter cannot be added, the helper
withholds the loopback exemption, so the command runs with no network at
all, and prints one line to stderr saying so (for a missing install, that
an administrator must run `install-firewall`).
Without `--loopback-proxy-only` the port-agnostic exemption is used.

Fail-closed: if AppContainer profile creation, loopback exemption
registration, a folder grant or Job Object assignment fails, the command
does not run; a suspended child is terminated before it executes a single
instruction.

Files: `appcontainer.rs`, `loopback.rs`, `loopback_scope.rs`, `wfp.rs`, `startup_info.rs`;
install-time firewall setup in `firewall_install.rs`, `firewall_policy.rs`,
`firewall_marker.rs`, `marker_store.rs`, `maintenance.rs`, `win_security.rs`.

### Job Object (both paths)

`CreateJobObjectW` + `JOBOBJECT_EXTENDED_LIMIT_INFORMATION`:
`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` (the child dies with the helper, even on
a crash), `JOB_OBJECT_LIMIT_ACTIVE_PROCESS` (32 processes) and, in strict
mode, `JOB_OBJECT_LIMIT_JOB_MEMORY` (1 GiB). The child is created with
`CREATE_SUSPENDED | CREATE_BREAKAWAY_FROM_JOB`, assigned to the job, checked
to be in it, and only then resumed.

### What it does not cover

- On the sandbox account path a command can read everything the sandbox
  account can read, which includes the home folder once it has been granted;
  only the AppContainer path limits reads to the granted folders.
- `--read-path` folders are granted only on the sandbox account path. The
  AppContainer path does not grant them, so a command there cannot read
  them. Before anything runs the helper refuses a read path that is a whole
  drive or share or that contains a protected folder (`protected_roots.rs`
  `refuse_broad_reads`); a read path may itself be a protected path, which
  no writable folder may cover.
- The sandbox account password is stored with DPAPI in the machine scope under
  `HKLM\SOFTWARE\Ellmgate\Sandbox\Accounts` (protected DACL: deny the
  `Ellmgate Sandbox Users` group, full control for SYSTEM and Administrators,
  read for `INTERACTIVE`). Any unsandboxed process the signed-in user runs can
  therefore recover it and run programs as a sandbox account, which has fewer
  rights than the user. A sandboxed command cannot read it.
- Write grants and the sandbox group's home read grant stay until
  `cleanup --apply` removes them; `uninstall-account` deletes the accounts,
  so leftover entries name an unknown SID. The accounts' profile folders,
  `EllmgateSbxOffline` and `EllmgateSbxOnline` in the Users folder (normally
  `C:\Users`), are left for an administrator to delete.
- A folder that already lets Everyone write stays writable.
- AppContainer network isolation comes from the default AppContainer filters
  of the Windows Filtering Platform; the loopback narrowing also needs the
  `install-firewall` component.
- Inside an AppContainer, Windows replaces `TEMP`, `TMP` and `LOCALAPPDATA`
  with the AppContainer profile's own folders, so on that path the command's
  temporary files go there (removed with the profile) rather than to the
  sandbox state folder.
- Inside an AppContainer, cmd.exe refuses to start a program named by an
  unquoted drive-qualified path (`C:\Windows\System32\sort.exe x` prints
  "Access is denied."), while the same path in double quotes, or the bare
  program name found on `PATH`, works. The engine's cmd.exe note tells the
  model to run programs by name or quote full paths (`tools/bash.rs`
  `CMD_NOTE`).
- MSYS2 programs (Git for Windows `usr\bin`, `C:\msys64\usr\bin`) do not run
  inside an AppContainer; native programs in `System32`, Program Files and
  the granted folders do. A `PATH` that lists an MSYS2 folder before
  `System32` makes names such as `sort` resolve to a program that fails there.

## CLI

```
ellmgate-sandbox.exe
  --mode <workspace|strict>
  --workspace <absolute path>
  --state-dir <absolute path>
  --home <absolute path>
  --shell <cmd.exe|pwsh.exe|powershell.exe>   # PowerShell only in workspace mode with --allow-net
  [--cwd <absolute path>]        # child working directory; must be inside --workspace or an --allow-path
  [--allow-path <absolute path>]...
  [--allow-host <dns name>]...   # informational; the egress proxy enforces the list
  [--allow-net]                  # unfiltered network; without it or proxy ports there is none
  [--proxy-http-port <port>]     # triggers AppContainer path when paired
  [--proxy-socks-port <port>]    # triggers AppContainer path when paired
  [--loopback-proxy-only]        # narrow loopback to the proxy ports; needs both proxy ports
  [--allow-local-services]       # strict mode with --allow-net: also reach this machine and the local network
  [--protected-path <absolute path>]...  # no writable folder may be or contain it
  [--read-path <absolute path>]...       # sandbox account path: read and execute, never write
  -- <command string>

ellmgate-sandbox.exe install-firewall     # elevated, once per machine
ellmgate-sandbox.exe uninstall-firewall   # elevated, before removal
ellmgate-sandbox.exe firewall-status      # any user
ellmgate-sandbox.exe gc-loopback          # any user; removes that user's orphaned Ellmgate loopback exemptions
ellmgate-sandbox.exe install-account      # elevated, once per machine; also installs the firewall component
ellmgate-sandbox.exe uninstall-account    # elevated, before removal
ellmgate-sandbox.exe account-status       # any user
ellmgate-sandbox.exe cleanup [--keep <absolute path>]... [--apply]   # any user; dry run without --apply
```

The firewall and account commands must be the only argument. The four setup
commands (`install-firewall`, `uninstall-firewall`, `install-account`,
`uninstall-account`) first check that the helper runs elevated (an
administrator's full token, or SYSTEM) and, when it does not, change nothing,
print `ellmgate-sandbox: <command> needs elevation and changed nothing. ...`
and exit with code `5` (`elevation.rs` `refuse_unelevated`). The helper also
accepts `--account-request <file>`, which only the helper itself uses when it
starts as a sandbox account.

Everything after `--` is the literal command passed to the chosen shell.
The shell is always launched from an absolute path, which is also passed as
`lpApplicationName`, so nothing is ever resolved from the current directory:
`GetSystemDirectoryW()\cmd.exe`, `GetSystemDirectoryW()\WindowsPowerShell\v1.0\powershell.exe`,
or `pwsh.exe` from `%ProgramFiles%\PowerShell\7` or an absolute `PATH` entry.
cmd.exe runs as `/D /E:ON /V:OFF /S /C "<command>"`; it refuses commands
containing CR or LF. PowerShell runs as `-NoProfile -NonInteractive
-OutputFormat Text -EncodedCommand <UTF-16LE base64>`; the engine sends a
complete script for it. At startup the helper calls `SetDllDirectoryW("")`
and switches its own working directory to the system directory. The child
runs in `--cwd`, or in `--workspace` when `--cwd` is not given. The `--cwd` path must not contain `.` or `..`
segments and, after resolving junctions and symlinks, must lie inside
`--workspace` or an `--allow-path`. Every child environment sets
`NoDefaultCurrentDirectoryInExePath=1` so cmd never runs programs from its
working directory. If the helper runs inside a Job Object that forbids
breakaway, it retries `CreateProcessAsUserW` without
`CREATE_BREAKAWAY_FROM_JOB` and nests the child in its own job. Setup
failures print the failing step and Win32 HRESULT on stderr (never argv or
paths). Every job also applies `JOB_OBJECT_UILIMIT_*` restrictions (desktop,
display settings, exit Windows, global atoms, USER handles, clipboard, system
parameters) and the helper refuses to spawn if they do not read back.

## Exit codes

- `0`: child exited successfully, or `--help` and `--version` printed their
  text. `--version` prints `ellmgate-sandbox <version>` with the Ellmgate
  product version from `packages/product-version-rs`.
- `2`: argument error (bad flags, relative paths, invalid hosts)
- `3`: Win32 setup failure (CreateJobObjectW, CreateRestrictedToken,
  CreateProcessAsUserW, a folder grant), or PowerShell asked for on the
  AppContainer path (every strict-mode command, and a workspace-mode command
  whose network is confined), or a writable folder that is or contains a
  protected folder. Single-line message on stderr. Also returned by
  the four setup commands when they fail while elevated, and by `gc-loopback` when it cannot read the
  ownership record or the exemption list, cannot rewrite them, or another
  helper holds the exemption lock for more than five seconds.
- `4`: `firewall-status` reports that the firewall component is not installed or not
  complete, or `account-status` reports that the sandbox accounts are not
  installed or not complete.
- `5`: a setup command (`install-firewall`, `uninstall-firewall`,
  `install-account`, `uninstall-account`) was run without elevation; nothing
  was changed.
- other: forwarded exit code from the child process.

## Building

```
cd packages/sandbox-win
cargo build --release
```

The release binary is `target/release/ellmgate-sandbox.exe`. Ship it
alongside the Ellmgate desktop installer (or reference it via the
`ELLMGATE_SANDBOX_BIN` environment variable for development).

### Required `windows` crate features

The Windows-only modules need these `windows` (0.58) features in
`Cargo.toml`; without them the helper fails to compile on a Windows host:

- `Win32_Storage_FileSystem`: `FILE_GENERIC_*` for workspace ACL grants.
- `Win32_Security_Authentication_Identity`: `RtlGenRandom` for the
  AppContainer profile-name CSPRNG.
- `Win32_NetworkManagement_WindowsFirewall`: `NetworkIsolation{Set,Get}
AppContainerConfig` for the loopback exemption list (the names moved out
  of `Security::Isolation` in this crate version).
- `Win32_System_Memory`: `GetProcessHeap` / `HeapFree` to release the SID
  array returned by `NetworkIsolationGetAppContainerConfig` during GC.

The crate cross-compiles cleanly to `x86_64-pc-windows-gnu` once those
features are present; Windows runtime tests are run separately.

## Deployment for administrators

Windows installs are done by an administrator, so the privileged part of
loopback narrowing happens once at install time and standard users need no
administrative rights at run time. `ellmgate-sandbox.exe install-firewall`
(elevated, idempotent) creates a persistent WFP provider and sublayer owned
by Ellmgate, lets `NT AUTHORITY\INTERACTIVE` add filters in that sublayer
only, and writes a read-only marker at `HKLM\SOFTWARE\Ellmgate\Sandbox`.
Design, rights and residual risk:
[Web Access governance, Windows firewall component](https://docs.ellmgate.ai).

Without the component, commands that the policy confines to the proxy run
with no network at all and print that an administrator must run
`install-firewall`. Nothing else changes.

### Sandbox accounts (workspace mode with reads open)

Without the sandbox accounts every Windows command runs in an AppContainer:
workspace mode then confines reads like strict mode and runs commands through
cmd.exe only. To keep workspace-mode reads open (and allow PowerShell) while
the sandbox never runs a command as the user, an administrator runs, once per
machine, from an elevated prompt or as SYSTEM:

```
"C:\Program Files\Ellmgate\ellmgate-sandbox.exe" install-account
```

It is idempotent and does, in order (`account_install.rs`):

1. installs the firewall component (`install-firewall`), whose sublayer holds
   the offline account's filters;
2. creates the local group `Ellmgate Sandbox Users`;
3. creates `HKLM\SOFTWARE\Ellmgate\Sandbox\Accounts` with the protected DACL
   described above and `Installed = 0`;
4. creates (or resets the password of) the standard local users
   `EllmgateSbxOffline` and `EllmgateSbxOnline`: `USER_PRIV_USER`, password
   never expires and cannot be changed, a random 24-character password that no
   person ever sees, stored only as a machine-scope DPAPI blob in that key;
   adds them to the group and hides them from the sign-in screen
   (`Winlogon\SpecialAccounts\UserList`);
5. adds persistent WFP block filters for the offline account's SID at the
   IPv4 and IPv6 connect and receive-accept layers;
6. sets `Installed = 1`.

The accounts must be allowed to sign in locally (the default for local
users); a Group Policy that denies them local sign-in makes
`CreateProcessWithLogonW` fail and every workspace command fail closed.
`account-status` (any user) prints the marker, both accounts and whether the
credentials are readable, then `ready: yes` with exit code `0`, or the step to
take and exit code `4`. `uninstall-account` (elevated) removes the filters,
both accounts, the group, the sign-in entries and the key; it leaves the
firewall component, which `uninstall-firewall` removes. Restart Ellmgate
after installing or removing the accounts. The Desktop MSI runs both steps
(below). When the accounts are missing, every workspace-mode command runs in
an AppContainer (reads confined, cmd.exe only), never as the user outside a
sandbox, and the engine logs one warning saying so at its first sandboxed
command (`ellmgate-engine` `sandbox/windows.rs` `probe_accounts`).

### Desktop app

The Desktop MSI is per-machine, so it asks for elevation, installs to
`C:\Program Files\Ellmgate` (the folder is fixed) and, after copying files and
locking the folder, runs `ellmgate-sandbox.exe install-firewall` and then
`ellmgate-sandbox.exe install-account` as SYSTEM. Its uninstall runs
`uninstall-account` and then `uninstall-firewall` before removing files; an
upgrade keeps both (`packages/desktop/src-tauri/windows/ellmgate-installer.wxs`,
custom actions `EllmgateInstallFirewall`, `EllmgateInstallAccounts`,
`EllmgateRemoveAccounts` and `EllmgateRemoveFirewall`; their order is checked
by `packaging/tools/validate-msi.ts`). Both install steps are idempotent, so a
repair or an upgrade runs them again safely (`install-account` gives the
accounts new random passwords). A failed step does not stop the install: the
Windows Installer quiet-exec helper writes the command, its output (the
helper's one-line reason) and its exit code to the installer log, so install
with `/l*v <log file>` to keep it. After a failed firewall step, confined
commands run with no network until it succeeds; after a failed account step,
workspace-mode commands run in an AppContainer as described above. Run the
failed command again from an elevated prompt, or with the script below, to
complete the setup. A Group Policy that stops local accounts being created or
signing in locally makes the account step fail; the firewall step does not
depend on it.

Silent install and uninstall (both run as SYSTEM or an administrator):

```
msiexec /i Ellmgate-<version>-windows-x64.msi /qn /norestart
msiexec /x {PRODUCT-CODE} /qn /norestart
```

Intune: add the MSI as a line-of-business app or wrap it as a Win32 app
(`.intunewin`) with install behaviour System and the commands above. For the
detection rule use the MSI product code, or the registry values
`HKEY_LOCAL_MACHINE\SOFTWARE\Ellmgate\Sandbox\FirewallInstalled` and
`HKEY_LOCAL_MACHINE\SOFTWARE\Ellmgate\Sandbox\Accounts\Installed` (integers
equal to `1`, 64-bit view) together with the file
`%ProgramFiles%\Ellmgate\Ellmgate.exe`, or a detection script that runs
`firewall-status` and `account-status` and checks that both exit with `0`.

Configuration Manager: an application with a Windows Installer deployment
type, the same install and uninstall commands, installation behaviour
"Install for system", and the MSI product code as the detection rule.

### TUI and VS Code extension

The TUI and the VS Code extension run the engine the MSI installs, and the
MSI puts this helper beside it in `C:\Program Files\Ellmgate` and sets up the
firewall component and the sandbox accounts, so no separate setup step is
needed.

### Setting up the accounts without the Desktop installer

Where the Ellmgate binaries reach a machine some other way (an organisation's
own package), or the installer's account step failed, deploy the sandbox
accounts with a script that runs as SYSTEM in 64-bit PowerShell: an Intune
platform script or remediation, a Win32 app's install command, a
Configuration Manager script, or a Group Policy computer startup script
(Computer Configuration > Policies > Windows Settings > Scripts > Startup).
The helper must already be in a folder only administrators can change.

```powershell
$helper = Join-Path $env:ProgramFiles 'Ellmgate\ellmgate-sandbox.exe'
if (-not (Test-Path -LiteralPath $helper)) { exit 0 }
& $helper account-status | Out-Null
if ($LASTEXITCODE -eq 0) { exit 0 }
& $helper install-account
exit $LASTEXITCODE
```

It is safe to run at every start-up: it does nothing once the accounts are
ready, and `install-account` also installs the firewall component. Exit code
`5` means the script did not run elevated. Use `account-status` exit code `0`
as the Intune detection or compliance rule. To remove the accounts, run
`uninstall-account` the same way before removing the helper, then
`uninstall-firewall`. The engine finds the helper next to the engine
executable, through the `ELLMGATE_SANDBOX_BIN` environment variable, or on
`PATH` (`ellmgate-engine/src/sandbox/windows.rs`). Do not place the helper in a
folder standard users can write to.

### Verifying

As a standard user, run `ellmgate-sandbox.exe firewall-status`. It prints
the marker, provider and sublayer state and `ready: yes` with exit code `0`
when the component is complete, or `ready: no`, the step to take, and exit
code `4`. `uninstall-firewall` refuses (exit `3`) while an Ellmgate command
still has filters in the sublayer; close Ellmgate and run it again. Both
setup commands can be run repeatedly.

### Windows runtime validation

Windows runtime validation is tracked separately; report issues through [SECURITY.md](../../SECURITY.md).

## Security invariants

- **No shell interpolation**: all Win32 APIs receive paths/env/argv via UTF-16
  arrays, not via `system()`-style strings.
- **No path traversal acceptance**: the helper rejects any `--workspace`,
  `--state-dir`, `--home`, or `--allow-path` that is not absolute or that
  contains traversal after `PathCanonicalizeW`.
- **No argv echo**: error messages to stderr are fixed strings, never contain
  the user's inputs. This prevents CRLF injection into the parent's log
  pipeline.
- **RAII handles**: every `HANDLE` acquired is closed in a `Drop` impl
  (`OwnedHandle`) so a panic does not leak the token / process / job.
- **Token hardening on both paths**: `CreateRestrictedToken` with
  `WRITE_RESTRICTED`, `BUILTIN\Administrators` deny-only and a restricting
  SID list of Everyone, the logon SID and the folder write SIDs; strict mode
  adds `DISABLE_MAX_PRIVILEGE`. No `SANDBOX_INERT`, so application control
  applies to the command (`token.rs` test
  `no_mode_lets_the_command_skip_application_control`). The AppContainer path passes this same token,
  so the child cannot regain privileges or write outside the granted folders
  on either path.
- **No integrity labels**: the helper never sets a mandatory label, so it
  never needs `WRITE_OWNER` and never changes how other Low integrity
  processes on the machine see a folder. Folder grants are merged into the
  existing DACL; no existing entry is removed or replaced.
- **Loopback exemption hygiene**: the exemption list that
  `NetworkIsolationSetAppContainerConfig` replaces is treated as machine-wide
  and shared with other users and other vendors' apps. `add_exemption` is
  purely additive (read-merge-write; it never drops an entry it did not add)
  and fails closed: if the list cannot be read it writes nothing and the spawn
  fails, instead of replacing everyone's entries with ours
  (`loopback_gc::merged_for_add`). After adding, it records the AppContainer
  SID in a per-user ownership record,
  `%LOCALAPPDATA%\Ellmgate\sandbox\loopback-exemptions.txt` (one SID per line,
  only `S-1-15-2-…` values are read back). The `gc-loopback` maintenance command
  (`loopback::gc_orphaned_exemptions_now`) removes an entry only when its SID is
  in the running user's own record **and** its AppContainer profile no longer
  resolves for that user (`GetAppContainerFolderPath` fails). Entries it did not
  create, other users' Ellmgate entries (which never appear in this user's
  record) and entries it cannot name are always kept; with an empty record it
  changes nothing. It then drops dead SIDs from the record (pure planning in
  `loopback_gc.rs`, tested on every host). `add_exemption` and the GC hold the
  machine-wide named mutex `Global\EllmgateSandboxLoopbackExemptions` (DACL:
  full access for SYSTEM and Administrators, synchronise and modify for
  Authenticated Users) across their read and write, so neither can clobber the
  other in any session; if the mutex cannot be taken within five seconds the GC
  refuses with exit `3`, and a spawn that cannot take it within thirty seconds
  fails closed. The engine runs the command in the background at every start on
  Windows (`ellmgate-engine` `sandbox/loopback_gc.rs`), so each user reclaims
  only their own orphans. The Desktop installer does not run it: as an
  administrator or SYSTEM it has no ownership record and could only ever be a
  no-op. With
  `--loopback-proxy-only` the per-port WFP ALE-connect filters are installed
  before the exemption; if they cannot be installed (component not installed,
  or any WFP error) the exemption is withheld rather than granted unnarrowed.

## Testing

The `ellmgate-sandbox` binary needs a Windows host to compile and run.
`cargo test` runs the unit tests (including the default DACL and per-launch
SID of real tokens, and granting and removing folder entries), the argv and
launch tests (`tests/helper_e2e.rs`) and the confinement tests
(`tests/confinement_e2e.rs`): refusal of writable folders that cover the user
profile, a drive or a protected folder, an internet-only strict command that
cannot reach a local listener, `cleanup` listing and then removing the
helper's entries (with `LOCALAPPDATA` pointed at a scratch folder), workspace
mode confining reads without the sandbox accounts, and, only when an
administrator has installed the sandbox accounts (each test prints why it is
skipped otherwise), PowerShell and open reads as a sandbox account and the
offline account's blocked network. When the tests do not run elevated,
`helper_e2e.rs`
`an_unelevated_setup_command_says_it_needs_elevation_and_changes_nothing`
runs the four setup commands and checks that each exits `5`, says it needs
elevation and leaves `firewall-status` and `account-status` unchanged; run
elevated it skips, so no test ever installs or removes anything. The other
confinement tests cover:
writes inside and outside the workspace for both modes and shells, an allowed
path, a folder the user may modify but not relabel, that the home folder and
the workspace keep their labels and entries, that a strict command cannot read
a file in the user profile outside the workspace while it reads and writes the
workspace and an allowed path (with and without network), that workspace mode
with the network open keeps reads open, network denial in both modes, a
network-open command in both modes reaching a local listener, the proxy path,
PowerShell refused on every AppContainer launch, loopback narrowing with
and without the firewall component, a read path that is a drive or holds a
protected folder refused before anything runs, and (sandbox accounts
installed) a private read path that a sandbox account reads but cannot write. The proxy tests register a loopback exemption
for a few seconds while they run. The engine's sandbox tests
(`session_shell_sandbox_tests.rs`, `sandbox/mod_tests.rs`) cover the
invocation, and the conformance sandbox lane
(`packages/control-conformance/cases/engine/sandbox/`) proves the policies end
to end through the engine.
