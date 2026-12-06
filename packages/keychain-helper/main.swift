import Foundation
import Security

let EXPECTED_CALLER_TEAM = "5KNVDF7A39"

let ALLOWED_CALLER_IDS = [
  "au.com.ellmgate.engine",
  "au.com.ellmgate.tui",
  "au.com.ellmgate.agent",
]

let ENV_CAP_TOKEN = "ELLMGATE_KEYCHAIN_CAP_TOKEN"

let ENV_ENFORCE = "ELLMGATE_KEYCHAIN_ENFORCE"

#if DEBUG
let ENV_CAP_TOKEN_FILE = "ELLMGATE_KEYCHAIN_CAP_TOKEN_FILE"
let ENV_MANAGED_CONFIG_DIR = "ELLMGATE_MANAGED_CONFIG_DIR"
#endif

let USER_ROOT_RELATIVE_PATH = "Library/Application Support/ellmgate"
let MANAGED_FOLDER_NAME = "managed"
let CAP_TOKEN_FILENAME = ".keychain-helper-token"

func env(_ key: String) -> String? {
  guard let raw = ProcessInfo.processInfo.environment[key], !raw.isEmpty else { return nil }
  return raw
}

func baseQuery(_ service: String, _ account: String) -> [String: Any] {
  [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: account,
    kSecAttrSynchronizable as String: false,
  ]
}

func fail(_ status: OSStatus, _ context: String) -> Never {
  let message = SecCopyErrorMessageString(status, nil) as String? ?? "OSStatus \(status)"
  FileHandle.standardError.write("keychain-helper \(context) failed: \(status) (\(message))\n".data(using: .utf8)!)
  exit(1)
}

func denyCaller(_ reason: String) -> Never {
  FileHandle.standardError.write(
    "keychain-helper: caller authorization denied (\(reason))\n".data(using: .utf8)!)
  exit(3)
}

func accountHome() -> String {
  if let entry = getpwuid(getuid()), let dir = entry.pointee.pw_dir {
    return String(cString: dir)
  }
  return NSHomeDirectory()
}

func userManagedDir() -> String {
  let root = (accountHome() as NSString).appendingPathComponent(USER_ROOT_RELATIVE_PATH)
  return (root as NSString).appendingPathComponent(MANAGED_FOLDER_NAME)
}

func capTokenFilePath() -> String {
  #if DEBUG
  if let explicit = env(ENV_CAP_TOKEN_FILE) { return explicit }
  if let managed = env(ENV_MANAGED_CONFIG_DIR) {
    return (managed as NSString).appendingPathComponent(CAP_TOKEN_FILENAME)
  }
  #endif
  return (userManagedDir() as NSString).appendingPathComponent(CAP_TOKEN_FILENAME)
}

func constantTimeEquals(_ a: [UInt8], _ b: [UInt8]) -> Bool {
  if a.count != b.count { return false }
  var diff: UInt8 = 0
  for i in 0..<a.count { diff |= a[i] ^ b[i] }
  return diff == 0
}

func parentSatisfiesSignature() -> Bool {
  let ppid = getppid()
  if ppid <= 1 { return false }

  let attrs = [kSecGuestAttributePid as String: NSNumber(value: ppid)] as CFDictionary
  var guestCode: SecCode?
  let copyStatus = SecCodeCopyGuestWithAttributes(nil, attrs, [], &guestCode)
  guard copyStatus == errSecSuccess, let code = guestCode else { return false }

  var staticCode: SecStaticCode?
  let onDiskStatus = SecCodeCopyStaticCode(code, [], &staticCode)
  guard onDiskStatus == errSecSuccess, let onDisk = staticCode else { return false }

  let identifierClause = ALLOWED_CALLER_IDS.map { "identifier \"\($0)\"" }.joined(separator: " or ")
  let reqText =
    "anchor apple generic and (\(identifierClause)) "
    + "and certificate leaf[subject.OU] = \"\(EXPECTED_CALLER_TEAM)\""

  var requirement: SecRequirement?
  let reqStatus = SecRequirementCreateWithString(reqText as CFString, [], &requirement)
  guard reqStatus == errSecSuccess, let req = requirement else { return false }

  let checkStatus = SecStaticCodeCheckValidity(onDisk, [], req)
  return checkStatus == errSecSuccess
}

