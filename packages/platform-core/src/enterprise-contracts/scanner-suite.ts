export type ScannerSeverity = "critical" | "high" | "medium"
export type ScannerFullSeverity = "low" | "medium" | "high" | "critical"

export interface SecretsDetectionMatch {
  type: string
  pattern: string
  severity: ScannerSeverity
  line: number
  redacted: string
}

export interface SecretsDetectionResult {
  found: boolean
  matches: SecretsDetectionMatch[]
}

export interface SecretsDetectorContract {
  scan(text: string): SecretsDetectionResult
  redact(text: string): string
}

export interface OutputSanitizationWarning {
  type: string
  description: string
  severity: ScannerFullSeverity
}

export interface OutputSanitizationResult {
  safe: boolean
  warnings: OutputSanitizationWarning[]
}

export interface OutputSanitizerContract {
  scan(output: string): OutputSanitizationResult
}

export interface CanaryTokenContract {
  generate(): string
  detectLeak(text: string, knownCanaries: ReadonlySet<string>): string | null
  isCanaryToken(value: string): boolean
}

export interface MaskedTerm {
  term: string
  replacement: string
  caseSensitive: boolean
  matchAnywhere?: boolean
}

export interface TermMaskResult {
  masked: boolean
  text: string
  matchCount: number
}

export interface TermMaskerContract {
  mask(text: string, terms: ReadonlyArray<MaskedTerm>): TermMaskResult
}

export interface PciScanMatch {
  type: string
  brand: string | null
  line: number
  severity: ScannerSeverity
  redacted: string
}

export interface PciScanResult {
  found: boolean
  matches: PciScanMatch[]
}

export interface PciScanOptions {
  validateLuhn?: boolean
}

export interface PciDetectorContract {
  luhnCheck(digits: string): boolean
  identifyBrand(digits: string): string | null
  scan(text: string, options?: PciScanOptions): PciScanResult
  redact(text: string, options?: PciScanOptions): string
}

export type PiiType =
  | "email"
  | "us_ssn"
  | "au_tfn"
  | "au_medicare"
  | "au_abn"
  | "phone"
  | "date_of_birth"
  | "passport"
  | "drivers_licence"
  | "au_bsb_account"

export interface PiiScanMatch {
  type: PiiType
  category: string | null
  line: number
  severity: ScannerSeverity
  redacted: string
}

export interface PiiScanResult {
  found: boolean
  matches: PiiScanMatch[]
}

export interface PiiDetectorContract {
  scan(text: string): PiiScanResult
  redact(text: string): string
}

export interface RedactionSpan {
  readonly type: string
  readonly start: number
  readonly end: number
}

export interface RedactionResult {
  readonly text: string
  readonly counts: Readonly<Record<string, number>>
}

export interface RedactionScannerContract {
  readonly TYPES: readonly string[]
  scan(text: string): RedactionSpan[]
  redact(text: string): RedactionResult
}

export interface EnterpriseScannerSuite {
  readonly SecretsDetector: SecretsDetectorContract
  readonly OutputSanitizer: OutputSanitizerContract
  readonly CanaryToken: CanaryTokenContract
  readonly TermMasker: TermMaskerContract
  readonly PciDetector: PciDetectorContract
  readonly PiiDetector: PiiDetectorContract
  readonly RedactionScanner?: RedactionScannerContract
}

export interface EnterpriseScannerSuiteModule {
  readonly EnterpriseScanners: EnterpriseScannerSuite
}
