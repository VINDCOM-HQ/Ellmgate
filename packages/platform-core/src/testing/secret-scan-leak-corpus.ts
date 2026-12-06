import { connectionString, credentialUrl, jdbcUrl } from "./credential-fixtures"

export interface LeakCase {
  readonly shape: string
  readonly text: string
  readonly secret: string
}

export const LEAK_CORPUS: readonly LeakCase[] = [
  { shape: "env", text: "DB_PASSWORD=Tr0ub4dor&3", secret: "Tr0ub4dor&3" },
  { shape: "env", text: "SECRET_KEY=django-insecure-8f2k$1a9x!q", secret: "django-insecure-8f2k$1a9x!q" },
  {
    shape: "env",
    text: "export AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCY9q2Lm4Zt",
    secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCY9q2Lm4Zt",
  },
  { shape: "env", text: "STRIPE_API_KEY=rk_prod_51HxQ2bL4n8Zk", secret: "rk_prod_51HxQ2bL4n8Zk" },
  { shape: "compose", text: "    environment:\n      POSTGRES_PASSWORD: Sup3rS3cret", secret: "Sup3rS3cret" },
  { shape: "compose", text: "      - DB_PASSWORD=Sup3rS3cret!", secret: "Sup3rS3cret!" },
  { shape: "k8s", text: "stringData:\n  password: Sup3rS3cret!\n  api-key: k8s-Zq9Lm2Np", secret: "Sup3rS3cret!" },
  { shape: "k8s", text: "stringData:\n  password: Sup3rS3cret!\n  api-key: k8s-Zq9Lm2Np", secret: "k8s-Zq9Lm2Np" },
  { shape: "gh-actions", text: "        with:\n          password: Sup3rS3cret!", secret: "Sup3rS3cret!" },
  { shape: "gh-actions", text: "      env:\n        DEPLOY_TOKEN: ghs_live9Zq2Lm4Np", secret: "ghs_live9Zq2Lm4Np" },
  {
    shape: "jdbc",
    text: credentialUrl({
      scheme: "jdbc:mysql",
      user: "app",
      password: "S3cret!",
      host: "db",
      port: 3306,
      path: "/app",
    }),
    secret: "S3cret!",
  },
  {
    shape: "url",
    text: credentialUrl({ scheme: "amqp", user: "guest", password: "Rabb1tPw", host: "mq", port: 5672 }),
    secret: "Rabb1tPw",
  },
  {
    shape: "url",
    text: credentialUrl({
      scheme: "https",
      user: "deploy",
      password: "gh0st-Pw",
      host: "git.example.com",
      path: "/repo.git",
    }),
    secret: "gh0st-Pw",
  },
  {
    shape: "url",
    text: credentialUrl({ scheme: "ftp", user: "u", password: "F7p!w", host: "files.example.com" }),
    secret: "F7p!w",
  },
  { shape: "header", text: "X-Auth-Token: tok-9Zq2Lm", secret: "tok-9Zq2Lm" },
  { shape: "toml", text: '[database]\npassword = "S3cr3t-T0ml"', secret: "S3cr3t-T0ml" },
  { shape: "yaml", text: "DB_PASSWORD: Tr0ub4dor&3", secret: "Tr0ub4dor&3" },
  { shape: "json", text: '{"client_secret":"Cs9-Lm2Np"}', secret: "Cs9-Lm2Np" },
  { shape: "code", text: "password: 'Tr0ub4dor&3'", secret: "Tr0ub4dor&3" },
  { shape: "code", text: 'const apiKey = "sk-live-9Zq2Lm4Np8Kc"', secret: "sk-live-9Zq2Lm4Np8Kc" },
  { shape: "key-family", text: 'secret_key = "Zq9Lm2Np"', secret: "Zq9Lm2Np" },
  { shape: "key-family", text: 'secretKey: "Zq9Lm2Np"', secret: "Zq9Lm2Np" },
  { shape: "env", text: "REDIS_PASS=r3d!s-Pw", secret: "r3d!s-Pw" },
  {
    shape: "jdbc",
    text: jdbcUrl(
      "sqlserver",
      `//db:1433;${connectionString(
        [
          ["databaseName", "app"],
          ["user", "sa"],
          ["password", "S3cret!"],
        ],
        { terminated: true },
      )}`,
    ),
    secret: "S3cret!",
  },
  {
    shape: "ado",
    text: connectionString(
      [
        ["Server", "db"],
        ["Uid", "sa"],
        ["Pwd", "S3cret!"],
      ],
      { terminated: true },
    ),
    secret: "S3cret!",
  },
  {
    shape: "ado",
    text: connectionString(
      [
        ["Server", "db"],
        ["Password", "Blue.Monkey"],
      ],
      { terminated: true },
    ),
    secret: "Blue.Monkey",
  },
  {
    shape: "ado",
    text: connectionString(
      [
        ["Server", "db"],
        ["Database", "app"],
        ["Password", "this.Is.Mine"],
      ],
      { terminated: true },
    ),
    secret: "this.Is.Mine",
  },
  {
    shape: "ado",
    text: connectionString(
      [
        ["Server", "db"],
        ["Database", "app"],
        ["Password", "Hunter(2)!"],
      ],
      { terminated: true },
    ),
    secret: "Hunter(2)!",
  },
  {
    shape: "ado",
    text: connectionString(
      [
        ["Data Source", "db"],
        ["User ID", "sa"],
        ["Password", "Sup3r Secret Value"],
      ],
      { terminated: true },
    ),
    secret: "Sup3r Secret Value",
  },
  {
    shape: "odbc",
    text: connectionString([
      ["Driver", "{SQL Server}"],
      ["Server", "db"],
      ["PWD", "letmein"],
    ]),
    secret: "letmein",
  },
  {
    shape: "odbc",
    text: connectionString(
      [
        ["Server", "db"],
        ["Pwd", "/S3cret"],
      ],
      { terminated: true },
    ),
    secret: "/S3cret",
  },
  {
    shape: "url",
    text: credentialUrl({ scheme: "https", user: "user", password: "p@ss@w0rd", host: "idp.example", path: "/cb" }),
    secret: "p@ss@w0rd",
  },
  { shape: "cli", text: "mysql --password hunter2! -h db", secret: "hunter2!" },
  { shape: "cli", text: "tool --password=Summer", secret: "Summer" },
  { shape: "cli", text: "tool --token Abcdefgh", secret: "Abcdefgh" },
  { shape: "cli", text: 'tool --password "correct horse"', secret: "correct horse" },
  { shape: "header", text: "Authorization: Basic dXNlcjpwYXNz", secret: "dXNlcjpwYXNz" },
  { shape: "header", text: "Authorization: Bearer abc123", secret: "abc123" },
  { shape: "header", text: "Proxy-Authorization: Basic cHJveHk6UHc5", secret: "cHJveHk6UHc5" },
  { shape: "cookie", text: "Cookie: session=abc123; theme=dark", secret: "abc123" },
  { shape: "cookie", text: "Set-Cookie: sid=xyz789; Path=/; HttpOnly", secret: "xyz789" },
  { shape: "env", text: "SMTP_PASSWORD=mailpass", secret: "mailpass" },
  { shape: "env", text: "PGPASSWORD=hunter2 psql -h db", secret: "hunter2" },
  {
    shape: "jdbc",
    text: jdbcUrl(
      "postgresql",
      `//db:5432/app?${connectionString(
        [
          ["user", "app"],
          ["password", "S3cret!"],
        ],
        { separator: "&" },
      )}`,
    ),
    secret: "S3cret!",
  },
  { shape: "json", text: '{"dbPassword":"Zq9Lm"}', secret: "Zq9Lm" },
  { shape: "code", text: 'password := "hunter2"', secret: "hunter2" },
  { shape: "code", text: '"password" => "hunter2"', secret: "hunter2" },
  { shape: "key-family", text: "DB_PASS=hunter2", secret: "hunter2" },
]