func parentSatisfiesCapabilityToken() -> Bool {
  guard let envToken = env(ENV_CAP_TOKEN) else { return false }
  let path = capTokenFilePath()

  var st = stat()
  if lstat(path, &st) != 0 { return false }
  if (st.st_mode & mode_t(S_IFMT)) != mode_t(S_IFREG) { return false }
  if st.st_uid != geteuid() { return false }
  if (st.st_mode & mode_t(0o777)) != mode_t(0o600) { return false }

  guard
    let fileData = FileManager.default.contents(atPath: path),
    let fileToken = String(data: fileData, encoding: .utf8)
  else { return false }

  let trimmedFile = fileToken.trimmingCharacters(in: .whitespacesAndNewlines)
  let trimmedEnv = envToken.trimmingCharacters(in: .whitespacesAndNewlines)
  if trimmedFile.isEmpty || trimmedEnv.isEmpty { return false }
  return constantTimeEquals(Array(trimmedFile.utf8), Array(trimmedEnv.utf8))
}

func authorizationEnforced() -> Bool {
  if let flag = env(ENV_ENFORCE)?.lowercased(), flag == "1" || flag == "true" {
    return true
  }
  let path = capTokenFilePath()
  var st = stat()
  return lstat(path, &st) == 0
}

func authorizeCaller() {
  if !authorizationEnforced() { return }
  if parentSatisfiesSignature() { return }
  if parentSatisfiesCapabilityToken() { return }
  denyCaller("parent is not a trusted Ellmgate CLI and no valid capability token")
}

func store(_ service: String, _ account: String, _ secret: Data) {
  var attrs = baseQuery(service, account)
  attrs[kSecValueData as String] = secret
  var status = SecItemAdd(attrs as CFDictionary, nil)
  if status == errSecSuccess { return }

  if status == errSecDuplicateItem {
    var anyQuery = baseQuery(service, account)
    anyQuery[kSecAttrSynchronizable as String] = kSecAttrSynchronizableAny

    status = SecItemUpdate(anyQuery as CFDictionary, [kSecValueData as String: secret] as CFDictionary)
    if status == errSecSuccess { return }

    SecItemDelete(anyQuery as CFDictionary)
    status = SecItemAdd(attrs as CFDictionary, nil)
    if status == errSecSuccess { return }
  }

  fail(status, "store")
}

func load(_ service: String, _ account: String) {
  var query = baseQuery(service, account)
  query[kSecReturnData as String] = true
  query[kSecMatchLimit as String] = kSecMatchLimitOne
  var result: CFTypeRef?
  let status = SecItemCopyMatching(query as CFDictionary, &result)
  if status == errSecItemNotFound { exit(4) }
  if status != errSecSuccess { fail(status, "load") }
  guard let data = result as? Data else { exit(4) }
  FileHandle.standardOutput.write(data)
}

func deleteItem(_ service: String, _ account: String) {
  var query = baseQuery(service, account)
  query[kSecAttrSynchronizable as String] = kSecAttrSynchronizableAny
  let status = SecItemDelete(query as CFDictionary)
  if status != errSecSuccess && status != errSecItemNotFound { fail(status, "delete") }
}

let args = CommandLine.arguments
guard args.count == 4 else {
  FileHandle.standardError.write("usage: ellmgate-keychain-helper <store|load|delete> <service> <account>\n".data(using: .utf8)!)
  exit(2)
}
let cmd = args[1]
let service = args[2]
let account = args[3]

authorizeCaller()

switch cmd {
case "store":
  store(service, account, FileHandle.standardInput.readDataToEndOfFile())
case "load":
  load(service, account)
case "delete":
  deleteItem(service, account)
default:
  FileHandle.standardError.write("unknown command: \(cmd)\n".data(using: .utf8)!)
  exit(2)
}
